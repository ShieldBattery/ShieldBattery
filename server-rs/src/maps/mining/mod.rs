//! How the bases of maps mine. Players' PCs measure that, which takes minutes of processor time a
//! map. This only checks what they send (see [`check`]), and hands it to everyone else.

pub mod api;
mod check;

use std::collections::HashMap;
use std::sync::Arc;
use std::time::{Duration, Instant};

use color_eyre::eyre::{self, Context, eyre};
use data_encoding::{HEXLOWER, HEXLOWER_PERMISSIVE};
use serde::{Deserialize, Serialize};
use sqlx::PgPool;
use sqlx::types::Json;
use tokio::sync::{Mutex, OwnedMutexGuard, Semaphore};
use tracing::{error, info, warn};

use crate::file_store::FileStore;
use crate::games::AssignedRace;
use crate::maps::MapHash;
use crate::maps::ingest::map_file_path;
use crate::maps::mining::check::OpenedMap;
use crate::users::SbUserId;

/// The version of what the engine measures. Rates of another one aren't taken or given out.
const RESULTS_VERSION: u32 = broodling_survey::best::VERSION;

/// How long checking what was sent of one base may take. It takes a second or two.
const MAX_CHECK_TIME: Duration = Duration::from_secs(20);
/// How many requests can wait for their turn to be checked.
const MAX_WAITING: usize = 30;

/// A place on a map, in pixels.
pub type MapPoint = (u16, u16);

/// The SHA-256 of everything that can change how a base mines.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, sqlx::Type)]
#[serde(try_from = "String", into = "String")]
#[sqlx(transparent)]
pub struct BaseKey(pub [u8; 32]);

impl TryFrom<String> for BaseKey {
    type Error = &'static str;

    fn try_from(key: String) -> Result<Self, Self::Error> {
        HEXLOWER_PERMISSIVE
            .decode(key.as_bytes())
            .ok()
            .and_then(|bytes| bytes.try_into().ok())
            .map(Self)
            .ok_or("not the key of a base")
    }
}

impl From<BaseKey> for String {
    fn from(key: BaseKey) -> Self {
        HEXLOWER.encode(&key.0)
    }
}

/// How a base mines for one race. These types are what the app has in `common/mining-rates.ts`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RaceMining {
    pub patches: Vec<PatchMining>,
    pub geysers: Vec<GeyserMining>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PatchMining {
    pub position: MapPoint,
    /// `None` if a worker can't mine the field from this town hall.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rate: Option<PatchRate>,
}

/// What one worker alone on a mineral field brings in, in minerals a minute at Fastest.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PatchRate {
    pub straight: f64,
    pub best: f64,
    pub spots: Vec<MapPoint>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub timed_return: Option<TimedReturn>,
}

impl PatchRate {
    /// Whether this is more worth knowing than `other`, which is of the same mineral field.
    fn is_better_than(&self, other: &Self) -> bool {
        let worth = |rate: &Self| {
            let timed = rate.timed_return.as_ref().map_or(0.0, |x| x.per_minute);
            (rate.best, timed, rate.spots.len())
        };
        worth(self) > worth(other)
    }
}

/// What the worker brings in with Return Cargo pressed on every trip.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TimedReturn {
    pub per_minute: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub from: Option<MapPoint>,
    pub acts: u32,
    pub window: (u32, u32),
    pub walk: Vec<MapPoint>,
    pub walk_alone: Vec<MapPoint>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GeyserMining {
    pub position: MapPoint,
    pub three_workers: f64,
    pub four_workers: f64,
}

/// `known` with each rate of `claimed` that is better than its own, or `None` if there is none. Both
/// are of the same base and race. What a geyser gives isn't searched for, so it is never better.
fn improved(known: &RaceMining, claimed: &RaceMining) -> Option<RaceMining> {
    let mut is_improved = false;
    let mut result = known.clone();
    for patch in &mut result.patches {
        let claim = claimed
            .patches
            .iter()
            .find(|x| x.position == patch.position);
        if let (Some(rate), Some(claim)) = (&patch.rate, claim.and_then(|x| x.rate.as_ref()))
            && claim.is_better_than(rate)
        {
            patch.rate = Some(claim.clone());
            is_improved = true;
        }
    }
    is_improved.then_some(result)
}

/// A base of a map file, and the races its sender has rates for.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WantedBase {
    pub key: BaseKey,
    pub have: Vec<AssignedRace>,
}

