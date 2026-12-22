import { ReadonlyDeep } from 'type-fest'
import { GameType } from '../../../common/games/game-type'
import { DepartureKind } from '../../../common/games/netcode-v2'
import {
  GameClientPlayerResult,
  GamePlayerStats,
  ReconciledPlayerResult,
  ReconciledResult,
  StoredGameResults,
  StoredRawGameResults,
} from '../../../common/games/results'
import { COMEBACK_BREAK_MS, COMEBACK_WINDOW_MS } from '../../../common/progress'
import { AssignedRaceChar, RaceChar } from '../../../common/races'
import { SbUserId } from '../../../common/users/sb-user-id'
import db, { DbClient } from '../db'
import { sql } from '../db/sql'
import { Dbify } from '../db/types'

export interface GameUserReportedResults {
  userId: SbUserId
  reportedAt?: Date
  reportedResults?: StoredGameResults
}

export interface ReportedResultsData {
  userId: SbUserId
  gameId: string
  reportedAt: Date
  /** The stored report: either a legacy digested report or a raw (v2) report. */
  reportedResults: StoredGameResults
}

/**
 * A user's stored raw report (undigested BW evidence the server derives verdicts from), carrying the
 * `reporter` (the user the row belongs to).
 */
export interface StoredRawResultReport {
  kind: 'raw'
  reporter: SbUserId
  raw: StoredRawGameResults
}

/**
 * A user's stored report, discriminated between the raw form every current client sends and the
 * digested form (already a set of per-player verdicts) that only old games' rows hold (see
 * `StoredLegacyGameResults`).
 */
export type StoredResultReport =
  | {
      kind: 'legacy'
      reporter: SbUserId
      time: number
      playerResults: Array<[SbUserId, GameClientPlayerResult]>
    }
  | StoredRawResultReport

export interface GameUserRecord {
  userId: SbUserId
  gameId: string
  startTime: Date
  selectedRace: RaceChar
  resultCode: string
  reportedResults: ReportedResultsData | null
  reportedAt: Date | null
  assignedRace: AssignedRaceChar | null
  result: ReconciledResult | null
  apm: number | null
  /**
   * Which team this user was on, as an index into `getTeamsFromConfig`'s result for the game's
   * config. `null` where it isn't known: rows predating the column and not yet backfilled, and
   * games with no determinable teams (Melee with more than two players). Treat `null` as unknown
   * rather than as a team.
   *
   * Note this is not a side of the game's matchup string -- `computeMatchupString` sorts the teams
   * before joining, so team 0 isn't reliably that string's left half.
   */
  team: number | null
  replayFileId: string | null
  /** How this user's slot departed mid-game (left/dropped), or null if never recorded. */
  departureKind: DepartureKind | null
  /** When the mid-game departure was recorded, or null if never recorded. */
  departureTime: Date | null
  /**
   * When the netcode-v2 relay recorded this user's result report arriving, or null if the result
   * (if any) wasn't relay-reported. Audit/timeline only — drives no reconciliation policy.
   */
  relayReportTime: Date | null
  /**
   * The relay's local session frame at the moment it recorded the report, or null if unknown or
   * not relay-reported.
   */
  relayReportFrame: number | null
}

type DbGameUser = Dbify<GameUserRecord>

export type CreateGameUserRecordData = Pick<
  GameUserRecord,
  'userId' | 'gameId' | 'startTime' | 'selectedRace' | 'resultCode' | 'team'
>

/**
 * Creates a new user-specific game record in the `games_users` table. All values that are reported
 * post-game will have default values. This is meant to be inside a transaction while also creating
 * the record for the game itself.
 */
export async function createGameUserRecord(
  client: DbClient,
  { userId, gameId, startTime, selectedRace, resultCode, team }: CreateGameUserRecordData,
) {
  return client.query(sql`
    INSERT INTO games_users (
      user_id, game_id, start_time, selected_race, result_code, reported_results, reported_at,
      assigned_race, result, apm, team
    ) VALUES (
      ${userId}, ${gameId}, ${startTime}, ${selectedRace}, ${resultCode}, NULL, NULL,
      NULL, NULL, NULL, ${team}
    )
  `)
}

/**
 * Retrieves a particular user-specific game record.
 *
 * @returns an object containing the information about the game, or null if there is no such game
 */
