import { getMatchmakingModeInfo, MatchmakingType, SeasonId } from '../../../common/matchmaking'
import { RaceChar } from '../../../common/races'
import { SbUserId } from '../../../common/users/sb-user-id'
import { DbClient } from '../db'
import { sql, sqlConcat } from '../db/sql'
import { Dbify } from '../db/types'

/**
 * A player's Glicko-2 rating on one race in a race-rated matchmaking mode. Random (`r`) is a race of
 * its own here: Random players are matched and rated on their Random rating, which also keeps the
 * advantage of an opponent not knowing their race out of the other race ratings.
 */
export interface RaceRating {
  userId: SbUserId
  matchmakingType: MatchmakingType
  seasonId: SeasonId
  race: RaceChar
  rating: number
  uncertainty: number
  volatility: number
  /** Rated games on this race since the last MMR reset. */
  lifetimeGames: number
  /** When this race was last played, which drives its inactivity. */
  lastPlayedDate: Date
}

/**
 * Whether a matchmaking type keeps a rating per race. Only modes with one player per side do: in
 * team modes races are drafted after the match forms, so scoring on the drafted race would let a
 * player who expects to lose pick their worst race to soften the loss.
 */
export function hasRaceRatings(type: MatchmakingType): boolean {
  return getMatchmakingModeInfo(type).teamSize === 1
}

/** A player's ranked games on one race since the last MMR reset, as used for seeding. */
export interface RaceHistory {
  games: number
  lastPlayedDate: Date
}

type DbRaceRating = Dbify<RaceRating>

function fromDbRaceRating(row: Readonly<DbRaceRating>): RaceRating {
  return {
    userId: row.user_id,
    matchmakingType: row.matchmaking_type,
    seasonId: row.season_id,
    race: row.race,
    rating: row.rating,
    uncertainty: row.uncertainty,
    volatility: row.volatility,
    lifetimeGames: row.lifetime_games,
    lastPlayedDate: row.last_played_date,
  }
}

/**
 * Retrieves the race ratings of the given users in a matchmaking type and season. With `forUpdate`,
 * the rows are locked until the transaction ends; callers must already hold the lock on the users'
 * `matchmaking_ratings` rows, so the two are always locked in the same order.
 */
export async function getRaceRatings(
  client: DbClient,
  userIds: ReadonlyArray<SbUserId>,
  matchmakingType: MatchmakingType,
  seasonId: SeasonId,
  { forUpdate = false }: { forUpdate?: boolean } = {},
): Promise<RaceRating[]> {
  if (!userIds.length) {
    return []
  }

  const result = await client.query<DbRaceRating>(sql`
    SELECT *
    FROM matchmaking_race_ratings
    WHERE user_id = ANY(${userIds})
      AND matchmaking_type = ${matchmakingType}
      AND season_id = ${seasonId}
    ORDER BY user_id, race
    ${forUpdate ? sql`FOR UPDATE` : sql``}
  `)
  return result.rows.map(r => fromDbRaceRating(r))
}

/**
 * Retrieves one user's race ratings for several matchmaking types in a season, grouped by type.
 */
export async function getRaceRatingsForUser(
  client: DbClient,
  userId: SbUserId,
  matchmakingTypes: ReadonlyArray<MatchmakingType>,
  seasonId: SeasonId,
): Promise<Map<MatchmakingType, RaceRating[]>> {
  const byType = new Map<MatchmakingType, RaceRating[]>()
  if (!matchmakingTypes.length) {
    return byType
  }

  const result = await client.query<DbRaceRating>(sql`
    SELECT *
    FROM matchmaking_race_ratings
    WHERE user_id = ${userId}
      AND matchmaking_type = ANY(${matchmakingTypes}::matchmaking_type[])
      AND season_id = ${seasonId}
    ORDER BY race
  `)
  for (const row of result.rows) {
    const rating = fromDbRaceRating(row)
    const list = byType.get(rating.matchmakingType)
    if (list) {
      list.push(rating)
    } else {
      byType.set(rating.matchmakingType, [rating])
    }
  }
  return byType
}

