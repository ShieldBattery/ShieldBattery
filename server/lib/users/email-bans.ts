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

/** Returns the distinct normalized hashes of the given users' verified addresses. */
async function findVerifiedEmailHashes(
  users: ReadonlyArray<SbUserId>,
  client: DbClient,
): Promise<Map<string, { hash: Buffer; userId: SbUserId }>> {
  const hashes = new Map<string, { hash: Buffer; userId: SbUserId }>()
  for (const { userId, email } of await findVerifiedEmails(users, client)) {
    const hash = hashNormalizedEmail(email)
    const key = hash.toString('hex')
    if (!hashes.has(key)) {
      hashes.set(key, { hash, userId })
    }
  }
  return hashes
}

/**
 * Bans every address the given users have verified until `bannedUntil`. An address that is already
 * banned keeps whichever ban ends later.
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
  withClient?: DbClient,
): Promise<void> {
  const { client, done } = await db(withClient)
  try {
    const hashes = Array.from((await findVerifiedEmailHashes(users, client)).values())
    if (!hashes.length) {
      return
    }

    await client.query(sql`
      INSERT INTO email_bans AS eb (email_hash, time_banned, banned_until, first_user_id)
      SELECT email_hash, ${timeBanned}::timestamptz, ${bannedUntil}::timestamptz, first_user_id
      FROM UNNEST(
        ${hashes.map(h => h.hash)}::bytea[],
        ${hashes.map(h => h.userId)}::int4[]
      ) AS t(email_hash, first_user_id)
      ON CONFLICT (email_hash)
      DO UPDATE SET banned_until = GREATEST(eb.banned_until, EXCLUDED.banned_until)
    `)
  } finally {
    done()
  }
}

/**
 * Expires every active ban on an address the given users have verified. Returns the number of
 * email bans that were expired.
 */
export async function liftEmailBans(
  { users, now = new Date() }: { users: ReadonlyArray<SbUserId>; now?: Date },
  withClient?: DbClient,
): Promise<number> {
  const { client, done } = await db(withClient)
  try {
    const hashes = Array.from((await findVerifiedEmailHashes(users, client)).values())
    if (!hashes.length) {
      return 0
    }

    const result = await client.query(sql`
      UPDATE email_bans
      SET banned_until = ${now}
      WHERE banned_until > ${now}
      AND email_hash = ANY(${hashes.map(h => h.hash)}::bytea[])
    `)
    return result.rowCount ?? 0
  } finally {
    done()
  }
}

/** Returns whether `email`, or another address that normalizes the same way, is banned. */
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
