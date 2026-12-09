import { SbUserId } from '../../../common/users/sb-user-id'
import db, { DbClient } from '../db'
import { sql } from '../db/sql'
import { Dbify } from '../db/types'
import logger from '../logging/logger'

/**
 * A request by a user to delete their own account. Pending until `finalizedAt` is set, after which
 * the account is deleted for good.
 */
export interface AccountDeletion {
  userId: SbUserId
  requestedAt: Date
  /** When the deletion is finalized, unless it is canceled first. */
  scheduledFor: Date
  finalizedAt?: Date
  /** When the account's name change history and IP records were removed. */
  recordsPurgedAt?: Date
}

type DbAccountDeletion = Dbify<AccountDeletion>

function fromDbAccountDeletion(row: DbAccountDeletion): AccountDeletion {
  return {
    userId: row.user_id,
    requestedAt: row.requested_at,
    scheduledFor: row.scheduled_for,
    finalizedAt: row.finalized_at ?? undefined,
    recordsPurgedAt: row.records_purged_at ?? undefined,
  }
}

// Advisory lock namespace. It must stay distinct from the ones in `identifier-locks.ts`, which are
// keyed by user ID in the same way.
const ACCOUNT_DELETION_REQUEST_LOCK = 17328515

/**
 * Runs `run` once no other deletion request for a user's account is being handled, keeping any
 * later ones waiting until it settles. Returns what `run` returns.
 *
 * `run` is given the connection that holds the lock and must do all of its database work on it:
 * checking out a second connection while holding this one can leave every connection in the pool
 * held by a request that is waiting for another. The connection is not in a transaction, so each
 * statement `run` makes takes effect, and is seen by other connections, as soon as it completes.
 */
export async function withAccountDeletionRequestLock<T>(
  userId: SbUserId,
  run: (client: DbClient) => Promise<T>,
): Promise<T> {
  const { client, done } = await db()
  try {
    // The lock belongs to the connection rather than to a transaction, so it has to be released
    // explicitly below.
    await client.query(sql`SELECT pg_advisory_lock(${ACCOUNT_DELETION_REQUEST_LOCK}, ${userId})`)
    return await run(client)
  } finally {
    let released = false
    try {
      await client.query(
        sql`SELECT pg_advisory_unlock(${ACCOUNT_DELETION_REQUEST_LOCK}, ${userId})`,
      )
      released = true
    } catch (err) {
      logger.error({ err, userId }, 'failed to release account deletion request lock')
    }
    // A connection that may still hold the lock is closed instead of returned to the pool, which
    // releases the lock. Whatever `run` did stands either way.
    done(!released)
  }
}

/**
 * Schedules a user's account to be deleted at `scheduledFor`. If the account already has a deletion
 * (pending or finalized), that one is returned unchanged, with `created` false.
 */
export async function scheduleAccountDeletion(
  {
    userId,
    requestedAt,
    scheduledFor,
  }: { userId: SbUserId; requestedAt: Date; scheduledFor: Date },
  withClient?: DbClient,
): Promise<{ deletion: AccountDeletion; created: boolean }> {
  const { client, done } = await db(withClient)
  try {
    const result = await client.query<DbAccountDeletion>(sql`
      INSERT INTO account_deletions (user_id, requested_at, scheduled_for)
      VALUES (${userId}, ${requestedAt}, ${scheduledFor})
      ON CONFLICT (user_id) DO NOTHING
      RETURNING *
    `)
    if (result.rows.length) {
      return { deletion: fromDbAccountDeletion(result.rows[0]), created: true }
    }

    // A separate statement, so it also sees a row that a concurrent request committed after the
    // INSERT above started.
    const existing = await getAccountDeletion(userId, client)
    if (!existing) {
      throw new Error(`Failed to schedule deletion of account ${userId}`)
    }
    return { deletion: existing, created: false }
  } finally {
    done()
  }
}

