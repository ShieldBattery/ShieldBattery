import { MatchmakingSeason, MatchmakingType } from '../../../common/matchmaking'
import {
  getProgressValue,
  PROGRESS_METRICS,
  ProgressMetric,
  ProgressMetricKind,
  ProgressValues,
} from '../../../common/progress'
import { SbUserId } from '../../../common/users/sb-user-id'
import type { UserChatDays } from '../chat/chat-models'
import { DbClient } from '../db'
import { getPlayerGameTimeMs } from '../games/player-game-time'
import { getLeagueWinsInUserRange } from '../leagues/league-models'
import {
  countSeasonsPlayedByUsers,
  findUsersWithComebackInUserRange,
  getModesWonInSeasonInUserRange,
  getRatedWinsInUserRange,
  getRatedWinTotalsInUserRange,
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

/** A part of the history the database keeps that some progress metrics are derived from. */
export type HistorySource =
  /** Lifetime win/loss records by race (`user_stats`). */
  | 'lifetimeRecords'
  /** Every game a player finished, with how long they were in it. */
  | 'playedGames'
  /** Rated wins per matchmaking mode, over every season. */
  | 'ratedWins'
  /** Every rating change, with its game. */
  | 'ratingChanges'
  /** The matchmaking seasons a player has a rating in. */
  | 'seasonsPlayed'
  /** Wins that counted in a league. */
  | 'leagueWins'
  /** Rated wins that count for who they were against, their map, or the games around them. */
  | 'ratedWinTotals'
  /** The matchmaking modes won in during each season. */
  | 'modesWon'
  /** Rated wins after returning from a long break. */
  | 'comebacks'
  /** The days text messages were sent in chat channels on. */
  | 'chatDays'

/** How a metric is derived from history: in which history version, and from which source. */
export type MetricHistoryMap = Readonly<
  Record<ProgressMetric, { version: number; source: HistorySource } | undefined>
>

/**
 * How each progress metric is derived from the history the database keeps: the history version it
 * is derived in, and the source that produces it (`undefined` for a metric history can't produce).
 * The database stores the version it has been brought up to, and a server derives the metrics
 * whose version is newer than that, once, for every user. From then on a metric's stored value is
 * maintained by recording alone.
 *
 * History only gives a metric its starting value because it isn't a complete record of what
 * recording counted: chat messages are deleted along with their channel, and how long a player was
 * in a game is only known exactly for games whose results were applied while it was being stored.
 * Deriving a metric sets a `sum` or `increases` metric to what history holds (replacing whatever
 * recording has counted) and leaves a `max` metric at the larger of the stored and derived values.
 *
 * - To start deriving a metric (a new one, or one that wasn't derived before), give it a version
 *   one higher than the highest in use, and name the source whose reader (`HISTORY_READERS`)
 *   produces it. Only the sources of the metrics being derived are read, so a metric whose source
 *   doesn't produce it would have its stored value set to 0.
 * - To derive a metric again because how it's derived changed, do the same. Check what that takes
 *   away first: everything the metric's history no longer holds.
 */
export const METRIC_HISTORY = {
  gamesPlayed: { version: 1, source: 'lifetimeRecords' },
  msPlayed: { version: 1, source: 'playedGames' },
  umsGames: { version: 1, source: 'playedGames' },
  ffaWins: { version: 1, source: 'playedGames' },
  raceWinsP: { version: 1, source: 'lifetimeRecords' },
  raceWinsT: { version: 1, source: 'lifetimeRecords' },
  raceWinsZ: { version: 1, source: 'lifetimeRecords' },
  raceWinsR: { version: 1, source: 'lifetimeRecords' },
  rankedWins1v1: { version: 1, source: 'ratedWins' },
  rankedWins2v2: { version: 1, source: 'ratedWins' },
  rankedWinsBgh: { version: 1, source: 'ratedWins' },
  // Most older games don't have what it takes to tell that an opponent abandoned them right away.
  rankedQuickWins: undefined,
  rankedLongWins: { version: 1, source: 'ratingChanges' },
  rankedMirrorWins: { version: 1, source: 'ratingChanges' },
  rankedUpsetWins: { version: 1, source: 'ratedWinTotals' },
  rankedRematchWins: { version: 1, source: 'ratedWinTotals' },
  rankedMapsWon: { version: 1, source: 'ratedWinTotals' },
  rankedModesInSeason: { version: 1, source: 'modesWon' },
  rankedRandomHatTrick: { version: 1, source: 'ratedWinTotals' },
  rankedComeback: { version: 1, source: 'comebacks' },
  rankedSeasons: { version: 1, source: 'seasonsPlayed' },
  peakDivision: { version: 1, source: 'ratingChanges' },
  leagueWins: { version: 1, source: 'leagueWins' },
  lastChatDay: { version: 1, source: 'chatDays' },
  chatDays: { version: 1, source: 'chatDays' },
} as const satisfies MetricHistoryMap

/**
 * Returns the metrics that a database brought up to `storedVersion` hasn't had derived from history
 * yet, out of `history`.
 */
export function getMetricsToDerive(
  storedVersion: number,
  history: MetricHistoryMap = METRIC_HISTORY,
): ProgressMetric[] {
  return (Object.keys(history) as ProgressMetric[]).filter(metric => {
    const version = history[metric]?.version
    return version !== undefined && version > storedVersion
  })
}

/** Returns the sources that have to be read to derive `metrics`, out of `history`. */
export function getHistorySources(
  metrics: ReadonlyArray<ProgressMetric>,
  history: MetricHistoryMap = METRIC_HISTORY,
): Set<HistorySource> {
  const sources = new Set<HistorySource>()
  for (const metric of metrics) {
    const source = history[metric]?.source
    if (source !== undefined) {
      sources.add(source)
    }
  }
  return sources
}

/**
 * The history version this server brings a database up to: the newest version any metric is derived
 * in.
 */
export const PROGRESS_HISTORY_VERSION = Math.max(
  0,
  ...Object.values<MetricHistoryMap[ProgressMetric]>(METRIC_HISTORY).map(h => h?.version ?? 0),
)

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

/**
 * Returns how long a player was in a game, in milliseconds of game time (0 if it isn't known), from
 * what its records hold. That is what they were credited with when its results were applied, where
 * that was stored. For older games it's worked out from the evidence the records still hold, which
 * can come out higher than what would have been credited at the time.
 *
 * @param endedBy a time the player's part in the game was certainly over by, if one is known
 */
function getHistoryPlayedMs(
  row: Readonly<
    Pick<
      PlayedGameHistoryRow,
      'playedMs' | 'relayReportFrame' | 'departureTime' | 'gameStartTime' | 'gameLengthMs'
    >
  >,
  endedBy?: Date,
): number {
  if (row.playedMs !== null) {
    return row.playedMs
  }

  // A length of 0 stands for an unknown one, as it does when results are applied (see
  // `getCreditedPlayTimes`).
  return (
    getPlayerGameTimeMs({
      relayReportFrame: row.relayReportFrame,
      departureTime: row.departureTime,
      gameStartTime: row.gameStartTime,
      gameLengthMs: row.gameLengthMs ?? 0,
      endedBy,
    }) ?? 0
  )
}

/** Returns the progress a game a player finished gives them, from what its records hold. */
export function getPlayedGameHistoryProgress(row: Readonly<PlayedGameHistoryRow>): ProgressValues {
  return getGameProgress({
    gameType: row.gameType,
    result: row.result,
    playedMs: getHistoryPlayedMs(row),
  })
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

  return {
    ...progress,
    ...getRatedWinFeats({
      matchmakingType: row.matchmakingType,
      // The change was made when the game's results were applied, by which time the player's part
      // in the game was certainly over.
      playedMs: getHistoryPlayedMs(row, row.changeDate),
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
 * Returns a user's progress with the values of `metrics` derived from history merged into what's
 * stored: each of those that is a `sum` or `increases` metric is set to its derived value, each
 * that is a `max` metric keeps the larger of the two, and every other metric is kept as stored. A metric whose
 * value is 0 is left out.
 */
export function mergeDerivedProgress(
  stored: Readonly<ProgressValues>,
  derived: Readonly<ProgressValues>,
  metrics: ReadonlyArray<ProgressMetric>,
): ProgressValues {
  const merged: ProgressValues = { ...stored }
  for (const metric of metrics) {
    const kind: ProgressMetricKind = PROGRESS_METRICS[metric]
    let value: number
    switch (kind) {
      case 'sum':
      case 'increases':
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

/** The users one transaction derives progress for, and what reading their history needs. */
interface HistoryBatch {
  /** The batch is every user with an ID in (`afterUserId`, `lastUserId`]. */
  afterUserId: SbUserId | undefined
  lastUserId: SbUserId
  /** Every user in the batch, in ascending order. */
  userIds: ReadonlyArray<SbUserId>
  chatDays: ReadonlyMap<SbUserId, Readonly<UserChatDays>>
  getSeasonForDate: SeasonLookup
}

/**
 * Reads each source of history for a batch of users, adding the progress it gives them to `into`. A
 * reader must produce every metric that names its source in `METRIC_HISTORY`.
 */
const HISTORY_READERS: Readonly<
  Record<
    HistorySource,
    (client: DbClient, batch: Readonly<HistoryBatch>, into: ProgressObservations) => Promise<void>
  >
> = {
  lifetimeRecords: async (client, { afterUserId, lastUserId }, into) => {
    for (const record of await getLifetimeRaceRecordsInUserRange(client, afterUserId, lastUserId)) {
      into.add(record.userId, getLifetimeRecordProgress(record))
    }
  },
  playedGames: async (client, { afterUserId, lastUserId }, into) => {
    await forEachPage<PlayedGameHistoryRow>(
      after =>
        getPlayedGameHistoryPage(client, {
          afterUserId,
          lastUserId,
          after,
          limit: HISTORY_PAGE_SIZE,
        }),
      rows => addPlayedGameHistory(into, rows),
    )
  },
  ratedWins: async (client, { afterUserId, lastUserId }, into) => {
    for (const { userId, matchmakingType, wins } of await getRatedWinsInUserRange(
      client,
      afterUserId,
      lastUserId,
    )) {
      into.add(userId, getRatedWinsProgress(matchmakingType, wins))
    }
  },
  ratingChanges: async (client, { afterUserId, lastUserId, getSeasonForDate }, into) => {
    await forEachPage<RatingChangeHistoryRow>(
      after =>
        getRatingChangeHistoryPage(client, {
          afterUserId,
          lastUserId,
          after,
          limit: HISTORY_PAGE_SIZE,
        }),
      rows => addRatingChangeHistory(into, rows, getSeasonForDate),
    )
  },
  seasonsPlayed: async (client, { userIds }, into) => {
    for (const [userId, seasons] of await countSeasonsPlayedByUsers(client, userIds)) {
      into.add(userId, { rankedSeasons: seasons })
    }
  },
  leagueWins: async (client, { afterUserId, lastUserId }, into) => {
    for (const [userId, wins] of await getLeagueWinsInUserRange(client, afterUserId, lastUserId)) {
      into.add(userId, { leagueWins: wins })
    }
  },
  ratedWinTotals: async (client, { afterUserId, lastUserId }, into) => {
    for (const totals of await getRatedWinTotalsInUserRange(client, afterUserId, lastUserId)) {
      into.add(totals.userId, {
        rankedUpsetWins: totals.upsetWins,
        rankedRematchWins: totals.rematchWins,
        rankedMapsWon: totals.mapsWon,
        rankedRandomHatTrick: totals.hasRandomHatTrick ? 1 : 0,
      })
    }
  },
  modesWon: async (client, { afterUserId, lastUserId }, into) => {
    for (const [userId, modes] of await getModesWonInSeasonInUserRange(
      client,
      afterUserId,
      lastUserId,
    )) {
      into.add(userId, { rankedModesInSeason: modes })
    }
  },
  comebacks: async (client, { afterUserId, lastUserId }, into) => {
    for (const userId of await findUsersWithComebackInUserRange(client, afterUserId, lastUserId)) {
      into.add(userId, { rankedComeback: 1 })
    }
  },
  chatDays: async (_client, { userIds, chatDays }, into) => {
    for (const userId of userIds) {
      const chat = chatDays.get(userId)
      if (chat) {
        into.set(userId, { lastChatDay: chat.lastDay, chatDays: chat.days })
      }
    }
  },
}

/**
 * Derives `metrics` from history for a batch of users and stores them (see `METRIC_HISTORY`),
 * reading only the sources those metrics come from. The batch is every user with an ID in
 * (`afterUserId`, `userIds`'s last], which `userIds` must list in ascending order. Must be called in
 * a transaction (at the default READ COMMITTED isolation level).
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
 * @param chatDays the days each user has sent text messages on, which is read once for every user
 *   rather than per batch (there's no index to find a user's messages by). Only used if `metrics`
 *   includes a metric derived from it.
 */
export async function deriveProgressBatchFromHistory(
  client: DbClient,
  {
    metrics,
    afterUserId,
    userIds,
    chatDays,
    getSeasonForDate,
  }: {
    metrics: ReadonlyArray<ProgressMetric>
    afterUserId: SbUserId | undefined
    userIds: ReadonlyArray<SbUserId>
    chatDays: ReadonlyMap<SbUserId, Readonly<UserChatDays>>
    getSeasonForDate: SeasonLookup
  },
): Promise<void> {
  if (!userIds.length || !metrics.length) {
    return
  }
  const batch: HistoryBatch = {
    afterUserId,
    lastUserId: userIds[userIds.length - 1],
    userIds,
    chatDays,
    getSeasonForDate,
  }

  // Must come before any read of history, see above.
  const stored = await lockUserProgress(client, userIds)

  const derived = new ProgressObservations()
  for (const source of getHistorySources(metrics)) {
    await HISTORY_READERS[source](client, batch, derived)
  }

  const derivedByUser = derived.toMap()
  const changed: Array<{ userId: SbUserId; metrics: ProgressValues }> = []
  for (const [userId, before] of stored) {
    const after = mergeDerivedProgress(before, derivedByUser.get(userId) ?? {}, metrics)
    if (!hasSameValues(before, after)) {
      changed.push({ userId, metrics: after })
    }
  }
  await replaceUserProgress(client, changed)
}