export async function getUserGameRecord(
  userId: SbUserId,
  gameId: string,
  inputClient?: DbClient,
): Promise<GameUserRecord | null> {
  const { client, done } = await db(inputClient)

  try {
    const result = await client.query<DbGameUser>(
      sql`SELECT * FROM games_users WHERE user_id = ${userId} AND game_id = ${gameId}`,
    )
    if (!result.rowCount) {
      return null
    }

    const row = result.rows[0]

    return {
      userId: row.user_id,
      gameId: row.game_id,
      startTime: row.start_time,
      selectedRace: row.selected_race,
      resultCode: row.result_code,
      reportedResults: row.reported_results,
      reportedAt: row.reported_at,
      assignedRace: row.assigned_race,
      result: row.result,
      apm: row.apm,
      team: row.team,
      replayFileId: row.replay_file_id,
      departureKind: row.departure_kind,
      departureTime: row.departure_time,
      relayReportTime: row.relay_report_time,
      relayReportFrame: row.relay_report_frame,
    }
  } finally {
    done()
  }
}

/**
 * Records a particular user's results for a game, optionally stamping when/where a netcode-v2
 * relay recorded the report arriving (omitted, or explicitly `undefined`/`null`, for a report that
 * didn't come from the relay).
 *
 * Only the first report wins: the update is guarded on `reported_results` still being unset, so
 * concurrent duplicate submissions can't overwrite each other. Returns whether this call was the
 * one that recorded the results.
 */
export async function setReportedResults({
  userId,
  gameId,
  reportedResults,
  reportedAt,
  relayReportTime,
  relayReportFrame,
}: ReadonlyDeep<Omit<ReportedResultsData, 'reportedResults'>> & {
  reportedResults: ReadonlyDeep<StoredRawGameResults>
  relayReportTime?: Date
  relayReportFrame?: number | null
}): Promise<boolean> {
  const { client, done } = await db()

  try {
    const result = await client.query(sql`
      UPDATE games_users
      SET
        reported_results = ${reportedResults},
        reported_at = ${reportedAt},
        relay_report_time = ${relayReportTime ?? null},
        relay_report_frame = ${relayReportFrame ?? null}
      WHERE user_id = ${userId} AND game_id = ${gameId} AND reported_results IS NULL
    `)
    return (result.rowCount ?? 0) > 0
  } finally {
    done()
  }
}

/**
 * Gets the current reported results for all the users in a game, as stored (a raw report, or a
 * digested report for an old game). Callers derive verdicts from raw reports before reconciling.
 */
export async function getCurrentReportedResults(
  gameId: string,
): Promise<Array<StoredResultReport | null>> {
  const { client, done } = await db()

  try {
    const result = await client.query<{
      user_id: SbUserId
      reported_results: StoredGameResults | null
    }>(sql`
      SELECT user_id, reported_results
      FROM games_users
      WHERE game_id = ${gameId}
      ORDER BY reported_at DESC
    `)

    return result.rows.map(row => {
      const stored = row.reported_results
      if (!stored) {
        return null
      }
      if ('version' in stored) {
        return { kind: 'raw', reporter: row.user_id, raw: stored }
      }
      return {
        kind: 'legacy',
        reporter: row.user_id,
        time: stored.time,
        playerResults: stored.playerResults,
      }
    })
  } finally {
    done()
  }
}

/**
 * Returns the most recent `reported_at` time across all users in a game, or null if no user has
 * reported yet.
 */
export async function getMaxReportedAtForGame(gameId: string): Promise<Date | null> {
  const { client, done } = await db()

  try {
    const result = await client.query<{ max_reported_at: Date | null }>(sql`
      SELECT MAX(reported_at) AS max_reported_at
      FROM games_users
      WHERE game_id = ${gameId}
    `)

    return result.rows[0]?.max_reported_at ?? null
  } finally {
    done()
  }
}

/**
 * Returns each user's recorded mid-game departure time for a game (null for users that never had a
 * departure recorded), keyed by user ID.
 */
export async function getDepartureTimesForGame(
  gameId: string,
): Promise<Map<SbUserId, Date | null>> {
  const { client, done } = await db()

  try {
    const result = await client.query<{ user_id: SbUserId; departure_time: Date | null }>(sql`
      SELECT user_id, departure_time
      FROM games_users
      WHERE game_id = ${gameId}
    `)

    return new Map(result.rows.map(row => [row.user_id, row.departure_time]))
  } finally {
    done()
  }
}

/** What a game's record holds about how one of its players' participation ended. */
export interface GameUserDepartureEvidence {
  userId: SbUserId
  departureKind: DepartureKind | null
  departureTime: Date | null
  /**
   * The relay's sequence number for the departure, or null for a departure recorded without one
   * (or no departure at all).
   */
  departureLeaveSeq: number | null
  relayReportFrame: number | null
  reportedResults: StoredGameResults | null
  result: ReconciledResult | null
}

