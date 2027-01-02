import { GameDraftMessage } from '../../../common/games/games'
import { MatchupString } from '../../../common/games/matchups'
import {
  ALL_MATCHMAKING_TYPES,
  CURRENT_DIVISION_TABLE_VERSION,
  isSoloType,
  MATCHMAKING_SEASON_FINALIZED_TIME_MS,
  MatchmakingCompletion,
  MatchmakingResult,
  MatchmakingSeason,
  MatchmakingType,
  NUM_PLACEMENT_MATCHES,
  SeasonId,
} from '../../../common/matchmaking'
import { COMEBACK_BREAK_MS, COMEBACK_WINDOW_MS, UPSET_RATING_GAP } from '../../../common/progress'
import { RaceChar, RaceStats } from '../../../common/races'
import { SbUserId } from '../../../common/users/sb-user-id'
import db, { DbClient } from '../db'
import { escapeSearchString } from '../db/escape-search-string'
import { sql, sqlConcat } from '../db/sql'
import { Dbify } from '../db/types'

export interface MatchmakingRating extends RaceStats {
  userId: SbUserId
  matchmakingType: MatchmakingType
  seasonId: SeasonId
  /**
   * The user's current MMR. This value is (generally) maintained between seasons, and represents
   * the midpoint of the user's predicted skill level.
   */
  rating: number
  /**
   * The amount of uncertainty in the user's current rating, used to determine the range to search
   * for opponents within and the magnitude of rating changes for a win/loss.
   */
  uncertainty: number
  /**
   * The degree of expected fluctuation in a player's rating. This value is high when a player has
   * erratic performances and low when the player performs at a consistent level.
   */
  volatility: number
  /**
   * The user's current seasonal points. This value is reset each season, and is effectively the
   * rating they have "earned". It is used for determining rankings.
   */
  points: number
  /**
   * Whether this user's points have converged with their rating for this season. If points have not
   * converged (that is, they are lower than 4 * their division's base rating and have not surpassed
   * that value this season), they will receive extra points for wins (on top of the normal bonus
   * pool) to help them get to an appropriate point total more quickly.
   */
  pointsConverged: boolean
  /**
   * The amount of the bonus point pool that has been used by this user. Over the course of the
   * season, users accrue bonus points at a regular rate. Bonus points are used to either increase
   * the point reward for wins, or decrease the point loss for losses. This number is used to
   * determine how much of the pool is left when calculating point changes.
   */
  bonusUsed: number
  /**
   * The number of matchmaking games this user has played during this season.
   */
  numGamesPlayed: number
  /**
   * The number of games this user has played for this matchmaking type since the last MMR reset.
   * This can be used to determine if the user is still in placements.
   */
  lifetimeGames: number
  /**
   * The date of the last game this user has played (or when its results were tabulated). This is
   * used to determine when users are inactive.
   */
  lastPlayedDate: Date
  /** The number of games this user has won in this matchmaking type during this season. */
  wins: number
  /** The number of games this user has lost in this matchmaking type during this season. */
  losses: number
}

export interface FinalizedMatchmakingRank extends MatchmakingRating {
  /** The user's place on the season's ladder, or -1 if staff have hidden them from it. */
  rank: number
}

export const DEFAULT_MATCHMAKING_RATING: Readonly<
  Omit<MatchmakingRating, 'userId' | 'matchmakingType' | 'seasonId'>
> = {
  rating: 1500,
  uncertainty: 350,
  volatility: 0.06,
  points: 0,
  pointsConverged: false,
  bonusUsed: 0,
  numGamesPlayed: 0,
  lifetimeGames: 0,
  lastPlayedDate: new Date(0),
  wins: 0,
  losses: 0,
  pWins: 0,
  pLosses: 0,
  tWins: 0,
  tLosses: 0,
  zWins: 0,
  zLosses: 0,
  rWins: 0,
  rLosses: 0,
  rPWins: 0,
  rPLosses: 0,
  rTWins: 0,
  rTLosses: 0,
  rZWins: 0,
  rZLosses: 0,
}

type DbMatchmakingRating = Dbify<MatchmakingRating>
type DbMatchmakingFinalizedRank = Dbify<FinalizedMatchmakingRank>

function fromDbMatchmakingRating(result: Readonly<DbMatchmakingRating>): MatchmakingRating {
  return {
    userId: result.user_id,
    matchmakingType: result.matchmaking_type,
    seasonId: result.season_id,
    rating: result.rating,
    uncertainty: result.uncertainty,
    volatility: result.volatility,
    points: result.points,
    pointsConverged: result.points_converged,
    bonusUsed: result.bonus_used,
    numGamesPlayed: result.num_games_played,
    lifetimeGames: result.lifetime_games,
    lastPlayedDate: result.last_played_date,
    wins: result.wins,
    losses: result.losses,
    pWins: result.p_wins,
    pLosses: result.p_losses,
    tWins: result.t_wins,
    tLosses: result.t_losses,
    zWins: result.z_wins,
    zLosses: result.z_losses,
    rWins: result.r_wins,
    rLosses: result.r_losses,
    rPWins: result.r_p_wins,
    rPLosses: result.r_p_losses,
    rTWins: result.r_t_wins,
    rTLosses: result.r_t_losses,
    rZWins: result.r_z_wins,
    rZLosses: result.r_z_losses,
  }
}

function fromDbMatchmakingFinalizedRank(
  result: Readonly<DbMatchmakingFinalizedRank>,
): FinalizedMatchmakingRank {
  return {
    ...fromDbMatchmakingRating(result),
    rank: result.rank,
  }
}

/**
 * Retrieves the current `MatchmakingRating` for a user, or `undefined` if the user has no MMR. This
 * information will be up-to-date as of currently submitted game results.
 */
export async function getMatchmakingRating(
  userId: SbUserId,
  matchmakingType: MatchmakingType,
  seasonId: SeasonId,
): Promise<MatchmakingRating | undefined> {
  const { client, done } = await db()
  try {
    const result = await client.query<DbMatchmakingRating>(sql`
      SELECT *
      FROM matchmaking_ratings
      WHERE user_id = ${userId}
        AND matchmaking_type = ${matchmakingType}
        AND season_id = ${seasonId};
    `)
    return result.rowCount ? fromDbMatchmakingRating(result.rows[0]) : undefined
  } finally {
    done()
  }
}

/**
 * Retrieves the current `MatchmakingRating` for a user for multiple matchmaking types at once. Types
 * the user has no rating for in this season are simply absent from the result, so callers must
 * handle a result that is shorter than the requested type list. Pass `withClient` to run on an
 * existing connection.
 */
export async function getMatchmakingRatings(
  userId: SbUserId,
  matchmakingTypes: ReadonlyArray<MatchmakingType>,
  seasonId: SeasonId,
  withClient?: DbClient,
): Promise<MatchmakingRating[]> {
  if (!matchmakingTypes.length) {
    return []
  }

  const { client, done } = await db(withClient)
  try {
    const result = await client.query<DbMatchmakingRating>(sql`
      SELECT *
      FROM matchmaking_ratings
      WHERE user_id = ${userId}
        AND matchmaking_type = ANY(${matchmakingTypes}::matchmaking_type[])
        AND season_id = ${seasonId};
    `)
    return result.rows.map(r => fromDbMatchmakingRating(r))
  } finally {
    done()
  }
}

