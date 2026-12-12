import { NydusClient, RouteInfo } from 'nydus-client'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { ReportedGameStatus } from '../../common/games/game-status'
import { GameType } from '../../common/games/game-type'
import { MatchmakingType } from '../../common/matchmaking'
import { DEFAULT_ACCOUNT_SETTINGS } from '../../common/settings/account-settings'
import { asMockedFunction } from '../../common/testing/mocks'
import { makeSbUserId } from '../../common/users/sb-user-id'
import { ReduxAction } from '../action-types'
import dialogReducer from '../dialogs/dialog-reducer'
import { DialogType } from '../dialogs/dialog-type'
import { DispatchFunction, registerDispatch } from '../dispatch-registry'
import { jotaiStore } from '../jotai-store'
import { RootState } from '../root-reducer'
import { externalShowSnackbar } from '../snackbars/snackbar-controller-registry'
import { draftMatchmakingTypeAtom, draftStateAtom } from './draft-atoms'
import {
  canceledMatchAtom,
  currentSearchInfoAtom,
  FoundMatch,
  foundMatchAtom,
  handledLobbyViolationPenaltyGamesAtom,
  launchingMatchmakingTypeAtom,
  matchLaunchingAtom,
} from './matchmaking-atoms'
import { postGameAtom } from './post-game-atoms'
import registerModule, { eventToAction } from './socket-handlers'

vi.mock('../audio/audio-manager', () => ({
  audioManager: { playSound: vi.fn() },
  AvailableSound: {
    EnteredQueue: 'enteredQueue',
    MatchFound: 'matchFound',
    MessageAlert: 'messageAlert',
  },
}))

vi.mock('../snackbars/snackbar-controller-registry', () => ({
  externalShowSnackbar: vi.fn(),
}))

const { ipcSend } = vi.hoisted(() => ({ ipcSend: vi.fn() }))

vi.mock('../../common/ipc', () => ({
  TypedIpcRenderer: class {
    send = ipcSend
    invoke = vi.fn()
    on = vi.fn()
  },
}))

vi.mock('../logging/logger', () => ({
  default: {
    verbose: vi.fn(),
    debug: vi.fn(),
    warning: vi.fn(),
    error: vi.fn(),
  },
}))

vi.mock('../i18n/i18next', () => ({
  default: { t: (_key: string, defaultValue: string) => defaultValue },
}))

vi.mock('./action-creators', () => ({
  closeAcceptMatchDialog: vi.fn(() => ({
    type: '@dialogs/close',
    payload: { dialogType: DialogType.AcceptMatch },
  })),
  openAcceptMatchDialog: vi.fn(() => ({
    type: '@dialogs/open',
    payload: { type: DialogType.AcceptMatch, keepOnTop: true },
    meta: { id: 'accept' },
  })),
  getCurrentMapPool: vi.fn(() => ({ type: '@matchmaking/getCurrentMapPool' })),
}))

const showSnackbarMock = asMockedFunction(externalShowSnackbar)

function makeMatch(): FoundMatch {
  return {
    matchId: 'match-1',
    matchmakingType: MatchmakingType.Match1v1,
    numPlayers: 2,
    acceptStart: 0,
    acceptTimeTotalMillis: 30000,
    acceptedPlayers: 0,
    hasAccepted: false,
  }
}

function makeSearchInfo() {
  return {
    searchedTypes: new Map([[MatchmakingType.Match1v1, 'p' as const]]),
    startTime: 0,
  }
}

/** Runs a thunk-or-value handler result, collecting anything it dispatches. */
function runHandler(
  result: unknown,
  dialogHistory: Array<{ type: DialogType }>,
  flashTaskbar = true,
  gameStatus?: ReportedGameStatus,
) {
  const dispatched: unknown[] = []
  const dispatch = ((action: unknown) => {
    dispatched.push(action)
  }) as DispatchFunction<any>
  const getState = (() => ({
    dialog: { history: dialogHistory },
    gameClient: { status: gameStatus, watchOnly: {} },
    settings: { account: { ...DEFAULT_ACCOUNT_SETTINGS, flashTaskbar } },
  })) as unknown as () => RootState

  if (typeof result === 'function') {
    ;(result as (d: DispatchFunction<any>, g: () => RootState) => void)(dispatch, getState)
  }

  return dispatched
}