/** What a game's record holds about how long one of its players was in it. */
export interface GameUserTimeEvidence {
  /**
   * The relay's session frame at the moment it recorded the player's result report, or null if it
   * recorded none.
   */
  relayReportFrame: number | null
  /** When the player's mid-game departure was recorded, or null if none was. */
  departureTime: Date | null
}

/** Returns what a game's record holds about how long each of its players was in it. */
export async function getTimeEvidenceForGame(
  client: DbClient,
  gameId: string,
): Promise<Map<SbUserId, GameUserTimeEvidence>> {
  const result = await client.query<{
    user_id: SbUserId
    relay_report_frame: number | null
    departure_time: Date | null
  }>(sql`
    SELECT user_id, relay_report_frame, departure_time
    FROM games_users
    WHERE game_id = ${gameId}
  `)
  return new Map(
    result.rows.map(r => [
      r.user_id,
      { relayReportFrame: r.relay_report_frame, departureTime: r.departure_time },
    ]),
  )
}

/**
 * Stores how long each of some players was credited with being in a game, in milliseconds of game
 * time. This is stored when a game's results are applied because it can't be worked out again
 * later: when the results were applied isn't kept for every game, and a relay's report of a player
 * can still arrive afterwards.
 */
export async function setCreditedPlayTimes(
  client: DbClient,
  gameId: string,
  playedMsByUser: ReadonlyMap<SbUserId, number>,
): Promise<void> {
  if (!playedMsByUser.size) {
    return
  }

  await client.query(sql`
    UPDATE games_users gu
    SET played_ms = credited.played_ms
    FROM unnest(
      ${Array.from(playedMsByUser.keys())}::integer[],
      ${Array.from(playedMsByUser.values())}::integer[]
    ) AS credited (user_id, played_ms)
    WHERE gu.game_id = ${gameId} AND gu.user_id = credited.user_id
  `)
}

/** A player's result in a game whose results count toward progress, with how long they were in it. */
export interface PlayedGameHistoryRow {
  userId: SbUserId
  gameId: string
  result: 'win' | 'loss' | 'draw'
  gameType: GameType
  gameStartTime: Date
  /** The game's length in milliseconds, if known. */
  gameLengthMs: number | null
  /**
   * How long the player was credited with being in the game when its results were applied (see
   * `setCreditedPlayTimes`), or null if that wasn't stored.
   */
  playedMs: number | null
  relayReportFrame: number | null
  departureTime: Date | null
}

/**
 * Returns up to `limit` results of the users with IDs in (`afterUserId`, `lastUserId`], in primary
 * key order, starting after the row `after` (if given). This is for reading every game of a range of
 * users a page at a time.
 *
 * Only results that were applied to the player count: a win, loss or draw in a game whose results
 * are recorded and not disputed. A game with computer players never has its results applied.
 */
export async function getPlayedGameHistoryPage(
  client: DbClient,
  {
    afterUserId,
    lastUserId,
    after,
    limit,
  }: {
    afterUserId: SbUserId | undefined
    lastUserId: SbUserId
    after: Pick<PlayedGameHistoryRow, 'userId' | 'gameId'> | undefined
    limit: number
  },
): Promise<PlayedGameHistoryRow[]> {
  const afterRow = after
    ? sql`AND (gu.user_id, gu.game_id) > (${after.userId}::integer, ${after.gameId}::uuid)`
    : sql``
  const result = await client.query<{
    user_id: SbUserId
    game_id: string
    result: 'win' | 'loss' | 'draw'
    game_type: GameType
    start_time: Date
    game_length: number | null
    played_ms: number | null
    relay_report_frame: number | null
    departure_time: Date | null
  }>(sql`
    SELECT
      gu.user_id, gu.game_id, gu.result, g.config ->> 'gameType' AS game_type, g.start_time,
      g.game_length, gu.played_ms, gu.relay_report_frame, gu.departure_time
    FROM games_users gu
    JOIN games g ON g.id = gu.game_id
    WHERE gu.user_id > ${afterUserId ?? 0} AND gu.user_id <= ${lastUserId}
      ${afterRow}
      AND gu.result IN ('win', 'loss', 'draw')
      AND g.results IS NOT NULL
      AND g.disputable IS NOT TRUE
      AND NOT (g.config -> 'teams' @? '$[*][*] ? (@.isComputer == true)')
    ORDER BY gu.user_id, gu.game_id
    LIMIT ${limit}
  `)
  return result.rows.map(r => ({
    userId: r.user_id,
    gameId: r.game_id,
    result: r.result,
    gameType: r.game_type,
    gameStartTime: r.start_time,
    gameLengthMs: r.game_length,
    playedMs: r.played_ms,
    relayReportFrame: r.relay_report_frame,
    departureTime: r.departure_time,
  }))
}