/// What is known of a base that was asked about.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KnownBase {
    pub key: BaseKey,
    /// The races there are rates for.
    pub races: Vec<AssignedRace>,
    /// The rates for those of `races` that the one who asked doesn't have.
    pub rates: HashMap<AssignedRace, RaceMining>,
}

/// What a PC measured of one base of a map file.
#[derive(Debug, Clone)]
pub struct BaseClaim {
    pub map_hash: MapHash,
    pub results_version: u32,
    pub town_hall: MapPoint,
    pub races: HashMap<AssignedRace, RaceMining>,
}

/// What became of the rates sent for one race.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ClaimOutcome {
    /// They are right, and given to everyone now.
    Kept,
    /// Rates at least as good were there already.
    Known,
    /// They aren't what the base gives.
    Refused,
}

#[derive(Debug, thiserror::Error)]
pub enum MiningRatesError {
    #[error("these rates are of another version of the engine")]
    OtherResultsVersion,
    #[error("there's no such melee map")]
    MapNotFound,
    #[error("too many others are waiting for their rates to be checked")]
    Busy,
    #[error(transparent)]
    Internal(#[from] eyre::Report),
}

/// The map file that was read last, as what is measured of a map arrives base by base.
type LastMap = Option<(MapHash, Arc<OpenedMap>)>;

pub struct MiningRates {
    db: PgPool,
    file_store: FileStore,
    waiting: Semaphore,
    /// Held while something is checked, so checks never take more than one of the machine's cores.
    last_map: Arc<Mutex<LastMap>>,
}

impl MiningRates {
    pub fn new(db: PgPool, file_store: FileStore) -> Self {
        Self {
            db,
            file_store,
            waiting: Semaphore::new(MAX_WAITING),
            last_map: Arc::default(),
        }
    }

    /// The extension of the map file with `hash`, if there is one and it's a melee map.
    async fn find_melee_map(&self, hash: &MapHash) -> eyre::Result<Option<String>> {
        sqlx::query_scalar!(
            r#"SELECT extension FROM maps WHERE hash = $1 AND kind = 'melee'"#,
            hash as _,
        )
        .fetch_optional(&self.db)
        .await
        .wrap_err("Failed to look up a map to check mining rates of")
    }

    /// Whether rates of the map file with `hash` can be sent.
    pub async fn takes_rates_of(&self, hash: &MapHash) -> eyre::Result<bool> {
        Ok(self.find_melee_map(hash).await?.is_some())
    }

    /// What is known of `bases`, in their order. There's nothing for another version of the engine.
    pub async fn look_up(
        &self,
        bases: Vec<WantedBase>,
        results_version: u32,
    ) -> eyre::Result<Vec<KnownBase>> {
        let keys: Vec<BaseKey> = bases.iter().map(|base| base.key).collect();
        let rows = if results_version == RESULTS_VERSION {
            sqlx::query!(
                r#"
                    SELECT base_key as "base_key: BaseKey", race as "race: AssignedRace",
                        rates as "rates: Json<RaceMining>"
                    FROM mining_rates
                    WHERE base_key = ANY($1) AND results_version = $2
                "#,
                &keys as _,
                RESULTS_VERSION as i32,
            )
            .fetch_all(&self.db)
            .await
            .wrap_err("Failed to look up mining rates")?
        } else {
            Vec::new()
        };
        let mut known: HashMap<BaseKey, HashMap<AssignedRace, RaceMining>> = HashMap::new();
        for row in rows {
            known
                .entry(row.base_key)
                .or_default()
                .insert(row.race, row.rates.0);
        }
        Ok(bases
            .into_iter()
            .map(|WantedBase { key, have }| {
                let mut rates = known.remove(&key).unwrap_or_default();
                let races = rates.keys().copied().collect();
                rates.retain(|race, _| !have.contains(race));
                KnownBase { key, races, rates }
            })
            .collect())
    }

