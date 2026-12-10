import { Counter } from '@prometheus-io/client'
import { createHash } from 'node:crypto'
import { singleton } from 'tsyringe'
import { NotificationType } from '../../../common/notifications'
import { ProgressMetric, ProgressValues } from '../../../common/progress'
import {
  EARNED_TITLES,
  getEarnedTitleIds,
  getNewlyEarnedTitleIds,
  TitleId,
} from '../../../common/titles'
import { SbUserId } from '../../../common/users/sb-user-id'
import { countTextMessagesByUser } from '../chat/chat-models'
import { DbClient, withDbClient } from '../db'
import transact from '../db/transaction'
import logger from '../logging/logger'
import { MatchmakingSeasonsService } from '../matchmaking/matchmaking-seasons'
import { countSeasonsPlayedByUsers } from '../matchmaking/models'
import { getTimeEvidenceForGame, setCreditedPlayTimes } from '../models/games-users'
import { NotificationData } from '../notifications/notification-model'
import NotificationService from '../notifications/notification-service'
import { monotonicNow } from '../time/monotonic-now'
import { getUserIdsAfter } from '../users/user-model'
import {
  GameResultsForProgress,
  getCreditedPlayTimes,
  getGameResultsProgress,
  ProgressObservations,
} from './game-progress'
import {
  deriveProgressBatchFromHistory,
  getMetricsToDerive,
  PROGRESS_HISTORY_VERSION,
} from './progress-history'
import { getProgressBatch, recordProgressObservations } from './progress-models'
import {
  getRecordedTitleIds,
  getTitleProgressState,
  insertEarnedTitles,
  setCatalogCheckHash,
  setProgressHistoryVersion,
} from './title-models'

const failuresTotalMetric = new Counter({
  name: 'shieldbattery_title_progress_failures_total',
  labelNames: ['step'],
  help: 'Total number of times recording progress or announcing unlocked titles failed, by step',
})
const unlocksTotalMetric = new Counter({
  name: 'shieldbattery_title_unlocks_total',
  help: 'Total number of earned titles that were unlocked',
})

/** How many users are handled per transaction when working through every user. */
const BATCH_SIZE = 500
/**
 * How many users' progress is derived from history per transaction. Their progress rows stay locked
 * for the whole transaction, which holds up recording any of their games' results until it commits.
 */
const HISTORY_BATCH_SIZE = 100

/** The titles some users newly hold, which they haven't been told about yet. */
export type TitleUnlocks = ReadonlyMap<SbUserId, ReadonlyArray<TitleId>>

const NO_UNLOCKS: TitleUnlocks = new Map()

/**
 * Returns a value that changes whenever users can have earned titles without recording having
 * unlocked them, which is when every user needs to be checked against the whole catalog: a title is
 * added or an existing one's requirement changes, or progress is derived from history (the history
 * version changes).
 */
export function getCatalogCheckHash(): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        historyVersion: PROGRESS_HISTORY_VERSION,
        titles: EARNED_TITLES.map(t => [t.id, t.requirement]),
      }),
    )
    .digest('hex')
}

/**
 * Records users' progress, and unlocks the titles that progress earns.
 *
 * Anything that wants to count toward titles reports what happened as observations of progress
 * metrics (see common/progress.ts), except for a game's results, which are reported as what applying
 * them did and turned into observations here (see `recordGameResultsInTransaction`). Recording
 * observations also checks the titles that depend on the metrics that changed, in the same
 * transaction, so there is no separate step that could be missed between progress being made and a
 * title being unlocked.
 *
 * Titles that become earnable some other way (a title is added to the catalog, or metrics are
 * derived from history) are picked up by `bringUpToDate`.
 */
@singleton()
export class TitleProgressService {
  private queued = new ProgressObservations()
  /** Whether progress is being derived from history, which queued progress waits for. */
  private derivingHistory = false