function runDraftStarted(dialogHistory: Array<{ type: DialogType }> = [], flashTaskbar = true) {
  const event = {
    type: 'draftStarted',
    draftState: { isCompleted: false } as any,
    mapInfo: { id: 'map-1' } as any,
  }
  return runHandler(eventToAction.draftStarted(event as any), dialogHistory, flashTaskbar)
}

function runMatchFound(flashTaskbar = true) {
  const event = {
    type: 'matchFound',
    matchId: 'match-1',
    matchmakingType: MatchmakingType.Match1v1,
    numPlayers: 2,
    acceptedPlayers: 0,
    acceptTimeLeftMillis: 30000,
    acceptTimeTotalMillis: 30000,
    hasAccepted: false,
  }
  return runHandler(eventToAction.matchFound(event as any), [], flashTaskbar)
}

function runRequeue(dialogHistory: Array<{ type: DialogType }> = []) {
  return runHandler(eventToAction.requeue({ type: 'requeue' } as any), dialogHistory)
}

function runQueueStatus(gameStatus?: ReportedGameStatus) {
  return runHandler(eventToAction.queueStatus({ type: 'queueStatus' } as any), [], true, gameStatus)
}

describe('client/matchmaking/socket-handlers/matchFound', () => {
  beforeEach(() => {
    ipcSend.mockClear()
    jotaiStore.set(foundMatchAtom, undefined)
  })

  test('asks for attention when taskbar flashing is allowed', () => {
    runMatchFound()

    expect(ipcSend).toHaveBeenCalledExactlyOnceWith('userAttentionRequired')
    expect(jotaiStore.get(foundMatchAtom)).toBeDefined()
  })

  test('does not ask for attention when taskbar flashing is off', () => {
    runMatchFound(false)

    expect(ipcSend).not.toHaveBeenCalled()
    expect(jotaiStore.get(foundMatchAtom)).toBeDefined()
  })

  test('removes stale failure notices through accepting and drafting the next match', () => {
    let dialogs: ReturnType<typeof dialogReducer> = {
      history: [
        { id: 'other', type: DialogType.Simple },
        { id: 'canceled', type: DialogType.MatchCanceled },
        { id: 'failed', type: DialogType.FailedToAcceptMatch },
      ],
    }
    for (const action of runMatchFound()) {
      dialogs = dialogReducer(dialogs, action as ReduxAction)
    }
    expect(dialogs.history.map(d => d.type)).toEqual([DialogType.Simple, DialogType.AcceptMatch])

    for (const action of runDraftStarted(dialogs.history.slice())) {
      dialogs = dialogReducer(dialogs, action as ReduxAction)
    }
    expect(dialogs.history).toEqual([{ id: 'other', type: DialogType.Simple }])
  })

  test("closes the previous match's failure notices", () => {
    const dispatched = runMatchFound()

    expect(dispatched).toContainEqual({
      type: '@dialogs/close',
      payload: { dialogType: DialogType.MatchCanceled },
    })
    expect(dispatched).toContainEqual({
      type: '@dialogs/close',
      payload: { dialogType: DialogType.FailedToAcceptMatch },
    })
  })
})

