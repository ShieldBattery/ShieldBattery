import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import i18next from 'i18next'
import { LazyMotion } from 'motion/react'
import { initReactI18next } from 'react-i18next'
import { Provider as ReduxProvider } from 'react-redux'
import { beforeAll, describe, expect, test, vi } from 'vitest'
import { GameType } from '../../../common/games/game-type'
import { Lobby } from '../../../common/lobbies'
import { LobbyBestOfJson } from '../../../common/lobbies/lobby-best-of'
import { LobbySeriesGameJson } from '../../../common/lobbies/lobby-network'
import { makeSbLobbyId } from '../../../common/lobbies/sb-lobby-id'
import { createHuman } from '../../../common/lobbies/slot'
import { MapInfo, SbMapId } from '../../../common/maps'
import { SbUser } from '../../../common/users/sb-user'
import { makeSbUserId, SbUserId } from '../../../common/users/sb-user-id'
import createStore from '../../create-store'
import { domMax } from '../../motion-features'
import { BestOfScoreTile } from './best-of-score-tile'
import { RoomMapBanner } from './room-map-banner'

vi.mock('../../maps/action-creators', () => ({ batchGetMapInfo: () => () => {} }))
vi.mock('../../maps/map-thumbnail', () => ({ ReduxMapThumbnail: () => null }))
vi.mock('../../maps/map-image', () => ({ MapInfoImage: () => null }))

beforeAll(async () => {
  await i18next
    .use(initReactI18next)
    .init({ lng: 'en', resources: {}, interpolation: { escapeValue: false } })
})

const ALICE = makeSbUserId(1)
const BOB = makeSbUserId(2)
const CAROL = makeSbUserId(3)
const DAVE = makeSbUserId(4)
const USERS: SbUser[] = [
  { id: ALICE, name: 'Pachi', created: 0 },
  { id: BOB, name: 'dronebro', created: 0 },
  { id: CAROL, name: 'carol', created: 0 },
  { id: DAVE, name: 'dave', created: 0 },
]

const LOBBY: Lobby = {
  id: makeSbLobbyId('lobby'),
  name: 'Lobby',
  map: {
    id: 'map',
    name: 'Map',
    mapData: { slots: 2, umsSlots: 2, width: 128, height: 128, tileset: 0 },
  } as unknown as MapInfo,
  mapQueue: [],
  createdAt: 0,
  gameType: GameType.TopVsBottom,
  gameSubType: 1,
  teams: [
    {
      name: 'Top',
      teamId: 1,
      isObserver: false,
      slots: [createHuman(ALICE, 't')],
      hiddenSlots: [],
    },
    {
      name: 'Bottom',
      teamId: 2,
      isObserver: false,
      slots: [createHuman(BOB, 'p')],
      hiddenSlots: [],
    },
  ],
  bench: [],
  host: createHuman(ALICE, 't'),
  useLegacyLimits: false,
  starcraftCompatibleReplays: true,
  lockedAlliances: false,
  visibility: 'listed',
}

function finishedGame(
  gameId: string,
  teams: SbUserId[][],
  winners: SbUserId[],
): LobbySeriesGameJson {
  return {
    gameId,
    mapId: 'map' as SbMapId,
    teams: teams.map((players, index) => ({
      teamId: index + 1,
      players: players.map(userId => ({ type: 'human' as const, userId, race: 'z' as const })),
    })),
    result: {
      durationMs: 125000,
      outcomes: teams.flat().map(userId => ({
        userId,
        result: winners.includes(userId) ? ('win' as const) : ('loss' as const),
      })),
    },
  }
}

function makeStore(series: LobbySeriesGameJson[], bestOfs: LobbyBestOfJson[]) {
  const store = createStore()
  store.dispatch({ type: '@users/loadUsers', payload: USERS })
  store.dispatch({
    type: '@lobbies/init',
    payload: {
      type: 'init',
      lobby: LOBBY,
      userInfos: USERS,
      readyUsers: [],
      shuffleCount: 0,
      mapStatuses: [],
      series,
      bestOfs,
    },
  })
  return store
}

/**
 * Reads a row of results the way it reads out: each result chip as its name in brackets, followed
 * by what the chip marks.
 */
