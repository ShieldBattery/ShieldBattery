import { beforeEach, describe, expect, test, vi } from 'vitest'
import { makeSbChannelId } from '../../../common/chat'
import { asMockedFunction } from '../../../common/testing/mocks'
import { makeSbUserId } from '../../../common/users/sb-user-id'
import db from '../db'
import { getChannelsOwnedBy } from './chat-models'

vi.mock('../db', () => ({ default: vi.fn() }))
vi.mock('../files', () => ({ getUrl: (path: string) => `https://cdn.example/${path}` }))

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

describe('chat/chat-models/getChannelsOwnedBy', () => {
  test('only selects public, open, non-official channels of the owner, most members first', async () => {
    query.mockResolvedValueOnce({ rows: [] })

    await getChannelsOwnedBy(makeSbUserId(7))

    const { text, values } = query.mock.calls[0][0]
    expect(normalized(text)).toContain(
      'WHERE owner_id = $1 AND NOT private AND NOT closed AND NOT official ' +
        'ORDER BY user_count DESC, name',
    )
    expect(values[0]).toBe(7)
    expect(done).toHaveBeenCalled()
  })

  test('resolves image paths to URLs and leaves missing fields out', async () => {
    /* eslint-disable eslint-core/camelcase */
    query.mockResolvedValueOnce({
      rows: [
        {
          id: 3,
          name: 'ShieldBattery',
          description: 'The home channel',
          banner_path: 'channel-images/banner.jpg',
          badge_path: 'channel-images/badge.jpg',
          user_count: 1234,
        },
        {
          id: 4,
          name: 'Quiet',
          description: null,
          banner_path: null,
          badge_path: null,
          user_count: 1,
        },
      ],
    })
    /* eslint-enable eslint-core/camelcase */

    const channels = await getChannelsOwnedBy(makeSbUserId(7))

    expect(channels).toEqual([
      {
        id: makeSbChannelId(3),
        name: 'ShieldBattery',
        description: 'The home channel',
        bannerPath: 'https://cdn.example/channel-images/banner.jpg',
        badgePath: 'https://cdn.example/channel-images/badge.jpg',
        userCount: 1234,
      },
      {
        id: makeSbChannelId(4),
        name: 'Quiet',
        description: undefined,
        bannerPath: undefined,
        badgePath: undefined,
        userCount: 1,
      },
    ])
  })
})