/**
 * Retrieves the matchmaking ratings for every user for a given matchmaking type and season. This is
 * intended to be used for refreshing the rankings and should be used sparingly.
 */
export async function getAllSeasonMatchmakingRatings(
  matchmakingType: MatchmakingType,
  seasonId: SeasonId,
): Promise<MatchmakingRating[]> {
  const { client, done } = await db()
  try {
    const result = await client.query<DbMatchmakingRating>(sql`
      SELECT *
      FROM matchmaking_ratings
      WHERE matchmaking_type = ${matchmakingType}
        AND season_id = ${seasonId}
        AND num_games_played > 0;
    `)
    return result.rows.map(r => fromDbMatchmakingRating(r))
  } finally {
    done()
  }
}

/** A season, along with a rating that could be used to seed a new one (if there is one). */
export interface RatingSeedCandidate {
  seasonId: SeasonId
  resetMmr: boolean
  /** Undefined if none of the relevant users have a rating in this season. */
  rating?: MatchmakingRating
}

/**
 * Picks the rating that a player's new season rating should be copied from, or `undefined` if they
 * should start from the defaults.
 *
 * A player's own rating always wins, no matter how recently other accounts on the same machine have
 * played. Those accounts are only used to place a player that has no rating of their own.
 *
 * @param userId the player that is getting a new rating
 * @param candidates every season up to and including the one the rating is being created for, newest
 *   first. Seasons with multiple ratings have one entry per rating (most recently played first),
 *   seasons with no ratings must still be present so that their MMR resets are respected.
 */
export function pickRatingSeed(
  userId: SbUserId,
  candidates: ReadonlyArray<RatingSeedCandidate>,
): MatchmakingRating | undefined {
  let connectedRating: MatchmakingRating | undefined
  let resetSeasonId: SeasonId | undefined

  for (const { seasonId, resetMmr, rating } of candidates) {
    if (resetSeasonId !== undefined && seasonId !== resetSeasonId) {
      // Ratings from before a reset are void
      break
    }
    if (resetMmr) {
      resetSeasonId = seasonId
    }

    if (rating?.userId === userId) {
      // Queueing creates a rating even if no game ends up being played, so a rating without games
      // isn't something the player earned
      if (rating.numGamesPlayed > 0) {
        return rating
      }
    } else {
      connectedRating ??= rating
    }
  }

  return connectedRating
}

/**
 * Creates an initial matchmaking rating entry for a player, before they've played any games in that
 * matchmaking type for the season. If the player already has an entry (e.g. because something else
 * created it concurrently), that entry is returned as it is. Either way, the returned entry's row is
 * locked until the end of the client's current transaction, if it's in one.
 *
 * This carries over the player's own MMR from a previous season if they have one. If they don't, it
 * will try to utilize the MMR of other users playing from the same machine (`connectedUsers`).
 *
 * Pass `withClient` to run on an existing connection (e.g. when creating ratings for several types
 * in a row, so each one doesn't take its own connection from the pool).
 */
export async function createInitialMatchmakingRating(
  userId: SbUserId,
  matchmakingType: MatchmakingType,
  season: MatchmakingSeason,
  connectedUsers: ReadonlyArray<SbUserId>,
  withClient?: DbClient,
): Promise<MatchmakingRating> {
  const { client, done } = await db(withClient)
  try {
    const candidates = await client.query<
      { reset: boolean; season_id: SeasonId } & Partial<DbMatchmakingRating>
    >(sql`
      SELECT ms.reset_mmr as reset, mr.*, ms.id as season_id
      FROM matchmaking_seasons ms
      LEFT JOIN matchmaking_ratings mr
      ON ms.id = mr.season_id
      AND mr.user_id = ANY(${[userId, ...connectedUsers]})
      AND mr.matchmaking_type = ${matchmakingType}
      WHERE ms.start_date <= ${season.startDate}
      ORDER BY ms.start_date DESC, mr.last_played_date DESC;
    `)

    const seed = pickRatingSeed(
      userId,
      candidates.rows.map(row => ({
        seasonId: row.season_id,
        resetMmr: row.reset,
        // NOTE(tec27): With this query either all the columns will be set or none of them will,
        // so this cast is safe
        rating: row.user_id ? fromDbMatchmakingRating(row as DbMatchmakingRating) : undefined,
      })),
    )

    const mmr: MatchmakingRating = {
      ...DEFAULT_MATCHMAKING_RATING,
      userId,
      matchmakingType,
      seasonId: season.id,
      ...(seed
        ? {
            rating: seed.rating,
            uncertainty: seed.uncertainty,
            volatility: seed.volatility,
            lastPlayedDate: seed.lastPlayedDate,
            // We only use the lifetime games from the current account to make it less obvious when
            // we've detected a smurf
            lifetimeGames: seed.userId === userId ? seed.lifetimeGames : 0,
          }
        : {}),
    }

    const result = await client.query<DbMatchmakingRating>(sql`
      INSERT INTO matchmaking_ratings
        (user_id, matchmaking_type, season_id, rating, uncertainty, volatility,
          points, points_converged, bonus_used, num_games_played, last_played_date, lifetime_games,
          wins, losses,
          p_wins, p_losses,
          t_wins, t_losses,
          z_wins, z_losses,
          r_wins, r_losses, r_p_wins, r_p_losses, r_t_wins, r_t_losses, r_z_wins, r_z_losses)
      VALUES
        (${userId}, ${matchmakingType}, ${season.id}, ${mmr.rating},
          ${mmr.uncertainty}, ${mmr.volatility}, ${mmr.points}, ${mmr.pointsConverged},
          ${mmr.bonusUsed}, ${mmr.numGamesPlayed}, ${mmr.lastPlayedDate}, ${mmr.lifetimeGames},
          ${mmr.wins}, ${mmr.losses}, ${mmr.pWins}, ${mmr.pLosses}, ${mmr.tWins}, ${mmr.tLosses},
          ${mmr.zWins}, ${mmr.zLosses}, ${mmr.rWins}, ${mmr.rLosses}, ${mmr.rPWins},
          ${mmr.rPLosses}, ${mmr.rTWins}, ${mmr.rTLosses}, ${mmr.rZWins}, ${mmr.rZLosses})
      -- This update changes nothing, but DO NOTHING wouldn't return or lock the existing row
      ON CONFLICT (user_id, matchmaking_type, season_id)
        DO UPDATE SET user_id = EXCLUDED.user_id
      RETURNING *
    `)

    return fromDbMatchmakingRating(result.rows[0])
  } finally {
    done()
  }
}

/**
 * Retrieves matchmaking ratings for multiple users at once, locking all of their rows from being
 * updated by other transactions until this one completes.
 */
