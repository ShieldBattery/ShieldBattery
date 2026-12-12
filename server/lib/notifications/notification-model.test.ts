import { beforeEach, describe, expect, test, vi } from 'vitest'
import { MatchmakingType } from '../../../common/matchmaking'
import { NotificationType } from '../../../common/notifications'
import { asMockedFunction } from '../../../common/testing/mocks'
import { makeSbUserId } from '../../../common/users/sb-user-id'
import db from '../db'
import {
  clearFriendRequestsFromDeletedAccounts,
  MatchmakingResultNotificationData,
  recordGameResultNotifications,
} from './notification-model'

vi.mock('../db', () => ({ default: vi.fn() }))

const done = vi.fn()
const query = vi.fn()
const client = { query } as any

function normalized(text: string) {
  return text.replace(/\s+/g, ' ').trim()
}

beforeEach(() => {
  vi.resetAllMocks()
  asMockedFunction(db).mockImplementation(async (withClient?: any) => ({
    client: withClient ?? client,
    done,
  }))
})

describe('notifications/notification-model/clearFriendRequestsFromDeletedAccounts', () => {
  test('only touches visible friend requests sent by finalized deletions', async () => {
    /* eslint-disable eslint-core/camelcase */
    query.mockResolvedValueOnce({
      rows: [
        { id: 'notification-1', user_id: makeSbUserId(2) },
        { id: 'notification-2', user_id: makeSbUserId(3) },
      ],
    })
    /* eslint-enable eslint-core/camelcase */

    await expect(clearFriendRequestsFromDeletedAccounts()).resolves.toEqual([
      { id: 'notification-1', userId: makeSbUserId(2) },
      { id: 'notification-2', userId: makeSbUserId(3) },
    ])

    expect(query).toHaveBeenCalledOnce()
    const statement = query.mock.calls[0][0]
    const text = normalized(statement.text)
    expect(text).toContain('UPDATE notifications n SET visible = false FROM account_deletions ad')
    expect(text).toContain('n.visible = true')
    expect(text).toContain("n.data->>'type' = $1")
    expect(text).toContain("n.data->>'from' = ad.user_id::text")
    expect(text).toContain('ad.finalized_at IS NOT NULL')
    expect(statement.values).toEqual([NotificationType.FriendRequest])
    expect(done).toHaveBeenCalledOnce()
  })
})

describe('notifications/notification-model/recordGameResultNotifications', () => {
  const GAME_ID = 'game-1'
  const p1 = makeSbUserId(1)
  const p2 = makeSbUserId(2)

  function data(
    outcome: MatchmakingResultNotificationData['outcome'],
    pointsChange?: number,
  ): MatchmakingResultNotificationData {
    return {
      type: NotificationType.MatchmakingResult,
      gameId: GAME_ID,
      matchmakingType: MatchmakingType.Match1v1,
      mapName: 'Fighting Spirit',
      outcome,
      ...(pointsChange !== undefined ? { pointsChange } : {}),
    }
  }

  /* eslint-disable eslint-core/camelcase */
  function row(id: string, userId: number, visible: boolean, d: MatchmakingResultNotificationData) {
    return { id, user_id: userId, read: false, visible, created_at: new Date(0), data: d }
  }
  /* eslint-enable eslint-core/camelcase */

  /** The SQL text of every statement run after the transaction began, minus the bookkeeping. */
  function statements() {
    return query.mock.calls
      .map(([q]) => (typeof q === 'string' ? q : normalized(q.text)))
      .filter(q => !['BEGIN', 'COMMIT'].includes(q) && !q.startsWith('SELECT pg_advisory'))
  }

  function mockQueries(existing: unknown[], inserted: unknown[] = []) {
    query.mockImplementation(async (q: any) => {
      const text = typeof q === 'string' ? q : normalized(q.text)
      if (text.startsWith('SELECT id')) return { rows: existing }
      if (text.startsWith('INSERT')) return { rows: inserted }
      return { rows: [] }
    })
  }

  test('adds a notification for each player who has none, in one statement', async () => {
    mockQueries([], [row('n1', 1, true, data('win', 18)), row('n2', 2, true, data('loss', -16))])

    const result = await recordGameResultNotifications(GAME_ID, [
      { userId: p1, data: data('win', 18) },
      { userId: p2, data: data('loss', -16) },
    ])

    expect(result.added.map(n => n.id)).toEqual(['n1', 'n2'])
    expect(result.cleared).toEqual([])
    expect(statements().filter(q => q.startsWith('INSERT'))).toHaveLength(1)
    expect(statements().filter(q => q.startsWith('UPDATE'))).toHaveLength(0)
  })

  test('adds nothing when every player already has the same notification, seen or not', async () => {
    mockQueries([row('n1', 1, true, data('win', 18)), row('n2', 2, false, data('loss', -16))])

    const result = await recordGameResultNotifications(GAME_ID, [
      { userId: p1, data: data('win', 18) },
      { userId: p2, data: data('loss', -16) },
    ])

    expect(result).toEqual({ added: [], cleared: [] })
    expect(statements().filter(q => /^(INSERT|UPDATE)/.test(q))).toHaveLength(0)
  })

  test('replaces a visible notification whose outcome changed and leaves the rest alone', async () => {
    mockQueries(
      [row('old1', 1, true, data('disputed')), row('n2', 2, true, data('loss', -16))],
      [row('new1', 1, true, data('win', 18))],
    )

    const result = await recordGameResultNotifications(GAME_ID, [
      { userId: p1, data: data('win', 18) },
      { userId: p2, data: data('loss', -16) },
    ])

    expect(result.cleared).toEqual([{ id: 'old1', userId: p1 }])
    expect(result.added.map(n => n.id)).toEqual(['new1'])
    const update = query.mock.calls.find(([q]) => normalized(q.text ?? '').startsWith('UPDATE'))![0]
    expect(update.values).toEqual([['old1']])
  })

  test('does nothing for an empty list', async () => {
    await expect(recordGameResultNotifications(GAME_ID, [])).resolves.toEqual({
      added: [],
      cleared: [],
    })
    expect(query).not.toHaveBeenCalled()
  })
})