function readResults(element: HTMLElement): string {
  const copy = element.cloneNode(true) as HTMLElement
  for (const chip of Array.from(copy.querySelectorAll('[role=img]'))) {
    chip.replaceWith(`[${chip.getAttribute('aria-label')}]`)
  }
  return copy.textContent ?? ''
}

function renderBanner(
  store: ReturnType<typeof makeStore>,
  onOpenSeriesResults: (bestOfId: string) => void = () => {},
) {
  render(
    <ReduxProvider store={store}>
      <LazyMotion features={domMax}>
        <RoomMapBanner
          viewerId={ALICE}
          onArrangeTeams={() => {}}
          onOpenSeriesSetup={() => {}}
          onOpenSeriesResults={onOpenSeriesResults}
          onEndBestOf={() => {}}
          onDiscardBestOfGame={() => {}}
          onWatchReplay={() => {}}
          onViewGameSummary={() => {}}
        />
      </LazyMotion>
    </ReduxProvider>,
  )
}

function openAllGames() {
  fireEvent.click(screen.getByRole('button', { name: /All games/ }))
}

const DUEL_SERIES: LobbyBestOfJson = {
  id: 'duel',
  length: 3,
  sides: [[ALICE], [BOB]],
  games: [
    { gameId: 'g1', players: [[ALICE], [BOB]], status: 'won', winner: 1 },
    { gameId: 'g2', players: [[ALICE], [BOB]], status: 'noWinner' },
  ],
}

/** The duel series' games, as the lobby finished them. */
const DUEL_GAMES = [
  finishedGame('g1', [[ALICE], [BOB]], [ALICE]),
  finishedGame('g2', [[ALICE], [BOB]], []),
]

describe('RoomMapBanner games list', () => {
  test('lists a series as one row that opens its full results, without its games', async () => {
    const onOpenSeriesResults = vi.fn()
    const ended: LobbyBestOfJson = { ...DUEL_SERIES, outcome: { kind: 'unfinished' } }
    renderBanner(
      makeStore([...DUEL_GAMES, finishedGame('g3', [[ALICE], [BOB]], [BOB])], [ended]),
      onOpenSeriesResults,
    )
    openAllGames()

    const row = screen.getByTestId('series-best-of-row')
    expect(row.textContent).toContain('Series · Best of 3 · Ended early')
    expect(row.textContent).toContain('Pachi')
    expect(row.textContent).toContain('dronebro')
    // A series that ended early has no winner to mark.
    expect(row.querySelectorAll('[role=img]')).toHaveLength(1)
    expect(row.querySelector('[role=img]')?.getAttribute('aria-label')).toBe('0 – 1')
    // Only the game played outside the series has a row of its own.
    expect(screen.getAllByTestId('series-game-row')).toHaveLength(1)
    // A lobby that has played a series has no standings of its own to show.
    expect(screen.queryByText('Standings')).toBeNull()

    fireEvent.click(row)
    expect(onOpenSeriesResults).toHaveBeenCalledWith('duel')
    await waitFor(() => expect(screen.queryByTestId('series-best-of-row')).toBeNull())
  })

  test('lists a series that ended with nothing played, and opens its results', () => {
    const onOpenSeriesResults = vi.fn()
    const empty: LobbyBestOfJson = {
      ...DUEL_SERIES,
      games: [],
      outcome: { kind: 'unfinished' },
    }
    renderBanner(makeStore([], [empty]), onOpenSeriesResults)
    openAllGames()

    const row = screen.getByTestId('series-best-of-row')
    expect(row.textContent).toContain('Series · Best of 3 · Ended early')
    expect(row.querySelector('[role=img]')?.getAttribute('aria-label')).toBe('0 – 0')
    fireEvent.click(row)
    expect(onOpenSeriesResults).toHaveBeenCalledWith('duel')
  })

  test('marks the sides of a decided series on its row, and draws its pips', () => {
    const decided: LobbyBestOfJson = { ...DUEL_SERIES, outcome: { kind: 'won', winner: 1 } }
    renderBanner(makeStore([...DUEL_GAMES, finishedGame('g3', [[ALICE], [BOB]], [BOB])], [decided]))
    openAllGames()

    const row = screen.getByTestId('series-best-of-row')
    expect(row.textContent).toContain('Series · Best of 3 · Final')
    const labels = Array.from(row.querySelectorAll('[role=img]')).map(el =>
      el.getAttribute('aria-label'),
    )
    // Side 1 on the left, then the score, then side 2.
    expect(labels).toEqual(['Loss', '0 – 1', 'Win'])
  })

  test('names the winner of a plain one against one game first', () => {
    renderBanner(makeStore([finishedGame('g1', [[ALICE], [BOB]], [BOB])], []))
    openAllGames()

    expect(screen.getByText('Standings')).toBeTruthy()
    expect(readResults(screen.getByTestId('series-game-result'))).toBe('[Win]dronebro[Loss]Pachi')
  })

  test('says a plain game is waiting for its results until it has them', () => {
    const { result: _, ...waiting } = finishedGame('g1', [[ALICE], [BOB]], [])
    renderBanner(makeStore([waiting], []))
    openAllGames()

    expect(readResults(screen.getByTestId('series-game-result'))).toBe('Waiting for results')
  })

  test('offers no list that would hold only the series the timeline shows', () => {
    const onOpenSeriesResults = vi.fn()
    renderBanner(makeStore(DUEL_GAMES, [DUEL_SERIES]), onOpenSeriesResults)

    expect(screen.queryByRole('button', { name: /All games/ })).toBeNull()
    fireEvent.click(screen.getByTestId('timeline-full-results-button'))
    expect(onOpenSeriesResults).toHaveBeenCalledWith('duel')
  })

  test('opens the full results of the series it shows from the score tile', () => {
    const onOpenSeriesResults = vi.fn()
    renderBanner(makeStore(DUEL_GAMES, [DUEL_SERIES]), onOpenSeriesResults)

    fireEvent.click(screen.getByRole('button', { name: 'Full results, 0 – 1' }))
    expect(onOpenSeriesResults).toHaveBeenCalledWith('duel')
  })

  test("opens a shown series' full results from the earlier-games chip", () => {
    const onOpenSeriesResults = vi.fn()
    // The strip measures no width here, so the score tile leaves no room for any game tile.
    renderBanner(makeStore(DUEL_GAMES, [DUEL_SERIES]), onOpenSeriesResults)

    const chip = screen.getByTestId('timeline-overflow-chip')
    expect(chip.getAttribute('aria-haspopup')).toBeNull()
    fireEvent.click(chip)
    expect(onOpenSeriesResults).toHaveBeenCalledWith('duel')
  })

  test('opens the list from the earlier-games chip of a lobby with no series up', () => {
    renderBanner(makeStore(DUEL_GAMES, []))

    const chip = screen.getByTestId('timeline-overflow-chip')
    fireEvent.click(chip)
    expect(chip.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getAllByTestId('series-game-row')).toHaveLength(2)
  })
})

