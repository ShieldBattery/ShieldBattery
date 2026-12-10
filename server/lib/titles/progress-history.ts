import { MatchmakingSeason, MatchmakingType } from '../../../common/matchmaking'
import {
  getProgressValue,
  PROGRESS_METRICS,
  ProgressMetric,
  ProgressMetricKind,
  ProgressValues,
} from '../../../common/progress'
import { SbUserId } from '../../../common/users/sb-user-id'
import { DbClient } from '../db'
import { getPlayerGameTimeMs } from '../games/player-game-time'
import { getLeagueWinsInUserRange } from '../leagues/league-models'
import {
  countSeasonsPlayedByUsers,
  getRatedWinsInUserRange,
  getRatingChangeHistoryPage,
  RatingChangeHistoryRow,
} from '../matchmaking/models'
import { getPlayedGameHistoryPage, PlayedGameHistoryRow } from '../models/games-users'
import { getLifetimeRaceRecordsInUserRange, LifetimeRaceRecord } from '../users/user-stats-model'
import {
  getGameProgress,
  getRankedWinsMetric,
  getRatedDivision,
  getRatedWinFeats,
  ProgressObservations,
} from './game-progress'
import { lockUserProgress, replaceUserProgress } from './progress-models'

/**
 * The version of the rules for deriving progress from history. Increase it whenever how any
 * metric is derived from history changes (a metric becomes derived from history, or the rule for
 * one changes), so that every user's progress is derived again after the server next starts.
 */
export const PROGRESS_HISTORY_VERSION = 1

/**
 * Whether each progress metric is derived from the history the database keeps. A history-derived
 * metric is an aggregate over rows the database keeps, which recording only maintains
 * incrementally, so deriving it again lands on the same value whenever it's done: a `sum` metric is
 * set to the derived value and a `max` metric keeps the larger of the stored and derived values.
 * Metrics that aren't history-derived are left as they are.
 *
 * A metric marked as history-derived must be produced by `deriveProgressBatchFromHistory`, or its
 * stored value would be set to 0.
 */
export const METRICS_DERIVED_FROM_HISTORY = {
  gamesPlayed: true,
  msPlayed: true,
  umsGames: true,
  ffaWins: true,
  raceWinsP: true,
  raceWinsT: true,
  raceWinsZ: true,
  raceWinsR: true,
  rankedWins1v1: true,
  rankedWins2v2: true,
  rankedWinsBgh: true,
  rankedQuickWins: true,
  rankedLongWins: true,
  rankedMirrorWins: true,
  rankedSeasons: true,
  peakDivision: true,
  leagueWins: true,
  chatMessages: true,
} as const satisfies Record<ProgressMetric, boolean>

const HISTORY_DERIVED_METRICS = (
  Object.keys(METRICS_DERIVED_FROM_HISTORY) as ProgressMetric[]
).filter(m => METRICS_DERIVED_FROM_HISTORY[m])

/** How many rows of a per-game source are read per statement. */
const HISTORY_PAGE_SIZE = 5000

/** Finds the matchmaking season a date falls in, and when that season ends (if it does). */
export type SeasonLookup = (
  date: Date,
) => Promise<[season: MatchmakingSeason, endDate: Date | undefined]>

/** Returns the progress a user's lifetime win/loss record (`user_stats`) adds up to. */
export function getLifetimeRecordProgress(record: Readonly<LifetimeRaceRecord>): ProgressValues {
  const counts: ProgressValues = {
    gamesPlayed:
      record.pWins +
      record.pLosses +
      record.tWins +
      record.tLosses +
      record.zWins +
      record.zLosses +
      record.rWins +
      record.rLosses,
    raceWinsP: record.pWins,
    raceWinsT: record.tWins,
    raceWinsZ: record.zWins,
    raceWinsR: record.rWins,
  }
  return Object.fromEntries(Object.entries(counts).filter(([, value]) => value !== 0))
}

/** Returns the progress a user's rated wins in a matchmaking mode, over every season, add up to. */
export function getRatedWinsProgress(
  matchmakingType: MatchmakingType,
  wins: number,
): ProgressValues {
  const metric = getRankedWinsMetric(matchmakingType)
  return metric && wins > 0 ? { [metric]: wins } : {}
}

