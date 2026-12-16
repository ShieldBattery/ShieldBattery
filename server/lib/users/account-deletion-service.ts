import { Counter, Gauge } from '@prometheus-io/client'
import { randomBytes, randomUUID } from 'node:crypto'
import { singleton } from 'tsyringe'
import { resolveTranslationLanguage, TranslationLanguage } from '../../../common/i18n'
import {
  ACCOUNT_DELETION_GRACE_DAYS,
  AccountPendingDeletionErrorData,
} from '../../../common/users/account-deletion'
import { generateRandomDisplayName } from '../../../common/users/random-display-name'
import { SelfUser } from '../../../common/users/sb-user'
import { SbUserId } from '../../../common/users/sb-user-id'
import { UserErrorCode } from '../../../common/users/user-network'
import { DbClient, withDbClient } from '../db'
import transact from '../db/transaction'
import { deleteFile } from '../files'
import logger from '../logging/logger'
import { sendMailTemplate } from '../mail/mailer'
import { SessionTerminator } from '../session/session-terminator'
import { SupportService } from '../support/support-service'
import { Clock } from '../time/clock'
import { deleteTwitchConnection } from '../twitch/twitch-connection-models'
import {
  cancelPendingAccountDeletion,
  countAccountDeletionsByState,
  findDueAccountDeletions,
  findPurgeableDeletedAccounts,
  getAccountDeletion,
  lockDuePendingAccountDeletion,
  makePendingAccountDeletionDue,
  markAccountDeletionFinalized,
  markDeletedAccountRecordsPurged,
  scheduleAccountDeletion,
  withAccountDeletionRequestLock,
} from './account-deletion-models'
import { deleteEmailVerificationsForUser } from './email-verification-models'
import { deletePasswordResetsForUser } from './password-reset-model'
import { UserApiError } from './user-api-errors'
import { OLD_BAN_TIME_MILLIS } from './user-identifier-cleanup'
import { deleteUserIps } from './user-ips'
import {
  anonymizeDeletedUser,
  checkUserPassword,
  clearSignupIps,
  deleteNameChangeHistory,
  findSelfById,
  hashPassword,
} from './user-model'
import { CacheBehavior, UserService } from './user-service'

const DAY_MILLIS = 24 * 60 * 60 * 1000
const ACCOUNT_DELETION_GRACE_MILLIS = ACCOUNT_DELETION_GRACE_DAYS * DAY_MILLIS

/**
 * How long a deleted account's name change history and IP records are kept, counted from the later
 * of its deletion and the end of its last ban or restriction. This matches how long identifier and
 * email bans are kept after they expire.
 */
export const DELETED_ACCOUNT_RECORD_RETENTION_MILLIS = OLD_BAN_TIME_MILLIS

/**
 * How long a pending deletion can be past its scheduled time before it counts as overdue. The job
 * runs hourly, so a deletion this late means finalizing it keeps failing.
 */
const OVERDUE_AFTER_MILLIS = 2 * 60 * 60 * 1000

const requestsTotalMetric = new Counter({
  name: 'shieldbattery_account_deletion_requests_total',
  labelNames: ['outcome'],
  help: 'Total number of requests to delete an account, by outcome',
})
const cancellationsTotalMetric = new Counter({
  name: 'shieldbattery_account_deletion_cancellations_total',
  help: 'Total number of pending account deletions canceled by logging in',
})
const finalizationsTotalMetric = new Counter({
  name: 'shieldbattery_account_deletion_finalizations_total',
  labelNames: ['outcome'],
  help: 'Total number of attempts to finalize an account deletion, by outcome',
})
const recordPurgesTotalMetric = new Counter({
  name: 'shieldbattery_deleted_account_record_purges_total',
  help: 'Total number of deleted accounts whose name history and IP records were removed',
})
const deletionsMetric = new Gauge({
  name: 'shieldbattery_account_deletions',
  labelNames: ['state'],
  help: 'Number of accounts in each state of deletion, as of the last run of the deletion job',
})

/** How many due deletions are finalized per run of the job. */
const FINALIZE_BATCH_SIZE = 50
/** How many deleted accounts have their records purged per run of the job. */
const PURGE_BATCH_SIZE = 500

/**
 * Returns an email address for a deleted account. `.invalid` is a reserved TLD, so it can never
 * receive mail, and the random part keeps anyone from naming the account in a password reset.
 */
function generateDeletedAccountEmail(): string {
  return `${randomUUID()}@deleted.invalid`
}

