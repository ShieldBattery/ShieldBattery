import { describe, expect, test } from 'vitest'
import { GameStatusString } from '../../common/games/game-status'
import { GameClientState } from './game-client-reducer'
import { requestedReplayStep } from './watch-replay-after-game'

function gameClient(gameId: string, state: GameStatusString): GameClientState {
  return { gameId, status: { id: gameId, state, isReplay: false }, watchOnly: {} }
}

const SAVED = new Map([['game-1', 'C:/replays/game-1.rep']])

describe('requestedReplayStep', () => {
  test('waits for the game to close even once the replay is saved', () => {
    expect(requestedReplayStep('game-1', gameClient('game-1', 'resultSent'), SAVED)).toEqual({
      kind: 'wait',
    })
  })

  test('waits for the replay to be saved once the game has closed', () => {
    expect(requestedReplayStep('game-1', gameClient('game-1', 'finished'), new Map())).toEqual({
      kind: 'wait',
    })
  })

  test('starts the saved replay once the game has closed', () => {
    expect(requestedReplayStep('game-1', gameClient('game-1', 'finished'), SAVED)).toEqual({
      kind: 'start',
      path: 'C:/replays/game-1.rep',
    })
  })

  test('starts the saved replay of a game that ended in an error', () => {
    expect(requestedReplayStep('game-1', gameClient('game-1', 'error'), SAVED)).toEqual({
      kind: 'start',
      path: 'C:/replays/game-1.rep',
    })
  })

  test('drops the request once another game has started', () => {
    expect(requestedReplayStep('game-1', gameClient('game-2', 'launching'), SAVED)).toEqual({
      kind: 'drop',
    })
  })
})