/**
 * Returns which of some users came back from a break of at least `COMEBACK_BREAK_MS` (without any
 * game) no more than `COMEBACK_WINDOW_MS` before a game they played that started at `startTime`.
 */
export async function findUsersReturnedFromBreak(
  client: DbClient,
  userIds: ReadonlyArray<SbUserId>,
  startTime: Date,
): Promise<SbUserId[]> {
  const windowStart = new Date(Number(startTime) - COMEBACK_WINDOW_MS)
  // Any break that ended within the window contains the window's start, since it's so much longer
  // than the window. So it can only be between the last game before that and the first one after.
  const result = await client.query<{ user_id: SbUserId; last_before: Date; first_after: Date }>(
    sql`
      SELECT u.user_id, b.start_time AS last_before, a.start_time AS first_after
      FROM UNNEST(${userIds}::integer[]) AS u (user_id)
      CROSS JOIN LATERAL (
        SELECT start_time
        FROM games_users
        WHERE user_id = u.user_id AND start_time < ${windowStart}
        ORDER BY start_time DESC
        LIMIT 1
      ) b
      CROSS JOIN LATERAL (
        SELECT start_time
        FROM games_users
        WHERE user_id = u.user_id AND start_time >= ${windowStart}
        ORDER BY start_time ASC
        LIMIT 1
      ) a
    `,
  )
  return result.rows
    .filter(r => Number(r.first_after) - Number(r.last_before) >= COMEBACK_BREAK_MS)
    .map(r => r.user_id)
}

/** Retrieves how each player's participation in a game ended, for every player in it. */
export async function getDepartureEvidenceForGame(
  gameId: string,
  withClient?: DbClient,
): Promise<GameUserDepartureEvidence[]> {
  const { client, done } = await db(withClient)

  try {
    const result = await client.query<{
      user_id: SbUserId
      departure_kind: DepartureKind | null
      departure_time: Date | null
      departure_leave_seq: string | null
      relay_report_frame: number | null
      reported_results: StoredGameResults | null
      result: ReconciledResult | null
    }>(sql`
      SELECT
        user_id, departure_kind, departure_time, departure_leave_seq, relay_report_frame,
        reported_results, result
      FROM games_users
      WHERE game_id = ${gameId}
    `)

    return result.rows.map(row => ({
      userId: row.user_id,
      departureKind: row.departure_kind,
      departureTime: row.departure_time,
      // BIGINT, which pg returns as a string
      departureLeaveSeq: row.departure_leave_seq !== null ? Number(row.departure_leave_seq) : null,
      relayReportFrame: row.relay_report_frame,
      reportedResults: row.reported_results,
      result: row.result,
    }))
  } finally {
    done()
  }
}

/**
 * Sets the reconciled (and probably final) result for a particular user in a game. This is intended
 * to be executed in a transaction that updates all the users and the full game results at once.
 */
export async function setUserReconciledResult(
  client: DbClient,
  userId: SbUserId,
  gameId: string,
  result: ReconciledPlayerResult,
) {
  return client.query(sql`
    UPDATE games_users
    SET
      assigned_race = ${result.race},
      result = ${result.result},
      apm = ${result.apm}
    WHERE user_id = ${userId} AND game_id = ${gameId}
  `)
}
/**
 * Stores each player's numbers from a game. Intended to run in the transaction that reconciles the
 * game, so they're written once, alongside its results. A player who already has numbers keeps them.
 */
export async function setGamePlayerStats(
  client: DbClient,
  gameId: string,
  stats: ReadonlyMap<SbUserId, ReadonlyDeep<GamePlayerStats>>,
): Promise<void> {
  if (!stats.size) {
    return
  }

  const records = Array.from(stats, ([userId, playerStats]) => ({ userId, stats: playerStats }))
  await client.query(sql`
    UPDATE games_users AS gu
    SET stats = s.stats
    FROM jsonb_to_recordset(${JSON.stringify(records)}::jsonb) AS s("userId" integer, stats jsonb)
    WHERE gu.game_id = ${gameId} AND gu.user_id = s."userId" AND gu.stats IS NULL
  `)
}