/** Formats the date an account will be deleted on for an email written in `language`. */
export function formatDeletionDate(date: Date, language: TranslationLanguage): string {
  const formatted = new Intl.DateTimeFormat(language, {
    dateStyle: 'long',
    timeZone: 'UTC',
  }).format(date)
  return `${formatted} (UTC)`
}

/**
 * Deletes a stored file, treating one that is already gone as deleted, so a deletion that is
 * repeated after an interrupted attempt succeeds.
 */
async function deleteStoredFile(path: string): Promise<void> {
  try {
    await deleteFile(path)
  } catch (err: any) {
    if (err?.code !== 'ENOENT') {
      throw err
    }
  }
}

/** What an account's deletion means for a login with correct credentials. */
export type DeletionLoginCheck =
  /** The account has no pending deletion (or had one, which the login canceled). */
  | { kind: 'allowed' }
  /** The account is scheduled for deletion and the login didn't ask to cancel it. */
  | { kind: 'pending'; scheduledFor: Date }
  /** The account was deleted while the login was being processed. */
  | { kind: 'deleted' }

/**
 * Returns what the deletion of a user's account, if it has one, means for giving that account a
 * session. Never cancels anything.
 */
export async function checkSessionAllowed(userId: SbUserId): Promise<DeletionLoginCheck> {
  const deletion = await getAccountDeletion(userId)
  if (!deletion) {
    return { kind: 'allowed' }
  }
  return deletion.finalizedAt
    ? { kind: 'deleted' }
    : { kind: 'pending', scheduledFor: deletion.scheduledFor }
}

/**
 * Returns the error that answers a request for a session on an account whose deletion doesn't allow
 * one.
 */
export function sessionRefusedError(
  check: Exclude<DeletionLoginCheck, { kind: 'allowed' }>,
): UserApiError {
  return check.kind === 'pending'
    ? new UserApiError(
        UserErrorCode.AccountPendingDeletion,
        'This account is scheduled for deletion',
        {
          data: {
            scheduledFor: Number(check.scheduledFor),
          } satisfies AccountPendingDeletionErrorData,
        },
      )
    : new UserApiError(UserErrorCode.InvalidCredentials, 'Incorrect username or password')
}

/** Sends the email confirming a deletion was scheduled. Failures are logged, not thrown. */
async function sendScheduledEmail(userId: SbUserId, scheduledFor: Date): Promise<void> {
  try {
    const user = await findSelfById(userId)
    if (!user) {
      return
    }
    await sendMailTemplate({
      to: user.email,
      locale: user.locale,
      templateName: 'account-deletion-scheduled',
      templateData: {
        username: user.name,
        deletionDate: formatDeletionDate(scheduledFor, resolveTranslationLanguage(user.locale)),
      },
    })
  } catch (err) {
    logger.error({ err, userId }, 'error sending account deletion scheduled email')
  }
}

/** Sends the email confirming a deletion was canceled. Failures are logged, not thrown. */
async function sendCanceledEmail(user: SelfUser): Promise<void> {
  try {
    await sendMailTemplate({
      to: user.email,
      locale: user.locale,
      templateName: 'account-deletion-canceled',
      templateData: { username: user.name },
    })
  } catch (err) {
    logger.error({ err, userId: user.id }, 'error sending account deletion canceled email')
  }
}

/**
 * Finalizes the deletion of the account of `userId` if it is pending and due at `now`: removes the
 * records that hold its email address, replaces its identifying data and deletes its avatar file.
 * Runs as its own transaction on `client`. Returns whether the account was finalized, which it
 * isn't if its deletion was canceled, replaced by a later one, or finalized already.
 */