describe('client/matchmaking/socket-handlers/draftStarted', () => {
  beforeEach(() => {
    showSnackbarMock.mockClear()
    ipcSend.mockClear()
    jotaiStore.set(foundMatchAtom, undefined)
    jotaiStore.set(currentSearchInfoAtom, undefined)
  })

  test('clears the found match once the accept phase is over', () => {
    jotaiStore.set(foundMatchAtom, makeMatch())

    runDraftStarted()

    expect(jotaiStore.get(foundMatchAtom)).toBeUndefined()
  })

  test('leaves the ongoing search info alone', () => {
    jotaiStore.set(foundMatchAtom, makeMatch())
    const searchInfo = makeSearchInfo()
    jotaiStore.set(currentSearchInfoAtom, searchInfo)

    runDraftStarted()

    expect(jotaiStore.get(currentSearchInfoAtom)).toBe(searchInfo)
  })

  test('asks for attention only when taskbar flashing is allowed', () => {
    runDraftStarted()
    expect(ipcSend).toHaveBeenCalledExactlyOnceWith('userAttentionRequired')

    ipcSend.mockClear()
    runDraftStarted([], false)
    expect(ipcSend).not.toHaveBeenCalled()
  })

  test('carries the found match type into the draft', () => {
    jotaiStore.set(foundMatchAtom, { ...makeMatch(), matchmakingType: MatchmakingType.Match2v2 })

    runDraftStarted()

    expect(jotaiStore.get(draftMatchmakingTypeAtom)).toBe(MatchmakingType.Match2v2)
  })
})

describe('client/matchmaking/socket-handlers/matchReady', () => {
  beforeEach(() => {
    jotaiStore.set(foundMatchAtom, undefined)
    jotaiStore.set(launchingMatchmakingTypeAtom, undefined)
  })

  function runMatchReady() {
    return runHandler(eventToAction.matchReady({ type: 'matchReady' }), [])
  }

  test('launches with the found match type', () => {
    jotaiStore.set(foundMatchAtom, makeMatch())

    runMatchReady()

    expect(jotaiStore.get(launchingMatchmakingTypeAtom)).toBe(MatchmakingType.Match1v1)
    expect(jotaiStore.get(foundMatchAtom)).toBeUndefined()
  })

  test('launches a drafted match with the type its draft carried', () => {
    jotaiStore.set(foundMatchAtom, { ...makeMatch(), matchmakingType: MatchmakingType.Match2v2 })
    runDraftStarted()

    runMatchReady()

    expect(jotaiStore.get(launchingMatchmakingTypeAtom)).toBe(MatchmakingType.Match2v2)
    expect(jotaiStore.get(draftMatchmakingTypeAtom)).toBeUndefined()
  })
})

describe('client/matchmaking/socket-handlers/requeue', () => {
  beforeEach(() => {
    showSnackbarMock.mockClear()
    jotaiStore.set(foundMatchAtom, undefined)
    jotaiStore.set(currentSearchInfoAtom, undefined)
    jotaiStore.set(canceledMatchAtom, undefined)
  })

  test('shows the returning-to-queue snackbar when the accept dialog is gone', () => {
    jotaiStore.set(foundMatchAtom, makeMatch())

    runRequeue()

    expect(showSnackbarMock).toHaveBeenCalledTimes(1)
    expect(jotaiStore.get(foundMatchAtom)).toBeUndefined()
  })

  test('stays quiet while the accept dialog is still up to say it itself', () => {
    jotaiStore.set(foundMatchAtom, makeMatch())

    runRequeue([{ type: DialogType.AcceptMatch }])

    expect(showSnackbarMock).not.toHaveBeenCalled()
    expect(jotaiStore.get(foundMatchAtom)).toBeUndefined()
  })

  test('stays quiet when neither a found match nor a canceled match explains the requeue', () => {
    runRequeue()

    expect(showSnackbarMock).not.toHaveBeenCalled()
    expect(jotaiStore.get(foundMatchAtom)).toBeUndefined()
  })
})

