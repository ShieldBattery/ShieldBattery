import { NydusClient, RouteInfo } from 'nydus-client'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { GameSetup } from '../../common/games/game-launch-config'
import { GameLoaderEvent } from '../../common/games/game-loader-network'
import { ReportedGameStatus } from '../../common/games/game-status'
import { GameType } from '../../common/games/game-type'
import { TypedIpcRenderer } from '../../common/ipc'
import { SlotType } from '../../common/lobbies/slot'
import { MatchmakingType } from '../../common/matchmaking'
import { makeSbUserId } from '../../common/users/sb-user-id'
import { Dispatchable, registerDispatch } from '../dispatch-registry'
import { participatingGameAtom } from '../games/game-atoms'
import { jotaiStore } from '../jotai-store'
import { postGameAtom, postGameHistoryState } from '../matchmaking/post-game-atoms'
import { RootState } from '../root-reducer'
import registerModule from './socket-handlers'

vi.mock('../network/fetch', () => ({ fetchJson: vi.fn(() => Promise.resolve({})) }))

vi.mock('../logging/logger', () => ({
  default: { verbose: vi.fn(), debug: vi.fn(), warning: vi.fn(), error: vi.fn() },
}))

vi.mock('../i18n/i18next', () => ({ default: { language: 'en' } }))

const SELF = makeSbUserId(1)
const OPPONENT = makeSbUserId(2)

const STATE = {
  auth: { self: { user: { id: SELF, name: 'self', created: 0 } } },
  relationships: { blocks: new Map() },
  settings: { account: { replayNameTemplate: '' } },
  selfRank: { byType: new Map(), currentSeason: undefined },
} as unknown as RootState

function makeSetup(gameId: string, matchmakingType: MatchmakingType | undefined): GameSetup {
  return {
    gameId,
    map: { name: 'Fighting Spirit' },
    gameType: matchmakingType ? GameType.OneVsOne : GameType.Melee,
    matchmakingType,
    slots: [
      { userId: SELF, race: 'p', type: SlotType.Human, teamId: 0 },
      { userId: OPPONENT, race: 'z', type: SlotType.Human, teamId: 0 },
    ],
    users: [
      { id: SELF, name: 'self' },
      { id: OPPONENT, name: 'opponent' },
    ],
  } as unknown as GameSetup
}

let sendLoaderEvent: (gameId: string, event: GameLoaderEvent) => void
let sendStatus: (status: Partial<ReportedGameStatus> & Pick<ReportedGameStatus, 'id'>) => void

beforeEach(() => {
  jotaiStore.set(participatingGameAtom, undefined)
  jotaiStore.set(postGameAtom, undefined)
  history.replaceState(null, '', '/')

  const dispatch = (action: Dispatchable) => {
    if (typeof action === 'function') {
      action(dispatch, () => STATE)
    }
  }
  registerDispatch(dispatch)

  const registerRoute = vi.fn()
  const on = vi.fn()
  const ipcRenderer = { on, invoke: vi.fn() }
  on.mockReturnValue(ipcRenderer)
  registerModule({
    ipcRenderer: ipcRenderer as unknown as TypedIpcRenderer,
    siteSocket: { registerRoute } as unknown as NydusClient,
  })

  const [, onLoaderEvent] = registerRoute.mock.calls.find(
    ([path]) => path === '/gameLoader/:gameId/:userId',
  )!
  sendLoaderEvent = (gameId, event) =>
    onLoaderEvent({ params: { gameId, userId: String(SELF) } } as unknown as RouteInfo, event)

  const [, onStatus] = on.mock.calls.find(([channel]) => channel === 'activeGameStatus')!
  sendStatus = status => onStatus({}, { state: 'unknown', isReplay: false, ...status })
})

function configure(gameId: string, matchmakingType: MatchmakingType | undefined) {
  sendLoaderEvent(gameId, {
    type: 'setGameConfig',
    gameId,
    setup: makeSetup(gameId, matchmakingType),
  } as GameLoaderEvent)
}

describe('client/active-game/socket-handlers/post-game screen', () => {
  test('opens on the first exit of a matchmaking game that reached playing', () => {
    configure('game-1', MatchmakingType.Match1v1)
    sendStatus({ id: 'game-1', state: 'launching' })
    sendStatus({ id: 'game-1', state: 'playing' })
    expect(jotaiStore.get(postGameAtom)).toBeUndefined()

    sendStatus({ id: 'game-1', state: 'finished' })

    expect(jotaiStore.get(postGameAtom)?.gameId).toBe('game-1')
    expect(jotaiStore.get(postGameAtom)?.exitedNormally).toBe(true)
    expect(history.state).toBe(postGameHistoryState('game-1'))

    const pushState = vi.spyOn(history, 'pushState')
    sendStatus({ id: 'game-1', state: 'unknown' })
    expect(pushState).not.toHaveBeenCalled()
    pushState.mockRestore()
  })

  test('opens when the game process goes away without a result', () => {
    configure('game-1', MatchmakingType.Match1v1)
    sendStatus({ id: 'game-1', state: 'playing' })
    sendStatus({ id: 'game-1', state: 'unknown' })
    expect(jotaiStore.get(postGameAtom)?.gameId).toBe('game-1')
    expect(jotaiStore.get(postGameAtom)?.exitedNormally).toBe(false)
  })

  test("is discarded once the next game reaches playing, and opens for that game's exit", () => {
    configure('game-1', MatchmakingType.Match1v1)
    sendStatus({ id: 'game-1', state: 'playing' })
    sendStatus({ id: 'game-1', state: 'finished' })

    configure('game-2', MatchmakingType.Match1v1)
    sendStatus({ id: 'game-2', state: 'launching' })
    expect(jotaiStore.get(postGameAtom)?.gameId).toBe('game-1')
    sendStatus({ id: 'game-2', state: 'playing' })
    expect(jotaiStore.get(postGameAtom)).toBeUndefined()

    sendStatus({ id: 'game-2', state: 'finished' })
    expect(jotaiStore.get(postGameAtom)?.gameId).toBe('game-2')
  })

  test('does not open for a replay', () => {
    configure('game-1', MatchmakingType.Match1v1)
    sendStatus({ id: 'game-1', state: 'playing' })
    jotaiStore.set(postGameAtom, undefined)

    sendStatus({ id: 'game-1', state: 'playing', isReplay: true })
    sendStatus({ id: 'game-1', state: 'finished', isReplay: true })
    expect(jotaiStore.get(postGameAtom)).toBeUndefined()
  })

  test('does not open for a lobby game', () => {
    configure('game-1', undefined)
    sendStatus({ id: 'game-1', state: 'playing' })
    sendStatus({ id: 'game-1', state: 'finished' })
    expect(jotaiStore.get(postGameAtom)).toBeUndefined()
  })

  test('does not open for a matchmaking game that failed to launch', () => {
    configure('game-1', MatchmakingType.Match1v1)
    sendStatus({ id: 'game-1', state: 'launching' })
    sendStatus({ id: 'game-1', state: 'error' })
    sendStatus({ id: 'game-1', state: 'unknown' })
    expect(jotaiStore.get(postGameAtom)).toBeUndefined()
    expect(history.state).toBeNull()
  })
})
