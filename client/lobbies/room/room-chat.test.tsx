import { fireEvent, render, screen } from '@testing-library/react'
import i18next from 'i18next'
import { initReactI18next } from 'react-i18next'
import { Provider as ReduxProvider } from 'react-redux'
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest'
import { GameType } from '../../../common/games/game-type'
import { Lobby } from '../../../common/lobbies'
import { LobbyBestOfJson } from '../../../common/lobbies/lobby-best-of'
import { LobbySeriesGameJson } from '../../../common/lobbies/lobby-network'
import { makeSbLobbyId } from '../../../common/lobbies/sb-lobby-id'
import { createHuman } from '../../../common/lobbies/slot'
import { MapInfo, SbMapId } from '../../../common/maps'
import { SbUser } from '../../../common/users/sb-user'
import { makeSbUserId, SbUserId } from '../../../common/users/sb-user-id'
import enCatalog from '../../../server/public/locales/en/global.json'
import createStore from '../../create-store'
import { BestOfCorrectedLine, BestOfEndedLine, BestOfStartedLine } from './best-of-chat-lines'
import { GameSummaryCard } from './room-chat'

vi.mock('../../maps/map-thumbnail', () => ({ ReduxMapThumbnail: () => null }))

beforeAll(async () => {
  await i18next
    .use(initReactI18next)
    .init({ lng: 'en', resources: {}, interpolation: { escapeValue: false } })
})

const ALICE = makeSbUserId(1)
const BOB = makeSbUserId(2)
const USERS: SbUser[] = [
  { id: ALICE, name: 'alice', created: 0 },
  { id: BOB, name: 'bob', created: 0 },
]

const LOBBY: Lobby = {
  id: makeSbLobbyId('lobby'),
  name: 'Lobby',
  map: { id: 'map', name: 'Map', mapData: { slots: 2, umsSlots: 2 } } as unknown as MapInfo,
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

/** A finished game that Alice won, by its own results. */
const GAME: LobbySeriesGameJson = {
  gameId: 'g1',
  mapId: 'map' as SbMapId,
  teams: [
    { teamId: 1, players: [{ type: 'human', userId: ALICE, race: 'z' }] },
    { teamId: 2, players: [{ type: 'human', userId: BOB, race: 'p' }] },
  ],
  result: {
    durationMs: 125000,
    outcomes: [
      { userId: ALICE, result: 'win' },
      { userId: BOB, result: 'loss' },
    ],
  },
}

function renderCard(bestOfs: LobbyBestOfJson[]) {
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
      series: [GAME],
      bestOfs,
    },
  })
  render(
    <ReduxProvider store={store}>
      <GameSummaryCard gameId='g1' />
    </ReduxProvider>,
  )
}

const SERIES: LobbyBestOfJson = {
  id: 'series',
  length: 3,
  sides: [[ALICE], [BOB]],
  games: [{ gameId: 'g1', players: [[ALICE], [BOB]], status: 'won', winner: 1 }],
}

describe('GameSummaryCard headline', () => {
  test("names the series side that won a series' game, as the room writes a side", () => {
    renderCard([{ ...SERIES, sideNames: ['Nexus', 'Ironclad'] }])
    // The series counts the game for its second side, whatever the game's own results say.
    expect(screen.getByTitle('Game 1: Ironclad won (02:05)')).toBeTruthy()
  })

  test("names an unnamed side by its members' names", () => {
    renderCard([SERIES])
    expect(screen.getByTitle('Game 1: bob won (02:05)')).toBeTruthy()
  })

  test('keeps naming the winning team by the lobby when the series does not count the game', () => {
    renderCard([
      {
        ...SERIES,
        games: [{ gameId: 'g1', players: [[ALICE], [BOB]], status: 'notCounted' }],
      },
    ])
    expect(screen.getByTitle('Game 1: Team 1 won (02:05)')).toBeTruthy()
  })

  test('keeps naming the winning team by the lobby for a game outside a series', () => {
    renderCard([])
    expect(screen.getByTitle('Game 1: Team 1 won (02:05)')).toBeTruthy()
  })
})

describe('GameSummaryCard roster', () => {
  test('marks the winning team with a win chip and the others with a loss chip', () => {
    renderCard([])
    fireEvent.click(screen.getByRole('button', { expanded: false }))

    const chipOf = (team: string) =>
      screen.getByText(team).parentElement?.querySelector('[role=img]')?.getAttribute('aria-label')
    expect(chipOf('Team 1')).toBe('Win')
    expect(chipOf('Team 2')).toBe('Loss')
  })
})