async function finalizeDeletion(userId: SbUserId, now: Date, client: DbClient): Promise<boolean> {
  // Hashing is slow, so it's done before the deletion row is locked. The random password is base64
  // encoded because bcrypt stops reading its input at a NUL byte. It's discarded, so no password can
  // ever match the hash.
  const passwordHash = await hashPassword(randomBytes(32).toString('base64'))

  return await transact(async tx => {
    // Holding this lock keeps a login from canceling the deletion while it is finalized. A login
    // that already canceled it has deleted the row, so nothing is found.
    if (!(await lockDuePendingAccountDeletion(userId, now, tx))) {
      return false
    }

    // These go before anything is written to the account's own rows. A password reset or email
    // verification holds its code's row while it updates the account over a second connection, so
    // waiting for that row with the account's rows already locked would leave the two waiting on
    // each other in a way the database can't detect.
    await deleteEmailVerificationsForUser(userId, tx)
    await deletePasswordResetsForUser(userId, tx)
    await deleteTwitchConnection(userId, tx)

    const result = await anonymizeDeletedUser(
      {
        userId,
        generateName: generateRandomDisplayName,
        email: generateDeletedAccountEmail(),
        passwordHash,
      },
      tx,
    )
    if (!result) {
      throw new Error(`User ${userId} has a pending account deletion but no account`)
    }
    await markAccountDeletionFinalized(userId, now, tx)

    // Once this commits nothing records where the avatar was stored, so the file is deleted first.
    // If that fails the whole finalization is rolled back and tried again on a later run.
    if (result.previousAvatarPath) {
      await deleteStoredFile(result.previousAvatarPath)
    }

    return true
  }, client)
}

/**
 * Finalizes a deletion like `finalizeDeletion`, counting its outcome in
 * `shieldbattery_account_deletion_finalizations_total`.
 */
async function finalizeAndCount(userId: SbUserId, now: Date, client: DbClient): Promise<boolean> {
  try {
    const finalized = await finalizeDeletion(userId, now, client)
    finalizationsTotalMetric.labels(finalized ? 'finalized' : 'skipped').inc()
    return finalized
  } catch (err) {
    finalizationsTotalMetric.labels('failed').inc()
    throw err
  }
}

/**
 * Deletes accounts at their owners' request. A deletion is pending for a grace period, during which
 * logging in to the account can cancel it. After that it is finalized: the account is kept, so the
 * records that reference it keep working, but it is stripped of identifying data and can never be
 * logged in to again. Deleting an account doesn't touch its bans, restrictions or the identifiers
 * that count it toward a machine's account limit.
 */
@singleton()
export class AccountDeletionService {
  constructor(
    private clock: Clock,
    private sessionTerminator: SessionTerminator,
    private userService: UserService,
    private supportService: SupportService,
  ) {}

  /**
   * Schedules the deletion of a user's account, after checking that `password` is the account's
   * password, stops the account's monthly support from renewing, and ends all of the user's
   * sessions. Returns when the account will be deleted.
   */
  async requestDeletion(userId: SbUserId, password: string): Promise<Date> {
    let outcome = 'failed'
    try {
      if (!(await checkUserPassword(userId, password))) {
        outcome = 'invalid_password'
        throw new UserApiError(UserErrorCode.InvalidCredentials, 'Incorrect password')
      }

      // Once the deletion is scheduled nobody can log in to cancel the subscription without also
      // canceling the deletion, so a renewal during the grace period would charge an account its
      // owner chose to delete. Done before scheduling, and outside the account lock since it calls
      // Stripe: if it fails nothing is scheduled, and the request can be made again.
      await this.supportService.stopRenewal(userId)

      // Requests for one account are handled one at a time, each from start to finish. If two
      // overlapped they could share one pending deletion, and one of them failing would then take
      // back a deletion the other had already reported as scheduled. The connection holding the
      // lock is not in a transaction, so a login sees the deletion as soon as it is written, before
      // the account's sessions are ended.
      const { scheduledFor, created } = await withAccountDeletionRequestLock(
        userId,
        async client => {
          const now = this.clock.now()
          const { deletion, created } = await scheduleAccountDeletion(
            {
              userId,
              requestedAt: new Date(now),
              scheduledFor: new Date(now + ACCOUNT_DELETION_GRACE_MILLIS),
            },
            client,
          )

          try {
            await this.sessionTerminator.terminateAllSessions([userId])
          } catch (err) {
            // A session that outlives the request could keep using the account until the day it
            // is deleted without ever being asked whether to cancel, so a deletion this request
            // stored isn't left scheduled if its sessions couldn't be ended. The request fails,
            // and can be made again. A deletion that was already there stays: the request that
            // stored it ended the account's sessions afterwards.
            if (created) {
              await cancelPendingAccountDeletion(userId, client)
            }
            throw err
          }

          return { scheduledFor: deletion.scheduledFor, created }
        },
      )

      // Sent after the lock is released: it looks the account up and waits on the mail provider,
      // neither of which should hold up the account's next request or a database connection.
      if (created) {
        await sendScheduledEmail(userId, scheduledFor)
      }

      outcome = created ? 'scheduled' : 'already_scheduled'
      return scheduledFor
    } finally {
      requestsTotalMetric.labels(outcome).inc()
    }
  }