    /// Checks what `user` sent of one base, and keeps what is right and better than what is known.
    /// Runs to its end once started, so it's to be spawned.
    pub async fn submit(
        self: Arc<Self>,
        user: SbUserId,
        claim: BaseClaim,
    ) -> Result<HashMap<AssignedRace, ClaimOutcome>, MiningRatesError> {
        if claim.results_version != RESULTS_VERSION {
            return Err(MiningRatesError::OtherResultsVersion);
        }
        let _waiting = self
            .waiting
            .try_acquire()
            .map_err(|_| MiningRatesError::Busy)?;
        let extension = self
            .find_melee_map(&claim.map_hash)
            .await?
            .ok_or(MiningRatesError::MapNotFound)?;

        let mut last_map = self.last_map.clone().lock_owned().await;
        let map = self
            .open_map(&mut last_map, claim.map_hash, &extension)
            .await?;
        let deadline = Instant::now() + MAX_CHECK_TIME;
        let BaseClaim {
            map_hash,
            town_hall,
            races,
            ..
        } = claim;
        let map_hash = HEXLOWER.encode(&map_hash.0);
        let Some(key) = map.base_at(town_hall).map(|base| map.key(base)) else {
            warn!("Refused mining rates from user {user}: {map_hash} has no base at {town_hall:?}");
            return Ok(races
                .into_keys()
                .map(|race| (race, ClaimOutcome::Refused))
                .collect());
        };

        let mut outcomes = HashMap::new();
        for (race, rates) in races {
            let known = self.find_rates(&key, race).await?;
            if known.is_some_and(|known| improved(&known, &rates).is_none()) {
                outcomes.insert(race, ClaimOutcome::Known);
                continue;
            }

            let started = Instant::now();
            let checked = tokio::task::spawn_blocking({
                let map = map.clone();
                move || {
                    let base = map.base_at(town_hall).expect("the base was found before");
                    map.check(base, race, &rates, deadline).map(|()| rates)
                }
            })
            .await;
            let refused = match checked {
                Ok(Ok(rates)) => {
                    let outcome = self.keep(&key, race, rates).await?;
                    info!(
                        "Checked the mining rates user {user} sent for {race:?} at {town_hall:?} \
                        of {map_hash} in {:?}: {outcome:?}",
                        started.elapsed(),
                    );
                    outcomes.insert(race, outcome);
                    continue;
                }
                Ok(Err(e)) => e.to_string(),
                Err(e) => format!("checking it failed: {e}"),
            };
            warn!(
                "Refused the mining rates user {user} sent for {race:?} at {town_hall:?} of \
                {map_hash}: {refused}"
            );
            outcomes.insert(race, ClaimOutcome::Refused);
        }
        Ok(outcomes)
    }

    /// Reads a map file, unless it's the one that was read last.
    async fn open_map(
        &self,
        last_map: &mut OwnedMutexGuard<LastMap>,
        hash: MapHash,
        extension: &str,
    ) -> Result<Arc<OpenedMap>, MiningRatesError> {
        if let Some((last_hash, map)) = &**last_map
            && *last_hash == hash
        {
            return Ok(map.clone());
        }
        let bytes = self
            .file_store
            .read_if_exists(&map_file_path(&hash, extension.trim()))
            .await
            .wrap_err("Failed to read a map file to check mining rates of")?
            .ok_or(MiningRatesError::MapNotFound)?;
        let map = tokio::task::spawn_blocking(move || OpenedMap::read(&bytes))
            .await
            .map_err(|e| eyre!("Reading a map to check mining rates of failed: {e}"))?
            .map_err(|e| {
                // The engine reads fewer maps than the map parser does
                error!("Mining rates of a stored map can't be checked: {e}");
                MiningRatesError::MapNotFound
            })?;
        let map = Arc::new(map);
        **last_map = Some((hash, map.clone()));
        Ok(map)
    }

    async fn find_rates(
        &self,
        key: &BaseKey,
        race: AssignedRace,
    ) -> eyre::Result<Option<RaceMining>> {
        let rates = sqlx::query_scalar!(
            r#"
                SELECT rates as "rates: Json<RaceMining>"
                FROM mining_rates
                WHERE base_key = $1 AND race = $2 AND results_version = $3
            "#,
            key as _,
            race as _,
            RESULTS_VERSION as i32,
        )
        .fetch_optional(&self.db)
        .await
        .wrap_err("Failed to look up mining rates")?;
        Ok(rates.map(|rates| rates.0))
    }

