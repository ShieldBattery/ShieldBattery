import { describe, expect, test, vi } from 'vitest'
import { makeGameServerRegionId } from '../../../common/game-server-regions'
import { GameSource } from '../../../common/games/configuration'
import { GameSourceFilter, MIN_GAME_LENGTH_MS } from '../../../common/games/game-filters'
import { NetcodeV2RelayEvent, NetcodeV2RequestedRegion } from '../../../common/games/netcode-v2'
import { LeagueId } from '../../../common/leagues/leagues'
import { makeMapFamilyId, makeSbMapId } from '../../../common/maps'
import { MatchmakingType } from '../../../common/matchmaking'
import { asMockedFunction } from '../../../common/testing/mocks'
import { makeSbUserId } from '../../../common/users/sb-user-id'
import db from '../db'
import {
  addNetcodeV2RelayEvents,
  findFullyReportedUnreconciledGames,
  findKnownCompleteUnreconciledGames,
  findNetcodeV2EvidenceRecoveryCandidates,
  findUnreconciledGames,
  findUnreconciledV2GamesForProbe,
  getGameResults,
  getGames,
  getGamesForUser,
  getNetcodeV2DebugInfo,
  getRecentGamesForUser,
  getRecentMatchmakingOpponents,
  MatchHistoryViewer,
  setNetcodeV2RequestedRegions,
  setNetcodeV2Session,
  setNetcodeV2SessionMapping,
  wasUserInGame,
} from './game-models'

vi.mock('../db', () => ({
  default: vi.fn(),
}))

/** Stubs `db()` to hand back a fake client whose `query` calls are captured for assertions. */
function mockDbClient(rows: Array<Record<string, unknown>>) {
  const query = vi.fn().mockResolvedValue({ rows, rowCount: rows.length })
  const done = vi.fn()
  asMockedFunction(db).mockResolvedValue({ client: { query } as any, done })
  return query
}

describe('games/game-models/findNetcodeV2EvidenceRecoveryCandidates', () => {
  test('uses the same id ordering for the cursor and the next page', async () => {
    const query = mockDbClient([
      // eslint-disable-next-line eslint-core/camelcase
      { id: '11111111-2222-4333-8444-555555555555', netcode_v2_session: '100' },
    ])
    const since = new Date('2026-10-22T00:00:00Z')
    const after = { gameId: '11111111-2222-4333-8444-555555555554' }
    expect(await findNetcodeV2EvidenceRecoveryCandidates({ since, after, limit: 100 })).toEqual([
      { gameId: '11111111-2222-4333-8444-555555555555', session: 100 },
    ])
    expect(query).toHaveBeenCalledTimes(1)
    const template = query.mock.calls[0][0]
    expect(template.text).toMatch(/AND id > \$\d+::uuid\s+ORDER BY id/)
    expect(template.text).toContain('netcode_v2_session IS NOT NULL')
    expect(template.text).toContain('jsonb_array_length(netcode_v2_requested_regions) > 0')
    expect(template.values).toEqual([since, after.gameId, 100])
  })

  test('starts without a cursor and caps the query batch at 100', async () => {
    const query = mockDbClient([])
    const since = new Date('2026-10-22T00:00:00Z')
    expect(await findNetcodeV2EvidenceRecoveryCandidates({ since, limit: 1000 })).toEqual([])
    const template = query.mock.calls[0][0]
    expect(template.text).not.toContain('AND id >')
    expect(template.values).toEqual([since, 100])
  })
})

describe('games/game-models/getGameResults', () => {
  test('looks every game up at once, treating malformed results as none', async () => {
    const results = [[1, { result: 'win', race: 'p', apm: 200 }]]
    const query = mockDbClient([
      { id: 'a', results },
      { id: 'b', results: {} },
      { id: 'c', results: null },
    ])
    expect(await getGameResults(['a', 'b', 'c', 'd'])).toEqual([
      { id: 'a', results },
      { id: 'b', results: null },
      { id: 'c', results: null },
    ])
    expect(query).toHaveBeenCalledTimes(1)
    expect(query.mock.calls[0][0].values).toEqual([['a', 'b', 'c', 'd']])
  })
})

