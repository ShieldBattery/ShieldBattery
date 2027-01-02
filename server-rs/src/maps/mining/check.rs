//! Checks what a player's PC claims to have measured of a base, by playing exactly that in the same
//! engine. Finding the best of every spot around a mineral field takes far longer than trying the
//! ones a claim names, so nothing is searched for here: a claim that holds is real, though there may
//! be something better.

use std::fmt;
use std::time::Instant;

use broodling_survey::best::best_rate_from;
use broodling_survey::map::{Base, SurveyError};
use broodling_survey::survey::{Options, geyser_income, patch_field};
use broodling_survey::timed_return::timed_return_from;
use broodling_survey::{Field, Race, SurveyMap};
use sha2::{Digest, Sha256};

use crate::games::AssignedRace;
use crate::maps::mining::{
    BaseKey, GeyserMining, MapPoint, PatchMining, PatchRate, RaceMining, TimedReturn,
};

/// More than the spots the engine tries around one mineral field.
const MAX_SPOTS: usize = 700;

/// A map file, read for checking claims about its bases.
pub struct OpenedMap {
    map: SurveyMap,
    bases: Vec<Base>,
}

impl OpenedMap {
    pub fn read(bytes: &[u8]) -> Result<Self, SurveyError> {
        let map = SurveyMap::from_map_file(bytes)?;
        let bases = map.bases();
        Ok(Self { map, bases })
    }

    /// The base whose town hall goes at `town_hall`.
    pub fn base_at(&self, town_hall: MapPoint) -> Option<&Base> {
        self.bases.iter().find(|base| base.depot == town_hall)
    }

    /// What tells `base` from every other, in the form the app has it too.
    pub fn key(&self, base: &Base) -> BaseKey {
        BaseKey(Sha256::digest(self.map.base_identity(base)).into())
    }

    /// Checks that `base` mines for `race` as `claimed`. Gives up at `deadline`.
    pub fn check(
        &self,
        base: &Base,
        race: AssignedRace,
        claimed: &RaceMining,
        deadline: Instant,
    ) -> Result<(), ClaimError> {
        check_shape(base, claimed)?;

        let race = match race {
            AssignedRace::Terran => Race::Terran,
            AssignedRace::Protoss => Race::Protoss,
            AssignedRace::Zerg => Race::Zerg,
        };
        // Bases are measured alone, so that what stands elsewhere on a map makes no difference
        let alone = self.map.alone(base);
        let seeds = Options::default().seeds;
        let field = patch_field(&alone, base, race, &seeds)?;
        for PatchMining { position, rate } in &claimed.patches {
            if Instant::now() > deadline {
                return Err(ClaimError::TooSlow);
            }
            let played = play_patch(&field, index_of(&base.minerals, *position), rate.as_ref());
            if played != *rate {
                return Err(ClaimError::Patch {
                    position: *position,
                    claimed: rate.clone().map(Box::new),
                    played: played.map(Box::new),
                });
            }
        }
        for claimed in &claimed.geysers {
            if Instant::now() > deadline {
                return Err(ClaimError::TooSlow);
            }
            let geyser = index_of(&base.geysers, claimed.position);
            let gas = |workers| {
                geyser_income(&alone, base, race, geyser, workers, &seeds)
                    .map(|income| rounded(income.per_minute))
            };
            let played = GeyserMining {
                position: claimed.position,
                three_workers: gas(3)?,
                four_workers: gas(4)?,
            };
            if played != *claimed {
                return Err(ClaimError::Geyser {
                    claimed: claimed.clone(),
                    played,
                });
            }
        }
        Ok(())
    }
}

/// Why a claim isn't believed.
#[derive(Debug)]
pub enum ClaimError {
    /// It isn't about each of the base's mineral fields and geysers once.
    OtherResources,
    /// It has more spots than could have been tried, or has them out of order.
    Spots {
        position: MapPoint,
    },
    Patch {
        position: MapPoint,
        claimed: Option<Box<PatchRate>>,
        played: Option<Box<PatchRate>>,
    },
    Geyser {
        claimed: GeyserMining,
        played: GeyserMining,
    },
    TooSlow,
    Engine(SurveyError),
}

