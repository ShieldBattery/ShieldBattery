import { Counter } from '@prometheus-io/client'
import { createHash } from 'node:crypto'
import { singleton } from 'tsyringe'
import { NotificationType } from '../../../common/notifications'
import { ProgressValues } from '../../../common/progress'
import {
  EARNED_TITLES,
  getEarnedTitleIds,
  getNewlyEarnedTitleIds,
  TitleId,
} from '../../../common/titles'
import { SbUserId } from '../../../common/users/sb-user-id'
import { DbClient, withDbClient } from '../db'
import transact from '../db/transaction'
import logger from '../logging/logger'
import { MatchmakingSeasonsService } from '../matchmaking/matchmaking-seasons'
import { getRatingChangesOfUsersAfter } from '../matchmaking/models'
import { NotificationData } from '../notifications/notification-model'
import NotificationService from '../notifications/notification-service'
import { getRatedDivision, ProgressObservations } from './game-progress'
import { getProgressBatch, recordProgressObservations } from './progress-models'
import {
  getRecordedTitleIds,
  getSweptCatalogHash,
  insertEarnedTitles,
  setSweptCatalogHash,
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
 * metrics (see common/progress.ts). Recording them also checks the titles that depend on the metrics
 * that changed, in the same transaction, so there is no separate step that could be missed between
 * progress being made and a title being unlocked.
 *
 * Titles that become earnable some other way (a title is added to the catalog, or metrics are
 * filled in from history) are picked up by `sweepCatalogIfChanged`.
 */
@singleton()
export class TitleProgressService {
  private queued = new ProgressObservations()

  constructor(
    private notificationService: NotificationService,
    private matchmakingSeasonsService: MatchmakingSeasonsService,
  ) {}

  /**
   * Records observations of progress as part of the caller's transaction, so they're recorded if
   * and only if the rest of that transaction commits. This is what `sum` metrics need to be counted
   * exactly once.
   *
   * A failure here is logged and leaves the caller's transaction usable, with none of these
   * observations recorded: progress toward titles is never worth failing the caller's own work for.
   *
   * @returns the titles that were unlocked, to be passed to `announceUnlocks` once the transaction
   *   has committed
   */
  async recordProgressInTransaction(
    client: DbClient,
    observations: ReadonlyMap<SbUserId, Readonly<ProgressValues>>,
  ): Promise<TitleUnlocks> {
    if (!observations.size) {
      return NO_UNLOCKS
    }

    await client.query('SAVEPOINT title_progress')
    try {
      const unlocks = await recordAndUnlock(client, observations)
      await client.query('RELEASE SAVEPOINT title_progress')
      return unlocks
    } catch (err) {
      await client.query('ROLLBACK TO SAVEPOINT title_progress')
      failuresTotalMetric.labels('record').inc()
      logger.error({ err }, 'failed to record title progress')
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

  /** Records everything `queueProgress` has collected. */
  async flushQueuedProgress(): Promise<void> {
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
   * Checks every user's progress against the whole title catalog, if the catalog has changed since
   * that was last done, and unlocks whatever they've earned. This is what gives a newly added title
   * to the users who already qualify for it.
   *
   * The first time this runs, users are told how many titles they already held in a single
   * notification, rather than about each title.
   */
  async sweepCatalogIfChanged(): Promise<void> {
    const catalogHash = getCatalogHash()
    const sweptHash = await withDbClient(client => getSweptCatalogHash(client))
    if (sweptHash === catalogHash) {
      return
    }

    const isFirstSweep = sweptHash === undefined
    if (isFirstSweep) {
      await this.derivePeakDivisions()
    }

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
      await this.announceSweptUnlocks(unlocks, isFirstSweep)
    }

    await withDbClient(client => setSweptCatalogHash(client, catalogHash))
    logger.info(
      `Checked ${usersChecked} users against the title catalog and unlocked ${titlesUnlocked} titles`,
    )
  }

  /**
   * Notifies the users of one swept batch. Users who'd get an identical notification share a
   * single insert, so a batch costs a handful of statements rather than one per user.
   */
  private async announceSweptUnlocks(unlocks: TitleUnlocks, isFirstSweep: boolean): Promise<void> {
    const recipients = new Map<string, { data: NotificationData; userIds: SbUserId[] }>()
    for (const [userId, titleIds] of unlocks) {
      const data: NotificationData = isFirstSweep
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

  /**
   * Records the highest division every user has reached, from their rating history. `peakDivision`
   * is otherwise only recorded as rated games finish, so this covers the games from before it was
   * recorded. It's a `max` metric, so running this again is harmless.
   */
  private async derivePeakDivisions(): Promise<void> {
    let afterUserId: SbUserId | undefined
    for (;;) {
      const changes = await withDbClient(client =>
        getRatingChangesOfUsersAfter(client, afterUserId, BATCH_SIZE),
      )
      if (!changes.length) {
        break
      }

      const observations = new ProgressObservations()
      for (const change of changes) {
        if (afterUserId === undefined || change.userId > afterUserId) {
          afterUserId = change.userId
        }
        const [season, seasonEnd] = await this.matchmakingSeasonsService.getSeasonForDate(
          change.changeDate,
        )
        const division = getRatedDivision(change, season, seasonEnd)
        if (division !== undefined) {
          observations.add(change.userId, { peakDivision: division })
        }
      }

      await transact(client => recordProgressObservations(client, observations.toMap()))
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