  constructor(
    private notificationService: NotificationService,
    private matchmakingSeasonsService: MatchmakingSeasonsService,
  ) {}

  /**
   * Records the progress a game's results give its players as part of the caller's transaction (the
   * one applying those results), so it's recorded if and only if the results are. This is what
   * `sum` metrics need to be counted exactly once.
   *
   * Everything this does, including the reads the progress depends on, happens inside a savepoint.
   * A failure is logged and leaves the caller's transaction usable, with none of this progress
   * recorded: progress toward titles is never worth failing a game's results for.
   *
   * @returns the titles that were unlocked, to be passed to `announceUnlocks` once the transaction
   *   has committed
   */
  async recordGameResultsInTransaction(
    client: DbClient,
    results: Readonly<GameResultsForProgress>,
  ): Promise<TitleUnlocks> {
    if (!results.players.length) {
      return NO_UNLOCKS
    }

    await client.query('SAVEPOINT title_progress')
    try {
      const timeEvidence = await getTimeEvidenceForGame(client, results.gameId)
      const firstSeasonGameUserIds = results.players
        .filter(p => p.rated?.firstGameOfSeason)
        .map(p => p.userId)
      const seasonsPlayed = firstSeasonGameUserIds.length
        ? await countSeasonsPlayedByUsers(client, firstSeasonGameUserIds)
        : new Map<SbUserId, number>()

      const playedMsByUser = getCreditedPlayTimes(results, timeEvidence)
      await setCreditedPlayTimes(client, results.gameId, playedMsByUser)

      const observations = getGameResultsProgress(results, playedMsByUser, seasonsPlayed)
      const unlocks = observations.size ? await recordAndUnlock(client, observations) : NO_UNLOCKS
      await client.query('RELEASE SAVEPOINT title_progress')
      return unlocks
    } catch (err) {
      await client.query('ROLLBACK TO SAVEPOINT title_progress')
      failuresTotalMetric.labels('record').inc()
      logger.error({ err, gameId: results.gameId }, 'failed to record title progress for a game')
      return NO_UNLOCKS
    }
  }

  /**
   * Tells users about titles they unlocked. Call this after the transaction the titles were
   * unlocked in has committed. It returns immediately, and a failure only costs the notification:
   * the titles are already held.
   */
  announceUnlocks(unlocks: TitleUnlocks): void {
    for (const [userId, titleIds] of unlocks) {
      unlocksTotalMetric.inc(titleIds.length)
      this.notificationService
        .addNotification({ userId, data: { type: NotificationType.TitleUnlocked, titleIds } })
        .catch(err => {
          failuresTotalMetric.labels('announce').inc()
          logger.error({ err, userId }, 'failed to notify a user about unlocked titles')
        })
    }
  }

  /**
   * Records observations of progress in a transaction of their own, and tells users about any
   * titles that unlocks. Only use this for `max` metrics, or for `sum` metrics where nothing else
   * records that the thing being counted happened (so there's nothing to share a transaction with).
   */
  async recordProgress(
    observations: ReadonlyMap<SbUserId, Readonly<ProgressValues>>,
  ): Promise<void> {
    if (!observations.size) {
      return
    }
    this.announceUnlocks(await transact(client => recordAndUnlock(client, observations)))
  }

  /**
   * Holds an observation of progress in memory, to be recorded together with everything else queued
   * the next time `flushQueuedProgress` runs. This is for frequent, low-stakes things (like chat
   * messages) that aren't worth a database write each: whatever is queued when the server stops is
   * lost.
   */
  queueProgress(userId: SbUserId, observed: Readonly<ProgressValues>): void {
    this.queued.add(userId, observed)
  }