impl From<SurveyError> for ClaimError {
    fn from(e: SurveyError) -> Self {
        Self::Engine(e)
    }
}

impl fmt::Display for ClaimError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        /// The numbers of a rate, without the places that come with it.
        fn numbers(rate: &Option<Box<PatchRate>>) -> String {
            let Some(rate) = rate else {
                return "nothing".into();
            };
            let timed = match &rate.timed_return {
                Some(timed) => format!("{} with Return Cargo ({})", timed.per_minute, timed.acts),
                None => "no more with Return Cargo".into(),
            };
            format!(
                "{} straight, {} from {} spots and {timed}",
                rate.straight,
                rate.best,
                rate.spots.len(),
            )
        }
        match self {
            Self::OtherResources => write!(f, "it's about other resources than the base has"),
            Self::Spots { position } => write!(f, "the spots for {position:?} aren't a valid list"),
            Self::Patch {
                position,
                claimed,
                played,
            } => write!(
                f,
                "the mineral field at {position:?} gives {}, not {}",
                numbers(played),
                numbers(claimed),
            ),
            Self::Geyser { claimed, played } => {
                write!(f, "a geyser is {played:?}, not {claimed:?}")
            }
            Self::TooSlow => write!(f, "checking it took too long"),
            Self::Engine(e) => write!(f, "the engine couldn't play it: {e}"),
        }
    }
}

fn index_of(resources: &[MapPoint], position: MapPoint) -> u16 {
    resources
        .iter()
        .position(|&x| x == position)
        .and_then(|i| u16::try_from(i).ok())
        .expect("claims are checked to be about the base's resources")
}

/// Checks what can be told of a claim without playing it.
fn check_shape(base: &Base, claimed: &RaceMining) -> Result<(), ClaimError> {
    let are_all = |resources: &[MapPoint], mut claimed: Vec<MapPoint>| {
        let mut resources = resources.to_vec();
        resources.sort_unstable();
        claimed.sort_unstable();
        resources == claimed
    };
    let patches = claimed.patches.iter().map(|x| x.position).collect();
    let geysers = claimed.geysers.iter().map(|x| x.position).collect();
    if !are_all(&base.minerals, patches) || !are_all(&base.geysers, geysers) {
        return Err(ClaimError::OtherResources);
    }
    for PatchMining { position, rate } in &claimed.patches {
        let spots = rate.as_ref().map_or(&[][..], |rate| &rate.spots);
        // The engine lists them row by row, each one once
        let are_in_order = spots.is_sorted_by(|a, b| (a.1, a.0) < (b.1, b.0));
        if spots.len() > MAX_SPOTS || !are_in_order {
            return Err(ClaimError::Spots {
                position: *position,
            });
        }
    }
    Ok(())
}

/// What one worker on the mineral field `patch` brings in, trying only what `claimed` says is best.
fn play_patch(field: &Field, patch: u16, claimed: Option<&PatchRate>) -> Option<PatchRate> {
    let spots = claimed.map_or(&[][..], |rate| &rate.spots);
    let rate = best_rate_from(field, patch, spots)?;
    let best = rounded(rate.best);
    let timed_return = claimed
        .and_then(|rate| rate.timed_return.as_ref())
        .and_then(|timed| timed_return_from(field, patch, best, timed.from, timed.acts))
        .map(|timed| TimedReturn {
            per_minute: rounded(timed.per_minute),
            from: timed.from,
            acts: timed.acts,
            window: timed.window,
            walk: timed.walk,
            walk_alone: timed.walk_alone,
        });
    Some(PatchRate {
        straight: rounded(rate.straight),
        best,
        spots: rate.spots,
        timed_return,
    })
}