/** Returns the progress a game a player finished gives them, from what its records hold. */
export function getPlayedGameHistoryProgress(row: Readonly<PlayedGameHistoryRow>): ProgressValues {
  // A length of 0 stands for an unknown one, as it does when results are applied (see
  // `getGameResultsProgress`).
  const playedMs =
    getPlayerGameTimeMs({
      relayReportFrame: row.relayReportFrame,
      departureTime: row.departureTime,
      gameStartTime: row.gameStartTime,
      gameLengthMs: row.gameLengthMs ?? 0,
    }) ?? 0
  return getGameProgress({ gameType: row.gameType, result: row.result, playedMs })
}

/**
 * Returns the progress a rating change gives a player, from what its records hold. The season must
 * be the one the game started in, which is the season its results were applied for, whenever they
 * were applied.
 */
export function getRatingChangeHistoryProgress(
  row: Readonly<RatingChangeHistoryRow>,
  season: Readonly<MatchmakingSeason>,
  seasonEnd: Date | undefined,
): ProgressValues {
  const progress: ProgressValues = {}
  const division = getRatedDivision(row, season, seasonEnd)
  if (division !== undefined) {
    progress.peakDivision = division
  }
  if (row.outcome !== 'win') {
    return progress
  }

  // The change was made when the game's results were applied, by which time the player's part in
  // the game was certainly over.
  const playedMs =
    getPlayerGameTimeMs({
      relayReportFrame: row.relayReportFrame,
      departureTime: row.departureTime,
      gameStartTime: row.gameStartTime,
      gameLengthMs: row.gameLengthMs ?? 0,
      endedBy: row.changeDate,
    }) ?? 0
  return {
    ...progress,
    ...getRatedWinFeats({
      matchmakingType: row.matchmakingType,
      playedMs,
      assignedMatchup: row.assignedMatchup,
    }),
  }
}

/** Adds the progress each of some finished games gives its player to `into`. */
export function addPlayedGameHistory(
  into: ProgressObservations,
  rows: ReadonlyArray<Readonly<PlayedGameHistoryRow>>,
): void {
  for (const row of rows) {
    into.add(row.userId, getPlayedGameHistoryProgress(row))
  }
}

/** Adds the progress each of some rating changes gives its player to `into`. */
export async function addRatingChangeHistory(
  into: ProgressObservations,
  rows: ReadonlyArray<Readonly<RatingChangeHistoryRow>>,
  getSeasonForDate: SeasonLookup,
): Promise<void> {
  for (const row of rows) {
    const [season, seasonEnd] = await getSeasonForDate(row.gameStartTime)
    into.add(row.userId, getRatingChangeHistoryProgress(row, season, seasonEnd))
  }
}

/**
 * Returns a user's progress with the values derived from history merged into what's stored: each
 * history-derived `sum` metric is set to its derived value, each history-derived `max` metric keeps
 * the larger of the two, and everything else is kept as stored. A metric whose value is 0 is left
 * out.
 */
export function mergeDerivedProgress(
  stored: Readonly<ProgressValues>,
  derived: Readonly<ProgressValues>,
): ProgressValues {
  const merged: ProgressValues = { ...stored }
  for (const metric of HISTORY_DERIVED_METRICS) {
    const kind: ProgressMetricKind = PROGRESS_METRICS[metric]
    let value: number
    switch (kind) {
      case 'sum':
        value = getProgressValue(derived, metric)
        break
      case 'max':
        value = Math.max(getProgressValue(stored, metric), getProgressValue(derived, metric))
        break
      default:
        kind satisfies never
        value = getProgressValue(stored, metric)
    }

    if (value === 0) {
      delete merged[metric]
    } else {
      merged[metric] = value
    }
  }
  return merged
}

function hasSameValues(a: Readonly<ProgressValues>, b: Readonly<ProgressValues>): boolean {
  const aKeys = Object.keys(a) as ProgressMetric[]
  return aKeys.length === Object.keys(b).length && aKeys.every(k => Object.is(a[k], b[k]))
}

