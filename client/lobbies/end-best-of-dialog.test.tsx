import { render, screen } from '@testing-library/react'
import i18next from 'i18next'
import { LazyMotion } from 'motion/react'
import { initReactI18next } from 'react-i18next'
import { Provider as ReduxProvider } from 'react-redux'
import { beforeAll, describe, expect, test, vi } from 'vitest'
import { GameType } from '../../common/games/game-type'
import { Lobby } from '../../common/lobbies'
import {
  LobbyBestOfGameJson,
  LobbyBestOfJson,
  LobbyBestOfSides,
} from '../../common/lobbies/lobby-best-of'
import { makeSbLobbyId } from '../../common/lobbies/sb-lobby-id'
import { createHuman } from '../../common/lobbies/slot'
import { MapInfo } from '../../common/maps'
import { SbUser } from '../../common/users/sb-user'
import { makeSbUserId } from '../../common/users/sb-user-id'
import createStore from '../create-store'
import { KeyListenerBoundary } from '../keyboard/key-listener'
import { domMax } from '../motion-features'
import { LobbyEndBestOfDialog } from './end-best-of-dialog'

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

function makeLobby(): Lobby {
  const host = createHuman(ALICE, 't')
  return {
    id: makeSbLobbyId('lobby'),
    name: 'Lobby',
    map: { id: 'map', name: 'Map', mapData: { slots: 2, umsSlots: 2 } } as unknown as MapInfo,
    mapQueue: [],
    createdAt: 0,
    gameType: GameType.TopVsBottom,
    gameSubType: 1,
    teams: [
      { name: 'Top', teamId: 1, isObserver: false, slots: [host], hiddenSlots: [] },
      {
        name: 'Bottom',
        teamId: 2,
        isObserver: false,
        slots: [createHuman(BOB, 'p')],
        hiddenSlots: [],
      },
    ],
    bench: [],
    host,
    useLegacyLimits: false,
    starcraftCompatibleReplays: true,
    lockedAlliances: false,
    visibility: 'listed',
  }
}

/** Who played the games of these tests' series. */
const PLAYERS: LobbyBestOfSides = [[ALICE], [BOB]]

const won = (winner: 0 | 1, gameId: string): LobbyBestOfGameJson => ({
  gameId,
  players: PLAYERS,
  status: 'won',
  winner,
})

/** Renders the dialog over a lobby running `bestOf`, returning the text of its body. */
function renderBody(bestOf: LobbyBestOfJson): string | null {
  const store = createStore()
  store.dispatch({ type: '@users/loadUsers', payload: USERS })
  store.dispatch({
    type: '@lobbies/init',
    payload: {
      type: 'init',
      lobby: makeLobby(),
      userInfos: USERS,
      readyUsers: [],
      shuffleCount: 0,
      mapStatuses: [],
      series: [],
      bestOfs: [bestOf],
    },
  })
  const { unmount } = render(
    <ReduxProvider store={store}>
      <LazyMotion features={domMax}>
        <KeyListenerBoundary>
          <LobbyEndBestOfDialog onCancel={vi.fn()} close={vi.fn()} onConfirm={vi.fn()} />
        </KeyListenerBoundary>
      </LazyMotion>
    </ReduxProvider>,
  )
  const text = screen.getByTestId('end-best-of-body').textContent
  unmount()
  return text
}

describe('LobbyEndBestOfDialog', () => {
  const openEnded = (games: LobbyBestOfGameJson[]): LobbyBestOfJson => ({
    id: 'series',
    sides: [[ALICE], [BOB]],
    sideNames: ['Nexus', null],
    games,
  })
  const pending: LobbyBestOfGameJson = { gameId: 'pending', players: PLAYERS, status: 'pending' }

  test('says a series with no set length goes to the side ahead', () => {
    const games = [won(0, 'a'), won(1, 'b'), won(0, 'c')]
    expect(renderBody(openEnded(games))).toBe(
      'Nexus and bob are at 2–1. Ending the series now gives it to Nexus.',
    )
    expect(renderBody(openEnded([...games, pending]))).toBe(
      "Nexus and bob are at 2–1. Ending the series now gives it to Nexus, and a game still waiting for its result won't count.",
    )
  })

  test('says a series with no set length that is level ends as a draw', () => {
    const games = [won(0, 'a'), won(1, 'b')]
    expect(renderBody(openEnded(games))).toBe(
      'Nexus and bob are at 1–1. Ending the series now ends it as a draw.',
    )
    expect(renderBody(openEnded([...games, pending]))).toBe(
      "Nexus and bob are at 1–1. Ending the series now ends it as a draw, and a game still waiting for its result won't count.",
    )
  })

  test('says a series with no win counted, or with a set length, is left unfinished', () => {
    expect(renderBody(openEnded([pending]))).toBe(
      "Nexus and bob are at 0–0. Ending the series now leaves it unfinished, and a game still waiting for its result won't count.",
    )
    expect(renderBody(openEnded([]))).toBe(
      'Nexus and bob are at 0–0. Ending the series now leaves it unfinished.',
    )
    expect(renderBody({ ...openEnded([won(0, 'a')]), length: 5 })).toBe(
      'Nexus and bob are at 1–0. Ending the series now leaves it unfinished.',
    )
  })
})
