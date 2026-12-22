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
import { getChatDaysByUser, UserChatDays } from '../chat/chat-models'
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
  getHistorySources,
  getMetricsToDerive,
  PROGRESS_HISTORY_VERSION,
} from './progress-history'
import { getProgressBatch, recordProgressObservations } from './progress-models'
import { getRatedWinRelationFeats } from './rated-win-feats'
import {
  advanceHistoryDerivation,
  beginHistoryDerivation,
  completeHistoryDerivation,
  getRecordedTitleIds,
  insertEarnedTitles,
  setCatalogChecked,
  takeOverTitleProgress,
  TitleProgressState,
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
const HISTORY_BATCH_SIZE = 25

/** The titles some users newly hold, which they haven't been told about yet. */
export type TitleUnlocks = ReadonlyMap<SbUserId, ReadonlyArray<TitleId>>

const NO_UNLOCKS: TitleUnlocks = new Map()

/**
 * Returns a value that changes whenever a title could become earned by progress that was recorded
 * before the change: a title is added, or an existing one's requirement changes.
 */
export function getCatalogHash(): string {
  return createHash('sha256')
    .update(JSON.stringify(EARNED_TITLES.map(t => [t.id, t.requirement])))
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
  /** This server's take-over, once it has started and unless it failed (see `takeOver`). */
  private takenOver: Promise<void> | undefined
  private queued = new ProgressObservations()
  /** Whether progress is being derived from history, which queued progress waits for. */
  private derivingHistory = false
  /** The run of `bringUpToDate` that is going on, if one is. */
  private bringingUpToDate: Promise<void> | undefined

  constructor(
    private notificationService: NotificationService,
    private matchmakingSeasonsService: MatchmakingSeasonsService,
  ) {}

  /**
   * Stores that this server is the one recording progress from here on (see
   * `takeOverTitleProgress`), the first time it is called, and resolves once that is stored. A call
   * that fails is made again by the next one.
   *
   * The stored state has to stop vouching for what this server doesn't record, or unlock, before
   * something happens that a server with other rules would have counted, however soon this server
   * is replaced again. So a server must wait for this before it accepts connections, and a game's
   * results wait for it before they can commit (see `recordGameResultsInTransaction`), which covers
   * the work a server starts on its own.
   */
  takeOver(): Promise<void> {
    this.takenOver ??= withDbClient(async client => {
      await takeOverAsThisServer(client)
    }).catch(err => {
      this.takenOver = undefined
      throw err
    })
    return this.takenOver
  }

  /**
   * Records the progress a game's results give its players as part of the caller's transaction (the
   * one applying those results), so it's recorded if and only if the results are. This is what
   * `sum` metrics need to be counted exactly once.
   *
   * Everything this records, including the reads the progress depends on, happens inside a
   * savepoint. A failure there is logged and leaves the caller's transaction usable, with none of
   * this progress recorded: progress toward titles is never worth failing a game's results for.
   *
   * Before that, this waits for `takeOver`, so no game's results commit before it has. It rejects
   * if the take-over fails, which only happens to a server that is failing to start: once a server
   * has taken over, this never waits or rejects.
   *
   * @returns the titles that were unlocked, to be passed to `announceUnlocks` once the transaction
   *   has committed
   */
  async recordGameResultsInTransaction(
    client: DbClient,
    results: Readonly<GameResultsForProgress>,
  ): Promise<TitleUnlocks> {
    await this.takeOver()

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

      const observations = await getRatedWinRelationFeats(client, results, playedMsByUser)
      for (const [userId, progress] of getGameResultsProgress(
        results,
        playedMsByUser,
        seasonsPlayed,
      )) {
        observations.add(userId, progress)
      }
      const unlocks = observations.size
        ? await recordAndUnlock(client, observations.toMap())
        : NO_UNLOCKS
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
   * the database says is still owed:
   *
   * - If the database's progress is below `PROGRESS_HISTORY_VERSION`, derives the metrics that are
   *   newer than its version from history, for every user.
   * - If progress was derived from history, or a server with a different title catalog has been
   *   recording, since every user was last checked against this server's catalog, checks every
   *   user's progress against the whole catalog and unlocks whatever they've earned. This is what
   *   gives a newly added title to the users who already qualify, and what unlocks the titles that
   *   derived progress earns.
   *
   * Every step stores what it has finished in the same statement or transaction as the work, so
   * this can stop anywhere (a failure, or the server stopping) and the next run does exactly what
   * is left: a derivation goes on after the last batch of users it stored instead of deriving them
   * again (which would replace what recording has counted for them since), and a catalog check
   * stays owed from the moment a derivation starts until a check has finished after it.
   *
   * The first time the catalog is checked, users are told how many titles they already held in a
   * single notification, rather than about each title.
   *
   * Only one run goes on at a time (what a run has finished is stored for one run to continue, not
   * for two to share): a call made during a run waits for that run instead of starting another.
   */
  bringUpToDate(): Promise<void> {
    this.bringingUpToDate ??= this.doBringUpToDate().finally(() => {
      this.bringingUpToDate = undefined
    })
    return this.bringingUpToDate
  }

  private async doBringUpToDate(): Promise<void> {
    const version = PROGRESS_HISTORY_VERSION
    // The state this returns is never above this server's version, only holds an unfinished
    // derivation if it is toward this server's version, and owes a catalog check if every user was
    // last checked against a catalog other than this server's.
    const state = await withDbClient(client => takeOverAsThisServer(client))

    const derivationOwed = state.historyVersion < version
    if (derivationOwed) {
      if (!state.derivation) {
        await withDbClient(client => beginHistoryDerivation(client, version))
      }

      // The stored version stays the same for as long as a derivation toward this server's version
      // is unfinished, so one that is continued derives the same metrics it started with.
      await this.deriveProgressFromHistory(
        version,
        getMetricsToDerive(state.historyVersion),
        state.derivation?.throughUserId,
      )
      await withDbClient(client => completeHistoryDerivation(client, version))
    }

    if (derivationOwed || state.catalogCheckPending) {
      await this.checkCatalog(state.catalogHash === undefined)
      await withDbClient(client => setCatalogChecked(client, getCatalogHash()))
    }
  }

  /**
   * Derives `metrics` from history for every user after `afterUserId` (see
   * `deriveProgressBatchFromHistory`), a batch of users per transaction. Each transaction also
   * stores how far the derivation toward `version` has got.
   */
  private async deriveProgressFromHistory(
    version: number,
    metrics: ReadonlyArray<ProgressMetric>,
    afterUserId: SbUserId | undefined,
  ): Promise<void> {
    const startTime = monotonicNow()
    const startedAfterUserId = afterUserId
    let usersProcessed = 0
    let slowestBatchMs = 0

    this.derivingHistory = true
    try {
      await withDbClient(async client => {
        // Counted once, before any batch. Queued progress isn't flushed until every batch is done,
        // and one that turns out to be for a day this already counted changes nothing.
        const chatDays = getHistorySources(metrics).has('chatDays')
          ? await getChatDaysByUser(client)
          : new Map<SbUserId, UserChatDays>()

        for (;;) {
          const userIds = await getUserIdsAfter(client, afterUserId, HISTORY_BATCH_SIZE)
          if (!userIds.length) {
            break
          }

          const batchStartTime = monotonicNow()
          const batchAfterUserId = afterUserId
          const lastUserId = userIds[userIds.length - 1]
          await transact(async txClient => {
            await deriveProgressBatchFromHistory(txClient, {
              metrics,
              afterUserId: batchAfterUserId,
              userIds,
              chatDays,
              getSeasonForDate: date => this.matchmakingSeasonsService.getSeasonForDate(date),
            })
            await advanceHistoryDerivation(txClient, version, lastUserId)
          }, client)
          slowestBatchMs = Math.max(slowestBatchMs, monotonicNow() - batchStartTime)
          afterUserId = lastUserId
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
        `up to ${HISTORY_BATCH_SIZE} users: ${Math.round(slowestBatchMs)}ms` +
        (startedAfterUserId !== undefined ? `, continued after user ${startedAfterUserId}` : '') +
        ')',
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

/** Takes over title progress (see `takeOverTitleProgress`) with this server's rules. */
function takeOverAsThisServer(client: DbClient): Promise<TitleProgressState> {
  return takeOverTitleProgress(client, {
    version: PROGRESS_HISTORY_VERSION,
    catalogHash: getCatalogHash(),
  })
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