/// A rate with the decimals it has in what the app is given by the engine.
fn rounded(rate: f64) -> f64 {
    broodling_survey::json::float(rate)
        .parse()
        .unwrap_or(f64::NAN)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn base() -> Base {
        Base {
            depot: (400, 300),
            start: None,
            minerals: vec![(600, 200), (600, 300)],
            geysers: vec![(400, 100)],
        }
    }

    fn patch(position: MapPoint, spots: Vec<MapPoint>) -> PatchMining {
        PatchMining {
            position,
            rate: Some(PatchRate {
                straight: 60.0,
                best: 65.0,
                spots,
                timed_return: None,
            }),
        }
    }

    fn geyser(position: MapPoint) -> GeyserMining {
        GeyserMining {
            position,
            three_workers: 306.0,
            four_workers: 306.0,
        }
    }

    #[test]
    fn a_claim_is_about_each_resource_once_in_any_order() {
        let claim = |patches: &[MapPoint], geysers: &[MapPoint]| RaceMining {
            patches: patches.iter().map(|&x| patch(x, vec![])).collect(),
            geysers: geysers.iter().map(|&x| geyser(x)).collect(),
        };
        let is_ok = |claim| check_shape(&base(), &claim).is_ok();
        assert!(is_ok(claim(&[(600, 300), (600, 200)], &[(400, 100)])));
        assert!(!is_ok(claim(&[(600, 300)], &[(400, 100)])));
        assert!(!is_ok(claim(&[(600, 300), (600, 200)], &[])));
        assert!(!is_ok(claim(&[(600, 300), (600, 300)], &[(400, 100)])));
        assert!(!is_ok(claim(&[(600, 300), (600, 232)], &[(400, 100)])));
        assert!(!is_ok(claim(
            &[(600, 200), (600, 300), (600, 300)],
            &[(400, 100)]
        )));
    }

    #[test]
    fn spots_are_each_listed_once_row_by_row() {
        let is_ok = |spots| {
            let claim = RaceMining {
                patches: vec![patch((600, 200), spots), patch((600, 300), vec![])],
                geysers: vec![geyser((400, 100))],
            };
            check_shape(&base(), &claim).is_ok()
        };
        assert!(is_ok(vec![(500, 200), (508, 200), (492, 208)]));
        assert!(!is_ok(vec![(508, 200), (500, 200)]));
        assert!(!is_ok(vec![(500, 200), (500, 200)]));
        assert!(!is_ok((0..=MAX_SPOTS as u16).map(|x| (x, 200)).collect()));
    }

    /// A flat map with one base, which has two mineral fields and a geyser.
    fn small_map() -> OpenedMap {
        const SIZE: u16 = 64;
        /// Plain dirt in the Badlands tileset.
        const DIRT: u16 = 0x0020;
        const MINERAL_FIELD: u16 = 176;
        const GEYSER: u16 = 188;
        const NEUTRAL: u8 = 11;
        const HAS_OWNER_AND_RESOURCES: u16 = 0b10001;

        let unit = |id: u16, (x, y): MapPoint, resources: u32| {
            let mut unit = vec![0; 36];
            unit[4..6].copy_from_slice(&x.to_le_bytes());
            unit[6..8].copy_from_slice(&y.to_le_bytes());
            unit[8..10].copy_from_slice(&id.to_le_bytes());
            unit[14..16].copy_from_slice(&HAS_OWNER_AND_RESOURCES.to_le_bytes());
            unit[16] = NEUTRAL;
            unit[17] = 100;
            unit[20..24].copy_from_slice(&resources.to_le_bytes());
            unit
        };
        let units = [
            unit(MINERAL_FIELD, (800, 496), 1500),
            unit(MINERAL_FIELD, (768, 720), 1500),
            unit(GEYSER, (832, 576), 5000),
        ];
        let mut chk = Vec::new();
        let mut section = |name: &[u8; 4], data: &[u8]| {
            chk.extend_from_slice(name);
            chk.extend_from_slice(&(data.len() as u32).to_le_bytes());
            chk.extend_from_slice(data);
        };
        section(b"VER ", &205_u16.to_le_bytes());
        section(b"DIM ", &[SIZE.to_le_bytes(), SIZE.to_le_bytes()].concat());
        section(b"ERA ", &0_u16.to_le_bytes());
        // Code that the game only runs to tell whether a map was tampered with
        section(b"VCOD", &[0; 1040]);
        section(b"OWNR", &[[6; 8], [0, 0, 0, 7, 0, 0, 0, 0]].concat()[..12]);
        section(b"SIDE", &[5, 5, 5, 5, 5, 5, 5, 5, 7, 7, 7, 4]);
        section(
            b"MTXM",
            &DIRT
                .to_le_bytes()
                .repeat(usize::from(SIZE) * usize::from(SIZE)),
        );
        section(b"UNIT", &units.concat());
        // One string, which is empty
        section(b"STR ", &[1, 0, 4, 0, 0]);

        let map = SurveyMap::from_chk(chk).unwrap();
        let bases = map.bases();
        OpenedMap { map, bases }
    }

    /// What the app has after measuring the base for Terran, if it tries less.
    fn measured(map: &OpenedMap) -> RaceMining {
        let base = &map.bases[0];
        let alone = map.map.alone(base);
        let seeds = Options::default().seeds;
        let field = patch_field(&alone, base, Race::Terran, &seeds).unwrap();
        let patches = base.minerals.iter().zip(0..).map(|(&position, i)| {
            // The app tries hundreds of spots, all around the mineral field
            let tried = [(672, 640), (736, 640), (672, 648), (736, 648)];
            let found = best_rate_from(&field, i, &tried).unwrap();
            let best = rounded(found.best);
            let timed = timed_return_from(&field, i, best, None, 15);
            PatchMining {
                position,
                rate: Some(PatchRate {
                    straight: rounded(found.straight),
                    best,
                    spots: found.spots,
                    timed_return: timed.map(|timed| TimedReturn {
                        per_minute: rounded(timed.per_minute),
                        from: timed.from,
                        acts: timed.acts,
                        window: timed.window,
                        walk: timed.walk,
                        walk_alone: timed.walk_alone,
                    }),
                }),
            }
        });
        let gas = |workers| {
            let income = geyser_income(&alone, base, Race::Terran, 0, workers, &seeds);
            rounded(income.unwrap().per_minute)
        };
        RaceMining {
            patches: patches.collect(),
            geysers: vec![GeyserMining {
                position: base.geysers[0],
                three_workers: gas(3),
                four_workers: gas(4),
            }],
        }
    }

    #[test]
    fn what_was_measured_holds_and_anything_else_does_not() {
        let map = small_map();
        let base = map.base_at((608, 560)).unwrap();
        let measured = measured(&map);
        let check = |race, claimed: &RaceMining| {
            let deadline = Instant::now() + std::time::Duration::from_secs(60);
            map.check(base, race, claimed, deadline)
        };
        let rates = measured.patches.iter().flat_map(|patch| &patch.rate);
        assert!(rates.clone().any(|rate| !rate.spots.is_empty()));
        assert!(rates.clone().any(|rate| rate.timed_return.is_some()));
        check(AssignedRace::Terran, &measured).unwrap();
        check(AssignedRace::Zerg, &measured).unwrap_err();

        let with_rate = |change: fn(&mut PatchRate)| {
            let mut claimed = measured.clone();
            change(claimed.patches[1].rate.as_mut().unwrap());
            check(AssignedRace::Terran, &claimed)
        };
        let is_refused = |change| matches!(with_rate(change), Err(ClaimError::Patch { .. }));
        assert!(is_refused(|rate| rate.best += 1.0));
        assert!(is_refused(|rate| rate.straight -= 1.0));
        assert!(is_refused(|rate| {
            rate.timed_return = Some(TimedReturn {
                per_minute: 90.0,
                from: None,
                acts: 12,
                window: (9, 15),
                walk: vec![],
                walk_alone: vec![],
            })
        }));

        let mut with_worse_spot = measured.clone();
        let mut rates = with_worse_spot.patches.iter_mut().flat_map(|x| &mut x.rate);
        let spots = &mut rates.find(|rate| !rate.spots.is_empty()).unwrap().spots;
        spots.insert(0, (704, 632));
        let refused = check(AssignedRace::Terran, &with_worse_spot);
        assert!(matches!(refused, Err(ClaimError::Patch { .. })));

        let mut gas = measured.clone();
        gas.geysers[0].three_workers += 1.0;
        let refused = check(AssignedRace::Terran, &gas);
        assert!(matches!(refused, Err(ClaimError::Geyser { .. })));

        let refused = map.check(base, AssignedRace::Terran, &measured, Instant::now());
        assert!(matches!(refused, Err(ClaimError::TooSlow)));
    }

    #[test]
    fn rates_have_three_decimals() {
        assert_eq!(rounded(64.828_123), 64.828);
        assert_eq!(rounded(65.0), 65.0);
    }
}