/** Retrieves the numbers stored for each player of a game who has them. */
export async function getGamePlayerStats(
  gameId: string,
): Promise<Array<[SbUserId, GamePlayerStats]>> {
  const { client, done } = await db()

  try {
    const result = await client.query<{ user_id: SbUserId; stats: GamePlayerStats }>(sql`
      SELECT user_id, stats
      FROM games_users
      WHERE game_id = ${gameId} AND stats IS NOT NULL
      ORDER BY user_id
    `)
    return result.rows.map(row => [row.user_id, row.stats])
  } finally {
    done()
  }
}

/**
 * Persists a pre-load lobby-policy outcome without claiming a race that StarCraft never assigned.
 */
export async function setUserLobbyViolationResult(
  client: DbClient,
  userId: SbUserId,
  gameId: string,
  result: ReconciledResult,
): Promise<void> {
  await client.query(sql`
    UPDATE games_users
    SET assigned_race = NULL, result = ${result}, apm = NULL
    WHERE user_id = ${userId} AND game_id = ${gameId}
  `)
}

/**
 * Records a mid-game departure (left/dropped) for a user's game record, regardless of whether that
 * record already holds results — the departure is relay-side evidence of what happened on the
 * network, recorded unconditionally so it survives adversarial cases like a player pre-submitting
 * fake results before cutting their own connection. Whether a recorded departure was actually a
 * benign post-result exit (e.g. lingering on the victory dialog) is derivable later by comparing
 * `departure_time` against `reported_at`, rather than by refusing to record it here.
 *
 * The `WHERE` clause's only remaining job is dedup: a game+user that already has a recorded
 * departure yields no update, so a duplicate/retried webhook (delivery is at-least-once) is a no-op
 * and the first departure recorded for a user in a game always wins.
 *
 * @param leaveSeq The relay's sequence number for the leave, which orders it against the game's
 *   other departures
 * @returns whether a row was actually updated (false means this was a duplicate).
 */
export async function recordUserDeparture({
  userId,
  gameId,
  kind,
  time,
  leaveSeq,
}: {
  userId: SbUserId
  gameId: string
  kind: DepartureKind
  time: Date
  leaveSeq: number
}): Promise<boolean> {
  const { client, done } = await db()

  try {
    const result = await client.query(sql`
      UPDATE games_users
      SET
        departure_kind = ${kind},
        departure_time = ${time},
        departure_leave_seq = ${leaveSeq}
      WHERE user_id = ${userId} AND game_id = ${gameId} AND departure_kind IS NULL
    `)

    return !!result.rowCount
  } finally {
    done()
  }
}

/**
 * Whether every human player in a game has either reported results or had a departure recorded —
 * the two states a relay-tracked (netcode-v2) human can end up in once their link to the game is
 * closed, since a departed player can no longer report and a reported one can't report again. A
 * game with no `games_users` rows at all (e.g. an unknown game id) is never considered accounted
 * for.
 */
export async function areAllHumansAccountedFor(gameId: string): Promise<boolean> {
  const { client, done } = await db()

  try {
    const result = await client.query<{ all_accounted: boolean | null; total: string }>(sql`
      SELECT
        bool_and(reported_results IS NOT NULL OR departure_kind IS NOT NULL) AS all_accounted,
        count(*) AS total
      FROM games_users
      WHERE game_id = ${gameId}
    `)

    const row = result.rows[0]
    return Number(row?.total ?? 0) > 0 && row?.all_accounted === true
  } finally {
    done()
  }
}

/**
 * Links a replay file to a user's game record.
 */
export async function setReplayFileId(
  userId: SbUserId,
  gameId: string,
  replayFileId: string,
): Promise<void> {
  const { client, done } = await db()
  try {
    await client.query(sql`
      UPDATE games_users
      SET replay_file_id = ${replayFileId}
      WHERE user_id = ${userId} AND game_id = ${gameId}
    `)
  } finally {
    done()
  }
}

/**
 * Gets reported results for all users in a game (for debug purposes).
 */
export async function getGameReportedResults(gameId: string): Promise<GameUserReportedResults[]> {
  const { client, done } = await db()
  try {
    const result = await client.query<{
      user_id: SbUserId
      reported_at?: Date | null
      reported_results?: StoredGameResults | null
    }>(sql`
      SELECT user_id, reported_at, reported_results
      FROM games_users
      WHERE game_id = ${gameId}
      ORDER BY user_id
    `)
    return result.rows.map(row => ({
      userId: row.user_id,
      reportedAt: row.reported_at ?? undefined,
      reportedResults: row.reported_results ?? undefined,
    }))
  } finally {
    done()
  }
}