function raceRatingValues(r: Readonly<RaceRating>) {
  return sql`(${r.userId}, ${r.matchmakingType}, ${r.seasonId}, ${r.race}, ${r.rating},
    ${r.uncertainty}, ${r.volatility}, ${r.lifetimeGames}, ${r.lastPlayedDate})`
}

/**
 * Writes race ratings, inserting rows that don't exist and replacing the values of ones that do.
 * Callers must hold the lock on the players' `matchmaking_ratings` rows.
 */
export async function upsertRaceRatings(
  client: DbClient,
  ratings: ReadonlyArray<Readonly<RaceRating>>,
): Promise<void> {
  if (!ratings.length) {
    return
  }

  await client.query(sql`
    INSERT INTO matchmaking_race_ratings
      (user_id, matchmaking_type, season_id, race, rating, uncertainty, volatility, lifetime_games,
        last_played_date)
    VALUES ${sqlConcat(', ', ratings.map(raceRatingValues))}
    ON CONFLICT (user_id, matchmaking_type, season_id, race) DO UPDATE SET
      rating = EXCLUDED.rating,
      uncertainty = EXCLUDED.uncertainty,
      volatility = EXCLUDED.volatility,
      lifetime_games = EXCLUDED.lifetime_games,
      last_played_date = EXCLUDED.last_played_date
  `)
}

/**
 * Copies a player's race ratings from one `matchmaking_ratings` row to another, for carrying them
 * into a new season or onto an account inheriting a rating. Per-race game counts are kept only when
 * the source is the same account, matching how `lifetime_games` is carried on the mode rating.
 */
export async function copyRaceRatings(
  client: DbClient,
  {
    matchmakingType,
    fromUserId,
    fromSeasonId,
    toUserId,
    toSeasonId,
  }: {
    matchmakingType: MatchmakingType
    fromUserId: SbUserId
    fromSeasonId: SeasonId
    toUserId: SbUserId
    toSeasonId: SeasonId
  },
): Promise<void> {
  const keepGames = fromUserId === toUserId
  await client.query(sql`
    INSERT INTO matchmaking_race_ratings
      (user_id, matchmaking_type, season_id, race, rating, uncertainty, volatility, lifetime_games,
        last_played_date)
    SELECT ${toUserId}, matchmaking_type, ${toSeasonId}, race, rating, uncertainty, volatility,
      ${keepGames ? sql`lifetime_games` : sql`0`}, last_played_date
    FROM matchmaking_race_ratings
    WHERE user_id = ${fromUserId}
      AND matchmaking_type = ${matchmakingType}
      AND season_id = ${fromSeasonId}
    ON CONFLICT DO NOTHING
  `)
}

/**
 * Returns how many rated games a user has played on each race in a matchmaking type since the most
 * recent season that reset MMR (as of `asOf`), and when they last played each.
 */
export async function getRaceHistory(
  client: DbClient,
  userId: SbUserId,
  matchmakingType: MatchmakingType,
  asOf: Date,
): Promise<Map<RaceChar, RaceHistory>> {
  const result = await client.query<{ race: RaceChar; games: number; last_played_date: Date }>(sql`
    SELECT gu.selected_race AS race, count(*)::int AS games,
      max(mrc.change_date) AS last_played_date
    FROM matchmaking_rating_changes mrc
    JOIN games_users gu ON gu.game_id = mrc.game_id AND gu.user_id = mrc.user_id
    WHERE mrc.user_id = ${userId}
      AND mrc.matchmaking_type = ${matchmakingType}
      AND mrc.change_date >= COALESCE(
        (SELECT max(start_date) FROM matchmaking_seasons WHERE reset_mmr AND start_date <= ${asOf}),
        '-infinity'::timestamp
      )
    GROUP BY gu.selected_race
  `)
  return new Map(
    result.rows.map(r => [r.race, { games: r.games, lastPlayedDate: r.last_played_date }]),
  )
}