  /**
   * Records everything `queueProgress` has collected. Does nothing while progress is being derived
   * from history (the queue is kept for the next flush), since that sets the queued metrics to
   * values it counted beforehand and would discard what was recorded in between.
   */
  async flushQueuedProgress(): Promise<void> {
    if (this.derivingHistory) {
      return
    }

    const queued = Array.from(this.queued.take())
    for (let i = 0; i < queued.length; i += BATCH_SIZE) {
      try {
        await this.recordProgress(new Map(queued.slice(i, i + BATCH_SIZE)))
      } catch (err) {
        // Not requeued: a batch that fails for a reason that doesn't go away would otherwise be
        // retried, and grow, forever.
        failuresTotalMetric.labels('flush').inc()
        logger.error({ err }, 'failed to record queued title progress')
      }
    }
  }

  /**
   * Brings every user's progress and titles up to date with this server's rules, doing only what
   * the database says hasn't been done yet:
   *
   * - If the database's progress is at an older history version than `PROGRESS_HISTORY_VERSION`,
   *   derives the metrics that are newer than it from history, for every user.
   * - If the hash of what every user was last checked against has changed (see
   *   `getCatalogCheckHash`), checks every user's progress against the whole catalog and unlocks
   *   whatever they've earned. This is what gives a newly added title to the users who already
   *   qualify, and what unlocks the titles that progress derived from history earns.
   *
   * Each step's completion is stored only once it has finished, so one that fails partway is done
   * again in full the next time this runs. The two are stored separately, and the hash covers the
   * history version, so a check that fails after progress was derived is still owed afterwards,
   * without deriving again. The first time the catalog is checked, users are told how many titles
   * they already held in a single notification, rather than about each title.
   */
  async bringUpToDate(): Promise<void> {
    const state = await withDbClient(client => getTitleProgressState(client))

    const metricsToDerive = getMetricsToDerive(state.historyVersion)
    if (metricsToDerive.length) {
      await this.deriveProgressFromHistory(metricsToDerive)
    }
    // The stored version is lowered too, which happens when an older server takes over from a newer
    // one. That server may not record the metrics later versions derive, so those are derived again
    // once a newer server is back, at the cost of whatever their history doesn't hold. Leaving the
    // version alone would instead lose everything such a metric should have counted in between.
    if (state.historyVersion !== PROGRESS_HISTORY_VERSION) {
      await withDbClient(client => setProgressHistoryVersion(client, PROGRESS_HISTORY_VERSION))
    }

    const catalogCheckHash = getCatalogCheckHash()
    if (state.catalogCheckHash !== catalogCheckHash) {
      await this.checkCatalog(state.catalogCheckHash === undefined)
      await withDbClient(client => setCatalogCheckHash(client, catalogCheckHash))
    }
  }

  /**
   * Derives `metrics` from history for every user (see `deriveProgressBatchFromHistory`), a batch
   * of users per transaction.
   */
  private async deriveProgressFromHistory(metrics: ReadonlyArray<ProgressMetric>): Promise<void> {
    const startTime = monotonicNow()
    let usersProcessed = 0
    let slowestBatchMs = 0

    this.derivingHistory = true
    try {
      await withDbClient(async client => {
        // Counted once, before any batch. Queued progress isn't flushed until every batch is done,
        // so a message queued after this is counted once, on top of the derived value, and one
        // recorded before it is replaced by the count. A message that was stored but still queued
        // (or being flushed) when this is counted is counted twice: at most one flush interval's
        // worth of messages.
        const chatMessages = metrics.includes('chatMessages')
          ? await countTextMessagesByUser(client)
          : new Map<SbUserId, number>()

        let afterUserId: SbUserId | undefined
        for (;;) {
          const userIds = await getUserIdsAfter(client, afterUserId, HISTORY_BATCH_SIZE)
          if (!userIds.length) {
            break
          }

          const batchStartTime = monotonicNow()
          const batchAfterUserId = afterUserId
          await transact(
            txClient =>
              deriveProgressBatchFromHistory(txClient, {
                metrics,
                afterUserId: batchAfterUserId,
                userIds,
                chatMessages,
                getSeasonForDate: date => this.matchmakingSeasonsService.getSeasonForDate(date),
              }),
            client,
          )
          slowestBatchMs = Math.max(slowestBatchMs, monotonicNow() - batchStartTime)
          afterUserId = userIds[userIds.length - 1]
          usersProcessed += userIds.length
        }
      })
    } finally {
      this.derivingHistory = false
    }

    // A batch's users can't have a game's results applied until its transaction commits, so the
    // slowest batch is the longest any game's results were held up.
    logger.info(
      `Derived the title progress of ${usersProcessed} users from history in ` +
        `${Math.round(monotonicNow() - startTime)}ms (${metrics.length} metrics, slowest batch of ` +
        `up to ${HISTORY_BATCH_SIZE} users: ${Math.round(slowestBatchMs)}ms)`,
    )
  }