export async function getMatchmakingRatingsWithLock(
  client: DbClient,
  userIds: SbUserId[],
  matchmakingType: MatchmakingType,
  seasonId: SeasonId,
): Promise<MatchmakingRating[]> {
  const result = await client.query<DbMatchmakingRating>(sql`
    SELECT *
    FROM matchmaking_ratings
    WHERE user_id = ANY(${userIds})
      AND matchmaking_type = ${matchmakingType}
      AND season_id = ${seasonId}
    FOR UPDATE;
  `)
  return result.rows.map(r => fromDbMatchmakingRating(r))
}

/**
 * Returns how many matchmaking seasons each of some users has played at least one rated game in.
 * Users who have played none are left out.
 */
export async function countSeasonsPlayedByUsers(
  client: DbClient,
  userIds: ReadonlyArray<SbUserId>,
): Promise<Map<SbUserId, number>> {
  const result = await client.query<{ user_id: SbUserId; seasons: string }>(sql`
    SELECT user_id, COUNT(DISTINCT season_id) AS seasons
    FROM matchmaking_ratings
    WHERE user_id = ANY(${userIds}) AND num_games_played > 0
    GROUP BY user_id
  `)
  return new Map(result.rows.map(r => [r.user_id, Number(r.seasons)]))
}

/**
 * Returns each user's rated wins in each matchmaking mode, summed over every season, for the users
 * with IDs in (`afterUserId`, `lastUserId`]. Users without any ratings are left out.
 */
export async function getRatedWinsInUserRange(
  client: DbClient,
  afterUserId: SbUserId | undefined,
  lastUserId: SbUserId,
): Promise<Array<{ userId: SbUserId; matchmakingType: MatchmakingType; wins: number }>> {
  const result = await client.query<{
    user_id: SbUserId
    matchmaking_type: MatchmakingType
    wins: string
  }>(sql`
    SELECT user_id, matchmaking_type, COALESCE(SUM(wins), 0) AS wins
    FROM matchmaking_ratings
    WHERE user_id > ${afterUserId ?? 0} AND user_id <= ${lastUserId}
    GROUP BY user_id, matchmaking_type
  `)
  return result.rows.map(r => ({
    userId: r.user_id,
    matchmakingType: r.matchmaking_type,
    wins: Number(r.wins),
  }))
}

/**
 * Returns the most matchmaking modes each user has won a rated game in during a single season, for
 * the users with IDs in (`afterUserId`, `lastUserId`]. Users without any rated wins are left out.
 */
export async function getModesWonInSeasonInUserRange(
  client: DbClient,
  afterUserId: SbUserId | undefined,
  lastUserId: SbUserId,
): Promise<Map<SbUserId, number>> {
  const result = await client.query<{ user_id: SbUserId; modes: string }>(sql`
    SELECT user_id, MAX(modes) AS modes
    FROM (
      SELECT user_id, COUNT(*) AS modes
      FROM matchmaking_ratings
      WHERE user_id > ${afterUserId ?? 0} AND user_id <= ${lastUserId} AND wins > 0
      GROUP BY user_id, season_id
    ) s
    GROUP BY user_id
  `)
  return new Map(result.rows.map(r => [r.user_id, Number(r.modes)]))
}

/** Returns how many matchmaking modes each user has won a rated game in during a season. */
export async function countModesWonInSeason(
  client: DbClient,
  userIds: ReadonlyArray<SbUserId>,
  seasonId: SeasonId,
): Promise<Map<SbUserId, number>> {
  const result = await client.query<{ user_id: SbUserId; modes: string }>(sql`
    SELECT user_id, COUNT(*) AS modes
    FROM matchmaking_ratings
    WHERE user_id = ANY(${userIds}) AND season_id = ${seasonId} AND wins > 0
    GROUP BY user_id
  `)
  return new Map(result.rows.map(r => [r.user_id, Number(r.modes)]))
}

/**
 * Returns which of some users have no rated win, in any matchmaking mode, on a map other than in
 * the game `gameId`.
 */
export async function findUsersWithoutOtherWinOnMap(
  client: DbClient,
  userIds: ReadonlyArray<SbUserId>,
  gameId: string,
): Promise<SbUserId[]> {
  const result = await client.query<{ user_id: SbUserId }>(sql`
    SELECT u.user_id
    FROM UNNEST(${userIds}::integer[]) AS u (user_id)
    WHERE NOT EXISTS (
      SELECT 1
      FROM matchmaking_rating_changes c
      JOIN games g ON g.id = c.game_id
      WHERE c.user_id = u.user_id
        AND c.outcome = 'win'
        AND c.game_id <> ${gameId}
        AND g.map_id = (SELECT map_id FROM games WHERE id = ${gameId})
    )
  `)
  return result.rows.map(r => r.user_id)
}

/** A rated game a user played, with what is needed to tell how it relates to the ones around it. */
export interface RatedGameSummary {
  outcome: MatchmakingResult
  selectedRace: RaceChar
  assignedRace: RaceChar | null
  /** Everyone else whose rating the game changed. */
  otherUserIds: SbUserId[]
}

/**
 * Returns up to `limit` of a user's rated games, the latest first, out of those that started no
 * later than `startedBy`.
 *
 * @param matchmakingType the only mode to return games of, or `undefined` for every mode
 */
export async function getLatestRatedGames(
  client: DbClient,
  {
    userId,
    startedBy,
    matchmakingType,
    limit,
  }: {
    userId: SbUserId
    startedBy: Date
    matchmakingType?: MatchmakingType
    limit: number
  },
): Promise<RatedGameSummary[]> {
  const inMode = matchmakingType ? sql`AND c.matchmaking_type = ${matchmakingType}` : sql``
  const result = await client.query<{
    outcome: MatchmakingResult
    selected_race: RaceChar
    assigned_race: RaceChar | null
    other_user_ids: SbUserId[]
  }>(sql`
    SELECT
      c.outcome, gu.selected_race, gu.assigned_race,
      ARRAY(
        SELECT o.user_id
        FROM matchmaking_rating_changes o
        WHERE o.game_id = c.game_id AND o.user_id <> c.user_id
      ) AS other_user_ids
    FROM games_users gu
    JOIN matchmaking_rating_changes c ON c.user_id = gu.user_id AND c.game_id = gu.game_id
    WHERE gu.user_id = ${userId} AND gu.start_time <= ${startedBy} ${inMode}
    ORDER BY gu.start_time DESC
    LIMIT ${limit}
  `)
  return result.rows.map(r => ({
    outcome: r.outcome,
    selectedRace: r.selected_race,
    assignedRace: r.assigned_race,
    otherUserIds: r.other_user_ids,
  }))
}

/** What a user's rated wins add up to that depends on their opponents, maps, or other games. */
export interface RatedWinTotals {
  userId: SbUserId
  upsetWins: number
  rematchWins: number
  mapsWon: number
  hasRandomHatTrick: boolean
}

/**
 * Returns what the rated wins of the users with IDs in (`afterUserId`, `lastUserId`] add up to.
 * Users without any rating changes are left out. This has to count a game the same way that
 * `getRatedWinRelationFeats` does when its results are applied.
 */
