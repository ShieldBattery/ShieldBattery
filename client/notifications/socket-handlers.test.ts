import type { NydusClient } from 'nydus-client'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { MatchmakingType } from '../../common/matchmaking'
import { NotificationType, SbNotification } from '../../common/notifications'
import { UserAvailability } from '../../common/users/availability'
import { DialogType } from '../dialogs/dialog-type'
import { DispatchFunction, registerDispatch } from '../dispatch-registry'
import { RootState } from '../root-reducer'
import registerModule from './socket-handlers'

vi.mock('../audio/audio-manager', () => ({
  audioManager: { playSound: vi.fn() },
}))

vi.mock('./action-creators', () => ({
  consumeNotification: vi.fn((notificationId: string) => ({
    type: 'test/consume',
    payload: { notificationId },
  })),
}))

const GAME_ID = 'game-1'

function makeResult(id: string, gameId: string): SbNotification {
  return {
    id,
    type: NotificationType.MatchmakingResult,
    read: false,
    createdAt: 0,
    gameId,
    matchmakingType: MatchmakingType.Match2v2,
    mapName: 'Fighting Spirit',
    outcome: 'win',
    pointsChange: 18,
  }
}

function makeOtherNotification(id: string): SbNotification {
  return { id, type: NotificationType.RulesUpdated, read: false, createdAt: 0, local: true }
}

function postMatchDialogFor(gameId: string) {
  return { type: DialogType.PostMatch, id: 'dialog', initData: { game: { id: gameId } } }
}

/** Delivers a notifications event to the registered route and returns what was dispatched. */
function deliver(event: unknown, dialogHistory: unknown[]) {
  const dispatched: any[] = []
  const state = {
    dialog: { history: dialogHistory },
    settings: { account: { availability: UserAvailability.Online } },
  } as unknown as RootState
  const dispatch = ((action: any) => {
    if (typeof action === 'function') {
      action(dispatch, () => state)
    } else {
      dispatched.push(action)
    }
  }) as DispatchFunction<any>
  registerDispatch(dispatch)

  let handler: (route: any, event: unknown) => void = () => {}
  registerModule({
    siteSocket: {
      registerRoute: (_path: string, fn: typeof handler) => {
        handler = fn
      },
    } as unknown as NydusClient,
  })
  handler({}, event)
  return dispatched
}

const consumed = (dispatched: any[]) =>
  dispatched.filter(a => a.type === 'test/consume').map(a => a.payload.notificationId)
const added = (dispatched: any[]) =>
  dispatched.filter(a => a.type === '@notifications/add').map(a => a.payload.notification.id)
const initialized = (dispatched: any[]) =>
  dispatched
    .filter(a => a.type === '@notifications/serverInit')
    .flatMap(a => a.payload.notifications.map((n: SbNotification) => n.id))

beforeEach(() => {
  vi.stubGlobal('IS_ELECTRON', true)
})

describe('notifications/socket-handlers consuming matchmaking results', () => {
  test('a live result for the game the post-game view is open for is consumed, not shown', () => {
    const dispatched = deliver({ type: 'add', notification: makeResult('n1', GAME_ID) }, [
      postMatchDialogFor(GAME_ID),
    ])

    expect(consumed(dispatched)).toEqual(['n1'])
    expect(added(dispatched)).toEqual([])
  })

  test('a live result for another game is shown', () => {
    const dispatched = deliver({ type: 'add', notification: makeResult('n1', 'game-2') }, [
      postMatchDialogFor(GAME_ID),
    ])

    expect(consumed(dispatched)).toEqual([])
    expect(added(dispatched)).toEqual(['n1'])
  })

  test('a live result is shown when no post-game view is open', () => {
    const dispatched = deliver({ type: 'add', notification: makeResult('n1', GAME_ID) }, [])

    expect(consumed(dispatched)).toEqual([])
    expect(added(dispatched)).toEqual(['n1'])
  })

  test('a live notification of another type is never consumed', () => {
    const dispatched = deliver({ type: 'add', notification: makeOtherNotification('n1') }, [
      postMatchDialogFor(GAME_ID),
    ])

    expect(consumed(dispatched)).toEqual([])
    expect(added(dispatched)).toEqual(['n1'])
  })

  test('a result in serverInit for the open game is consumed and the rest is kept', () => {
    const dispatched = deliver(
      {
        type: 'serverInit',
        notifications: [
          makeResult('open', GAME_ID),
          makeResult('other', 'game-2'),
          makeOtherNotification('rules'),
        ],
      },
      [postMatchDialogFor(GAME_ID)],
    )

    expect(consumed(dispatched)).toEqual(['open'])
    expect(initialized(dispatched)).toEqual(['other', 'rules'])
  })

  test('serverInit keeps every result when no post-game view is open', () => {
    const dispatched = deliver(
      {
        type: 'serverInit',
        notifications: [makeResult('a', GAME_ID), makeResult('b', 'game-2')],
      },
      [],
    )

    expect(consumed(dispatched)).toEqual([])
    expect(initialized(dispatched)).toEqual(['a', 'b'])
  })
})
