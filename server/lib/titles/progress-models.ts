import {
  combineProgress,
  isProgressMetric,
  ProgressMetric,
  ProgressValues,
} from '../../../common/progress'
import { SbUserId } from '../../../common/users/sb-user-id'
import { DbClient } from '../db'
import { sql, sqlConcat } from '../db/sql'

/** What recording some observations did to one user's progress. */
export interface ProgressChange {
  userId: SbUserId
  /** The user's progress before the observations were recorded. */
  before: ProgressValues
  /** The user's progress with the observations recorded. */
  after: ProgressValues
  /** The metrics whose values differ between `before` and `after`. */
  changed: ProgressMetric[]
}

/**
 * Locks the progress rows of the given users until the transaction ends, and returns their
 * progress. Users without a row are left out. Rows are locked in user ID order, so transactions
 * that record progress for some of the same users can't deadlock on these rows.
 */
async function lockUserProgress(
  client: DbClient,
  userIds: ReadonlyArray<SbUserId>,
): Promise<Map<SbUserId, ProgressValues>> {
  const result = await client.query<{ user_id: SbUserId; metrics: ProgressValues }>(sql`
    SELECT user_id, metrics
    FROM user_progress
    WHERE user_id = ANY (${userIds})
    ORDER BY user_id
    FOR UPDATE
  `)
  return new Map(result.rows.map(r => [r.user_id, r.metrics]))
}

/**
 * Records observations of users' progress metrics, combining each with the value already stored by
 * its metric's kind (see `PROGRESS_METRICS`). Must be called within a transaction: each user's
 * progress stays locked until it ends, so concurrent recordings for a user are applied one after
 * the other.
 *
 * @returns what changed for each user whose progress did
 */
export async function recordProgressObservations(
  client: DbClient,
  observations: ReadonlyMap<SbUserId, Readonly<ProgressValues>>,
): Promise<ProgressChange[]> {
  const userIds = Array.from(observations.keys()).sort((a, b) => a - b)
  if (!userIds.length) {
    return []
  }

  const stored = await lockUserProgress(client, userIds)
  const missing = userIds.filter(id => !stored.has(id))
  if (missing.length) {
    await client.query(sql`
      INSERT INTO user_progress (user_id)
      SELECT unnest(${missing}::integer[])
      ON CONFLICT (user_id) DO NOTHING
    `)
    for (const [userId, metrics] of await lockUserProgress(client, missing)) {
      stored.set(userId, metrics)
    }
  }

  const changes: ProgressChange[] = []
  const patches = []
  for (const userId of userIds) {
    const before = stored.get(userId)
    if (!before) {
      // The user doesn't exist (anymore), so there was no row to create or lock.
      continue
    }

    const patch = combineProgress(before, observations.get(userId)!)
    const changed = Object.keys(patch).filter(isProgressMetric)
    if (changed.length) {
      changes.push({ userId, before, after: { ...before, ...patch }, changed })
      patches.push(sql`(${userId}::integer, ${JSON.stringify(patch)}::jsonb)`)
    }
  }

  if (patches.length) {
    await client.query(sql`
      UPDATE user_progress p
      SET metrics = p.metrics || v.patch
      FROM (VALUES ${sqlConcat(', ', patches)}) AS v (user_id, patch)
      WHERE p.user_id = v.user_id
    `)
  }

  return changes
}

/** Returns a user's progress, which is empty if none has been recorded for them. */
export async function getUserProgress(client: DbClient, userId: SbUserId): Promise<ProgressValues> {
  const result = await client.query<{ metrics: ProgressValues }>(sql`
    SELECT metrics FROM user_progress WHERE user_id = ${userId}
  `)
  return result.rows[0]?.metrics ?? {}
}

/**
 * Returns the progress of up to `limit` users, in user ID order, starting after `afterUserId`. This
 * is for walking every user's progress in batches.
 */
export async function getProgressBatch(
  client: DbClient,
  afterUserId: SbUserId | undefined,
  limit: number,
): Promise<Array<{ userId: SbUserId; progress: ProgressValues }>> {
  const result = await client.query<{ user_id: SbUserId; metrics: ProgressValues }>(sql`
    SELECT user_id, metrics
    FROM user_progress
    WHERE user_id > ${afterUserId ?? 0}
    ORDER BY user_id
    LIMIT ${limit}
  `)
  return result.rows.map(r => ({ userId: r.user_id, progress: r.metrics }))
}