export async function getRatedWinTotalsInUserRange(
  client: DbClient,
  afterUserId: SbUserId | undefined,
  lastUserId: SbUserId,
): Promise<RatedWinTotals[]> {
  const soloTypes = ALL_MATCHMAKING_TYPES.filter(t => isSoloType(t))
  const result = await client.query<{
    user_id: SbUserId
    upset_wins: string
    rematch_wins: string
    maps_won: string
    has_random_hat_trick: boolean | null
  }>(sql`
    WITH rated AS (
      SELECT
        c.user_id, c.matchmaking_type, c.outcome, g.start_time, g.map_id,
        gu.selected_race, gu.assigned_race, o.user_id AS opponent_id,
        (o.rating - o.rating_change) - (c.rating - c.rating_change) AS opponent_rating_gap,
        LEAST(c.lifetime_games, o.lifetime_games) - 1 AS least_games_before
      FROM matchmaking_rating_changes c
      JOIN games g ON g.id = c.game_id
      LEFT JOIN games_users gu ON gu.user_id = c.user_id AND gu.game_id = c.game_id
      LEFT JOIN matchmaking_rating_changes o
        ON o.game_id = c.game_id
        AND o.user_id <> c.user_id
        AND c.matchmaking_type = ANY(${soloTypes}::matchmaking_type[])
      WHERE c.user_id > ${afterUserId ?? 0} AND c.user_id <= ${lastUserId}
    ), sequenced AS (
      SELECT
        *,
        LAG(outcome) OVER in_mode AS previous_in_mode_outcome,
        LAG(opponent_id) OVER in_mode AS previous_in_mode_opponent_id,
        COUNT(*) FILTER (WHERE outcome = 'win' AND selected_race = 'r') OVER last_three
          AS random_wins,
        COUNT(*) FILTER (WHERE assigned_race = 'p') OVER last_three AS as_protoss,
        COUNT(*) FILTER (WHERE assigned_race = 't') OVER last_three AS as_terran,
        COUNT(*) FILTER (WHERE assigned_race = 'z') OVER last_three AS as_zerg
      FROM rated
      WINDOW
        in_mode AS (PARTITION BY user_id, matchmaking_type ORDER BY start_time),
        last_three AS (
          PARTITION BY user_id ORDER BY start_time ROWS BETWEEN 2 PRECEDING AND CURRENT ROW
        )
    )
    SELECT
      user_id,
      COUNT(*) FILTER (
        WHERE outcome = 'win'
          AND opponent_rating_gap >= ${UPSET_RATING_GAP}
          AND least_games_before >= ${NUM_PLACEMENT_MATCHES}
      ) AS upset_wins,
      COUNT(*) FILTER (
        WHERE outcome = 'win'
          AND previous_in_mode_outcome = 'loss'
          AND previous_in_mode_opponent_id = opponent_id
      ) AS rematch_wins,
      COUNT(DISTINCT map_id) FILTER (WHERE outcome = 'win') AS maps_won,
      BOOL_OR(random_wins = 3 AND as_protoss = 1 AND as_terran = 1 AND as_zerg = 1)
        AS has_random_hat_trick
    FROM sequenced
    GROUP BY user_id
  `)
  return result.rows.map(r => ({
    userId: r.user_id,
    upsetWins: Number(r.upset_wins),
    rematchWins: Number(r.rematch_wins),
    mapsWon: Number(r.maps_won),
    hasRandomHatTrick: !!r.has_random_hat_trick,
  }))
}

/**
 * Returns which of the users with IDs in (`afterUserId`, `lastUserId`] have won a rated game that
 * started within `COMEBACK_WINDOW_MS` of returning from a break of at least `COMEBACK_BREAK_MS`.
 */
export async function findUsersWithComebackInUserRange(
  client: DbClient,
  afterUserId: SbUserId | undefined,
  lastUserId: SbUserId,
): Promise<SbUserId[]> {
  const result = await client.query<{ user_id: SbUserId }>(sql`
    SELECT DISTINCT r.user_id
    FROM (
      SELECT
        user_id, start_time,
        LAG(start_time) OVER (PARTITION BY user_id ORDER BY start_time) AS previous_start_time
      FROM games_users
      WHERE user_id > ${afterUserId ?? 0} AND user_id <= ${lastUserId}
    ) r
    JOIN games_users gu
      ON gu.user_id = r.user_id
      AND gu.start_time >= r.start_time
      AND gu.start_time <= r.start_time + ${COMEBACK_WINDOW_MS} * INTERVAL '1 millisecond'
    JOIN matchmaking_rating_changes c
      ON c.user_id = gu.user_id AND c.game_id = gu.game_id AND c.outcome = 'win'
    WHERE r.start_time - r.previous_start_time
      >= ${COMEBACK_BREAK_MS} * INTERVAL '1 millisecond'
  `)
  return result.rows.map(r => r.user_id)
}

/** A rating change, with what its game's record holds about how long the user was in the game. */
export interface RatingChangeHistoryRow {
  userId: SbUserId
  matchmakingType: MatchmakingType
  gameId: string
  /** When the change was made, which is when the game's results were applied. */
  changeDate: Date
  outcome: MatchmakingResult
  points: number
  /** How many rated games the user had played in this mode, including this one. */
  lifetimeGames: number
  gameStartTime: Date
  /** The game's length in milliseconds, if known. */
  gameLengthMs: number | null
  assignedMatchup: MatchupString | null
  /**
   * How long the user was credited with being in the game when its results were applied, or null if
   * that wasn't stored.
   */
  playedMs: number | null
  /** See `GameUserTimeEvidence`. */
  relayReportFrame: number | null
  /** See `GameUserTimeEvidence`. */
  departureTime: Date | null
}

/**
 * Returns up to `limit` rating changes of the users with IDs in (`afterUserId`, `lastUserId`], in
 * primary key order, starting after the change `after` (if given). This is for reading every rating
 * change of a range of users a page at a time.
 */
export async function getRatingChangeHistoryPage(
  client: DbClient,
  {
    afterUserId,
    lastUserId,
    after,
    limit,
  }: {
    afterUserId: SbUserId | undefined
    lastUserId: SbUserId
    after: Pick<RatingChangeHistoryRow, 'userId' | 'matchmakingType' | 'gameId'> | undefined
    limit: number
  },
): Promise<RatingChangeHistoryRow[]> {
  const afterRow = after
    ? sql`AND (c.user_id, c.matchmaking_type, c.game_id) >
        (${after.userId}::integer, ${after.matchmakingType}::matchmaking_type, ${after.gameId}::uuid)`
    : sql``
  const result = await client.query<{
    user_id: SbUserId
    matchmaking_type: MatchmakingType
    game_id: string
    change_date: Date
    outcome: MatchmakingResult
    points: number | null
    lifetime_games: number | null
    start_time: Date
    game_length: number | null
    assigned_matchup: MatchupString | null
    played_ms: number | null
    relay_report_frame: number | null
    departure_time: Date | null
  }>(sql`
    SELECT
      c.user_id, c.matchmaking_type, c.game_id, c.change_date, c.outcome, c.points,
      c.lifetime_games, g.start_time, g.game_length, g.assigned_matchup, gu.played_ms,
      gu.relay_report_frame, gu.departure_time
    FROM matchmaking_rating_changes c
    JOIN games g ON g.id = c.game_id
    LEFT JOIN games_users gu ON gu.user_id = c.user_id AND gu.game_id = c.game_id
    WHERE c.user_id > ${afterUserId ?? 0} AND c.user_id <= ${lastUserId}
      ${afterRow}
    ORDER BY c.user_id, c.matchmaking_type, c.game_id
    LIMIT ${limit}
  `)
  return result.rows.map(r => ({
    userId: r.user_id,
    matchmakingType: r.matchmaking_type,
    gameId: r.game_id,
    changeDate: r.change_date,
    outcome: r.outcome,
    points: r.points ?? 0,
    lifetimeGames: r.lifetime_games ?? 0,
    gameStartTime: r.start_time,
    gameLengthMs: r.game_length,
    assignedMatchup: r.assigned_matchup,
    playedMs: r.played_ms,
    relayReportFrame: r.relay_report_frame,
    departureTime: r.departure_time,
  }))
}