describe('games/game-models/getRecentMatchmakingOpponents', () => {
  const player = (id: number, isComputer = false) => ({
    id: makeSbUserId(id),
    race: 'p',
    isComputer,
  })

  test('returns only human opponents, never teammates', async () => {
    const start = new Date('2026-11-09T10:00:00Z')
    const query = mockDbClient([
      {
        config: {
          gameSource: GameSource.Matchmaking,
          gameSourceExtra: { type: MatchmakingType.Match2v2 },
          teams: [
            [player(1), player(2)],
            [player(3), player(4, true)],
          ],
        },
        // eslint-disable-next-line eslint-core/camelcase
        start_time: start,
      },
      {
        // A game the user wasn't actually on a team in contributes nobody.
        config: {
          gameSource: GameSource.Matchmaking,
          gameSourceExtra: { type: MatchmakingType.Match2v2 },
          teams: [[player(5)], [player(6)]],
        },
        // eslint-disable-next-line eslint-core/camelcase
        start_time: start,
      },
    ])
    const since = new Date('2026-11-09T04:00:00Z')
    const types = [MatchmakingType.Match1v1, MatchmakingType.Match2v2]

    expect(await getRecentMatchmakingOpponents(makeSbUserId(1), types, since)).toEqual([
      {
        matchmakingType: MatchmakingType.Match2v2,
        opponentId: makeSbUserId(3),
        gameStartTime: start,
      },
    ])

    expect(query).toHaveBeenCalledTimes(1)
    const template = query.mock.calls[0][0]
    expect(template.text).toMatch(/u\.user_id = \$\d+/)
    expect(template.text).toMatch(/u\.start_time >= \$\d+/)
    expect(template.text).toContain('g.canceled_at IS NULL')
    expect(template.text).toMatch(/g\.config->>'gameSource' = \$\d+/)
    expect(template.text).toMatch(/g\.config->'gameSourceExtra'->>'type' = ANY\(\$\d+\)/)
    expect(template.values).toEqual([makeSbUserId(1), since, GameSource.Matchmaking, types])
  })

  test('skips the query when no modes are asked for', async () => {
    const query = mockDbClient([])
    expect(await getRecentMatchmakingOpponents(makeSbUserId(1), [], new Date())).toEqual([])
    expect(query).not.toHaveBeenCalled()
  })
})

describe('games/game-models/setNetcodeV2SessionMapping', () => {
  test('writes both mapping fields together and refuses an existing different session', async () => {
    const query = mockDbClient([{}])
    const roster = [{ slot: 0, userId: makeSbUserId(42), observer: false }]
    expect(await setNetcodeV2SessionMapping('game-1', 100, roster)).toBe(true)
    expect(query).toHaveBeenCalledTimes(1)
    const template = query.mock.calls[0][0]
    expect(template.text).toMatch(
      /SET netcode_v2_session = \$\d+,\s+netcode_v2_requested_regions =/,
    )
    expect(template.text).toMatch(/netcode_v2_session IS NULL OR netcode_v2_session = \$\d+/)
    expect(template.values).toEqual([100, JSON.stringify(roster), 'game-1', 100])
  })

  test('returns false when the game is missing or already bound to another session', async () => {
    mockDbClient([])
    expect(await setNetcodeV2SessionMapping('game-1', 100, [])).toBe(false)
  })
})

describe('games/game-models/findKnownCompleteUnreconciledGames', () => {
  test('returns the game ids from the query result', async () => {
    mockDbClient([{ id: 'game-1' }, { id: 'game-2' }])
    const olderThan = new Date('2026-07-04T00:00:00.000Z')

    const result = await findKnownCompleteUnreconciledGames(olderThan)

    expect(result).toEqual(['game-1', 'game-2'])
  })

  test('queries games_users/games filtered on unreconciled netcode-v2 games and the cutoff time', async () => {
    const query = mockDbClient([])
    const olderThan = new Date('2026-07-04T00:00:00.000Z')

    await findKnownCompleteUnreconciledGames(olderThan)

    expect(query).toHaveBeenCalledTimes(1)
    const template = query.mock.calls[0][0]
    expect(template.text).toContain('g.results IS NULL')
    expect(template.text).toContain("(g.config->>'useNetcodeV2')::boolean IS TRUE")
    expect(template.text).toContain(
      'bool_and(gu.reported_results IS NOT NULL OR gu.departure_kind IS NOT NULL)',
    )
    expect(template.text).toContain("(g.config->>'resultsExempt')::boolean IS NOT TRUE")
    expect(template.values).toContain(olderThan)
  })
})

