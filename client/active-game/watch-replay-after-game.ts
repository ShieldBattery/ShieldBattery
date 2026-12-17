import { ReadonlyDeep } from 'type-fest'
import { ThunkAction } from '../dispatch-registry'
import { recentReplayPathsAtom } from '../games/game-atoms'
import { jotaiStore } from '../jotai-store'
import { startReplay } from '../replays/action-creators'
import { GameClientState, isInParticipatingGame } from './game-client-reducer'

/**
 * The game whose replay the player asked, from the game's end-of-game screen, to watch once the
 * game has closed.
 */
let requestedGameId: string | undefined

/** What to do about a requested replay, given what the client knows so far. */
export type RequestedReplayStep =
  | { kind: 'wait' }
  | { kind: 'drop' }
  | { kind: 'start'; path: string }

export function requestedReplayStep(
  gameId: string,
  gameClient: ReadonlyDeep<GameClientState>,
  replayPaths: ReadonlyMap<string, string>,
): RequestedReplayStep {
  if (gameClient.gameId !== undefined && gameClient.gameId !== gameId) {
    // Another game has started since, and the player is in that one now.
    return { kind: 'drop' }
  }
  if (isInParticipatingGame(gameClient)) {
    // Only one game runs at a time, so the replay waits for this one to close.
    return { kind: 'wait' }
  }
  const path = replayPaths.get(gameId)
  return path ? { kind: 'start', path } : { kind: 'wait' }
}

export function requestReplayAfterGame(gameId: string): ThunkAction {
  return dispatch => {
    requestedGameId = gameId
    dispatch(startRequestedReplayIfReady())
  }
}

export function startRequestedReplayIfReady(): ThunkAction {
  return (dispatch, getState) => {
    const gameId = requestedGameId
    if (gameId === undefined) {
      return
    }

    const step = requestedReplayStep(
      gameId,
      getState().gameClient,
      jotaiStore.get(recentReplayPathsAtom),
    )
    if (step.kind === 'wait') {
      return
    }

    requestedGameId = undefined
    if (step.kind === 'start') {
      dispatch(startReplay({ path: step.path, name: `Replay ${gameId}` }))
    }
  }
}
