import { beforeEach, describe, expect, test, vi } from 'vitest'
import { NotificationType } from '../../../common/notifications'
import { asMockedFunction } from '../../../common/testing/mocks'
import { makeSbUserId } from '../../../common/users/sb-user-id'
import db from '../db'
import { clearFriendRequestsFromDeletedAccounts } from './notification-model'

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