describe('games/game-models/findUnreconciledGames', () => {
  test('returns the game ids from the query result', async () => {
    mockDbClient([{ id: 'game-1' }, { id: 'game-2' }])
    const reportedBefore = new Date('2026-07-04T00:00:00.000Z')

    const result = await findUnreconciledGames(reportedBefore)

    expect(result).toEqual(['game-1', 'game-2'])
  })

  test('excludes games with a persisted netcode-v2 session id', async () => {
    const query = mockDbClient([])
    const reportedBefore = new Date('2026-07-04T00:00:00.000Z')

    await findUnreconciledGames(reportedBefore)

    expect(query).toHaveBeenCalledTimes(1)
    const template = query.mock.calls[0][0]
    expect(template.text).toContain('g.netcode_v2_session IS NULL')
    expect(template.text).toContain("(g.config->>'resultsExempt')::boolean IS NOT TRUE")
    expect(template.values).toContain(reportedBefore)
  })
})

describe('games/game-models/findFullyReportedUnreconciledGames', () => {
  test('returns the game ids from the query result', async () => {
    mockDbClient([{ id: 'game-1' }, { id: 'game-2' }])
    const reportedBefore = new Date('2026-07-04T00:00:00.000Z')

    const result = await findFullyReportedUnreconciledGames(reportedBefore)

    expect(result).toEqual(['game-1', 'game-2'])
  })

  test('excludes results-exempt games', async () => {
    const query = mockDbClient([])
    const reportedBefore = new Date('2026-07-04T00:00:00.000Z')

    await findFullyReportedUnreconciledGames(reportedBefore)

    expect(query).toHaveBeenCalledTimes(1)
    const template = query.mock.calls[0][0]
    expect(template.text).toContain('g.results IS NULL')
    expect(template.text).toContain("(g.config->>'resultsExempt')::boolean IS NOT TRUE")
    expect(template.values).toContain(reportedBefore)
  })
})

describe('games/game-models/findUnreconciledV2GamesForProbe', () => {
  test('returns gameId/session pairs, normalizing the BIGINT session id to a number', async () => {
    mockDbClient([
      // eslint-disable-next-line eslint-core/camelcase
      { id: 'game-1', netcode_v2_session: '1234567890123' },
      // eslint-disable-next-line eslint-core/camelcase
      { id: 'game-2', netcode_v2_session: '42' },
    ])
    const olderThan = new Date('2026-07-04T00:00:00.000Z')

    const result = await findUnreconciledV2GamesForProbe(olderThan)

    expect(result).toEqual([
      { gameId: 'game-1', session: 1234567890123 },
      { gameId: 'game-2', session: 42 },
    ])
  })

  test('queries games filtered on unreconciled v2 games with a session id and the cutoff time', async () => {
    const query = mockDbClient([])
    const olderThan = new Date('2026-07-04T00:00:00.000Z')

    await findUnreconciledV2GamesForProbe(olderThan)

    expect(query).toHaveBeenCalledTimes(1)
    const template = query.mock.calls[0][0]
    expect(template.text).toContain('results IS NULL')
    expect(template.text).toContain('netcode_v2_session IS NOT NULL')
    expect(template.text).toContain('start_time <')
    expect(template.text).toContain("(config->>'resultsExempt')::boolean IS NOT TRUE")
    expect(template.values).toContain(olderThan)
  })
})