/**
 * Updates the matchmaking rating for a particular user. This should only really be used in cases
 * where we either have an explicit lock on the row (see `getMatchmakingRatingsWithLock`) due to the
 * dependencies on data in other tables and order of operations.
 */
export async function updateMatchmakingRating(
  client: DbClient,
  mmr: Readonly<MatchmakingRating>,
): Promise<void> {
  await client.query(sql`
    UPDATE matchmaking_ratings
    SET
       rating = ${mmr.rating},
       uncertainty = ${mmr.uncertainty},
       volatility = ${mmr.volatility},
       points = ${mmr.points},
       points_converged = ${mmr.pointsConverged},
       bonus_used = ${mmr.bonusUsed},
       num_games_played = ${mmr.numGamesPlayed},
       last_played_date = ${mmr.lastPlayedDate},
       lifetime_games = ${mmr.lifetimeGames},
       wins = ${mmr.wins},
       losses = ${mmr.losses},
       p_wins = ${mmr.pWins},
       p_losses = ${mmr.pLosses},
       t_wins = ${mmr.tWins},
       t_losses = ${mmr.tLosses},
       z_wins = ${mmr.zWins},
       z_losses = ${mmr.zLosses},
       r_wins = ${mmr.rWins},
       r_losses = ${mmr.rLosses},
       r_p_wins = ${mmr.rPWins},
       r_p_losses = ${mmr.rPLosses},
       r_t_wins = ${mmr.rTWins},
       r_t_losses = ${mmr.rTLosses},
       r_z_wins = ${mmr.rZWins},
       r_z_losses = ${mmr.rZLosses}
    WHERE user_id = ${mmr.userId}
      AND matchmaking_type = ${mmr.matchmakingType}
      AND season_id = ${mmr.seasonId};
  `)
}

/**
 * Restores matchmaking points to a user for a nullified game: adds `pointsRefund` back to their
 * `points` and returns `bonusRefund` to their season bonus pool (by decrementing `bonus_used`).
 * Deliberately touches only points/bonus — MMR is not reversed (it self-corrects over subsequent
 * games). Returns the updated rating (so callers can refresh the rankings cache), or `undefined` if
 * no matching row exists. See game-points-refund-service.
 */
export async function refundMatchmakingPoints(
  client: DbClient,
  {
    userId,
    matchmakingType,
    seasonId,
    pointsRefund,
    bonusRefund,
  }: {
    userId: SbUserId
    matchmakingType: MatchmakingType
    seasonId: SeasonId
    pointsRefund: number
    bonusRefund: number
  },
): Promise<MatchmakingRating | undefined> {
  const result = await client.query<DbMatchmakingRating>(sql`
    UPDATE matchmaking_ratings
    SET points = points + ${pointsRefund},
        bonus_used = bonus_used - ${bonusRefund}
    WHERE user_id = ${userId}
      AND matchmaking_type = ${matchmakingType}
      AND season_id = ${seasonId}
    RETURNING *;
  `)
  return result.rows.length ? fromDbMatchmakingRating(result.rows[0]) : undefined
}

/**
 * Returns a list of players's matchmaking ratings, and optionally filtered by a search query, for a
 * particular matchmaking type.
 */
export async function getManyMatchmakingRatings(
  userIds: SbUserId[],
  matchmakingType: MatchmakingType,
  seasonId: SeasonId,
  searchStr?: string,
): Promise<MatchmakingRating[]> {
  const { client, done } = await db()
  try {
    const optionalJoin = searchStr ? sql`JOIN users u ON r.user_id = u.id` : sql``

    let query = sql`
      SELECT r.matchmaking_type, r.user_id, r.season_id, r.rating, r.points,
        r.bonus_used, r.wins, r.losses, r.lifetime_games,
        r.p_wins, r.p_losses,
        r.t_wins, r.t_losses,
        r.z_wins, r.z_losses,
        r.r_wins, r.r_losses,
        r.r_p_wins, r.r_p_losses, r.r_t_wins, r.r_t_losses, r.r_z_wins, r.r_z_losses,
        r.last_played_date
      FROM matchmaking_ratings r ${optionalJoin}
      WHERE r.matchmaking_type = ${matchmakingType}
      AND r.season_id = ${seasonId}
      AND r.user_id = ANY(${userIds})
    `

    if (searchStr) {
      const escapedStr = `%${escapeSearchString(searchStr)}%`
      query = query.append(sql`
        AND u.name ILIKE ${escapedStr}
      `)
    }

    const result = await client.query<DbMatchmakingRating>(query)

    return result.rows.map(r => fromDbMatchmakingRating(r))
  } finally {
    done()
  }
}

/**
 * Returns a list of players's finalized matchmaking ranks, and optionally filtered by a search
 * query, for a particular matchmaking type and season. Players that staff have hidden from this
 * ladder are left out, and everyone below them moves up.
 */