function renderLine(bestOfs: LobbyBestOfJson[], line: React.ReactElement) {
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
      series: [GAME],
      bestOfs,
    },
  })
  return render(<ReduxProvider store={store}>{line}</ReduxProvider>)
}

const SIDES: [SbUserId[], SbUserId[]] = [[ALICE], [BOB]]

describe('series chat lines', () => {
  test('write an unnamed side as clickable usernames', () => {
    const { container } = renderLine(
      [SERIES],
      <BestOfStartedLine bestOfId='series' length={3} sides={SIDES} />,
    )
    expect(container.textContent).toBe('Series started: Best of 3 · alice vs bob')
    expect(screen.getByText('alice').closest('[tabindex]')).toBeTruthy()
    expect(screen.getByText('bob').closest('[tabindex]')).toBeTruthy()
  })

  test('join several members of an unnamed side with commas', () => {
    const { container } = renderLine(
      [{ ...SERIES, sides: [[ALICE, BOB], [ALICE]] }],
      <BestOfStartedLine
        bestOfId='series'
        title='Finals'
        length={3}
        sides={[[ALICE, BOB], [ALICE]]}
      />,
    )
    expect(container.textContent).toBe('Series started: Finals · Best of 3 · alice, bob vs alice')
  })

  test('write a named side as plain text', () => {
    const { container } = renderLine(
      [{ ...SERIES, sideNames: ['Nexus', 'Ironclad'] }],
      <BestOfStartedLine bestOfId='series' length={3} sides={SIDES} />,
    )
    expect(container.textContent).toBe('Series started: Best of 3 · Nexus vs Ironclad')
    expect(screen.getByText('Nexus').closest('[tabindex]')).toBeNull()
  })

  test('name the winner of a series and of a corrected game', () => {
    const ended = renderLine(
      [SERIES],
      <BestOfEndedLine
        bestOfId='series'
        sides={SIDES}
        score={[1, 2]}
        outcome={{ kind: 'won', winner: 1 }}
      />,
    )
    expect(ended.container.textContent).toBe('bob won the series 2–1')
    expect(screen.getByText('bob').closest('[tabindex]')).toBeTruthy()
    ended.unmount()

    const corrected = renderLine(
      [SERIES],
      <BestOfCorrectedLine
        bestOfId='series'
        sides={SIDES}
        correction={{ kind: 'resultAdded', winner: 0 }}
      />,
    )
    expect(corrected.container.textContent).toBe('A win was added for alice')
    expect(screen.getByText('alice').closest('[tabindex]')).toBeTruthy()
  })
})

describe('series chat lines with the generated English catalog', () => {
  const lobbiesCatalog = { lobbies: enCatalog.lobbies }

  beforeAll(() => {
    i18next.addResourceBundle('en', 'translation', lobbiesCatalog, true, true)
  })
  afterAll(() => {
    i18next.removeResourceBundle('en', 'translation')
  })

  test.each([
    {
      name: 'started',
      line: <BestOfStartedLine bestOfId='series' length={3} sides={SIDES} />,
      expected: 'Series started: Best of 3 · alice vs bob',
    },
    {
      name: 'started with a title',
      line: <BestOfStartedLine bestOfId='series' title='Finals' length={3} sides={SIDES} />,
      expected: 'Series started: Finals · Best of 3 · alice vs bob',
    },
    {
      name: 'won',
      line: (
        <BestOfEndedLine
          bestOfId='series'
          sides={SIDES}
          score={[1, 2]}
          outcome={{ kind: 'won', winner: 1 }}
        />
      ),
      expected: 'bob won the series 2–1',
    },
    {
      name: 'game winner set',
      line: (
        <BestOfCorrectedLine
          bestOfId='series'
          sides={SIDES}
          correction={{ kind: 'gameResult', gameNumber: 2, result: { status: 'won', winner: 1 } }}
        />
      ),
      expected: 'Game 2 now counts as a win for bob',
    },
    {
      name: 'result added',
      line: (
        <BestOfCorrectedLine
          bestOfId='series'
          sides={SIDES}
          correction={{ kind: 'resultAdded', winner: 0 }}
        />
      ),
      expected: 'A win was added for alice',
    },
    {
      name: 'result removed',
      line: (
        <BestOfCorrectedLine
          bestOfId='series'
          sides={SIDES}
          correction={{ kind: 'resultRemoved', winner: 1 }}
        />
      ),
      expected: 'An added win for bob was removed',
    },
  ])('render the $name line from the catalog strings', ({ line, expected }) => {
    const { container } = renderLine([SERIES], line)
    expect(container.textContent).not.toContain('{{')
    expect(container.textContent).toBe(expected)
  })
})
