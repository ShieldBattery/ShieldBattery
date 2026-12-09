import { SbUserId } from '../../../common/users/sb-user-id'
import db, { DbClient } from '../db'
import { sql } from '../db/sql'

/**
 * Removes the link between a user and their Twitch account, if they have one. Deleting the row is
 * all that's needed: server-rs (which manages these links) deletes EventSub subscriptions for Twitch
 * accounts no longer linked to any user when it reconciles them, and drops live stream entries for
 * users without a link when it refreshes them.
 */
export async function deleteTwitchConnection(
  userId: SbUserId,
  withClient?: DbClient,
): Promise<void> {
  const { client, done } = await db(withClient)
  try {
    await client.query(sql`
      DELETE FROM twitch_connections
      WHERE user_id = ${userId}
    `)
  } finally {
    done()
  }
}