    /// Keeps rates that were checked, or what is better in them than in the ones known.
    async fn keep(
        &self,
        key: &BaseKey,
        race: AssignedRace,
        rates: RaceMining,
    ) -> eyre::Result<ClaimOutcome> {
        // Checks run one at a time, so nothing else has changed the rates since they were looked up,
        // other than a server that is being replaced by this one.
        let rates = match self.find_rates(key, race).await? {
            Some(known) => match improved(&known, &rates) {
                Some(rates) => rates,
                None => return Ok(ClaimOutcome::Known),
            },
            None => rates,
        };
        sqlx::query!(
            r#"
                INSERT INTO mining_rates (base_key, race, results_version, rates, updated_at)
                VALUES ($1, $2, $3, $4, now())
                ON CONFLICT (base_key, race) DO UPDATE
                SET results_version = EXCLUDED.results_version, rates = EXCLUDED.rates,
                    updated_at = EXCLUDED.updated_at
            "#,
            key as _,
            race as _,
            RESULTS_VERSION as i32,
            Json(rates) as _,
        )
        .execute(&self.db)
        .await
        .wrap_err("Failed to keep mining rates")?;
        Ok(ClaimOutcome::Kept)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn rate(best: f64, spots: usize, timed: Option<f64>) -> PatchRate {
        PatchRate {
            straight: 60.0,
            best,
            spots: (0..spots as u16).map(|x| (x * 8, 200)).collect(),
            timed_return: timed.map(|per_minute| TimedReturn {
                per_minute,
                from: None,
                acts: 12,
                window: (9, 15),
                walk: vec![(580, 200)],
                walk_alone: vec![(580, 200)],
            }),
        }
    }

    fn mining(rates: Vec<PatchRate>) -> RaceMining {
        let patches = rates.into_iter().zip(0..).map(|(rate, i)| PatchMining {
            position: (600, i * 32),
            rate: Some(rate),
        });
        RaceMining {
            patches: patches.collect(),
            geysers: vec![GeyserMining {
                position: (400, 100),
                three_workers: 306.0,
                four_workers: 306.0,
            }],
        }
    }

    #[test]
    fn only_better_rates_replace_known_ones() {
        let known = mining(vec![rate(65.0, 4, None), rate(70.0, 4, Some(76.0))]);
        assert_eq!(improved(&known, &known), None);
        let worse = mining(vec![rate(64.0, 9, None), rate(70.0, 4, None)]);
        assert_eq!(improved(&known, &worse), None);

        let mixed = mining(vec![rate(66.0, 1, None), rate(69.0, 9, Some(80.0))]);
        assert_eq!(
            improved(&known, &mixed),
            Some(mining(vec![rate(66.0, 1, None), rate(70.0, 4, Some(76.0))]))
        );
        let with_return = mining(vec![rate(65.0, 4, Some(71.0)), rate(70.0, 4, Some(75.0))]);
        assert_eq!(
            improved(&known, &with_return),
            Some(mining(vec![
                rate(65.0, 4, Some(71.0)),
                rate(70.0, 4, Some(76.0))
            ]))
        );
        let more_spots = mining(vec![rate(65.0, 5, None), rate(70.0, 4, Some(76.0))]);
        assert_eq!(improved(&known, &more_spots), Some(more_spots));
    }

    #[test]
    fn mineral_fields_are_told_apart_by_place_rather_than_order() {
        let known = mining(vec![rate(65.0, 4, None), rate(70.0, 4, None)]);
        let mut claimed = mining(vec![rate(65.0, 4, None), rate(71.0, 4, None)]);
        let better = claimed.clone();
        claimed.patches.reverse();
        assert_eq!(improved(&known, &claimed), Some(better));
    }

    #[test]
    fn rates_read_as_the_app_writes_them() {
        let written = json!({
            "patches": [
                { "position": [4000, 176], "rate": {
                    "straight": 62.717, "best": 64.828, "spots": [[3900, 180], [3908, 180]],
                    "timedReturn": {
                        "perMinute": 72.512, "acts": 9, "window": [9, 15],
                        "walk": [[3960, 180], [3955, 181]], "walkAlone": [[3960, 180]],
                    },
                } },
                { "position": [4032, 208] },
            ],
            "geysers": [{ "position": [3700, 120], "threeWorkers": 306.1, "fourWorkers": 306.1 }],
        });
        let read: RaceMining = serde_json::from_value(written.clone()).unwrap();
        assert_eq!(read.patches[0].rate.as_ref().unwrap().best, 64.828);
        assert_eq!(read.patches[1].rate, None);
        assert_eq!(serde_json::to_value(&read).unwrap(), written);
    }

    #[test]
    fn base_keys_are_written_in_hex() {
        let key: BaseKey = serde_json::from_value(json!("0a".repeat(32))).unwrap();
        assert_eq!(key, BaseKey([10; 32]));
        assert_eq!(serde_json::to_value(key).unwrap(), json!("0a".repeat(32)));
        assert!(serde_json::from_value::<BaseKey>(json!("0a0a")).is_err());
    }
}