export async function getFinalizedRanksForSeason(
  matchmakingType: MatchmakingType,
  seasonId: SeasonId,
  searchStr?: string,
): Promise<FinalizedMatchmakingRank[]> {
  const { client, done } = await db()
  try {
    const optionalJoin = searchStr ? sql`JOIN users u ON mfr.user_id = u.id` : sql``

    let query = sql`
      WITH hidden_ranks AS (
        SELECT hr.user_id, hr.rank
        FROM matchmaking_finalized_ranks hr
        INNER JOIN ladder_hides h ON h.season_id = hr.season_id
          AND h.matchmaking_type = hr.matchmaking_type
          AND h.user_id = hr.user_id
        WHERE hr.season_id = ${seasonId}
          AND hr.matchmaking_type = ${matchmakingType}
      )
      SELECT mfr.user_id, mfr.season_id, mfr.matchmaking_type,
        mfr.rank - (SELECT count(*) FROM hidden_ranks hr WHERE hr.rank < mfr.rank)::int4 AS rank,
        mr.rating, mr.points,
        mr.bonus_used, mr.lifetime_games, mr.wins, mr.losses,
        mr.p_wins, mr.p_losses,
        mr.t_wins, mr.t_losses,
        mr.z_wins, mr.z_losses,
        mr.r_wins, mr.r_losses,
        mr.r_p_wins, mr.r_p_losses, mr.r_t_wins, mr.r_t_losses, mr.r_z_wins, mr.r_z_losses,
        mr.last_played_date
      FROM matchmaking_finalized_ranks mfr
      INNER JOIN matchmaking_ratings mr ON mfr.season_id = mr.season_id
        AND mfr.user_id = mr.user_id
        AND mfr.matchmaking_type = mr.matchmaking_type
      ${optionalJoin}
      WHERE mfr.matchmaking_type = ${matchmakingType}
      AND mfr.season_id = ${seasonId}
      AND NOT EXISTS (SELECT 1 FROM hidden_ranks hr WHERE hr.user_id = mfr.user_id)
    `

    if (searchStr) {
      const escapedStr = `%${escapeSearchString(searchStr)}%`
      query = query.append(sql`
        AND u.name ILIKE ${escapedStr}
      `)
    }

    query = query.append(sql`
      ORDER BY mfr.rank ASC, mr.points DESC, mr.rating DESC
    `)

    const result = await client.query<DbMatchmakingFinalizedRank>(query)

    return result.rows.map(r => fromDbMatchmakingFinalizedRank(r))
  } finally {
    done()
  }
}

/**
 * Returns a user's rating for all matchmaking types. Any matchmaking types that the user has not
 * completed a game in will not be included in the result.
 */
export async function getMatchmakingRatingsForUser(
  userId: SbUserId,
  seasonId: SeasonId,
): Promise<MatchmakingRating[]> {
  const { client, done } = await db()
  try {
    const result = await client.query<DbMatchmakingRating>(sql`
      SELECT r.matchmaking_type, r.user_id, r.season_id, r.rating, r.points,
        r.bonus_used, r.lifetime_games, r.wins, r.losses,
        r.p_wins, r.p_losses,
        r.t_wins, r.t_losses,
        r.z_wins, r.z_losses,
        r.r_wins, r.r_losses,
        r.r_p_wins, r.r_p_losses, r.r_t_wins, r.r_t_losses, r.r_z_wins, r.r_z_losses,
        r.last_played_date
      FROM matchmaking_ratings r
      WHERE r.season_id = ${seasonId} AND r.user_id = ${userId} AND r.num_games_played > 0;
    `)

    return result.rows.map(r => fromDbMatchmakingRating(r))
  } finally {
    done()
  }
}

/**
 * Returns a user's finalized rank for all seasons and matchmaking type combos. Rank for the current
 * season, as well as any season and matchmaking type combo that the user has not completed a game
 * in will not be included in the result. The results are ordered by the start date of the season.
 * Ranks match those from `getFinalizedRanksForSeason`, with -1 for any ladder that staff have hidden
 * the user from.
 */
export async function getMatchmakingFinalizedRanksForUser(
  userId: SbUserId,
  withClient?: DbClient,
): Promise<FinalizedMatchmakingRank[]> {
  const { client, done } = await db(withClient)

  try {
    const result = await client.query<DbMatchmakingFinalizedRank>(sql`
      SELECT mfr.user_id, mfr.season_id, mfr.matchmaking_type,
        CASE
          WHEN EXISTS (
            SELECT 1
            FROM ladder_hides h
            WHERE h.season_id = mfr.season_id
              AND h.matchmaking_type = mfr.matchmaking_type
              AND h.user_id = mfr.user_id
          ) THEN -1
          ELSE mfr.rank - (
            SELECT count(*)
            FROM ladder_hides h
            INNER JOIN matchmaking_finalized_ranks hr ON hr.season_id = h.season_id
              AND hr.matchmaking_type = h.matchmaking_type
              AND hr.user_id = h.user_id
            WHERE h.season_id = mfr.season_id
              AND h.matchmaking_type = mfr.matchmaking_type
              AND hr.rank < mfr.rank
          )::int4
        END AS rank,
        mr.rating, mr.points,
        mr.bonus_used, mr.lifetime_games, mr.wins, mr.losses,
        mr.p_wins, mr.p_losses,
        mr.t_wins, mr.t_losses,
        mr.z_wins, mr.z_losses,
        mr.r_wins, mr.r_losses,
        mr.r_p_wins, mr.r_p_losses, mr.r_t_wins, mr.r_t_losses, mr.r_z_wins, mr.r_z_losses,
        mr.last_played_date
      FROM
        matchmaking_finalized_ranks mfr
        INNER JOIN matchmaking_ratings mr ON mfr.season_id = mr.season_id
          AND mfr.user_id = mr.user_id
          AND mfr.matchmaking_type = mr.matchmaking_type
        INNER JOIN matchmaking_seasons ms ON mfr.season_id = ms.id
      WHERE
        mfr.user_id = ${userId}
      ORDER BY
        ms.start_date DESC, mr.points DESC
    `)

    return result.rows.map(r => fromDbMatchmakingFinalizedRank(r))
  } finally {
    done()
  }
}

export interface MatchmakingRatingChange {
  userId: SbUserId
  matchmakingType: MatchmakingType
  gameId: string
  /** The date when the change took place. This is used for sorting the changes. */
  changeDate: Date

  /** Whether the game was a loss or a win. */
  outcome: MatchmakingResult
  /** The final rating after the change took place. */
  rating: number
  /** The change that was applied to the rating for this game. */
  ratingChange: number
  /** The final uncertainty value after the change took place. */
  uncertainty: number
  /** The change that was applied to the uncertainty value for this game. */
  uncertaintyChange: number
  /** The final volatility value after the change took place. */
  volatility: number
  /** The change that was applied to the volatility value for this game. */
  volatilityChange: number
  /** The final ranked points after this change took place. */
  points: number
  /** The change that was applied to the points for this game (including bonus points). */
  pointsChange: number
  /**
   * Whether this user's points have converged with their rating for this season. If points have not
   * converged (that is, they are lower than 4 * their division's base rating and have not surpassed
   * that value this season), they will receive extra points for wins (on top of the normal bonus
   * pool) to help them get to an appropriate point total more quickly.
   */
  pointsConverged: boolean
  /** The final amount of bonus points used this season after the change took place. */
  bonusUsed: number
  /** The change that was applied to the `bonusUsed` value for this game. */
  bonusUsedChange: number
  /**
   * The probability value (P) of this player winning the game. In the range [0, 1], with a value
   * of 0.5 meaning there is an equal probability of losing or winning.
   */
  probability: number
  /**
   * The number of games this user has played since the last season with an MMR reset. This can be
   * used to determine if they are still in placement matches or not.
   */
  lifetimeGames: number
}

type DbMatchmakingRatingChange = Dbify<MatchmakingRatingChange>

