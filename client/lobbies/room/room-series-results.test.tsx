import { act, fireEvent, render, screen } from '@testing-library/react'
import i18next from 'i18next'
import { LazyMotion } from 'motion/react'
import { initReactI18next } from 'react-i18next'
import { Provider as ReduxProvider } from 'react-redux'
import { beforeAll, describe, expect, test, vi } from 'vitest'
import { GameType } from '../../../common/games/game-type'
import { Lobby, Team } from '../../../common/lobbies'
import { LobbyBestOfJson } from '../../../common/lobbies/lobby-best-of'
import { makeSbLobbyId } from '../../../common/lobbies/sb-lobby-id'
import { createHuman, Slot } from '../../../common/lobbies/slot'
import { MapInfo } from '../../../common/maps'
import { SbUser } from '../../../common/users/sb-user'
import { makeSbUserId, SbUserId } from '../../../common/users/sb-user-id'
import createStore from '../../create-store'
import { domMax } from '../../motion-features'
import { RoomSeriesResults } from './room-series-results'

// The results themselves have their own tests; these are about the page around them.
vi.mock('./series-results', () => ({ SeriesResults: () => null }))

beforeAll(async () => {
  await i18next
    .use(initReactI18next)
    .init({ lng: 'en', resources: {}, interpolation: { escapeValue: false } })
})

const HOST = makeSbUserId(1)
const RIVAL = makeSbUserId(2)
const USERS: SbUser[] = [
  { id: HOST, name: 'host', created: 0 },
  { id: RIVAL, name: 'rival', created: 0 },
]

function makeTeam(name: string, teamId: number, slots: Slot[]): Team {
  return { name, teamId, isObserver: false, slots, hiddenSlots: [] }
}

function makeLobby(): Lobby {
  const hostSlot = createHuman(HOST, 't')
  return {
    id: makeSbLobbyId('lobby'),
    name: 'Lobby',
    map: { id: 'map', name: 'Map', mapData: { slots: 2, umsSlots: 2 } } as unknown as MapInfo,
    mapQueue: [],
    createdAt: 0,
    gameType: GameType.Melee,
    gameSubType: 0,
    teams: [makeTeam('Players', 0, [hostSlot, createHuman(RIVAL, 'z')])],
    bench: [],
    host: hostSlot,
    useLegacyLimits: false,
    starcraftCompatibleReplays: true,
    lockedAlliances: false,
    visibility: 'listed',
  }
}

const EARLIER: LobbyBestOfJson = {
  id: 'earlier',
  length: 3,
  sides: [[HOST], [RIVAL]],
  games: [],
  outcome: { kind: 'unfinished' },
}
const ENDED: LobbyBestOfJson = {
  id: 'ended',
  length: 1,
  sides: [[HOST], [RIVAL]],
  games: [{ gameId: 'g1', players: [[HOST], [RIVAL]], status: 'won', winner: 0 }],
  outcome: { kind: 'won', winner: 0 },
}
const RUNNING: LobbyBestOfJson = {
  id: 'running',
  length: 3,
  sides: [[HOST], [RIVAL]],
  games: [],
}

function renderPage({
  bestOfs,
  bestOfId,
  viewerId = HOST,
}: {
  bestOfs: LobbyBestOfJson[]
  bestOfId: string
  viewerId?: SbUserId
}) {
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
      bestOfs,
    },
  })
  const onClose = vi.fn()
  const onEditSeries = vi.fn()
  const onCorrectResults = vi.fn()

  render(
    <ReduxProvider store={store}>
      <LazyMotion features={domMax}>
        <RoomSeriesResults
          bestOfId={bestOfId}
          viewerId={viewerId}
          onClose={onClose}
          onEditSeries={onEditSeries}
          onCorrectResults={onCorrectResults}
          onWatchReplay={vi.fn()}
          onViewGameSummary={vi.fn()}
        />
      </LazyMotion>
    </ReduxProvider>,
  )

  return { store, onClose, onEditSeries, onCorrectResults }
}

function queryButtons() {
  return {
    correct: screen.queryByTestId('series-results-correct-button'),
    edit: screen.queryByTestId('series-results-edit-button'),
  }
}

describe('RoomSeriesResults', () => {
  test('offers the host corrections to the latest series once it has ended', () => {
    const page = renderPage({ bestOfs: [EARLIER, ENDED], bestOfId: 'ended' })
    expect(queryButtons().edit).toBeNull()

    fireEvent.click(queryButtons().correct!)
    expect(page.onCorrectResults).toHaveBeenCalledTimes(1)
  })

  test('offers the host the edit form for the latest series while it runs', () => {
    const page = renderPage({ bestOfs: [ENDED, RUNNING], bestOfId: 'running' })
    expect(queryButtons().correct).toBeNull()

    fireEvent.click(queryButtons().edit!)
    expect(page.onEditSeries).toHaveBeenCalledTimes(1)
  })

  test('offers nothing for a series before the latest one', () => {
    renderPage({ bestOfs: [EARLIER, ENDED], bestOfId: 'earlier' })
    expect(queryButtons()).toEqual({ correct: null, edit: null })
  })

  test('offers nothing to a member who is not the host', () => {
    renderPage({ bestOfs: [ENDED], bestOfId: 'ended', viewerId: RIVAL })
    expect(queryButtons()).toEqual({ correct: null, edit: null })
  })

  test('offers nothing once the lobby is starting a game', () => {
    const page = renderPage({ bestOfs: [ENDED], bestOfId: 'ended' })
    expect(queryButtons().correct).not.toBeNull()

    act(() => {
      page.store.dispatch({ type: '@lobbies/updateCountdownStart', payload: { remainingMs: 5000 } })
    })
    expect(queryButtons()).toEqual({ correct: null, edit: null })
  })

  test('closes itself when the lobby no longer has the series', () => {
    const page = renderPage({ bestOfs: [ENDED], bestOfId: 'gone' })
    expect(page.onClose).toHaveBeenCalledTimes(1)
  })
})
