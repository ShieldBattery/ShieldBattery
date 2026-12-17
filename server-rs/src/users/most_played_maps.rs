use async_graphql::dataloader::DataLoader;
use async_graphql::{ComplexObject, Context, SimpleObject};
use chrono::{DateTime, Utc};
use sqlx::PgPool;

use crate::graphql::errors::graphql_error;
use crate::maps::{MapsLoader, SbMapId, UploadedMap};
use crate::users::SbUserId;

/// How many maps a player's most played maps list holds.
const MOST_PLAYED_MAPS_COUNT: usize = 3;

/// One of a player's most played maps, with their record on it across every game source, all
/// time.
#[derive(SimpleObject, Clone, Debug, PartialEq, Eq)]
#[graphql(complex)]
pub struct MostPlayedMap {
    pub id: String,
    #[graphql(skip)]
    pub map_id: SbMapId,
    /// Games with a win or a loss for the player; always `wins + losses`.
    pub games: i64,
    pub wins: i64,
    pub losses: i64,
}

#[ComplexObject]
impl MostPlayedMap {
    /// The upload of this map file that the player played most.
    async fn map(&self, ctx: &Context<'_>) -> async_graphql::Result<UploadedMap> {
        ctx.data::<DataLoader<MapsLoader>>()?
            .load_one(self.map_id)
            .await?
            .ok_or_else(|| graphql_error("NOT_FOUND", "Map not found"))
    }
}

/// A player's games on one map file, before ordering.
#[derive(Clone, Debug, PartialEq, Eq)]
struct MapTally {
    map_id: SbMapId,
    wins: i64,
    losses: i64,
    last_played: DateTime<Utc>,
}

/// Picks the most played maps: most games first, then the most recently played, then by map id so
/// the order never depends on how the rows came back.
fn to_most_played_maps(user_id: SbUserId, mut tallies: Vec<MapTally>) -> Vec<MostPlayedMap> {
    tallies.retain(|t| t.wins + t.losses > 0);
    tallies.sort_by(|a, b| {
        (b.wins + b.losses)
            .cmp(&(a.wins + a.losses))
            .then_with(|| b.last_played.cmp(&a.last_played))
            .then_with(|| a.map_id.0.cmp(&b.map_id.0))
    });
    tallies
        .into_iter()
        .take(MOST_PLAYED_MAPS_COUNT)
        .map(|t| MostPlayedMap {
            id: format!("mostPlayedMap:{}:{}", user_id.0, t.map_id.0),
            map_id: t.map_id,
            games: t.wins + t.losses,
            wins: t.wins,
            losses: t.losses,
        })
        .collect()
}

/// Returns `user_id`'s most played maps over all of their games, matchmaking and lobbies alike.
///
/// A game counts when the player won or lost it and its result is final and public: it was not
/// canceled, is not open to dispute, had no computer players and was not an unlisted lobby. The
/// same answer is given to every viewer, so it never reveals an unlisted game to anyone.
///
/// One map file can be uploaded several times, so games are grouped by map file, and each entry
/// names the upload of that file the player played most.
pub async fn load_most_played_maps(
    db: &PgPool,
    user_id: SbUserId,
) -> sqlx::Result<Vec<MostPlayedMap>> {
    // Games recorded before `resultsExempt` existed are checked for computer players directly.
    let rows = sqlx::query!(
        r#"
        WITH per_upload AS (
            SELECT
                um.map_hash,
                g.map_id,
                COUNT(*) FILTER (WHERE me.result = 'win') AS wins,
                COUNT(*) FILTER (WHERE me.result = 'loss') AS losses,
                MAX(g.start_time) AS last_played
            FROM games_users me
            JOIN games g ON g.id = me.game_id
            JOIN uploaded_maps um ON um.id = g.map_id
            WHERE me.user_id = $1
                AND me.result IN ('win', 'loss')
                AND g.canceled_at IS NULL
                AND NOT g.disputable
                AND (g.config->>'resultsExempt')::boolean IS NOT TRUE
                AND (g.config->'teams' @? '$[*][*] ? (@.isComputer == true)') IS NOT TRUE
                AND (g.config->'gameSourceExtra'->>'visibility' = 'unlisted') IS NOT TRUE
            GROUP BY um.map_hash, g.map_id
        )
        SELECT
            (array_agg(map_id ORDER BY wins + losses DESC, last_played DESC, map_id))[1]
                AS "map_id!: SbMapId",
            SUM(wins)::bigint AS "wins!",
            SUM(losses)::bigint AS "losses!",
            MAX(last_played) AS "last_played!"
        FROM per_upload
        GROUP BY map_hash
        "#,
        user_id.0,
    )
    .fetch_all(db)
    .await?;

    Ok(to_most_played_maps(
        user_id,
        rows.into_iter()
            .map(|r| MapTally {
                map_id: r.map_id,
                wins: r.wins,
                losses: r.losses,
                last_played: r.last_played,
            })
            .collect(),
    ))
}

#[cfg(test)]
mod tests {
    use chrono::TimeZone;
    use uuid::Uuid;

    use super::*;

    fn map_id(n: u128) -> SbMapId {
        SbMapId(Uuid::from_u128(n))
    }

    fn tally(n: u128, wins: i64, losses: i64, day: u32) -> MapTally {
        MapTally {
            map_id: map_id(n),
            wins,
            losses,
            last_played: Utc.with_ymd_and_hms(2026, 12, day, 0, 0, 0).unwrap(),
        }
    }

    fn ids(maps: &[MostPlayedMap]) -> Vec<SbMapId> {
        maps.iter().map(|m| m.map_id).collect()
    }

    #[test]
    fn orders_by_games_and_keeps_three() {
        let maps = to_most_played_maps(
            SbUserId(7),
            vec![
                tally(1, 3, 1, 1),
                tally(2, 12, 4, 1),
                tally(3, 6, 2, 1),
                tally(4, 9, 3, 1),
            ],
        );

        assert_eq!(ids(&maps), vec![map_id(2), map_id(4), map_id(3)]);
        assert_eq!(
            maps[0],
            MostPlayedMap {
                id: format!("mostPlayedMap:7:{}", map_id(2).0),
                map_id: map_id(2),
                games: 16,
                wins: 12,
                losses: 4,
            }
        );
    }

    #[test]
    fn breaks_ties_by_most_recent_then_map_id() {
        let maps = to_most_played_maps(
            SbUserId(7),
            vec![tally(5, 2, 2, 3), tally(3, 1, 3, 3), tally(9, 4, 0, 10)],
        );

        assert_eq!(ids(&maps), vec![map_id(9), map_id(3), map_id(5)]);
    }

    #[test]
    fn leaves_out_maps_without_games() {
        assert_eq!(
            to_most_played_maps(SbUserId(7), vec![tally(1, 0, 0, 1)]),
            Vec::new()
        );
        assert_eq!(to_most_played_maps(SbUserId(7), Vec::new()), Vec::new());
    }
}