/** Returns the deletion of a user's account, pending or finalized, if there is one. */
export async function getAccountDeletion(
  userId: SbUserId,
  withClient?: DbClient,
): Promise<AccountDeletion | undefined> {
  const { client, done } = await db(withClient)
  try {
    const result = await client.query<DbAccountDeletion>(sql`
      SELECT * FROM account_deletions
      WHERE user_id = ${userId}
    `)
    return result.rows.length ? fromDbAccountDeletion(result.rows[0]) : undefined
  } finally {
    done()
  }
}

/**
 * Returns whether a user's account has been deleted for good. An account whose deletion is still
 * pending is not deleted.
 */
export async function isAccountDeleted(userId: SbUserId, withClient?: DbClient): Promise<boolean> {
  const { client, done } = await db(withClient)
  try {
    const result = await client.query(sql`
      SELECT 1 FROM account_deletions
      WHERE user_id = ${userId} AND finalized_at IS NOT NULL
    `)
    return result.rows.length > 0
  } finally {
    done()
  }
}

/**
 * Cancels the pending deletion of a user's account, returning whether there was one to cancel. A
 * deletion that has been finalized can't be canceled.
 */
export async function cancelPendingAccountDeletion(
  userId: SbUserId,
  withClient?: DbClient,
): Promise<boolean> {
  const { client, done } = await db(withClient)
  try {
    const result = await client.query(sql`
      DELETE FROM account_deletions
      WHERE user_id = ${userId} AND finalized_at IS NULL
    `)
    return (result.rowCount ?? 0) > 0
  } finally {
    done()
  }
}

/**
 * Returns the users whose pending account deletions were scheduled for `now` or earlier, oldest
 * first, up to `limit` of them.
 */
export async function findDueAccountDeletions(
  now: Date,
  limit: number,
  withClient?: DbClient,
): Promise<SbUserId[]> {
  const { client, done } = await db(withClient)
  try {
    const result = await client.query<{ user_id: SbUserId }>(sql`
      SELECT user_id FROM account_deletions
      WHERE finalized_at IS NULL AND scheduled_for <= ${now}
      ORDER BY scheduled_for
      LIMIT ${limit}
    `)
    return result.rows.map(r => r.user_id)
  } finally {
    done()
  }
}

/**
 * Makes a user's pending account deletion due at `now`, if it wasn't already, returning whether the
 * account has a pending deletion. This cuts short the grace period the deletion was scheduled with.
 */
export async function makePendingAccountDeletionDue(
  userId: SbUserId,
  now: Date,
  withClient?: DbClient,
): Promise<boolean> {
  const { client, done } = await db(withClient)
  try {
    const result = await client.query(sql`
      UPDATE account_deletions
      SET scheduled_for = LEAST(scheduled_for, ${now})
      WHERE user_id = ${userId} AND finalized_at IS NULL
    `)
    return (result.rowCount ?? 0) > 0
  } finally {
    done()
  }
}

/**
 * Locks a user's pending account deletion for the rest of the current transaction if it is due at
 * `now`, returning it. Returns `undefined` if the account has no pending deletion (it was canceled
 * or already finalized) or has one that isn't due. Once this returns a deletion, it can't be
 * canceled until the transaction ends.
 *
 * The due time is checked on the locked row because the row may not be the one a caller saw
 * earlier: its owner can cancel that deletion and request another, which gets its own full grace
 * period.
 */
export async function lockDuePendingAccountDeletion(
  userId: SbUserId,
  now: Date,
  client: DbClient,
): Promise<AccountDeletion | undefined> {
  const result = await client.query<DbAccountDeletion>(sql`
    SELECT * FROM account_deletions
    WHERE user_id = ${userId} AND finalized_at IS NULL AND scheduled_for <= ${now}
    FOR UPDATE
  `)
  return result.rows.length ? fromDbAccountDeletion(result.rows[0]) : undefined
}

