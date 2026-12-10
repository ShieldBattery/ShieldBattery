import { describe, expect, test, vi } from 'vitest'
import { asMockedFunction } from '../../../common/testing/mocks'
import { makeSbUserId } from '../../../common/users/sb-user-id'
import db from '../db'
import { countReplayViewers, recordReplayView } from './replay-view-models'

vi.mock('../db', () => ({
  default: vi.fn(),
}))

/** Stubs `db()` to hand back a fake client whose `query` calls are captured for assertions. */
function mockDbClient(rows: Array<Record<string, unknown>>) {
  const query = vi.fn().mockResolvedValue({ rows, rowCount: rows.length })
  const done = vi.fn()
  asMockedFunction(db).mockResolvedValue({ client: { query } as any, done })
  return { query, done }
}

describe('replays/replay-view-models/recordReplayView', () => {
  test('inserts one row with the user, game and kind', async () => {
    const { query, done } = mockDbClient([])

    await recordReplayView({ gameId: 'game-1', userId: makeSbUserId(7), kind: 'download' })

    expect(query).toHaveBeenCalledTimes(1)
    const q = query.mock.calls[0][0]
    expect(q.text).toContain('INSERT INTO game_replay_views')
    expect(q.values).toEqual(['game-1', 7, 'download'])
    expect(done).toHaveBeenCalled()
  })

  test('inserts NULL for a missing user', async () => {
    const { query } = mockDbClient([])

    await recordReplayView({ gameId: 'game-1', userId: undefined, kind: 'watch' })

    expect(query.mock.calls[0][0].values).toEqual(['game-1', null, 'watch'])
  })
})

describe('replays/replay-view-models/countReplayViewers', () => {
  test('counts distinct non-null users for the game', async () => {
    const { query } = mockDbClient([{ count: '3' }])

    expect(await countReplayViewers('game-1')).toBe(3)

    const q = query.mock.calls[0][0]
    expect(q.text).toContain('COUNT(DISTINCT user_id)')
    expect(q.text).toContain('user_id IS NOT NULL')
    expect(q.values).toEqual(['game-1'])
  })

  test('returns 0 when the game has no viewers', async () => {
    mockDbClient([{ count: '0' }])

    expect(await countReplayViewers('game-1')).toBe(0)
  })
})