describe('games/game-models/getGames', () => {
  test('excludes results-exempt games from the platform games list', async () => {
    const query = mockDbClient([])

    await getGames({ limit: 10, offset: 0 })

    expect(query).toHaveBeenCalledTimes(1)
    const template = query.mock.calls[0][0]
    expect(template.text).toContain("(g.config->>'resultsExempt')::boolean IS NOT TRUE")
  })

  test('omits the start_time bounds when startDate/endDate are not given', async () => {
    const query = mockDbClient([])

    await getGames({ limit: 10, offset: 0 })

    expect(query).toHaveBeenCalledTimes(1)
    const template = query.mock.calls[0][0]
    expect(template.text).not.toContain('g.start_time >=')
    expect(template.text).not.toContain('g.start_time <=')
  })

  test('filters on start_time when startDate/endDate are given', async () => {
    const query = mockDbClient([])
    const startDate = Date.parse('2026-07-01T00:00:00.000Z')
    const endDate = Date.parse('2026-07-21T23:59:59.999Z')

    await getGames({ limit: 10, offset: 0, startDate, endDate })

    expect(query).toHaveBeenCalledTimes(1)
    const template = query.mock.calls[0][0]
    expect(template.text).toContain('g.start_time >=')
    expect(template.text).toContain('g.start_time <=')
    expect(template.values).toContainEqual(new Date(startDate))
    expect(template.values).toContainEqual(new Date(endDate))
  })

  test('includes matchmaking and listed lobby games in one parenthesized OR by default', async () => {
    const query = mockDbClient([])

    await getGames({ limit: 10, offset: 0 })

    expect(query).toHaveBeenCalledTimes(1)
    const template = query.mock.calls[0][0]
    // The two source branches must sit inside a single parenthesized OR so the surrounding AND
    // clauses can't widen the visibility gate.
    expect(template.text).toMatch(
      /\(g\.config->>'gameSource' = \$\d+ OR \(\s*g\.config->>'gameSource' = \$\d+\s+AND g\.config->'gameSourceExtra'->>'visibility' = \$\d+\s*\)\)/,
    )
    expect(template.values).toContain(GameSource.Matchmaking)
    expect(template.values).toContain(GameSource.Lobby)
    expect(template.values).toContain('listed')
  })

  test('restricts to matchmaking games for the Ranked source filter', async () => {
    const query = mockDbClient([])

    await getGames({ limit: 10, offset: 0, source: GameSourceFilter.Ranked })

    expect(query).toHaveBeenCalledTimes(1)
    const template = query.mock.calls[0][0]
    expect(template.text).not.toContain("g.config->'gameSourceExtra'->>'visibility'")
    expect(template.values).toContain(GameSource.Matchmaking)
    expect(template.values).not.toContain(GameSource.Lobby)
  })

  test('requires both the lobby source and listed visibility for the Custom source filter', async () => {
    const query = mockDbClient([])

    await getGames({ limit: 10, offset: 0, source: GameSourceFilter.Custom })

    expect(query).toHaveBeenCalledTimes(1)
    const template = query.mock.calls[0][0]
    expect(template.text).toContain("g.config->>'gameSource' =")
    expect(template.text).toContain("g.config->'gameSourceExtra'->>'visibility' =")
    expect(template.values).toContain(GameSource.Lobby)
    expect(template.values).toContain('listed')
    expect(template.values).not.toContain(GameSource.Matchmaking)
  })

  test('omits the minimum-game-length floor by default', async () => {
    const query = mockDbClient([])

    await getGames({ limit: 10, offset: 0 })

    expect(query).toHaveBeenCalledTimes(1)
    const template = query.mock.calls[0][0]
    expect(template.text).not.toContain('g.game_length')
    expect(template.values).not.toContain(MIN_GAME_LENGTH_MS)
  })

  test('restricts to one map when mapId is given', async () => {
    const query = mockDbClient([])
    const mapId = makeSbMapId('5eed0000-0000-0000-0000-00000000aaaa')

    await getGames({ limit: 10, offset: 0, mapId })

    expect(query).toHaveBeenCalledTimes(1)
    const template = query.mock.calls[0][0]
    expect(template.text).toMatch(/g\.map_id = \$\d+/)
    expect(template.values).toContain(mapId)
  })

  test('restricts to every file of a map family when mapFamilyId is given', async () => {
    const query = mockDbClient([])
    const mapFamilyId = makeMapFamilyId('5eed0000-0000-0000-0000-00000000ffff')

    await getGames({ limit: 10, offset: 0, mapFamilyId })

    expect(query).toHaveBeenCalledTimes(1)
    const template = query.mock.calls[0][0]
    expect(template.text).toMatch(/g\.map_id IN \(SELECT id FROM maps WHERE family_id = \$\d+\)/)
    expect(template.values).toContain(mapFamilyId)
    expect(template.text).not.toMatch(/g\.map_id = \$\d+/)
  })

  test('omits the map filter when mapId is not given', async () => {
    const query = mockDbClient([])

    await getGames({ limit: 10, offset: 0 })

    expect(query).toHaveBeenCalledTimes(1)
    const template = query.mock.calls[0][0]
    expect(template.text).not.toContain('g.map_id =')
  })

  test('applies the minimum-game-length floor with hideShort, keeping games with no recorded length', async () => {
    const query = mockDbClient([])

    await getGames({ limit: 10, offset: 0, hideShort: true })

    expect(query).toHaveBeenCalledTimes(1)
    const template = query.mock.calls[0][0]
    expect(template.text).toContain('COALESCE(g.game_length,')
    expect(template.values).toContain(MIN_GAME_LENGTH_MS)
  })

  test('filters on the IDs of users whose names match playerName', async () => {
    const query = mockDbClient([])
    query.mockResolvedValueOnce({ rows: [{ id: 5 }, { id: 9 }], rowCount: 2 })

    await getGames({ limit: 10, offset: 0, playerName: 'te_st%' })

    expect(query).toHaveBeenCalledTimes(2)
    const usersTemplate = query.mock.calls[0][0]
    expect(usersTemplate.text).toContain('FROM users')
    expect(usersTemplate.values).toEqual(['%te\\_st\\%%'])
    const gamesTemplate = query.mock.calls[1][0]
    expect(gamesTemplate.text).toContain('gu2.user_id = ANY(')
    expect(gamesTemplate.text).not.toContain('ILIKE')
    expect(gamesTemplate.values).toContainEqual([5, 9])
  })

  test('returns no games without querying them when no user names match playerName', async () => {
    const query = mockDbClient([])

    expect(await getGames({ limit: 10, offset: 0, playerName: 'nobody' })).toEqual([])

    expect(query).toHaveBeenCalledTimes(1)
    expect(query.mock.calls[0][0].text).toContain('FROM users')
  })
})

