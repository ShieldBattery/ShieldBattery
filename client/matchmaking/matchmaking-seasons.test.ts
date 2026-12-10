import { beforeEach, describe, expect, test, vi } from 'vitest'
import { makeSeasonId, MatchmakingSeasonJson } from '../../common/matchmaking'
import { asMockedFunction } from '../../common/testing/mocks'
import { dispatch } from '../dispatch-registry'
import { fetchJson } from '../network/fetch'
import { FetchError } from '../network/fetch-errors'
import {
  findSeasonAt,
  loadMatchmakingSeasons,
  resetMatchmakingSeasonsFetchForTesting,
} from './matchmaking-seasons'

vi.mock('../network/fetch', () => ({
  fetchJson: vi.fn(),
}))
vi.mock('../dispatch-registry', () => ({
  dispatch: vi.fn(),
}))

const fetchJsonMock = asMockedFunction(fetchJson)
const dispatchMock = asMockedFunction(dispatch)

function serverError(): FetchError {
  return new FetchError(new Response('', { status: 500, statusText: 'Server Error' }), '')
}

describe('client/matchmaking/matchmaking-seasons/loadMatchmakingSeasons', () => {
  beforeEach(() => {
    resetMatchmakingSeasonsFetchForTesting()
    fetchJsonMock.mockReset()
    dispatchMock.mockReset()
  })

  test('fetches the seasons once per session', async () => {
    fetchJsonMock.mockResolvedValue({ seasons: [], current: makeSeasonId(1) })

    await Promise.all([loadMatchmakingSeasons(), loadMatchmakingSeasons()])
    await loadMatchmakingSeasons()

    expect(fetchJsonMock).toHaveBeenCalledTimes(1)
    expect(dispatchMock).toHaveBeenCalledTimes(1)
  })

  test('retries after a failure', async () => {
    fetchJsonMock.mockRejectedValueOnce(serverError())
    fetchJsonMock.mockResolvedValueOnce({ seasons: [], current: makeSeasonId(1) })

    await loadMatchmakingSeasons()
    expect(dispatchMock).not.toHaveBeenCalled()
    await loadMatchmakingSeasons()

    expect(fetchJsonMock).toHaveBeenCalledTimes(2)
    expect(dispatchMock).toHaveBeenCalledTimes(1)
  })
})

describe('client/matchmaking/matchmaking-seasons/findSeasonAt', () => {
  function season(id: number, startDate: number, endDate?: number): MatchmakingSeasonJson {
    return {
      id: makeSeasonId(id),
      name: `Season ${id}`,
      startDate,
      endDate,
      resetMmr: false,
      divisionTableVersion: 2,
    }
  }

  const SEASONS = [season(3, 3000), season(2, 2000, 3000), season(1, 1000, 2000)]

  test('finds the season running at a time', () => {
    expect(findSeasonAt(SEASONS, 2500)?.id).toBe(makeSeasonId(2))
    expect(findSeasonAt(SEASONS, 9000)?.id).toBe(makeSeasonId(3))
  })

  test("places a season's end in the next season", () => {
    expect(findSeasonAt(SEASONS, 2000)?.id).toBe(makeSeasonId(2))
    expect(findSeasonAt(SEASONS, 3000)?.id).toBe(makeSeasonId(3))
  })

  test('finds nothing before the first season or when its season is missing', () => {
    expect(findSeasonAt(SEASONS, 500)).toBeUndefined()
    expect(findSeasonAt([season(3, 3000)], 2500)).toBeUndefined()
  })
})