  /**
   * Checks a login with correct credentials against any deletion of the account. If the deletion
   * is pending and `cancelDeletion` is set, the deletion is canceled and the login is allowed.
   */
  async checkLogin(user: SelfUser, cancelDeletion: boolean): Promise<DeletionLoginCheck> {
    const check = await checkSessionAllowed(user.id)
    if (check.kind !== 'pending' || !cancelDeletion) {
      return check
    }

    if (await cancelPendingAccountDeletion(user.id)) {
      cancellationsTotalMetric.inc()
      await sendCanceledEmail(user)
      return { kind: 'allowed' }
    }

    // Nothing was canceled, so the deletion was either canceled by a concurrent login or finalized
    // since it was read above.
    return await checkSessionAllowed(user.id)
  }

  /** Finalizes pending deletions that are due, returning how many were finalized. */
  async finalizeDueDeletions(): Promise<number> {
    const userIds = await findDueAccountDeletions(new Date(this.clock.now()), FINALIZE_BATCH_SIZE)
    if (!userIds.length) {
      return 0
    }

    const finalized: SbUserId[] = []
    await withDbClient(async client => {
      for (const userId of userIds) {
        try {
          if (await finalizeAndCount(userId, new Date(this.clock.now()), client)) {
            finalized.push(userId)
          }
        } catch (err) {
          logger.error({ err, userId }, 'failed to finalize account deletion')
        }
      }
    })

    for (const userId of finalized) {
      await this.cleanUpFinalizedDeletion(userId)
    }

    return finalized.length
  }

  /**
   * Finalizes the pending deletion of a user's account right away instead of when it is due,
   * returning whether this call finalized it. This takes away the grace period the account's owner
   * was told they have, so nothing a user or staff member can reach calls it: it exists for
   * deployments that are set up to test deletion end to end.
   */
  async finalizeImmediately(userId: SbUserId): Promise<boolean> {
    if (!(await makePendingAccountDeletionDue(userId, new Date(this.clock.now())))) {
      return false
    }

    const finalized = await withDbClient(client =>
      finalizeAndCount(userId, new Date(this.clock.now()), client),
    )
    if (finalized) {
      await this.cleanUpFinalizedDeletion(userId)
    }
    return finalized
  }

  /**
   * Removes the name change history and IP records of deleted accounts once they are past their
   * retention (see `DELETED_ACCOUNT_RECORD_RETENTION_MILLIS`), returning how many accounts had
   * their records removed.
   */
  async purgeDeletedAccountRecords(): Promise<number> {
    const now = this.clock.now()
    const cutoff = new Date(now - DELETED_ACCOUNT_RECORD_RETENTION_MILLIS)

    const purged = await transact(async client => {
      const userIds = await findPurgeableDeletedAccounts(cutoff, PURGE_BATCH_SIZE, client)
      if (!userIds.length) {
        return 0
      }

      await deleteNameChangeHistory(userIds, client)
      await deleteUserIps(userIds, client)
      await clearSignupIps(userIds, client)
      await markDeletedAccountRecordsPurged(userIds, new Date(now), client)
      return userIds.length
    })
    if (purged > 0) {
      recordPurgesTotalMetric.inc(purged)
    }
    return purged
  }

  /**
   * Publishes how many accounts are in each state of deletion to the `shieldbattery_account_deletions`
   * gauge.
   */
  async updateStateMetrics(): Promise<void> {
    const counts = await countAccountDeletionsByState(
      new Date(this.clock.now()),
      OVERDUE_AFTER_MILLIS,
    )
    deletionsMetric.labels('pending').set(counts.pending)
    deletionsMetric.labels('overdue').set(counts.overdue)
    deletionsMetric.labels('deleted').set(counts.deleted)
  }

  /** Best-effort follow-up to a committed finalization. */
  private async cleanUpFinalizedDeletion(userId: SbUserId): Promise<void> {
    logger.info({ userId }, 'finalized account deletion')

    try {
      await this.userService.getSelfUserInfo(userId, CacheBehavior.ForceRefresh)
    } catch (err) {
      logger.error({ err, userId }, 'failed to refresh cached user info of deleted account')
    }

    // Requesting the deletion ended every session already. This catches any that outlived that,
    // e.g. if ending them failed partway.
    try {
      await this.sessionTerminator.terminateAllSessions([userId])
    } catch (err) {
      logger.error({ err, userId }, 'failed to end sessions of deleted account')
    }
  }
}