const OWNER_VIEWER: MatchHistoryViewer = { userId: makeSbUserId(1), canSeeUnlistedGames: false }

describe('games/game-models/getGamesForUser', () => {
  test('excludes results-exempt games from a user match history', async () => {
    const query = mockDbClient([])
    const userId = makeSbUserId(1)

    await getGamesForUser({ userId, viewer: OWNER_VIEWER, limit: 10, offset: 0 })

    expect(query).toHaveBeenCalledTimes(1)
    const template = query.mock.calls[0][0]
    expect(template.text).toContain("(g.config->>'resultsExempt')::boolean IS NOT TRUE")
  })

  test('omits the start_time bounds when startDate/endDate are not given', async () => {
    const query = mockDbClient([])
    const userId = makeSbUserId(1)

    await getGamesForUser({ userId, viewer: OWNER_VIEWER, limit: 10, offset: 0 })

    expect(query).toHaveBeenCalledTimes(1)
    const template = query.mock.calls[0][0]
    expect(template.text).not.toContain('g.start_time >=')
    expect(template.text).not.toContain('g.start_time <=')
  })

  test('filters on start_time when startDate/endDate are given', async () => {
    const query = mockDbClient([])
    const userId = makeSbUserId(1)
    const startDate = Date.parse('2026-07-01T00:00:00.000Z')
    const endDate = Date.parse('2026-07-21T23:59:59.999Z')

    await getGamesForUser({
      userId,
      viewer: OWNER_VIEWER,
      limit: 10,
      offset: 0,
      startDate,
      endDate,
    })

    expect(query).toHaveBeenCalledTimes(1)
    const template = query.mock.calls[0][0]
    expect(template.text).toContain('g.start_time >=')
    expect(template.text).toContain('g.start_time <=')
    expect(template.values).toContainEqual(new Date(startDate))
    expect(template.values).toContainEqual(new Date(endDate))
  })

  test('omits the minimum-game-length floor by default', async () => {
    const query = mockDbClient([])
    const userId = makeSbUserId(1)

    await getGamesForUser({ userId, viewer: OWNER_VIEWER, limit: 10, offset: 0 })

    expect(query).toHaveBeenCalledTimes(1)
    const template = query.mock.calls[0][0]
    expect(template.text).not.toContain('g.game_length')
    expect(template.values).not.toContain(MIN_GAME_LENGTH_MS)
  })

  test('applies the minimum-game-length floor with hideShort, keeping games with no recorded length', async () => {
    const query = mockDbClient([])
    const userId = makeSbUserId(1)

    await getGamesForUser({
      userId,
      viewer: OWNER_VIEWER,
      limit: 10,
      offset: 0,
      hideShort: true,
    })

    expect(query).toHaveBeenCalledTimes(1)
    const template = query.mock.calls[0][0]
    expect(template.text).toContain('g.game_length IS NULL OR g.game_length >=')
    expect(template.values).toContain(MIN_GAME_LENGTH_MS)
  })
})