describe('client/matchmaking/socket-handlers/canceled match', () => {
  beforeEach(() => {
    showSnackbarMock.mockClear()
    jotaiStore.set(foundMatchAtom, undefined)
    jotaiStore.set(currentSearchInfoAtom, undefined)
    jotaiStore.set(canceledMatchAtom, undefined)
    jotaiStore.set(handledLobbyViolationPenaltyGamesAtom, new Set())
  })

  function openedDialogs(dispatched: unknown[]) {
    return dispatched.filter((a: any) => a.type === '@dialogs/open').map((a: any) => a.payload)
  }

  test('explains a canceled draft once the player is requeued', () => {
    runHandler(
      eventToAction.draftCancel({
        type: 'draftCancel',
        reason: 'playerLeft',
      }),
      [],
    )
    const dispatched = runRequeue()

    expect(openedDialogs(dispatched)).toEqual([
      { type: DialogType.MatchCanceled, initData: { phase: 'draft', reason: 'playerLeft' } },
    ])
    expect(showSnackbarMock).not.toHaveBeenCalled()
    expect(jotaiStore.get(canceledMatchAtom)).toBeUndefined()
  })

  test('explains a canceled game load once the player is requeued', () => {
    const cancelDispatched = runHandler(
      eventToAction.cancelLoading({
        type: 'cancelLoading',
        reason: 'loadTimeout',
      }),
      [],
    )
    const dispatched = runRequeue()

    expect(cancelDispatched).toContainEqual({
      type: '@dialogs/close',
      payload: { dialogType: DialogType.LaunchingGame },
    })
    expect(openedDialogs(dispatched)).toEqual([
      { type: DialogType.MatchCanceled, initData: { phase: 'load', reason: 'loadTimeout' } },
    ])
    expect(showSnackbarMock).not.toHaveBeenCalled()
  })

  test('offers a bug report to a player removed from the queue by a failed load', () => {
    runHandler(
      eventToAction.cancelLoading({
        type: 'cancelLoading',
        reason: 'playerFailedToLoad',
      }),
      [],
    )
    const dispatched = runQueueStatus()

    expect(openedDialogs(dispatched)).toEqual([])
    expect(showSnackbarMock).toHaveBeenCalledTimes(1)
    const [message, , options] = showSnackbarMock.mock.calls[0]
    expect(message).toBe('The game has failed to load.')
    expect(options?.action?.label).toBe('Report a bug')

    options!.action!.onClick()
    expect(openedDialogs(dispatched)).toEqual([{ type: DialogType.BugReport }])
  })

  test('shows the offender a pending-penalty anomaly dialog after queue removal', () => {
    runHandler(
      eventToAction.cancelLoading({
        type: 'cancelLoading',
        reason: 'gameAnomaly',
        penalty: 'pending',
      }),
      [],
    )
    const dispatched = runQueueStatus()

    expect(openedDialogs(dispatched)).toEqual([
      {
        type: DialogType.MatchCanceled,
        initData: {
          phase: 'load',
          reason: 'gameAnomaly',
          penalty: 'pending',
          requeued: false,
        },
      },
    ])
    expect(showSnackbarMock).not.toHaveBeenCalled()
    expect(jotaiStore.get(canceledMatchAtom)).toBeUndefined()

    // A duplicate status update cannot reopen the dialog after the retained state is consumed.
    expect(openedDialogs(runQueueStatus())).toEqual([])
  })

  test('shows a late penalty once without disrupting a later search', () => {
    const first = runHandler(
      eventToAction.lobbyViolationPenalty({
        type: 'lobbyViolationPenalty',
        gameId: 'late-game',
        penalty: 'lossAndBan',
        queueRemoved: true,
      }),
      [],
    )

    expect(openedDialogs(first)).toEqual([
      {
        type: DialogType.MatchCanceled,
        initData: {
          phase: 'load',
          reason: 'gameAnomaly',
          penalty: 'lossAndBan',
          queueRemoved: true,
          requeued: false,
        },
      },
    ])

    const laterSearch = makeSearchInfo()
    jotaiStore.set(currentSearchInfoAtom, laterSearch)
    const duplicate = runHandler(
      eventToAction.lobbyViolationPenalty({
        type: 'lobbyViolationPenalty',
        gameId: 'late-game',
        queueRemoved: true,
        penalty: 'lossAndBan',
      }),
      [],
    )

    expect(openedDialogs(duplicate)).toEqual([])
    expect(jotaiStore.get(currentSearchInfoAtom)).toBe(laterSearch)
  })
  test('preserves a current search when a late warning did not remove it', () => {
    const search = makeSearchInfo()
    jotaiStore.set(currentSearchInfoAtom, search)

    const dispatched = runHandler(
      eventToAction.lobbyViolationPenalty({
        type: 'lobbyViolationPenalty',
        gameId: 'warning-game',
        penalty: 'lossAndWarning',
        queueRemoved: false,
      }),
      [],
    )

    expect(openedDialogs(dispatched)).toEqual([
      {
        type: DialogType.MatchCanceled,
        initData: {
          phase: 'load',
          reason: 'gameAnomaly',
          penalty: 'lossAndWarning',
          queueRemoved: false,
          requeued: false,
        },
      },
    ])
    expect(jotaiStore.get(currentSearchInfoAtom)).toBe(search)
  })

  test('shows a requeued player the innocent anomaly dialog', () => {
    runHandler(
      eventToAction.cancelLoading({
        type: 'cancelLoading',
        reason: 'gameAnomaly',
      }),
      [],
    )
    const dispatched = runRequeue()

    expect(openedDialogs(dispatched)).toEqual([
      { type: DialogType.MatchCanceled, initData: { phase: 'load', reason: 'gameAnomaly' } },
    ])
    expect(showSnackbarMock).not.toHaveBeenCalled()
  })

  test('shows the innocent anomaly dialog without a requeue claim if the player leaves the queue', () => {
    runHandler(
      eventToAction.cancelLoading({
        type: 'cancelLoading',
        reason: 'gameAnomaly',
      }),
      [],
    )
    const dispatched = runQueueStatus()

    expect(openedDialogs(dispatched)).toEqual([
      {
        type: DialogType.MatchCanceled,
        initData: { phase: 'load', reason: 'gameAnomaly', requeued: false },
      },
    ])
    expect(showSnackbarMock).not.toHaveBeenCalled()
    expect(jotaiStore.get(canceledMatchAtom)).toBeUndefined()
  })

  test('keeps the existing generic notification for non-anomaly load failures', () => {
    runHandler(
      eventToAction.cancelLoading({
        type: 'cancelLoading',
        reason: 'playerFailedToLoad',
      }),
      [],
    )
    const dispatched = runQueueStatus()

    expect(openedDialogs(dispatched)).toEqual([])
    expect(showSnackbarMock).toHaveBeenCalledTimes(1)
    expect(showSnackbarMock.mock.calls[0][0]).toBe('The game has failed to load.')
    expect(jotaiStore.get(canceledMatchAtom)).toBeUndefined()

    // A later requeue from a different match isn't explained by the stale cancel.
    expect(openedDialogs(runRequeue())).toEqual([])
  })

  test('leaves a launch failure that has its own explanation without a notification', () => {
    runHandler(
      eventToAction.cancelLoading({
        type: 'cancelLoading',
        reason: 'playerFailedToLoad',
      }),
      [],
    )
    const dispatched = runQueueStatus({
      id: 'game-1',
      state: 'error',
      isReplay: false,
      launchErrorKind: 'verification',
    })

    expect(openedDialogs(dispatched)).toEqual([])
    expect(showSnackbarMock).not.toHaveBeenCalled()
    expect(jotaiStore.get(canceledMatchAtom)).toBeUndefined()
  })
})