function fromDbMatchmakingRatingChange(
  result: Readonly<DbMatchmakingRatingChange>,
): MatchmakingRatingChange {
  return {
    userId: result.user_id,
    matchmakingType: result.matchmaking_type,
    gameId: result.game_id,
    changeDate: result.change_date,
    outcome: result.outcome,
    rating: result.rating,
    ratingChange: result.rating_change,
    uncertainty: result.uncertainty,
    uncertaintyChange: result.uncertainty_change,
    volatility: result.volatility,
    volatilityChange: result.volatility_change,
    points: result.points,
    pointsChange: result.points_change,
    pointsConverged: result.points_converged,
    bonusUsed: result.bonus_used,
    bonusUsedChange: result.bonus_used_change,
    probability: result.probability,
    lifetimeGames: result.lifetime_games,
  }
}

export async function insertMatchmakingRatingChange(
  client: DbClient,
  mmrChange: Readonly<MatchmakingRatingChange>,
): Promise<void> {
  const c = mmrChange

  await client.query(sql`
    INSERT INTO matchmaking_rating_changes
      (user_id, matchmaking_type, game_id, change_date, outcome, rating, rating_change,
        uncertainty, uncertainty_change, volatility, volatility_change,
        points, points_change, points_converged, bonus_used, bonus_used_change, probability,
        lifetime_games)
    VALUES
      (${c.userId}, ${c.matchmakingType}, ${c.gameId}, ${c.changeDate}, ${c.outcome}, ${c.rating},
        ${c.ratingChange}, ${c.uncertainty}, ${c.uncertaintyChange}, ${c.volatility},
        ${c.volatilityChange}, ${c.points}, ${c.pointsChange}, ${c.pointsConverged},
        ${c.bonusUsed}, ${c.bonusUsedChange}, ${c.probability}, ${c.lifetimeGames})
  `)
}

export async function getMatchmakingRatingChangesForGame(
  gameId: string,
  withClient?: DbClient,
): Promise<MatchmakingRatingChange[]> {
  const { client, done } = await db(withClient)
  try {
    const result = await client.query<DbMatchmakingRatingChange>(sql`
      SELECT *
      FROM matchmaking_rating_changes
      WHERE game_id = ${gameId};
    `)

    return result.rows.map(r => fromDbMatchmakingRatingChange(r))
  } finally {
    done()
  }
}

/**
 * Returns the ids of the games that started at or after `since` in which `userId` had their
 * matchmaking rating changed, oldest first.
 */
export async function getRatedGameIdsForUser(
  userId: SbUserId,
  since: Date,
  withClient?: DbClient,
): Promise<string[]> {
  const { client, done } = await db(withClient)
  try {
    const result = await client.query<{ game_id: string }>(sql`
      SELECT c.game_id
      FROM matchmaking_rating_changes c
      JOIN games g ON g.id = c.game_id
      WHERE c.user_id = ${userId}
        AND g.start_time >= ${since}
      ORDER BY g.start_time;
    `)

    return result.rows.map(r => r.game_id)
  } finally {
    done()
  }
}

type DbMatchmakingCompletion = Dbify<MatchmakingCompletion>

function fromDbMatchmakingCompletion(
  result: Readonly<DbMatchmakingCompletion>,
): MatchmakingCompletion {
  return {
    id: result.id,
    userId: result.user_id,
    matchmakingType: result.matchmaking_type,
    completionType: result.completion_type,
    searchTimeMillis: result.search_time_millis,
    completionTime: result.completion_time,
    rating: result.rating ?? undefined,
  }
}

export async function insertMatchmakingCompletion(
  completion: Omit<MatchmakingCompletion, 'id'>,
): Promise<MatchmakingCompletion> {
  const { userId, matchmakingType, completionType, searchTimeMillis, completionTime, rating } =
    completion

  const { client, done } = await db()
  try {
    const result = await client.query<DbMatchmakingCompletion>(sql`
      INSERT INTO matchmaking_completions
        (user_id, matchmaking_type, completion_type, search_time_millis, completion_time, rating)
      VALUES
        (${userId}, ${matchmakingType}, ${completionType}, ${Math.round(searchTimeMillis)},
          ${completionTime}, ${rating ?? null})
      RETURNING *
    `)

    return fromDbMatchmakingCompletion(result.rows[0])
  } finally {
    done()
  }
}

/** The phase a formed match fell apart in when it failed to start. Mirrors the matchmaking service's
 * own `phase` tracking and the failure metric's `phase` label. */
export type MatchmakingMatchFailPhase = 'accepting' | 'drafting' | 'loading'

/**
 * The matchmaker's formation decision for a single formed match: the quality score the match formed
 * at, plus the raw (unweighted) inputs that fed it. Recorded for every formed match, whether it
 * launched or failed to start:
 *   - launched: `gameId` set, so it can be joined to the game's actual outcome for calibrating the
 *     quality weights.
 *   - failed to start: `failPhase` set (and no game), so failed cohorts carry the same decision inputs
 *     and can be analyzed by the phase they fell apart in.
 * See the `matchmaking_match_formations` migration.
 */
export type MatchmakingMatchFormation = {
  matchmakingType: MatchmakingType
  /** Overall quality score (in seconds of wait) the match formed at. */
  quality: number
  /** Variance of the matched players' effective ratings (raw skill-spread input to quality). */
  skillVariance: number
  /** Multiplier applied to the configured rating-variance weight. */
  ratingVarianceMultiplier: number
  /** Win probability of team A vs team B from the matchmaker's logistic (0.5 == balanced). */
  winProbability: number
  /** Effective team ratings used to compute `winProbability`. */
  teamARating: number
  teamBRating: number
  /** The players on each team (team A is the match's first team). */
  teamAUserIds: ReadonlyArray<SbUserId>
  teamBUserIds: ReadonlyArray<SbUserId>
  /**
   * Each player's rating in the mode when the match formed, index-aligned with the matching
   * `team*UserIds` array. These are plain ratings, before any uncertainty adjustment.
   */
  teamAPlayerRatings: ReadonlyArray<number>
  teamBPlayerRatings: ReadonlyArray<number>
  /**
   * Estimated one-way latency (ms) of the match's worst pairwise link, computed from each player's
   * measured RTT to their desired game server region plus the region-to-region backbone RTT (raw
   * latency input to quality).
   */
  maxLatency: number
  /** Seconds subtracted from quality because opposing players played each other recently. */
  rematchPenalty: number
} & (
  | { gameId: string; failPhase?: never }
  | { gameId?: never; failPhase: MatchmakingMatchFailPhase }
)

/**
 * Records the matchmaker's formation decision for a formed match (launched or failed-to-start).
 * Best-effort telemetry for calibration and failure analysis; a failure here must not affect game
 * flow, so callers should not block on it.
 */
export async function insertMatchmakingMatchFormation(
  formation: Readonly<MatchmakingMatchFormation>,
  withClient?: DbClient,
): Promise<void> {
  const { client, done } = await db(withClient)
  try {
    await client.query(sql`
      INSERT INTO matchmaking_match_formations
        (game_id, fail_phase, matchmaking_type, quality, skill_variance, rating_variance_multiplier,
          win_probability, team_a_rating, team_b_rating, max_latency, rematch_penalty,
          team_a_user_ids, team_b_user_ids, team_a_player_ratings, team_b_player_ratings)
      VALUES
        (${formation.gameId ?? null}, ${formation.failPhase ?? null}, ${formation.matchmakingType},
          ${formation.quality}, ${formation.skillVariance}, ${formation.ratingVarianceMultiplier},
          ${formation.winProbability}, ${formation.teamARating}, ${formation.teamBRating},
          ${formation.maxLatency}, ${formation.rematchPenalty},
          ${formation.teamAUserIds}, ${formation.teamBUserIds}, ${formation.teamAPlayerRatings},
          ${formation.teamBPlayerRatings})
    `)
  } finally {
    done()
  }
}