  /** Checks every user's progress against the whole title catalog, unlocking what they've earned. */
  private async checkCatalog(isFirstCheck: boolean): Promise<void> {
    let usersChecked = 0
    let titlesUnlocked = 0
    let afterUserId: SbUserId | undefined
    for (;;) {
      const batch = await withDbClient(client => getProgressBatch(client, afterUserId, BATCH_SIZE))
      if (!batch.length) {
        break
      }
      afterUserId = batch[batch.length - 1].userId
      usersChecked += batch.length

      const unlocks = await transact(async client => {
        const recorded = await getRecordedTitleIds(
          client,
          batch.map(b => b.userId),
        )
        return await insertEarnedTitles(
          client,
          batch.flatMap(({ userId, progress }) =>
            getEarnedTitleIds(progress)
              .filter(titleId => !recorded.get(userId)?.has(titleId))
              .map(titleId => ({ userId, titleId })),
          ),
        )
      })

      let unlockedInBatch = 0
      for (const titleIds of unlocks.values()) {
        unlockedInBatch += titleIds.length
      }
      titlesUnlocked += unlockedInBatch
      unlocksTotalMetric.inc(unlockedInBatch)
      await this.announceSweptUnlocks(unlocks, isFirstCheck)
    }

    logger.info(
      `Checked ${usersChecked} users against the title catalog and unlocked ${titlesUnlocked} titles`,
    )
  }

  /**
   * Notifies the users of one swept batch. Users who'd get an identical notification share a
   * single insert, so a batch costs a handful of statements rather than one per user.
   */
  private async announceSweptUnlocks(unlocks: TitleUnlocks, isFirstCheck: boolean): Promise<void> {
    const recipients = new Map<string, { data: NotificationData; userIds: SbUserId[] }>()
    for (const [userId, titleIds] of unlocks) {
      const data: NotificationData = isFirstCheck
        ? { type: NotificationType.TitlesIntroduced, count: titleIds.length }
        : { type: NotificationType.TitleUnlocked, titleIds }
      const key = JSON.stringify(data)
      const entry = recipients.get(key) ?? { data, userIds: [] }
      entry.userIds.push(userId)
      recipients.set(key, entry)
    }

    for (const { data, userIds } of recipients.values()) {
      try {
        await this.notificationService.addNotificationForUsers({ userIds, data })
      } catch (err) {
        failuresTotalMetric.labels('announce').inc()
        logger.error({ err }, 'failed to notify users about titles unlocked by a catalog check')
      }
    }
  }
}

/** Records observations and unlocks the titles they newly earn. Must be called in a transaction. */
async function recordAndUnlock(
  client: DbClient,
  observations: ReadonlyMap<SbUserId, Readonly<ProgressValues>>,
): Promise<TitleUnlocks> {
  const changes = await recordProgressObservations(client, observations)
  return await insertEarnedTitles(
    client,
    changes.flatMap(({ userId, changed, before, after }) =>
      getNewlyEarnedTitleIds(changed, before, after).map(titleId => ({ userId, titleId })),
    ),
  )
}