describe('games/game-models/getGames with leagueId', () => {
  test('restricts to completed matchmaking games in the given league', async () => {
    const query = mockDbClient([])
    const leagueId = 'league-1' as LeagueId

    await getGames({ leagueId, limit: 10, offset: 0 })

    expect(query).toHaveBeenCalledTimes(1)
    const template = query.mock.calls[0][0]
    expect(template.text).toContain("g.config->>'gameSource' =")
    expect(template.text).toContain('g.results IS NOT NULL')
    expect(template.text).toContain("(g.config->>'resultsExempt')::boolean IS NOT TRUE")
    expect(template.text).toContain('FROM league_user_changes luc')
    expect(template.text).toContain('luc.game_id = g.id')
    expect(template.values).toContain(leagueId)
  })

  test('omits the league semijoin when no leagueId is given', async () => {
    const query = mockDbClient([])

    await getGames({ limit: 10, offset: 0 })

    expect(query).toHaveBeenCalledTimes(1)
    const template = query.mock.calls[0][0]
    expect(template.text).not.toContain('FROM league_user_changes luc')
  })

  test('omits the start_time bounds when startDate/endDate are not given', async () => {
    const query = mockDbClient([])
    const leagueId = 'league-1' as LeagueId

    await getGames({ leagueId, limit: 10, offset: 0 })

    expect(query).toHaveBeenCalledTimes(1)
    const template = query.mock.calls[0][0]
    expect(template.text).not.toContain('g.start_time >=')
    expect(template.text).not.toContain('g.start_time <=')
  })

  test('filters on start_time when startDate/endDate are given', async () => {
    const query = mockDbClient([])
    const leagueId = 'league-1' as LeagueId
    const startDate = Date.parse('2026-07-01T00:00:00.000Z')
    const endDate = Date.parse('2026-07-21T23:59:59.999Z')

    await getGames({ leagueId, limit: 10, offset: 0, startDate, endDate })

    expect(query).toHaveBeenCalledTimes(1)
    const template = query.mock.calls[0][0]
    expect(template.text).toContain('g.start_time >=')
    expect(template.text).toContain('g.start_time <=')
    expect(template.values).toContainEqual(new Date(startDate))
    expect(template.values).toContainEqual(new Date(endDate))
  })
})

describe('games/game-models/getRecentGamesForUser', () => {
  test('excludes results-exempt games from a user profile recent-games list', async () => {
    const query = mockDbClient([])
    const userId = makeSbUserId(1)

    await getRecentGamesForUser(userId, 6, OWNER_VIEWER)

    expect(query).toHaveBeenCalledTimes(1)
    const template = query.mock.calls[0][0]
    expect(template.text).toContain("(g.config->>'resultsExempt')::boolean IS NOT TRUE")
  })
})