/** Records the chat sent during a game's race draft. Does nothing if no messages were sent. */
export async function insertMatchmakingDraftMessages(
  gameId: string,
  messages: ReadonlyArray<Readonly<GameDraftMessage>>,
  withClient?: DbClient,
): Promise<void> {
  if (!messages.length) {
    return
  }

  const { client, done } = await db(withClient)
  try {
    await client.query(sql`
      INSERT INTO matchmaking_draft_messages (game_id, seq, user_id, sent_at, text)
      VALUES ${sqlConcat(
        ', ',
        messages.map((m, i) => sql`(${gameId}, ${i}, ${m.userId}, ${m.sentAt}, ${m.text})`),
      )}
    `)
  } finally {
    done()
  }
}

type DbGameDraftMessage = Dbify<GameDraftMessage>

/** Returns the chat sent during a game's race draft, in the order it was sent. */
export async function getMatchmakingDraftMessages(
  gameId: string,
  withClient?: DbClient,
): Promise<GameDraftMessage[]> {
  const { client, done } = await db(withClient)
  try {
    const result = await client.query<DbGameDraftMessage>(sql`
      SELECT user_id, sent_at, text
      FROM matchmaking_draft_messages
      WHERE game_id = ${gameId}
      ORDER BY seq
    `)
    return result.rows.map(row => ({ userId: row.user_id, sentAt: row.sent_at, text: row.text }))
  } finally {
    done()
  }
}

type DbMatchmakingSeason = Dbify<MatchmakingSeason>

function fromDbMatchmakingSeason(result: Readonly<DbMatchmakingSeason>): MatchmakingSeason {
  return {
    id: result.id,
    startDate: result.start_date,
    endDate: result.end_date ?? undefined,
    name: result.name,
    resetMmr: result.reset_mmr,
    divisionTableVersion: result.division_table_version,
  }
}

/** Returns all of the matchmaking seasons, in descending order by start date. */
export async function getMatchmakingSeasons(withClient?: DbClient): Promise<MatchmakingSeason[]> {
  const { client, done } = await db(withClient)

  try {
    const result = await client.query<DbMatchmakingSeason>(sql`
      SELECT *, LEAD(start_date, 1) OVER (ORDER BY start_date) as end_date
      FROM matchmaking_seasons
      ORDER BY start_date DESC;
    `)
    return result.rows.map(r => fromDbMatchmakingSeason(r))
  } finally {
    done()
  }
}

/** Returns the matchmaking seasons with the given IDs, in descending order by start date. */
export async function getMatchmakingSeasonsByIds(
  seasonIds: SeasonId[],
  withClient?: DbClient,
): Promise<MatchmakingSeason[]> {
  const { client, done } = await db(withClient)

  try {
    // NOTE(2Pac): We use a CTE to get the end date for each season, and then filter by the given
    // season IDs. Otherwise, the first season in the result would not be able to get the end date
    // of the previous season.
    // TODO(2Pac): It might be worth it to simply save the end date in the database, and update it
    // automatically with a trigger when a new season is added?
    const result = await client.query<DbMatchmakingSeason>(sql`
      WITH s AS (
        SELECT *, LEAD(start_date, 1) OVER (ORDER BY start_date) AS end_date
        FROM matchmaking_seasons
        ORDER BY start_date DESC
      )
      SELECT *
      FROM s
      WHERE id = ANY(${seasonIds})
    `)
    return result.rows.map(r => fromDbMatchmakingSeason(r))
  } finally {
    done()
  }
}

export async function addMatchmakingSeason(
  season: Omit<MatchmakingSeason, 'id' | 'endDate' | 'divisionTableVersion'>,
  withClient?: DbClient,
): Promise<MatchmakingSeason> {
  const { client, done } = await db(withClient)

  try {
    const result = await client.query<DbMatchmakingSeason>(sql`
      INSERT INTO matchmaking_seasons
        (start_date, name, reset_mmr, division_table_version)
      VALUES
        (${season.startDate}, ${season.name}, ${season.resetMmr}, ${CURRENT_DIVISION_TABLE_VERSION})
      RETURNING *
    `)

    const seasonResult = await client.query<DbMatchmakingSeason>(sql`
      WITH seasons AS (
        SELECT *, LEAD(start_date, 1) OVER (ORDER BY start_date) as end_date
        FROM matchmaking_seasons
      )
      SELECT *
      FROM seasons s
      WHERE s.id = ${result.rows[0].id}
    `)

    return fromDbMatchmakingSeason(seasonResult.rows[0])
  } finally {
    done()
  }
}

export async function deleteMatchmakingSeason(id: SeasonId, withClient?: DbClient): Promise<void> {
  const { client, done } = await db(withClient)

  try {
    await client.query(sql`
      DELETE FROM matchmaking_seasons
      WHERE id = ${id};
    `)
  } finally {
    done()
  }
}

export async function findUnfinalizedSeasons(withClient?: DbClient): Promise<MatchmakingSeason[]> {
  const { client, done } = await db(withClient)

  // We add 10 minutes to the finalized time just to account for time to reconcile a game given
  // reports
  const maxEndDate = new Date(Date.now() - (MATCHMAKING_SEASON_FINALIZED_TIME_MS + 10 * 60 * 1000))

  try {
    const result = await client.query<DbMatchmakingSeason>(sql`
      WITH seasons AS (
        SELECT *, LEAD(start_date, 1) OVER (ORDER BY start_date) as end_date
        FROM matchmaking_seasons
        ORDER BY start_date
      )
      SELECT *
      FROM seasons s
      WHERE
        s.end_date < ${maxEndDate} AND
        NOT EXISTS (
          SELECT 1
          FROM matchmaking_finalized_ranks r
          WHERE r.season_id = s.id
        )
    `)

    return result.rows.map(r => fromDbMatchmakingSeason(r))
  } finally {
    done()
  }
}

export async function finalizeSeasonRankings(
  seasonId: SeasonId,
  withClient?: DbClient,
): Promise<void> {
  const { client, done } = await db(withClient)

  try {
    await client.query(sql`
      WITH rankings AS (
        SELECT RANK() OVER (
          PARTITION BY r.matchmaking_type
          ORDER BY r.points DESC, r.rating DESC
        ) as rank,
        r.user_id, r.matchmaking_type, r.season_id
        FROM matchmaking_ratings r
        WHERE r.num_games_played > 0
        AND r.season_id = ${seasonId}
      )
      INSERT INTO matchmaking_finalized_ranks (season_id, matchmaking_type, user_id, rank)
      SELECT season_id, matchmaking_type, user_id, rank
      FROM rankings;
    `)
  } finally {
    done()
  }
}