/** Marks a user's account deletion as finalized at `now`. */
export async function markAccountDeletionFinalized(
  userId: SbUserId,
  now: Date,
  withClient?: DbClient,
): Promise<void> {
  const { client, done } = await db(withClient)
  try {
    await client.query(sql`
      UPDATE account_deletions
      SET finalized_at = ${now}
      WHERE user_id = ${userId}
    `)
  } finally {
    done()
  }
}

/**
 * Returns up to `limit` deleted accounts whose name change history and IP records are due to be
 * removed: their deletion was finalized at `cutoff` or earlier, and none of their bans or
 * restrictions ends after `cutoff`. A ban or restriction that is still running (including a
 * permanent one) keeps the account's records, and one that was lifted early counts from when it was
 * lifted.
 */
export async function findPurgeableDeletedAccounts(
  cutoff: Date,
  limit: number,
  withClient?: DbClient,
): Promise<SbUserId[]> {
  const { client, done } = await db(withClient)
  try {
    // `user_bans` stores UTC times without a time zone, while `user_restrictions` and this table use
    // TIMESTAMPTZ. Comparing each column with the same JS date parameter (which is sent as UTC)
    // matches how the ban and restriction models compare times, without converting between the two.
    const result = await client.query<{ user_id: SbUserId }>(sql`
      SELECT ad.user_id FROM account_deletions ad
      WHERE ad.finalized_at IS NOT NULL
        AND ad.records_purged_at IS NULL
        AND ad.finalized_at <= ${cutoff}
        AND NOT EXISTS (
          SELECT 1 FROM user_bans b
          WHERE b.user_id = ad.user_id AND b.end_time > ${cutoff}
        )
        AND NOT EXISTS (
          SELECT 1 FROM user_restrictions r
          WHERE r.user_id = ad.user_id AND r.end_time > ${cutoff}
        )
      ORDER BY ad.finalized_at
      LIMIT ${limit}
    `)
    return result.rows.map(r => r.user_id)
  } finally {
    done()
  }
}

/** Marks the name change history and IP records of the specified deleted accounts as removed. */
export async function markDeletedAccountRecordsPurged(
  userIds: ReadonlyArray<SbUserId>,
  now: Date,
  withClient?: DbClient,
): Promise<void> {
  const { client, done } = await db(withClient)
  try {
    await client.query(sql`
      UPDATE account_deletions
      SET records_purged_at = ${now}
      WHERE user_id = ANY(${userIds})
    `)
  } finally {
    done()
  }
}

/** How many accounts are in each state of deletion. */
export interface AccountDeletionStateCounts {
  /** Deletions that have been requested and not yet finalized or canceled. */
  pending: number
  /** Pending deletions that were due more than the `overdueAfterMillis` given before `now`. */
  overdue: number
  /** Accounts whose deletion has been finalized. */
  deleted: number
}

/**
 * Counts accounts by the state of their deletion at `now`. A pending deletion is overdue once its
 * scheduled time is more than `overdueAfterMillis` in the past.
 */
export async function countAccountDeletionsByState(
  now: Date,
  overdueAfterMillis: number,
  withClient?: DbClient,
): Promise<AccountDeletionStateCounts> {
  const overdueCutoff = new Date(Number(now) - overdueAfterMillis)
  const { client, done } = await db(withClient)
  try {
    const result = await client.query<{ pending: number; overdue: number; deleted: number }>(sql`
      SELECT
        count(*) FILTER (WHERE finalized_at IS NULL)::int AS pending,
        count(*) FILTER (WHERE finalized_at IS NULL AND scheduled_for < ${overdueCutoff})::int
          AS overdue,
        count(*) FILTER (WHERE finalized_at IS NOT NULL)::int AS deleted
      FROM account_deletions
    `)
    const row = result.rows[0]
    return { pending: row.pending, overdue: row.overdue, deleted: row.deleted }
  } finally {
    done()
  }
}
