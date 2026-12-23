import { describe, expect, test, vi } from 'vitest'
import { ReportedGameStatus } from '../../common/games/game-status'
import { GameType } from '../../common/games/game-type'
import { makeSbUserId } from '../../common/users/sb-user-id'
import { DialogType } from '../dialogs/dialog-type'
import {
  confirmReplacingSandbox,
  meleeComputerOrder,
  meleeSlots,
  SandboxComputer,
  sandboxOptionsFor,
} from './action-creators'

const USER = makeSbUserId(1)

const computers: SandboxComputer[] = [
  { race: 'z', startLocation: 3 },
  { race: 'p', ally: true, aiOff: true, startLocation: 5 },
  { race: 't' },
]

describe('confirmReplacingSandbox', () => {
  const SANDBOX: ReportedGameStatus = {
    id: 'a-game',
    state: 'playing',
    isReplay: false,
    isSandbox: true,
  }

  function ask(status?: ReportedGameStatus) {
    const gameClient = { status, watchOnly: {} }
    const start = vi.fn()
    const dispatch = vi.fn()
    // Only the game client's state is read.
    const thunk = confirmReplacingSandbox(start) as (dispatch: any, getState: any) => void
    thunk(dispatch, () => ({ gameClient }))
    const confirm = () => dispatch.mock.calls[0][0].payload.initData.onConfirm()
    return { start, dispatch, gameClient, confirm }
  }

  test.each([
    ['no game is open', undefined],
    ['the last sandbox was closed', { ...SANDBOX, state: 'finished' }],
    ['a sandbox is still starting', { ...SANDBOX, state: 'launching' }],
  ] as Array<[string, ReportedGameStatus | undefined]>)('starts at once when %s', (_, status) => {
    const { start, dispatch } = ask(status)
    expect(start).toHaveBeenCalledOnce()
    expect(dispatch).not.toHaveBeenCalled()
  })

  test('asks before replacing an open sandbox', () => {
    const { start, dispatch, confirm } = ask(SANDBOX)
    expect(start).not.toHaveBeenCalled()
    expect(dispatch.mock.calls[0][0].payload.type).toBe(DialogType.SandboxReplaceConfirmation)

    confirm()
    expect(start).toHaveBeenCalledOnce()
  })

  test('leaves a match that started in the meantime alone', () => {
    const { start, gameClient, confirm } = ask(SANDBOX)
    gameClient.status = { ...SANDBOX, id: 'a-match', isSandbox: false }

    confirm()
    expect(start).not.toHaveBeenCalled()
  })
})

describe('meleeComputerOrder', () => {
  test('keeps the order in free for all', () => {
    expect(meleeComputerOrder(computers, 'freeForAll')).toEqual([0, 1, 2])
  })

  test('seats allies before the rest in teams', () => {
    expect(meleeComputerOrder(computers, 'teams')).toEqual([1, 0, 2])
  })
})

describe('meleeSlots', () => {
  test('makes a free for all game without teams', () => {
    const layout = meleeSlots(USER, 't', computers, 'freeForAll')
    expect(layout.gameType).toBe(GameType.FreeForAll)
    expect(layout.gameSubType).toBe(0)
    expect(layout.slots.map(s => [s.race, s.teamId])).toEqual([
      ['t', 0],
      ['z', 0],
      ['p', 0],
      ['t', 0],
    ])
  })

  test('puts the user and their allies on the top team', () => {
    const layout = meleeSlots(USER, 't', computers, 'teams')
    expect(layout.gameType).toBe(GameType.TopVsBottom)
    expect(layout.gameSubType).toBe(2)
    expect(layout.slots.map(s => [s.race, s.teamId])).toEqual([
      ['t', 1],
      ['p', 1],
      ['z', 2],
      ['t', 2],
    ])
  })

  test('puts every computer on the bottom team without allies', () => {
    const layout = meleeSlots(USER, 't', [{ race: 'z' }, { race: 'p' }], 'teams')
    expect(layout.gameSubType).toBe(1)
    expect(layout.slots.map(s => s.teamId)).toEqual([1, 2, 2])
  })
})

describe('sandboxOptionsFor', () => {
  test('refers to the computers by their slots in teams', () => {
    const options = sandboxOptionsFor({
      rules: 'melee',
      race: 't',
      startLocation: 0,
      computers,
      teams: 'teams',
      cheats: [],
    })
    expect(options.startLocations).toEqual([
      { slot: 0, location: 0 },
      { slot: 1, location: 5 },
      { slot: 2, location: 3 },
    ])
    expect(options.computersWithoutAi).toEqual([1])
  })

  test('refers to the computers in their order in free for all', () => {
    const options = sandboxOptionsFor({
      rules: 'melee',
      race: 't',
      computers,
      teams: 'freeForAll',
      cheats: [],
    })
    expect(options.startLocations).toEqual([
      { slot: 1, location: 3 },
      { slot: 2, location: 5 },
    ])
    expect(options.computersWithoutAi).toEqual([2])
  })
  test('only tries a map out in a game without a scenario', () => {
    const melee = { rules: 'melee', race: 't', computers: [], teams: 'freeForAll' } as const
    expect(sandboxOptionsFor({ ...melee, cheats: [], demo: true }).demo).toBe(true)
    expect(sandboxOptionsFor({ ...melee, cheats: [], demo: false }).demo).toBeUndefined()
    expect(sandboxOptionsFor({ rules: 'map', race: 't', cheats: [], demo: true }).demo).toBe(true)
  })
})