describe('games/game-models match history unlisted lobby games', () => {
  const PROFILE_USER = makeSbUserId(1)
  const queries = [
    [
      'getGamesForUser',
      (viewer: MatchHistoryViewer) =>
        getGamesForUser({ userId: PROFILE_USER, viewer, limit: 10, offset: 0 }),
    ],
    [
      'getRecentGamesForUser',
      (viewer: MatchHistoryViewer) => getRecentGamesForUser(PROFILE_USER, 6, viewer),
    ],
  ] as const

  describe.each(queries)('%s', (_, runQuery) => {
    test.each([
      ['the profile user', PROFILE_USER],
      ['a co-player', makeSbUserId(2)],
      ['an observer', makeSbUserId(3)],
      ['an unrelated user', makeSbUserId(4)],
    ])(
      'lets unlisted games through for %s only if they played or observed',
      async (_, viewerId) => {
        const query = mockDbClient([])

        await runQuery({ userId: viewerId, canSeeUnlistedGames: false })

        expect(query).toHaveBeenCalledTimes(1)
        const template = query.mock.calls[0][0]
        expect(template.text).toContain("g.config->'gameSourceExtra'->>'visibility' =")
        expect(template.values).toContain('unlisted')
        expect(template.text).toContain('gv.game_id = g.id AND gv.user_id =')
        expect(template.text).toContain("g.config->'observers' @>")
        expect(template.values).toContain(viewerId)
        expect(template.values).toContain(JSON.stringify([viewerId]))
      },
    )

    test('hides every unlisted game from a logged-out viewer', async () => {
      const query = mockDbClient([])

      await runQuery({ userId: undefined, canSeeUnlistedGames: false })

      expect(query).toHaveBeenCalledTimes(1)
      const template = query.mock.calls[0][0]
      expect(template.values).toContain('unlisted')
      expect(template.text).not.toContain('gv.user_id')
      expect(template.text).not.toContain("g.config->'observers'")
    })

    test('shows every unlisted game to a viewer who can see them all', async () => {
      const query = mockDbClient([])

      await runQuery({ userId: makeSbUserId(4), canSeeUnlistedGames: true })

      expect(query).toHaveBeenCalledTimes(1)
      const template = query.mock.calls[0][0]
      expect(template.text).not.toContain('visibility')
      expect(template.values).not.toContain('unlisted')
    })
  })
})

describe('games/game-models/setNetcodeV2Session', () => {
  test('updates the game row with the given session id', async () => {
    const query = mockDbClient([])

    await setNetcodeV2Session('game-1', 1234567890123)

    expect(query).toHaveBeenCalledTimes(1)
    const template = query.mock.calls[0][0]
    expect(template.text).toContain('UPDATE games')
    expect(template.text).toContain('SET')
    expect(template.text).toContain('netcode_v2_session')
    expect(template.values).toEqual([1234567890123, 'game-1'])
  })
})

describe('games/game-models/addNetcodeV2RelayEvents', () => {
  test('appends the events as a jsonb array onto the (possibly-null) existing history', async () => {
    const query = mockDbClient([])
    const events: NetcodeV2RelayEvent[] = [
      { kind: 'home', relayId: 1, relayAddr: '10.0.0.1:14900', at: 1000 },
    ]

    await addNetcodeV2RelayEvents('game-1', events)

    expect(query).toHaveBeenCalledTimes(1)
    const template = query.mock.calls[0][0]
    expect(template.text).toContain('UPDATE games')
    expect(template.text).toContain("COALESCE(netcode_v2_relays, '[]'::jsonb)")
    expect(template.text).toContain('||')
    expect(template.values).toEqual([JSON.stringify(events), 'game-1'])
  })

  test('is a no-op for an empty event list', async () => {
    const query = mockDbClient([])

    await addNetcodeV2RelayEvents('game-1', [])

    expect(query).not.toHaveBeenCalled()
  })

  test('includes an event region when the coordinator recorded one', async () => {
    const query = mockDbClient([])
    const events: NetcodeV2RelayEvent[] = [
      { kind: 'home', relayId: 1, relayAddr: '10.0.0.1:14900', region: 'us-east', at: 1000 },
    ]

    await addNetcodeV2RelayEvents('game-1', events)

    expect(query).toHaveBeenCalledTimes(1)
    const template = query.mock.calls[0][0]
    expect(template.values).toEqual([JSON.stringify(events), 'game-1'])
    expect(template.values[0]).toContain('"region":"us-east"')
  })
})

describe('games/game-models/setNetcodeV2RequestedRegions', () => {
  test('overwrites the column with the given entries as a jsonb array', async () => {
    const query = mockDbClient([])
    const requested: NetcodeV2RequestedRegion[] = [
      {
        slot: 0,
        userId: makeSbUserId(1),
        observer: false,
        region: makeGameServerRegionId('us-east'),
        rttMs: 24,
      },
    ]

    await setNetcodeV2RequestedRegions('game-1', requested)

    expect(query).toHaveBeenCalledTimes(1)
    const template = query.mock.calls[0][0]
    expect(template.text).toContain('UPDATE games')
    expect(template.text).toContain('netcode_v2_requested_regions')
    // An overwrite, not an append: this is create-time truth, written once.
    expect(template.text).not.toContain('||')
    expect(template.values).toEqual([JSON.stringify(requested), 'game-1'])
  })

  test('writes a region-less entry without the optional keys', async () => {
    const query = mockDbClient([])
    const requested: NetcodeV2RequestedRegion[] = [
      {
        slot: 0,
        userId: makeSbUserId(1),
        observer: true,
        region: undefined,
        rttMs: undefined,
        manual: undefined,
      },
    ]

    await setNetcodeV2RequestedRegions('game-1', requested)

    const template = query.mock.calls[0][0]
    expect(JSON.parse(template.values[0])).toEqual([{ slot: 0, userId: 1, observer: true }])
  })
})

