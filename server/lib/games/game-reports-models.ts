import { SbUserId } from '../../../common/users/sb-user-id'
import db, { DbClient } from '../db'
import { sql } from '../db/sql'

/**
 * Returns the creation times of unresolved game reports created at or after `since`, newest first.
 * The `game_reports` table is owned by server-rs; this is a read-only query for the admin report
 * counts, which Node pushes to admins.
 */
export async function listRecentUnresolvedGameReportTimes(
  { since, limit }: { since: Date; limit: number },
  withClient?: DbClient,
): Promise<Date[]> {
  const { client, done } = await db(withClient)
  try {
    const result = await client.query<{ created_at: Date }>(sql`
      SELECT created_at
      FROM game_reports
      WHERE resolved_at IS NULL AND created_at >= ${since}
      ORDER BY created_at DESC
      LIMIT ${limit}
    `)
    return result.rows.map(row => row.created_at)
  } finally {
    done()
  }
}

/**
 * Returns the game a report was filed in if the report exists and involves `userId` as either its
 * reporter or its reported player. The row is locked against deletion until the transaction ends,
 * so a reference stored by the same transaction can't be invalidated before it commits. The
 * `game_reports` table is owned by server-rs; this only reads it.
 */
export async function lockGameReportInvolvingUser(
  { gameReportId, userId }: { gameReportId: string; userId: SbUserId },
  client: DbClient,
): Promise<{ gameId: string } | undefined> {
  const result = await client.query<{ game_id: string }>(sql`
    SELECT game_id
    FROM game_reports
    WHERE id = ${gameReportId}::uuid AND (reporter_id = ${userId} OR reported_user_id = ${userId})
    FOR KEY SHARE
  `)
  return result.rows.length ? { gameId: result.rows[0].game_id } : undefined
}
