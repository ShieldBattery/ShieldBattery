import { SbUserId } from '../../../common/users/sb-user-id'
import db, { DbClient } from '../db'
import { sql } from '../db/sql'
import { Dbify } from '../db/types'
import { hashNormalizedEmail } from './email-normalization'

interface VerifiedEmail {
  userId: SbUserId
  email: string
}

/**
 * Returns every email address the given users have verified: their current address if it is
 * verified, plus any address they completed a verification for. Unverified addresses are never
 * included, since whoever typed one may not own it.
 */
export async function findVerifiedEmails(
  users: ReadonlyArray<SbUserId>,
  withClient?: DbClient,
): Promise<VerifiedEmail[]> {
  const { client, done } = await db(withClient)
  try {
    const result = await client.query<Dbify<VerifiedEmail>>(sql`
      SELECT id AS user_id, email
      FROM users
      WHERE id = ANY(${users}) AND email_verified
      UNION
      SELECT user_id, email
      FROM email_verifications
      WHERE user_id = ANY(${users}) AND exhausted
      ORDER BY user_id
    `)
    return result.rows.map(row => ({ userId: row.user_id, email: row.email }))
  } finally {
    done()
  }
}

interface EmailBanKey {
  hash: Buffer
  userId: SbUserId
}

/**
 * Returns the normalized hash of each address the given users have verified, once per user that
 * verified it. Two users who verified the same address (or addresses that normalize the same way)
 * each get their own entry.
 */
async function findVerifiedEmailHashes(
  users: ReadonlyArray<SbUserId>,
  client: DbClient,
): Promise<EmailBanKey[]> {
  const keys = new Map<string, EmailBanKey>()
  for (const { userId, email } of await findVerifiedEmails(users, client)) {
    const hash = hashNormalizedEmail(email)
    const key = `${userId}:${hash.toString('hex')}`
    if (!keys.has(key)) {
      keys.set(key, { hash, userId })
    }
  }
  return Array.from(keys.values())
}

/**
 * Locks the given users' rows until the transaction ends. Verifying an address updates the
 * verifying user's row and holds it until that address's own ban is settled, so with this lock
 * held a verification has either committed already, and the statements that follow see what it
 * wrote, or it waits and sees what this transaction committed.
 */
async function lockUsersAgainstVerification(
  users: ReadonlyArray<SbUserId>,
  transaction: DbClient,
): Promise<void> {
  await transaction.query(sql`
    SELECT id FROM users WHERE id = ANY(${users}) ORDER BY id FOR NO KEY UPDATE
  `)
}

/**
 * Bans every address the given users have verified until `bannedUntil`. Each user's ban on an
 * address is recorded separately, and a user's existing ban on an address keeps whichever end time
 * is later.
 *
 * `transaction` must be the open transaction that bans the users (or that found them banned): an
 * address one of them is verifying at the same moment gets its ban from that verification, which
 * waits for this transaction and then finds the account banned.
 */
export async function banVerifiedEmails(
  {
    users,
    timeBanned = new Date(),
    bannedUntil,
  }: {
    users: ReadonlyArray<SbUserId>
    timeBanned?: Date
    bannedUntil: Date
  },
  transaction: DbClient,
): Promise<void> {
  await lockUsersAgainstVerification(users, transaction)
  const keys = await findVerifiedEmailHashes(users, transaction)
  if (!keys.length) {
    return
  }

  await transaction.query(sql`
    INSERT INTO email_bans AS eb (email_hash, user_id, time_banned, banned_until)
    SELECT email_hash, user_id, ${timeBanned}::timestamptz, ${bannedUntil}::timestamptz
    FROM UNNEST(
      ${keys.map(k => k.hash)}::bytea[],
      ${keys.map(k => k.userId)}::int4[]
    ) AS t(email_hash, user_id)
    ON CONFLICT (email_hash, user_id)
    DO UPDATE SET banned_until = GREATEST(eb.banned_until, EXCLUDED.banned_until)
  `)
}

/**
 * Expires every active email ban that came from the given users. Bans that other accounts placed on
 * the same addresses are left in place. Returns the number of email bans that were expired.
 *
 * `transaction` must be the open transaction that unbans the users, so that an address one of them
 * is verifying at the same moment either had its ban recorded before this runs, and is expired
 * here, or is verified after the account is no longer banned.
 */
export async function liftEmailBans(
  { users, now = new Date() }: { users: ReadonlyArray<SbUserId>; now?: Date },
  transaction: DbClient,
): Promise<number> {
  await lockUsersAgainstVerification(users, transaction)
  const result = await transaction.query(sql`
    UPDATE email_bans
    SET banned_until = ${now}
    WHERE user_id = ANY(${users}) AND banned_until > ${now}
  `)
  return result.rowCount ?? 0
}

/**
 * Returns whether `email`, or another address that normalizes the same way, is banned, meaning any
 * account's ban on it is still active.
 */
export async function isEmailBanned(email: string, withClient?: DbClient): Promise<boolean> {
  const { client, done } = await db(withClient)
  try {
    const result = await client.query<{ banned: boolean }>(sql`
      SELECT EXISTS (
        SELECT 1
        FROM email_bans
        WHERE email_hash = ${hashNormalizedEmail(email)} AND banned_until > NOW()
      ) AS banned
    `)
    return result.rows[0].banned
  } finally {
    done()
  }
}

/** Cleans up any email bans that expired before `olderThan`. */
export async function cleanupOldEmailBans(olderThan: Date, withClient?: DbClient): Promise<number> {
  const { client, done } = await db(withClient)
  try {
    const result = await client.query(sql`
      DELETE FROM email_bans
      WHERE banned_until < ${olderThan}
    `)
    return result.rowCount ?? 0
  } finally {
    done()
  }
}