describe('client/matchmaking/socket-handlers/removedByBan', () => {
  beforeEach(() => {
    showSnackbarMock.mockClear()
  })

  function runRemovedByBan() {
    return runHandler(eventToAction.removedByBan({ type: 'removedByBan' }), [])
  }

  test('ends a search without a notice of its own', () => {
    jotaiStore.set(currentSearchInfoAtom, makeSearchInfo())

    const dispatched = runRemovedByBan()

    expect(jotaiStore.get(currentSearchInfoAtom)).toBeUndefined()
    expect(dispatched.filter((a: any) => a.type === '@dialogs/open')).toEqual([])
    expect(showSnackbarMock).not.toHaveBeenCalled()
  })

  test('puts away an accept dialog, a draft, and a launching game', () => {
    jotaiStore.set(currentSearchInfoAtom, makeSearchInfo())
    jotaiStore.set(foundMatchAtom, makeMatch())
    jotaiStore.set(draftStateAtom, { isCompleted: false } as any)
    jotaiStore.set(draftMatchmakingTypeAtom, MatchmakingType.Match2v2)
    jotaiStore.set(matchLaunchingAtom, true)
    jotaiStore.set(launchingMatchmakingTypeAtom, MatchmakingType.Match2v2)

    const dispatched = runRemovedByBan()

    expect(dispatched).toContainEqual({
      type: '@dialogs/close',
      payload: { dialogType: DialogType.AcceptMatch },
    })
    expect(dispatched).toContainEqual({
      type: '@dialogs/close',
      payload: { dialogType: DialogType.LaunchingGame },
    })
    expect(dispatched.filter((a: any) => a.type === '@dialogs/open')).toEqual([])
    expect(jotaiStore.get(foundMatchAtom)).toBeUndefined()
    expect(jotaiStore.get(draftStateAtom)).toBeUndefined()
    expect(jotaiStore.get(draftMatchmakingTypeAtom)).toBeUndefined()
    expect(jotaiStore.get(matchLaunchingAtom)).toBe(false)
    expect(jotaiStore.get(launchingMatchmakingTypeAtom)).toBeUndefined()
    expect(showSnackbarMock).not.toHaveBeenCalled()
  })
})