describe('series result chips', () => {
  const WON: LobbyBestOfJson = {
    ...DUEL_SERIES,
    games: [
      { gameId: 'g1', players: [[ALICE], [BOB]], status: 'won', winner: 0 },
      { gameId: 'g2', players: [[ALICE], [BOB]], status: 'won', winner: 0 },
    ],
  }
  const ENDED_EARLY: LobbyBestOfJson = { ...WON, outcome: { kind: 'unfinished' } }
  const SERIES_WON: LobbyBestOfJson = { ...WON, outcome: { kind: 'won', winner: 0 } }
  const DRAWN: LobbyBestOfJson = { ...WON, outcome: { kind: 'drawn' } }

  function chipsOf(testId: string) {
    return Array.from(screen.getByTestId(testId).querySelectorAll('[role=img]')).map(chip =>
      chip.getAttribute('aria-label'),
    )
  }

  test.each([
    ['running', DUEL_SERIES, [], []],
    ['ended early', ENDED_EARLY, [], []],
    ['won', SERIES_WON, ['Win'], ['Loss']],
    ['drawn', DRAWN, ['Draw'], ['Draw']],
  ])('the score tile of a series that is %s', (_name, bestOf, first, second) => {
    render(
      <ReduxProvider store={makeStore([], [bestOf])}>
        <LazyMotion features={domMax}>
          <BestOfScoreTile bestOf={bestOf} onOpenResults={() => {}} />
        </LazyMotion>
      </ReduxProvider>,
    )

    expect(chipsOf('best-of-score-row-1')).toEqual(first)
    expect(chipsOf('best-of-score-row-2')).toEqual(second)
  })
})
