import { RouterContext } from '@koa/router'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import {
  makeSeasonId,
  MATCHMAKING_FINAL_RANKS_DELAY_MS,
  MatchmakingSeason,
  MatchmakingType,
} from '../../../common/matchmaking'
import { makeSbUserId } from '../../../common/users/sb-user-id'
import {
  getFinalizedRanksForSeason,
  getMatchmakingSeasonsByIds,
  isMissingFinalizedRanks,
} from '../matchmaking/models'
import { FakeClock } from '../time/testing/fake-clock'
import { findUsersById } from '../users/user-model'
import { LadderApi } from './ladder-api'

vi.mock('./finalize-rankings-job', () => ({ FinalizeRankingsJob: class {} }))
vi.mock('./rankings', () => ({
  doFullRankingsUpdate: vi.fn(),
  getRankings: vi.fn(),
  getRankingsForUser: vi.fn(),
  seasonNeedsFullRankingsUpdate: vi.fn().mockResolvedValue(false),
}))
vi.mock('../matchmaking/models', () => ({
  getFinalizedRanksForSeason: vi.fn(),
  getManyMatchmakingRatings: vi.fn(),
  getMatchmakingRatingsForUser: vi.fn(),
  getMatchmakingSeasonsByIds: vi.fn(),
  isMissingFinalizedRanks: vi.fn(),
}))
vi.mock('../users/user-model', () => ({ findUserById: vi.fn(), findUsersById: vi.fn() }))

const SEASON_END = 1_700_000_000_000
const SEASON: MatchmakingSeason = {
  id: makeSeasonId(11),
  startDate: new Date(SEASON_END - 1000),
  endDate: new Date(SEASON_END),
  name: 'Season',
  resetMmr: false,
  divisionTableVersion: 2,
}

function makeCtx(): RouterContext {
  return {
    params: { matchmakingType: MatchmakingType.Match1v1, seasonId: String(SEASON.id) },
    request: { query: {} },
  } as any
}

describe('server/ladder/ladder-api/getPreviousSeasonRankings', () => {
  let clock: FakeClock
  let api: LadderApi

  beforeEach(() => {
    clock = new FakeClock()
    clock.setCurrentTime(SEASON_END + 1)
    api = new LadderApi(
      {} as any,
      { getCurrentSeason: vi.fn().mockResolvedValue({ id: makeSeasonId(12) }) } as any,
      clock,
    )
    vi.mocked(getMatchmakingSeasonsByIds).mockResolvedValue([SEASON])
    vi.mocked(getFinalizedRanksForSeason).mockResolvedValue([])
    vi.mocked(findUsersById).mockResolvedValue([])
    vi.mocked(isMissingFinalizedRanks).mockResolvedValue(true)
  })

  test('says when the final ranks are due if the season ended without them being saved', async () => {
    const result = await api.getPreviousSeasonRankings(makeCtx())
    expect(result.players).toEqual([])
    expect(result.finalRanksDueAt).toBe(SEASON_END + MATCHMAKING_FINAL_RANKS_DELAY_MS)
  })

  test('has no due time for a mode without ranks in a finalized season', async () => {
    vi.mocked(isMissingFinalizedRanks).mockResolvedValue(false)
    const result = await api.getPreviousSeasonRankings(makeCtx())
    expect(result.finalRanksDueAt).toBeUndefined()
  })

  test('has no due time for a season that is still running', async () => {
    clock.setCurrentTime(SEASON_END - 1)
    const result = await api.getPreviousSeasonRankings(makeCtx())
    expect(result.finalRanksDueAt).toBeUndefined()
  })

  test('has no due time once there are ranks', async () => {
    vi.mocked(getFinalizedRanksForSeason).mockResolvedValue([
      { userId: makeSbUserId(1), rank: 1, lastPlayedDate: new Date(SEASON_END - 1) } as any,
    ])
    const result = await api.getPreviousSeasonRankings(makeCtx())
    expect(result.players).toHaveLength(1)
    expect(result.finalRanksDueAt).toBeUndefined()
  })
})
