import { cleanup, render, screen, waitFor } from '@testing-library/react'
import i18next from 'i18next'
import { initReactI18next } from 'react-i18next'
import { Provider as ReduxProvider } from 'react-redux'
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { GetLeagueByIdResponse, LeagueJson, makeLeagueId } from '../../common/leagues/leagues'
import { MatchmakingType } from '../../common/matchmaking'
import { encodePrettyId } from '../../common/pretty-id'
import { asMockedFunction } from '../../common/testing/mocks'
import createStore from '../create-store'
import { dispatch } from '../dispatch-registry'
import { fetchJson } from '../network/fetch'
import { FetchError } from '../network/fetch-errors'
import {
  leagueFromMessageLink,
  LeagueLinkCard,
  LeagueLinkCardContent,
  loadLeagueForLink,
  resetLeagueLinkFetchesForTesting,
} from './league-link-card'

vi.mock('../network/fetch', () => ({
  fetchJson: vi.fn(),
}))
vi.mock('../dispatch-registry', () => ({
  dispatch: vi.fn(),
}))

const fetchJsonMock = asMockedFunction(fetchJson)
const dispatchMock = asMockedFunction(dispatch)

beforeAll(async () => {
  await i18next
    .use(initReactI18next)
    .init({ lng: 'en', resources: {}, interpolation: { escapeValue: false } })
})

const LEAGUE_UUID = '5eed0000-0000-4000-8000-0000000000a1'
const LEAGUE_ID = makeLeagueId(LEAGUE_UUID)
const ROUTE_ID = encodePrettyId(LEAGUE_UUID)
const BASE = 'https://shieldbattery.net'

function notFoundError(): FetchError {
  return new FetchError(new Response('', { status: 404, statusText: 'Not Found' }), '')
}

function serverError(): FetchError {
  return new FetchError(new Response('', { status: 500, statusText: 'Server Error' }), '')
}

const NOW = 1_000_000_000_000
const DAY = 24 * 60 * 60 * 1000

function makeLeague(overrides: Partial<LeagueJson> = {}): LeagueJson {
  return {
    id: LEAGUE_ID,
    name: 'Summer Brawl',
    matchmakingType: MatchmakingType.Match1v1,
    description: 'A league',
    signupsAfter: NOW - 30 * DAY,
    startAt: NOW - 3 * DAY,
    endAt: NOW + 4 * DAY,
    ...overrides,
  }
}

function leagueResponse(overrides: Partial<LeagueJson> = {}): GetLeagueByIdResponse {
  return { league: makeLeague(overrides) }
}

