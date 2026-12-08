import { SbChannelId } from '../../../common/chat'
import { SbUserId } from '../../../common/users/sb-user-id'
import {
  DELETED_MESSAGE_COPY_RETENTION_DAYS,
  isStaffActionKind,
  StaffAction,
} from '../../../common/users/staff-actions'
import db, { DbClient } from '../db'
import { sql } from '../db/sql'
import { Dbify } from '../db/types'

/**
 * A staff action to record, before the database has given it an ID and a time. The kind decides
 * which references and details it carries.
 */
export type NewStaffAction = StaffAction extends infer A
  ? A extends StaffAction
    ? Omit<A, 'id' | 'createdAt'>
    : never
  : never

/**
 * Records a staff action. `client` is required so that the record is always written in the same
 * transaction as the action it records: if writing it fails, the action fails with it.
 */
export async function recordStaffAction(action: NewStaffAction, client: DbClient): Promise<void> {
  await client.query(sql`
    INSERT INTO staff_actions
      (kind, actor_id, target_user_id, channel_id, game_id, message_id, reason, details)
    VALUES (
      ${action.kind},
      ${action.actorId ?? null},
      ${action.targetUserId ?? null},
      ${action.channelId ?? null},
      ${action.gameId ?? null},
      ${action.messageId ?? null},
      ${action.reason ?? null},
      ${JSON.stringify(action.details)}::jsonb
    )
  `)
}

/**
 * Clears the copies of deleted chat messages that are older than
 * `DELETED_MESSAGE_COPY_RETENTION_DAYS`, keeping the actions themselves. Returns how many copies
 * were cleared.
 */
export async function clearExpiredDeletedMessageCopies(withClient?: DbClient): Promise<number> {
  const { client, done } = await db(withClient)
  try {
    // The kind is written out rather than passed as a parameter so the planner can match the
    // conditions to the partial index that covers them.
    const result = await client.query(sql`
      UPDATE staff_actions
      SET details = details - 'message'
      WHERE kind = 'chatMessageDelete'
        AND details ? 'message'
        AND created_at < now() - make_interval(days => ${DELETED_MESSAGE_COPY_RETENTION_DAYS})
    `)
    return result.rowCount ?? 0
  } finally {
    done()
  }
}

interface StaffActionRow {
  id: string
  kind: string
  actorId?: SbUserId
  targetUserId?: SbUserId
  channelId?: SbChannelId
  gameId?: string
  messageId?: string
  reason?: string
  details: Record<string, unknown>
  createdAt: Date
}

export type DbStaffActionRow = Dbify<StaffActionRow>

/**
 * Converts a stored action to its shared shape, or returns `undefined` for a kind this code doesn't
 * know (one written by a newer server).
 */
export function toStaffAction(row: DbStaffActionRow): StaffAction | undefined {
  if (!isStaffActionKind(row.kind)) {
    return undefined
  }

  // The kind, references and details were written together by `recordStaffAction` (or its
  // server-rs equivalent), so they agree with each other.
  return {
    id: row.id,
    kind: row.kind,
    actorId: row.actor_id ?? undefined,
    targetUserId: row.target_user_id ?? undefined,
    channelId: row.channel_id ?? undefined,
    gameId: row.game_id ?? undefined,
    messageId: row.message_id ?? undefined,
    reason: row.reason ?? undefined,
    details: row.details,
    createdAt: Number(row.created_at),
  } as StaffAction
}

/**
 * Returns the newest `limit` staff actions taken on `userId` (newest first), along with how many
 * there are in all.
 */
export async function getStaffActionsForUser(
  userId: SbUserId,
  { limit }: { limit: number },
  withClient?: DbClient,
): Promise<{ actions: StaffAction[]; total: number }> {
  const { client, done } = await db(withClient)
  try {
    const result = await client.query<DbStaffActionRow & { total: string }>(sql`
      SELECT id, kind, actor_id, target_user_id, channel_id, game_id, message_id, reason, details,
        created_at, count(*) OVER () AS total
      FROM staff_actions
      WHERE target_user_id = ${userId}
      ORDER BY created_at DESC, id DESC
      LIMIT ${limit}
    `)

    return {
      actions: result.rows.flatMap(row => toStaffAction(row) ?? []),
      total: result.rows.length ? Number(result.rows[0].total) : 0,
    }
  } finally {
    done()
  }
}
