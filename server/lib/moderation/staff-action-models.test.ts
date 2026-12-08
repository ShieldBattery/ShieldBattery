/* eslint-disable eslint-core/camelcase -- the rows these tests return use database column names */
import { describe, expect, test, vi } from 'vitest'
import { makeSbChannelId } from '../../../common/chat'
import { makeSbUserId } from '../../../common/users/sb-user-id'
import {
  DELETED_MESSAGE_COPY_RETENTION_DAYS,
  StaffActionKind,
} from '../../../common/users/staff-actions'
import { DbClient } from '../db'
import {
  clearExpiredDeletedMessageCopies,
  DbStaffActionRow,
  getStaffActionsForUser,
  recordStaffAction,
  toStaffAction,
} from './staff-action-models'

const ACTOR = makeSbUserId(1)
const TARGET = makeSbUserId(7)
const CHANNEL_ID = makeSbChannelId(5)
const MESSAGE_ID = '0b7e8a3c-4a3e-4f43-9f43-5d9a4b0b2f10'
const DAY_MS = 24 * 60 * 60 * 1000
const NOW = Date.parse('2026-12-08T12:00:00.000Z')

function storedRow(overrides: Partial<DbStaffActionRow> = {}): DbStaffActionRow {
  return {
    id: 'action-1',
    kind: StaffActionKind.ChannelKick,
    actor_id: ACTOR,
    target_user_id: TARGET,
    channel_id: CHANNEL_ID,
    game_id: null,
    message_id: null,
    reason: 'spamming',
    details: { channelName: 'test' },
    created_at: new Date(NOW - DAY_MS),
    ...overrides,
  }
}

function deleteRow(createdAt: number) {
  return storedRow({
    kind: StaffActionKind.ChatMessageDelete,
    message_id: MESSAGE_ID,
    reason: null,
    details: {
      channelName: 'test',
      sentAt: createdAt - 1000,
      message: { type: 'message', text: 'rude words' },
    },
    created_at: new Date(createdAt),
  })
}

function mockClient(result: { rows?: unknown[]; rowCount?: number } = {}) {
  const query = vi.fn().mockResolvedValue({ rows: [], rowCount: 0, ...result })
  return { query, client: { query } as unknown as DbClient }
}

/** Returns the query's text with whitespace collapsed, and the values for its placeholders. */
function lastQuery(query: ReturnType<typeof vi.fn>) {
  const { text, values } = query.mock.calls.at(-1)![0] as { text: string; values: unknown[] }
  return { text: text.replace(/\s+/g, ' ').trim(), values }
}

describe('moderation/staff-action-models/toStaffAction', () => {
  test('converts a stored action, leaving out absent references', () => {
    expect(toStaffAction(storedRow(), NOW)).toEqual({
      id: 'action-1',
      kind: StaffActionKind.ChannelKick,
      actorId: ACTOR,
      targetUserId: TARGET,
      channelId: CHANNEL_ID,
      gameId: undefined,
      messageId: undefined,
      reason: 'spamming',
      details: { channelName: 'test' },
      createdAt: NOW - DAY_MS,
    })
  })

  test('skips a kind this code does not know', () => {
    expect(toStaffAction(storedRow({ kind: 'someFutureKind' }), NOW)).toBeUndefined()
  })

  test('keeps the copy of a deleted message within its retention', () => {
    const createdAt = NOW - (DELETED_MESSAGE_COPY_RETENTION_DAYS - 1) * DAY_MS
    expect(toStaffAction(deleteRow(createdAt), NOW)?.details).toEqual({
      channelName: 'test',
      sentAt: createdAt - 1000,
      message: { type: 'message', text: 'rude words' },
    })
  })

  test('strips the copy of a deleted message past its retention, even if not yet cleared', () => {
    const createdAt = NOW - (DELETED_MESSAGE_COPY_RETENTION_DAYS + 1) * DAY_MS
    expect(toStaffAction(deleteRow(createdAt), NOW)).toMatchObject({
      kind: StaffActionKind.ChatMessageDelete,
      messageId: MESSAGE_ID,
      details: { channelName: 'test', sentAt: createdAt - 1000 },
    })
    expect(toStaffAction(deleteRow(createdAt), NOW)?.details).not.toHaveProperty('message')
  })

  test('keeps details named `message` on other kinds', () => {
    const createdAt = NOW - (DELETED_MESSAGE_COPY_RETENTION_DAYS + 1) * DAY_MS
    const row = storedRow({
      details: { channelName: 'test', message: 'kept' },
      created_at: new Date(createdAt),
    })
    expect(toStaffAction(row, NOW)?.details).toEqual({ channelName: 'test', message: 'kept' })
  })
})

describe('moderation/staff-action-models/recordStaffAction', () => {
  test('inserts the action on the given client', async () => {
    const { query, client } = mockClient()

    await recordStaffAction(
      {
        kind: StaffActionKind.ChannelKick,
        actorId: ACTOR,
        targetUserId: TARGET,
        channelId: CHANNEL_ID,
        reason: 'spamming',
        details: { channelName: 'test' },
      },
      client,
    )

    const { text, values } = lastQuery(query)
    expect(text).toMatch(
      /^INSERT INTO staff_actions \(kind, actor_id, target_user_id, channel_id, game_id, message_id, reason, details\) VALUES/,
    )
    expect(values).toEqual([
      StaffActionKind.ChannelKick,
      ACTOR,
      TARGET,
      CHANNEL_ID,
      null,
      null,
      'spamming',
      JSON.stringify({ channelName: 'test' }),
    ])
  })
})

describe('moderation/staff-action-models/clearExpiredDeletedMessageCopies', () => {
  test('clears only the copies past their retention', async () => {
    const { query, client } = mockClient()

    await clearExpiredDeletedMessageCopies(client)

    const { text, values } = lastQuery(query)
    expect(text).toMatch(
      /UPDATE staff_actions SET details = details - 'message' WHERE kind = 'chatMessageDelete' AND details \? 'message' AND created_at < now\(\) - make_interval\(days => \$1\)/,
    )
    expect(values).toEqual([DELETED_MESSAGE_COPY_RETENTION_DAYS])
  })
})

describe('moderation/staff-action-models/getStaffActionsForUser', () => {
  test('lists the actions on the user newest first, with their total', async () => {
    const { query, client } = mockClient({
      rows: [
        { ...storedRow({ id: 'newer' }), total: '3' },
        { ...storedRow({ id: 'unknown', kind: 'someFutureKind' }), total: '3' },
        { ...storedRow({ id: 'older' }), total: '3' },
      ],
    })

    const result = await getStaffActionsForUser(TARGET, { limit: 100 }, client)

    const { text, values } = lastQuery(query)
    expect(text).toMatch(
      /count\(\*\) OVER \(\) AS total FROM staff_actions WHERE target_user_id = \$1 ORDER BY created_at DESC, id DESC LIMIT \$2/,
    )
    expect(values).toEqual([TARGET, 100])
    expect(result.actions.map(a => a.id)).toEqual(['newer', 'older'])
    expect(result.total).toBe(3)
  })

  test('reports no actions as a total of zero', async () => {
    const { client } = mockClient({ rows: [] })

    expect(await getStaffActionsForUser(TARGET, { limit: 100 }, client)).toEqual({
      actions: [],
      total: 0,
    })
  })
})
