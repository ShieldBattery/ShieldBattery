/* eslint-disable eslint-core/camelcase -- rows are shaped like the DB columns */
import { describe, expect, test, vi } from 'vitest'
import { MatchmakingType } from '../../../common/matchmaking'
import { asMockedFunction } from '../../../common/testing/mocks'
import db from '../db'
import { getMatchmakingRatingChangesForGames } from './models'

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

describe('matchmaking/models/getMatchmakingRatingChangesForGames', () => {
  test('returns nothing without querying when given no games', async () => {
    const { query } = mockDbClient([])

    expect(await getMatchmakingRatingChangesForGames([])).toEqual([])
    expect(query).not.toHaveBeenCalled()
  })

  test('looks every game up in a single query and maps the rows', async () => {
    const { query, done } = mockDbClient([
      {
        user_id: 1,
        matchmaking_type: MatchmakingType.Match1v1,
        game_id: 'game-a',
        points: 1200,
        points_change: 24,
        lifetime_games: 12,
      },
      {
        user_id: 2,
        matchmaking_type: MatchmakingType.Match1v1,
        game_id: 'game-b',
        points: 900,
        points_change: -18,
        lifetime_games: 40,
      },
    ])

    const changes = await getMatchmakingRatingChangesForGames(['game-a', 'game-b'])

    expect(query).toHaveBeenCalledTimes(1)
    expect(query.mock.calls[0][0].values).toEqual([['game-a', 'game-b']])
    expect(changes.map(c => [c.gameId, c.userId, c.points, c.pointsChange])).toEqual([
      ['game-a', 1, 1200, 24],
      ['game-b', 2, 900, -18],
    ])
    expect(done).toHaveBeenCalledTimes(1)
  })
})