describe('client/matchmaking/socket-handlers/matchmaking results', () => {
  test('passes on results for a game other than the last one played', () => {
    const dispatched = vi.fn()
    registerDispatch(dispatched)

    const registerRoute = vi.fn()
    registerModule({ siteSocket: { registerRoute } as unknown as NydusClient })
    const [, receive] = registerRoute.mock.calls.find(
      ([path]) => path === '/matchmaking-results/:userId',
    )!
    const event = { game: { id: 'game-1' } }
    receive({} as RouteInfo, event)

    expect(dispatched).toHaveBeenCalledWith({
      type: '@matchmaking/resultsReceived',
      payload: event,
    })
  })

  test("fills in the league changes of the post-game screen's game", () => {
    registerDispatch(vi.fn())
    const registerRoute = vi.fn()
    registerModule({ siteSocket: { registerRoute } as unknown as NydusClient })
    const [, receive] = registerRoute.mock.calls.find(
      ([path]) => path === '/matchmaking-results/:userId',
    )!
    jotaiStore.set(postGameAtom, {
      gameId: 'game-1',
      gameType: GameType.OneVsOne,
      matchmakingType: MatchmakingType.Match1v1,
      mapName: 'Map',
      selfId: makeSbUserId(1),
      players: [],
      exitedNormally: true,
      revealPlayed: false,
      statsRevealPlayed: false,
    })

    const season = { id: 1, name: 'Season', startDate: 0, resetMmr: false }
    receive({} as RouteInfo, { game: { id: 'game-2' }, leagueChanges: [], leagues: [], season })
    expect(jotaiStore.get(postGameAtom)?.viewerStanding).toBeUndefined()

    receive({} as RouteInfo, { game: { id: 'game-1' }, leagueChanges: [], leagues: [], season })
    expect(jotaiStore.get(postGameAtom)?.viewerStanding).toEqual({
      leagueChanges: [],
      leagues: [],
      season,
    })

    jotaiStore.set(postGameAtom, undefined)
  })
})
