import { SbUserId } from '../../../common/users/sb-user-id'
import db, { DbClient } from '../db'
import { sql } from '../db/sql'
import transact from '../db/transaction'
import { getActiveUserBan } from './ban-models'
import { isDisposableEmail } from './disposable-email'
import { banVerifiedEmails, isEmailBanned } from './email-bans'

export async function addEmailVerificationCode(
  {
    userId,
    email,
    code,
    ip,
  }: {
    userId: SbUserId
    email: string
    code: string
    ip: string
  },
  withClient?: DbClient,
): Promise<void> {
  const { client, done } = await db(withClient)
  try {
    await client.query(sql`
      INSERT INTO email_verifications
      (user_id, email, verification_code, request_ip)
      VALUES (${userId}, ${email}, ${code}, ${ip})
    `)
  } finally {
    done()
  }
}

export async function getEmailVerificationsCount(
  { id, email }: { id: SbUserId; email: string },
  withClient?: DbClient,
): Promise<number> {
  const { client, done } = await db(withClient)
  try {
    const result = await client.query<{ count: string }>(sql`
      SELECT COUNT(*) AS count
      FROM email_verifications
      WHERE user_id = ${id} AND email = ${email}
    `)

    return Number(result.rows[0].count)
  } finally {
    done()
  }
}

export type ConsumeEmailVerificationResult = 'verified' | 'invalidCode' | 'emailBanned'

/** Thrown inside the verification transaction to roll it back when the address is banned. */
class EmailBannedRollback extends Error {}

/**
 * Marks the user's current email verified if `code` matches an unexpired, unused verification for
 * it. The address being verified is checked against email bans in the same transaction, and a
 * banned address leaves both the user's `email_verified` flag and the code untouched. If the
 * account itself is banned by the time its row can be updated, the address is verified and that
 * ban is applied to it.
 */
export async function consumeEmailVerificationCode({
  userId,
  code,
}: {
  userId: SbUserId
  code: string
}): Promise<ConsumeEmailVerificationResult> {
  try {
    return await transact(async (client): Promise<ConsumeEmailVerificationResult> => {
      // TODO(tec27): If we save an audit of these changes at some point, we'd only want to update
      // accounts that aren't already marked verified.
      const result = await client.query<{ email: string }>(sql`
        UPDATE users u
        SET email_verified = TRUE
        FROM email_verifications ev
        WHERE
          ev.user_id = u.id AND
          ev.email = u.email AND
          ev.user_id = ${userId} AND
          ev.verification_code = ${code} AND
          ev.request_time > (NOW() - INTERVAL '2 DAYS') AND
          ev.exhausted = FALSE
        RETURNING u.email
      `)
      if (!result.rowCount) {
        return 'invalidCode'
      }

      const { email } = result.rows[0]
      if (isDisposableEmail(email) || (await isEmailBanned(email, client))) {
        throw new EmailBannedRollback()
      }

      await client.query(sql`
        UPDATE email_verifications
        SET exhausted = TRUE
        WHERE
          user_id = ${userId} AND
          verification_code = ${code};
      `)

      // The update above holds the user's row, which a ban locks before it reads the account's
      // verified addresses. A ban that got there first has committed without this address, so it
      // is applied here. One that comes later waits for this transaction and reads the address
      // itself.
      const activeBan = await getActiveUserBan(userId, client)
      if (activeBan) {
        await banVerifiedEmails(
          { users: [userId], timeBanned: activeBan.startTime, bannedUntil: activeBan.endTime },
          client,
        )
      }

      return 'verified'
    })
  } catch (err) {
    if (err instanceof EmailBannedRollback) {
      return 'emailBanned'
    }
    throw err
  }
}

/** Deletes every email verification code (and the address and IP it was requested with) of a user. */
export async function deleteEmailVerificationsForUser(
  userId: SbUserId,
  withClient?: DbClient,
): Promise<void> {
  const { client, done } = await db(withClient)
  try {
    await client.query(sql`
      DELETE FROM email_verifications
      WHERE user_id = ${userId}
    `)
  } finally {
    done()
  }
}