describe('client/leagues/league-link-card/leagueFromMessageLink', () => {
  test('a route id alone names the league', () => {
    expect(leagueFromMessageLink(`${BASE}/leagues/${ROUTE_ID}`)).toEqual({
      leagueId: LEAGUE_ID,
      subPage: undefined,
    })
    expect(leagueFromMessageLink(`${BASE}/leagues/${ROUTE_ID}/`)).toEqual({
      leagueId: LEAGUE_ID,
      subPage: undefined,
    })
  })

  test('the slug is ignored, whatever it says', () => {
    for (const slug of ['summer-brawl', '_', 'a-stale-name']) {
      expect(leagueFromMessageLink(`${BASE}/leagues/${ROUTE_ID}/${slug}`)).toEqual({
        leagueId: LEAGUE_ID,
        subPage: undefined,
      })
    }
  })

  test.each(['info', 'leaderboard', 'games'])('the %s page is kept', subPage => {
    expect(leagueFromMessageLink(`${BASE}/leagues/${ROUTE_ID}/summer-brawl/${subPage}`)).toEqual({
      leagueId: LEAGUE_ID,
      subPage,
    })
    expect(leagueFromMessageLink(`${BASE}/leagues/${ROUTE_ID}/_/${subPage}/`)).toEqual({
      leagueId: LEAGUE_ID,
      subPage,
    })
  })

  test('an unrecognized page still names the league, with no page', () => {
    expect(leagueFromMessageLink(`${BASE}/leagues/${ROUTE_ID}/summer-brawl/rules`)).toEqual({
      leagueId: LEAGUE_ID,
      subPage: undefined,
    })
  })

  test('the leagues list and the admin area name no league', () => {
    expect(leagueFromMessageLink(`${BASE}/leagues`)).toBeUndefined()
    expect(leagueFromMessageLink(`${BASE}/leagues/`)).toBeUndefined()
    expect(leagueFromMessageLink(`${BASE}/leagues/admin`)).toBeUndefined()
    expect(leagueFromMessageLink(`${BASE}/leagues/admin/${ROUTE_ID}`)).toBeUndefined()
    expect(leagueFromMessageLink(`${BASE}/leagues/admin/add`)).toBeUndefined()
  })

  test('a route id that is not a league id names no league', () => {
    expect(leagueFromMessageLink(`${BASE}/leagues/not-an-id/summer-brawl`)).toBeUndefined()
    expect(leagueFromMessageLink(`${BASE}/leagues/${ROUTE_ID}x`)).toBeUndefined()
    expect(leagueFromMessageLink(`${BASE}/leagues/${ROUTE_ID.slice(1)}`)).toBeUndefined()
    expect(leagueFromMessageLink(`${BASE}/leagues/${LEAGUE_UUID}`)).toBeUndefined()
    expect(leagueFromMessageLink(`${BASE}/leagues/!!!!!!!!!!!!!!!!!!!!!!`)).toBeUndefined()
    // Same 16 bytes as the real route id, spelled with unused low bits set in the final character.
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
    const lastValue = alphabet.indexOf(ROUTE_ID.at(-1)!)
    const alias = ROUTE_ID.slice(0, -1) + alphabet[lastValue | 1]
    expect(leagueFromMessageLink(`${BASE}/leagues/${alias}`)).toBeUndefined()
  })

  test('paths with segments past the page name no league', () => {
    expect(
      leagueFromMessageLink(`${BASE}/leagues/${ROUTE_ID}/summer-brawl/games/extra`),
    ).toBeUndefined()
  })

  test('an empty segment names no league', () => {
    expect(leagueFromMessageLink(`${BASE}/leagues/${ROUTE_ID}//games`)).toBeUndefined()
    expect(leagueFromMessageLink(`${BASE}//leagues/${ROUTE_ID}`)).toBeUndefined()
  })

  test('other ShieldBattery paths name no league', () => {
    expect(leagueFromMessageLink(`${BASE}/games/${ROUTE_ID}`)).toBeUndefined()
    expect(leagueFromMessageLink(`${BASE}/league/${ROUTE_ID}`)).toBeUndefined()
  })

  test('a league-shaped path on a foreign origin names no league', () => {
    expect(leagueFromMessageLink(`https://example.com/leagues/${ROUTE_ID}`)).toBeUndefined()
    expect(leagueFromMessageLink('not a url')).toBeUndefined()
  })
})

describe('client/leagues/league-link-card/loadLeagueForLink', () => {
  beforeEach(() => {
    resetLeagueLinkFetchesForTesting()
    fetchJsonMock.mockReset()
    dispatchMock.mockReset()
  })

  test('concurrent cards for one league share a single fetch', async () => {
    const payload = leagueResponse()
    fetchJsonMock.mockResolvedValue(payload)

    const results = await Promise.all([
      loadLeagueForLink(LEAGUE_ID),
      loadLeagueForLink(LEAGUE_ID),
      loadLeagueForLink(LEAGUE_ID),
    ])

    expect(results).toEqual([undefined, undefined, undefined])
    expect(fetchJsonMock).toHaveBeenCalledTimes(1)
    expect(dispatchMock).toHaveBeenCalledTimes(1)
    expect(dispatchMock).toHaveBeenCalledWith({ type: '@leagues/get', payload })
  })

  test('different leagues are fetched separately', async () => {
    fetchJsonMock.mockResolvedValue(leagueResponse())

    await Promise.all([
      loadLeagueForLink(LEAGUE_ID),
      loadLeagueForLink(makeLeagueId('5eed0000-0000-4000-8000-0000000000a2')),
    ])

    expect(fetchJsonMock).toHaveBeenCalledTimes(2)
  })

  test('a 404 is remembered, so it is not fetched again', async () => {
    fetchJsonMock.mockRejectedValue(notFoundError())

    expect(await loadLeagueForLink(LEAGUE_ID)).toBe('notFound')
    expect(await loadLeagueForLink(LEAGUE_ID)).toBe('notFound')

    expect(fetchJsonMock).toHaveBeenCalledTimes(1)
    expect(dispatchMock).not.toHaveBeenCalled()
  })

  test('any other failure is evicted, so a later card retries', async () => {
    fetchJsonMock.mockRejectedValueOnce(serverError())
    expect(await loadLeagueForLink(LEAGUE_ID)).toBe('error')

    fetchJsonMock.mockResolvedValueOnce(leagueResponse())
    expect(await loadLeagueForLink(LEAGUE_ID)).toBeUndefined()

    expect(fetchJsonMock).toHaveBeenCalledTimes(2)
  })

  test('a network failure is evicted too', async () => {
    fetchJsonMock.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    expect(await loadLeagueForLink(LEAGUE_ID)).toBe('error')

    fetchJsonMock.mockResolvedValueOnce(leagueResponse())
    expect(await loadLeagueForLink(LEAGUE_ID)).toBeUndefined()
  })
})

