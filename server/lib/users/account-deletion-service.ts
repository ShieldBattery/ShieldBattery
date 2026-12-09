import { randomBytes, randomInt, randomUUID } from 'node:crypto'
import { singleton } from 'tsyringe'
import { resolveTranslationLanguage, TranslationLanguage } from '../../../common/i18n'
import { ACCOUNT_DELETION_GRACE_DAYS } from '../../../common/users/account-deletion'
import { SelfUser } from '../../../common/users/sb-user'
import { SbUserId } from '../../../common/users/sb-user-id'
import { UserErrorCode } from '../../../common/users/user-network'
import { DbClient, withDbClient } from '../db'
import transact from '../db/transaction'
import { deleteFile } from '../files'
import logger from '../logging/logger'
import { sendMailTemplate } from '../mail/mailer'
import { SessionTerminator } from '../session/session-terminator'
import { Clock } from '../time/clock'
import { deleteTwitchConnection } from '../twitch/twitch-connection-models'
import {
  cancelPendingAccountDeletion,
  findDueAccountDeletions,
  findPurgeableDeletedAccounts,
  getAccountDeletion,
  lockPendingAccountDeletion,
  markAccountDeletionFinalized,
  markDeletedAccountRecordsPurged,
  scheduleAccountDeletion,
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

/** How many due deletions are finalized per run of the job. */
const FINALIZE_BATCH_SIZE = 50
/** How many deleted accounts have their records purged per run of the job. */
const PURGE_BATCH_SIZE = 500

const DELETED_NAME_PREFIX = 'DELETED_'
const DELETED_NAME_CHARS = 'abcdefghijklmnopqrstuvwxyz0123456789'
const DELETED_NAME_RANDOM_LENGTH = 7

/** Returns a placeholder display name for a deleted account, e.g. `DELETED_e43221e`. */
export function generateDeletedAccountName(): string {
  let name = DELETED_NAME_PREFIX
  for (let i = 0; i < DELETED_NAME_RANDOM_LENGTH; i++) {
    name += DELETED_NAME_CHARS[randomInt(DELETED_NAME_CHARS.length)]
  }
  return name
}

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

/** What an account's deletion means for a login with correct credentials. */
export type DeletionLoginCheck =
  /** The account has no pending deletion (or had one, which the login canceled). */
  | { kind: 'allowed' }
  /** The account is scheduled for deletion and the login didn't ask to cancel it. */
  | { kind: 'pending'; scheduledFor: Date }
  /** The account was deleted while the login was being processed. */
  | { kind: 'deleted' }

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
 * Replaces the identifying data of the account of `userId` and removes the records that hold its
 * email address, if its deletion is still pending. Runs as its own transaction on `client`. Returns
 * the account's previous avatar path (to delete once committed), or `undefined` if the deletion was
 * canceled or finalized already.
 */
async function finalizeDeletion(
  userId: SbUserId,
  now: Date,
  client: DbClient,
): Promise<{ previousAvatarPath?: string } | undefined> {
  // Hashing is slow, so it's done before the deletion row is locked. The random password is base64
  // encoded because bcrypt stops reading its input at a NUL byte. It's discarded, so no password can
  // ever match the hash.
  const passwordHash = await hashPassword(randomBytes(32).toString('base64'))

  return await transact(async tx => {
    // Holding this lock keeps a login from canceling the deletion while it is finalized. A login
    // that already canceled it has deleted the row, so nothing is found.
    if (!(await lockPendingAccountDeletion(userId, tx))) {
      return undefined
    }

    const result = await anonymizeDeletedUser(
      {
        userId,
        generateName: generateDeletedAccountName,
        email: generateDeletedAccountEmail(),
        passwordHash,
      },
      tx,
    )
    if (!result) {
      throw new Error(`User ${userId} has a pending account deletion but no account`)
    }
    await deleteEmailVerificationsForUser(userId, tx)
    await deletePasswordResetsForUser(userId, tx)
    await deleteTwitchConnection(userId, tx)
    await markAccountDeletionFinalized(userId, now, tx)

    return result
  }, client)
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
  ) {}

  /**
   * Schedules the deletion of a user's account, after checking that `password` is the account's
   * password, and ends all of the user's sessions. Returns when the account will be deleted.
   */
  async requestDeletion(userId: SbUserId, password: string): Promise<Date> {
    if (!(await checkUserPassword(userId, password))) {
      throw new UserApiError(UserErrorCode.InvalidCredentials, 'Incorrect password')
    }

    const now = this.clock.now()
    const { deletion, created } = await scheduleAccountDeletion({
      userId,
      requestedAt: new Date(now),
      scheduledFor: new Date(now + ACCOUNT_DELETION_GRACE_MILLIS),
    })
    if (created) {
      await sendScheduledEmail(userId, deletion.scheduledFor)
    }

    await this.sessionTerminator.terminateAllSessions([userId])

    return deletion.scheduledFor
  }

  /**
   * Checks a login with correct credentials against any deletion of the account. If the deletion
   * is pending and `cancelDeletion` is set, the deletion is canceled and the login is allowed.
   */
  async checkLogin(user: SelfUser, cancelDeletion: boolean): Promise<DeletionLoginCheck> {
    const deletion = await getAccountDeletion(user.id)
    if (!deletion) {
      return { kind: 'allowed' }
    } else if (deletion.finalizedAt) {
      return { kind: 'deleted' }
    } else if (!cancelDeletion) {
      return { kind: 'pending', scheduledFor: deletion.scheduledFor }
    }

    if (await cancelPendingAccountDeletion(user.id)) {
      await sendCanceledEmail(user)
      return { kind: 'allowed' }
    }

    // Nothing was canceled, so the deletion was either canceled by a concurrent login or finalized
    // since it was read above.
    return (await getAccountDeletion(user.id))?.finalizedAt
      ? { kind: 'deleted' }
      : { kind: 'allowed' }
  }

  /** Finalizes pending deletions that are due, returning how many were finalized. */
  async finalizeDueDeletions(): Promise<number> {
    const userIds = await findDueAccountDeletions(new Date(this.clock.now()), FINALIZE_BATCH_SIZE)
    if (!userIds.length) {
      return 0
    }

    const finalized: Array<{ userId: SbUserId; previousAvatarPath?: string }> = []
    await withDbClient(async client => {
      for (const userId of userIds) {
        try {
          const result = await finalizeDeletion(userId, new Date(this.clock.now()), client)
          if (result) {
            finalized.push({ userId, ...result })
          }
        } catch (err) {
          logger.error({ err, userId }, 'failed to finalize account deletion')
        }
      }
    })

    for (const { userId, previousAvatarPath } of finalized) {
      await this.cleanUpFinalizedDeletion(userId, previousAvatarPath)
    }

    return finalized.length
  }

  /**
   * Removes the name change history and IP records of deleted accounts once they are past their
   * retention (see `DELETED_ACCOUNT_RECORD_RETENTION_MILLIS`), returning how many accounts had
   * their records removed.
   */
  async purgeDeletedAccountRecords(): Promise<number> {
    const now = this.clock.now()
    const cutoff = new Date(now - DELETED_ACCOUNT_RECORD_RETENTION_MILLIS)

    return await transact(async client => {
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
  }

  /** Best-effort follow-up to a committed finalization. */
  private async cleanUpFinalizedDeletion(
    userId: SbUserId,
    previousAvatarPath: string | undefined,
  ): Promise<void> {
    logger.info({ userId }, 'finalized account deletion')

    if (previousAvatarPath) {
      deleteFile(previousAvatarPath).catch(err =>
        logger.error({ err, userId }, 'error deleting avatar file of deleted account'),
      )
    }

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