describe('games/game-models/getNetcodeV2DebugInfo', () => {
  test('normalizes the BIGINT session id and returns the relay history', async () => {
    const relays: NetcodeV2RelayEvent[] = [
      { kind: 'home', relayId: 1, relayAddr: '10.0.0.1:14900', at: 1000 },
    ]
    const requestedRegions: NetcodeV2RequestedRegion[] = [
      {
        slot: 0,
        userId: makeSbUserId(1),
        observer: false,
        region: makeGameServerRegionId('us-east'),
        manual: true,
      },
    ]
    mockDbClient([
      {
        /* eslint-disable eslint-core/camelcase */
        netcode_v2_session: '1234567890123',
        netcode_v2_relays: relays,
        netcode_v2_requested_regions: requestedRegions,
        /* eslint-enable eslint-core/camelcase */
      },
    ])

    const result = await getNetcodeV2DebugInfo('game-1')

    expect(result).toEqual({ session: 1234567890123, relays, requestedRegions })
  })

  test('returns a null session and empty lists for a game with no netcode-v2 history', async () => {
    mockDbClient([
      {
        /* eslint-disable eslint-core/camelcase */
        netcode_v2_session: null,
        netcode_v2_relays: null,
        netcode_v2_requested_regions: null,
        /* eslint-enable eslint-core/camelcase */
      },
    ])

    const result = await getNetcodeV2DebugInfo('game-1')

    expect(result).toEqual({ session: null, relays: [], requestedRegions: [] })
  })

  test('loads a stored event with no region, from before the field existed', async () => {
    const relays: NetcodeV2RelayEvent[] = [
      { kind: 'home', relayId: 1, relayAddr: '10.0.0.1:14900', at: 1000 },
    ]
    // eslint-disable-next-line eslint-core/camelcase
    mockDbClient([{ netcode_v2_session: '1234567890123', netcode_v2_relays: relays }])

    const result = await getNetcodeV2DebugInfo('game-1')

    expect(result).toEqual({ session: 1234567890123, relays, requestedRegions: [] })
    expect(result.relays[0]).not.toHaveProperty('region')
  })

  test('selects the requested-regions column alongside the session and relay history', async () => {
    const query = mockDbClient([])

    await getNetcodeV2DebugInfo('game-1')

    const template = query.mock.calls[0][0]
    expect(template.text).toContain('netcode_v2_requested_regions')
  })
})

describe('games/game-models/wasUserInGame', () => {
  test('is true when the query finds the user in the game, false otherwise', async () => {
    mockDbClient([{ '?column?': 1 }])
    expect(await wasUserInGame('game-1', makeSbUserId(7))).toBe(true)

    mockDbClient([])
    expect(await wasUserInGame('game-1', makeSbUserId(7))).toBe(false)
  })

  test('accepts a player through their games_users row or an observer through the game config', async () => {
    const query = mockDbClient([])
    const userId = makeSbUserId(7)

    await wasUserInGame('game-1', userId)

    expect(query).toHaveBeenCalledTimes(1)
    const template = query.mock.calls[0][0]
    expect(template.text).toContain(
      'EXISTS (SELECT 1 FROM games_users gu WHERE gu.game_id = g.id AND gu.user_id =',
    )
    // Observers have no games_users row; they're found by containment on the config's observer
    // list, which takes a one-element JSON array (not a bare scalar) on the right-hand side.
    expect(template.text).toMatch(/g\.config->'observers' @> \$\d+::jsonb/)
    expect(template.values).toEqual(['game-1', userId, JSON.stringify([userId])])
  })
})