describe('client/leagues/league-link-card/LeagueLinkCard', () => {
  beforeEach(() => {
    resetLeagueLinkFetchesForTesting()
    fetchJsonMock.mockReset()
    dispatchMock.mockReset()
    vi.spyOn(Date, 'now').mockReturnValue(NOW)
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  function renderCard(league?: LeagueJson) {
    const store = createStore()
    if (league) {
      store.dispatch({ type: '@leagues/get', payload: { league } })
    }
    return render(
      <ReduxProvider store={store}>
        <div data-testid='container'>
          <LeagueLinkCard target={{ leagueId: LEAGUE_ID, subPage: undefined }} />
        </div>
      </ReduxProvider>,
    )
  }

  test('a league already in the store renders with no fetch', () => {
    renderCard(makeLeague())

    expect(screen.getByText('Summer Brawl')).toBeTruthy()
    expect(screen.getByTestId('league-link-card-view-button')).toBeTruthy()
    expect(fetchJsonMock).not.toHaveBeenCalled()
  })

  test('a league that is not found renders nothing', async () => {
    fetchJsonMock.mockRejectedValue(notFoundError())
    renderCard()

    await waitFor(() => expect(screen.getByTestId('container').childElementCount).toBe(0))
    expect(fetchJsonMock).toHaveBeenCalledTimes(1)
  })

  test('a league that fails to load renders nothing', async () => {
    fetchJsonMock.mockRejectedValue(serverError())
    renderCard()

    await waitFor(() => expect(screen.getByTestId('container').childElementCount).toBe(0))
  })
})

describe('client/leagues/league-link-card/LeagueLinkCardContent', () => {
  afterEach(() => {
    cleanup()
  })

  function renderContent(league: LeagueJson | undefined) {
    return render(<LeagueLinkCardContent league={league} now={NOW} onClick={() => {}} />)
  }

  test('a league that has not started shows its signups and start', () => {
    const { container } = renderContent(
      makeLeague({ startAt: NOW + 2 * DAY, endAt: NOW + 9 * DAY }),
    )

    expect(container.textContent).toContain('1v1')
    expect(container.textContent).toContain('Accepting signups')
    expect(container.textContent).toContain('Starts')
    expect(container.textContent).not.toContain('Ends')
  })

  test('a running league shows when it ends', () => {
    const { container } = renderContent(makeLeague())

    expect(container.textContent).toContain('Running now!')
    expect(container.textContent).toContain('Ends')
    expect(container.textContent).not.toContain('Accepting signups')
  })

  test('an ended league shows when it ended', () => {
    const { container } = renderContent(
      makeLeague({ startAt: NOW - 20 * DAY, endAt: NOW - 2 * DAY }),
    )

    expect(container.textContent).toContain('Ended')
    expect(container.textContent).not.toContain('Running now!')
    expect(container.textContent).not.toContain('Accepting signups')
  })

  test('the league image is the card backdrop when it has one', () => {
    const { container } = renderContent(makeLeague({ imagePath: '/files/leagues/image.jpg' }))
    expect(container.querySelector('img[src="/files/leagues/image.jpg"]')).toBeTruthy()
  })

  test('a league with no image draws no backdrop image', () => {
    const { container } = renderContent(makeLeague())
    expect(container.querySelector('img')).toBeNull()
  })

  test('no league renders the loading placeholder', () => {
    const { container } = renderContent(undefined)
    expect(container.querySelector('[data-testid="league-link-card-view-button"]')).toBeNull()
    expect(container.firstElementChild?.getAttribute('aria-hidden')).toBe('true')
  })
})
