use async_graphql::SimpleObject;
use sqlx::PgPool;

use crate::games::AssignedRace;
use crate::users::SbUserId;

/// A player's record against one opponent race in 1v1 matchmaking games this season.
#[derive(SimpleObject, Clone, Debug, PartialEq, Eq)]
pub struct OneVOneMatchup {
    pub id: String,
    /// The race the opponent played, after Random was resolved.
    pub opponent_race: AssignedRace,
    pub wins: i64,
    pub losses: i64,
}

/// The order matchup entries are listed in, by opponent race.
const OPPONENT_RACE_ORDER: [AssignedRace; 3] = [
    AssignedRace::Terran,
    AssignedRace::Protoss,
    AssignedRace::Zerg,
];

fn race_from_db(race: &str) -> Option<AssignedRace> {
    match race {
        "t" => Some(AssignedRace::Terran),
        "p" => Some(AssignedRace::Protoss),
        "z" => Some(AssignedRace::Zerg),
        _ => None,
    }
}

fn race_char(race: AssignedRace) -> char {
    match race {
        AssignedRace::Terran => 't',
        AssignedRace::Protoss => 'p',
        AssignedRace::Zerg => 'z',
    }
}

/// Turns per-race win/loss counts into matchup entries in the fixed opponent race order. Races
/// without a known assigned race or without any games are left out.
fn to_matchups(
    user_id: SbUserId,
    counts: impl IntoIterator<Item = (String, i64, i64)>,
) -> Vec<OneVOneMatchup> {
    let mut by_race: Vec<(AssignedRace, i64, i64)> = Vec::new();
    for (race, wins, losses) in counts {
        let Some(race) = race_from_db(&race) else {
            continue;
        };
        if wins + losses > 0 {
            by_race.push((race, wins, losses));
        }
    }

    OPPONENT_RACE_ORDER
        .iter()
        .filter_map(|&race| {
            by_race
                .iter()
                .find(|(r, _, _)| *r == race)
                .map(|&(race, wins, losses)| OneVOneMatchup {
                    id: format!("oneVOneMatchup:{}:{}", user_id.0, race_char(race)),
                    opponent_race: race,
                    wins,
                    losses,
                })
        })
        .collect()
}

/// Returns `user_id`'s record against each opponent race in 1v1 matchmaking games of the current
/// season. A game counts only once its result is final and both players' races are known: it was
/// not canceled, is not open to dispute, and has an assigned matchup. The opponent's race is the
/// one Random resolved to.
pub async fn load_one_v_one_matchups(
    db: &PgPool,
    user_id: SbUserId,
) -> sqlx::Result<Vec<OneVOneMatchup>> {
    // The current season is the last one to have started, or the first one if none has started
    // yet. Season start dates and `games_users.start_time` are both UTC without a time zone.
    let rows = sqlx::query!(
        r#"
        WITH season AS (
            SELECT COALESCE(
                (
                    SELECT start_date
                    FROM matchmaking_seasons
                    WHERE start_date <= (now() AT TIME ZONE 'UTC')
                    ORDER BY start_date DESC
                    LIMIT 1
                ),
                (SELECT MIN(start_date) FROM matchmaking_seasons)
            ) AS start_date
        )
        SELECT
            opponent.assigned_race::text AS "race!",
            COUNT(*) FILTER (WHERE me.result = 'win') AS "wins!",
            COUNT(*) FILTER (WHERE me.result = 'loss') AS "losses!"
        FROM season
        JOIN games_users me
            ON me.user_id = $1
            AND me.start_time >= season.start_date
        JOIN games g ON g.id = me.game_id
        JOIN games_users opponent
            ON opponent.game_id = me.game_id
            AND opponent.user_id <> me.user_id
        WHERE me.result IN ('win', 'loss')
            AND g.config->>'gameSource' = 'MATCHMAKING'
            AND g.config->'gameSourceExtra'->>'type' = '1v1'
            AND g.canceled_at IS NULL
            AND NOT g.disputable
            AND g.assigned_matchup IS NOT NULL
            AND opponent.assigned_race IS NOT NULL
        GROUP BY opponent.assigned_race
        "#,
        user_id.0,
    )
    .fetch_all(db)
    .await?;

    Ok(to_matchups(
        user_id,
        rows.into_iter().map(|r| (r.race, r.wins, r.losses)),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn orders_by_opponent_race_and_skips_empty_and_unknown_races() {
        let matchups = to_matchups(
            SbUserId(7),
            vec![
                ("z".to_string(), 3, 7),
                ("r".to_string(), 1, 1),
                ("t".to_string(), 7, 3),
                ("p".to_string(), 0, 0),
            ],
        );

        assert_eq!(
            matchups,
            vec![
                OneVOneMatchup {
                    id: "oneVOneMatchup:7:t".to_string(),
                    opponent_race: AssignedRace::Terran,
                    wins: 7,
                    losses: 3,
                },
                OneVOneMatchup {
                    id: "oneVOneMatchup:7:z".to_string(),
                    opponent_race: AssignedRace::Zerg,
                    wins: 3,
                    losses: 7,
                },
            ]
        );
    }

    #[test]
    fn no_games_gives_no_entries() {
        assert_eq!(to_matchups(SbUserId(7), Vec::new()), Vec::new());
    }
}