/** Reads every page of a source, in order, handing each to `handle` before reading the next. */
async function forEachPage<T>(
  readPage: (after: T | undefined) => Promise<T[]>,
  handle: (rows: T[]) => void | Promise<void>,
): Promise<void> {
  let after: T | undefined
  for (;;) {
    const rows = await readPage(after)
    await handle(rows)
    if (rows.length < HISTORY_PAGE_SIZE) {
      return
    }
    after = rows[rows.length - 1]
  }
}

/**
 * Derives the progress of a batch of users from history and stores it (see
 * `METRICS_DERIVED_FROM_HISTORY`). The batch is every user with an ID in (`afterUserId`,
 * `userIds`'s last], which `userIds` must list in ascending order. Must be called in a transaction
 * (at the default READ COMMITTED isolation level).
 *
 * This is exact while games are being recorded concurrently. A transaction that applies a game's
 * results writes the rows its progress is derived from (`games_users`, `user_stats`,
 * `matchmaking_rating_changes` and so on) and its players' `user_progress` rows in the same
 * transaction, and writing a `user_progress` row needs its row lock. This takes the batch's row
 * locks first, and only reads history afterwards, with statements issued after the locks are held:
 *
 * - If the game's transaction locked a row first, taking the lock here waits for it to commit, and
 *   the reads after that see the game.
 * - If the lock was taken here first, the game's rows aren't committed yet, so the reads here don't
 *   see them, and its transaction adds its own progress once this one commits.
 *
 * Either way, each game is counted exactly once.
 *
 * @param chatMessages how many text messages each user has sent, which is counted once for every
 *   user rather than per batch (there's no index to find a user's messages by)
 */
export async function deriveProgressBatchFromHistory(
  client: DbClient,
  {
    afterUserId,
    userIds,
    chatMessages,
    getSeasonForDate,
  }: {
    afterUserId: SbUserId | undefined
    userIds: ReadonlyArray<SbUserId>
    chatMessages: ReadonlyMap<SbUserId, number>
    getSeasonForDate: SeasonLookup
  },
): Promise<void> {
  if (!userIds.length) {
    return
  }
  const lastUserId = userIds[userIds.length - 1]

  // Must come before any read of history, see above.
  const stored = await lockUserProgress(client, userIds)

  const derived = new ProgressObservations()
  for (const record of await getLifetimeRaceRecordsInUserRange(client, afterUserId, lastUserId)) {
    derived.add(record.userId, getLifetimeRecordProgress(record))
  }
  for (const { userId, matchmakingType, wins } of await getRatedWinsInUserRange(
    client,
    afterUserId,
    lastUserId,
  )) {
    derived.add(userId, getRatedWinsProgress(matchmakingType, wins))
  }
  for (const [userId, seasons] of await countSeasonsPlayedByUsers(client, userIds)) {
    derived.add(userId, { rankedSeasons: seasons })
  }
  for (const [userId, wins] of await getLeagueWinsInUserRange(client, afterUserId, lastUserId)) {
    derived.add(userId, { leagueWins: wins })
  }
  for (const userId of userIds) {
    derived.add(userId, { chatMessages: chatMessages.get(userId) ?? 0 })
  }

  await forEachPage<PlayedGameHistoryRow>(
    after =>
      getPlayedGameHistoryPage(client, {
        afterUserId,
        lastUserId,
        after,
        limit: HISTORY_PAGE_SIZE,
      }),
    rows => addPlayedGameHistory(derived, rows),
  )
  await forEachPage<RatingChangeHistoryRow>(
    after =>
      getRatingChangeHistoryPage(client, {
        afterUserId,
        lastUserId,
        after,
        limit: HISTORY_PAGE_SIZE,
      }),
    rows => addRatingChangeHistory(derived, rows, getSeasonForDate),
  )

  const derivedByUser = derived.toMap()
  const changed: Array<{ userId: SbUserId; metrics: ProgressValues }> = []
  for (const [userId, before] of stored) {
    const after = mergeDerivedProgress(before, derivedByUser.get(userId) ?? {})
    if (!hasSameValues(before, after)) {
      changed.push({ userId, metrics: after })
    }
  }
  await replaceUserProgress(client, changed)
}
