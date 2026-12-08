import {
  StoredGameReportReason,
  StoredGameReportResolution,
} from '../../../common/punishment-context'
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

export interface GameReportSummary {
  id: string
  reason: StoredGameReportReason
  createdAt: Date
  /** The reporter for a report against a player, the reported player for a report a player filed. */
  otherUserId: SbUserId
  resolution?: StoredGameReportResolution
  resolverId?: SbUserId
  resolutionNotes?: string
}

interface DbGameReportSummary {
  id: string
  reason: StoredGameReportReason
  created_at: Date
  other_user_id: SbUserId
  resolution: StoredGameReportResolution | null
  resolver_id: SbUserId | null
  resolution_notes: string | null
}

function toGameReportSummary(row: DbGameReportSummary): GameReportSummary {
  return {
    id: row.id,
    reason: row.reason,
    createdAt: row.created_at,
    otherUserId: row.other_user_id,
    resolution: row.resolution ?? undefined,
    resolverId: row.resolver_id ?? undefined,
    resolutionNotes: row.resolution_notes ?? undefined,
  }
}

/**
 * Returns the newest reports filed against `userId` that were created at or after `since` (when
 * given) and before `before`, newest first. Reports are placed by when they were created, whatever
 * their resolution is now.
 */
export async function listReportsAgainstUser(
  { userId, since, before, limit }: { userId: SbUserId; since?: Date; before: Date; limit: number },
  client: DbClient,
): Promise<GameReportSummary[]> {
  const result = await client.query<DbGameReportSummary>(sql`
    SELECT id, reason, created_at, reporter_id AS other_user_id, resolution, resolver_id,
      resolution_notes
    FROM game_reports
    WHERE reported_user_id = ${userId} AND created_at < ${before}
      ${since !== undefined ? sql`AND created_at >= ${since}` : sql``}
    ORDER BY created_at DESC
    LIMIT ${limit}
  `)
  return result.rows.map(toGameReportSummary)
}

/**
 * Counts the reports filed against `userId` in the same window as `listReportsAgainstUser`, per
 * reason and resolution (`undefined` for pending reports).
 */
export async function countReportsAgainstUser(
  { userId, since, before }: { userId: SbUserId; since?: Date; before: Date },
  client: DbClient,
): Promise<
  Array<{
    reason: StoredGameReportReason
    resolution: StoredGameReportResolution | undefined
    count: number
  }>
> {
  const result = await client.query<{
    reason: StoredGameReportReason
    resolution: StoredGameReportResolution | null
    count: number
  }>(sql`
    SELECT reason, resolution, count(*)::int AS count
    FROM game_reports
    WHERE reported_user_id = ${userId} AND created_at < ${before}
      ${since !== undefined ? sql`AND created_at >= ${since}` : sql``}
    GROUP BY reason, resolution
  `)
  return result.rows.map(row => ({
    reason: row.reason,
    resolution: row.resolution ?? undefined,
    count: row.count,
  }))
}

/**
 * Returns the newest reports `userId` filed that were resolved as abusive and created in the same
 * window as `listReportsAgainstUser`, newest first, along with how many there are in all (not just
 * in the `limit` returned).
 */
export async function listAbusiveReportsFiledByUser(
  { userId, since, before, limit }: { userId: SbUserId; since?: Date; before: Date; limit: number },
  client: DbClient,
): Promise<{ total: number; rows: GameReportSummary[] }> {
  const result = await client.query<DbGameReportSummary & { total: string }>(sql`
    SELECT id, reason, created_at, reported_user_id AS other_user_id, resolution, resolver_id,
      resolution_notes, count(*) OVER () AS total
    FROM game_reports
    WHERE reporter_id = ${userId} AND resolution = 'abusive' AND created_at < ${before}
      ${since !== undefined ? sql`AND created_at >= ${since}` : sql``}
    ORDER BY created_at DESC
    LIMIT ${limit}
  `)
  return {
    total: result.rows.length ? Number(result.rows[0].total) : 0,
    rows: result.rows.map(toGameReportSummary),
  }
}
