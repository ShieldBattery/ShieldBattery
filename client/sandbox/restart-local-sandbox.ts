import { ReadonlyDeep } from 'type-fest'
import { PlayerInfo } from '../../common/games/game-launch-config'
import { SandboxRestartRequest } from '../../common/games/sandbox-restart'
import { SlotType } from '../../common/lobbies/slot'
import { MapInfoJson } from '../../common/maps'
import { isInParticipatingGame } from '../active-game/game-client-reducer'
import { ThunkAction } from '../dispatch-registry'
import logger from '../logging/logger'
import { abortableThunk, RequestHandlingSpec } from '../network/abortable-thunk'
import {
  getLastLocalSandboxGame,
  launchSandboxGame,
  meleeComputerOrder,
  SandboxSetup,
} from './action-creators'
import { copyLocalDemoMap } from './local-demo-map'
import { fitChoices, RESOURCE_CHOICES, SandboxChoices, setupFromChoices } from './remembered-setup'

/**
 * Returns the setup that has a sandbox game go on as it was being played when it made `request`, as
 * far as the changed `map` allows it. The game was set up as `sandbox`, with its players in `slots`.
 */
export function setupToRestart(
  map: ReadonlyDeep<MapInfoJson>,
  sandbox: SandboxSetup,
  slots: ReadonlyArray<PlayerInfo>,
  request: ReadonlyDeep<SandboxRestartRequest>,
): SandboxSetup {
  const playedAt = (slot: number) => request.slots.find(s => s.slot === slot)
  const human = playedAt(slots.findIndex(s => s.type === SlotType.Human))
  const choices: SandboxChoices = {
    race: human?.race ?? sandbox.race,
    computers: [],
    teams: 'freeForAll',
    rules: sandbox.rules,
    resources: RESOURCE_CHOICES.find(r => r === sandbox.resources),
    cheats: request.cheats,
  }

  if (sandbox.rules === 'map') {
    choices.umsPlayerId = sandbox.umsPlayerId
  } else {
    const computers = sandbox.computers.slice()
    meleeComputerOrder(sandbox.computers, sandbox.teams).forEach((index, i) => {
      const played = playedAt(i + 1)
      if (played) {
        const { race, startLocation } = played
        computers[index] = { ...computers[index], race, startLocation }
      }
    })
    choices.startLocation = human ? human.startLocation : sandbox.startLocation
    choices.computers = computers
    choices.teams = sandbox.teams
  }
  return setupFromChoices(map, fitChoices(map, choices))
}

/** The restart last asked for. */
let lastRequest: SandboxRestartRequest | undefined

/**
 * Starts the running sandbox game `gameId` again on its map file at `path`, as the game asked for
 * with `request`. Fails with a `LocalDemoMapError` if the file can't be played, which leaves the
 * running game as it is, and in the ways `startSandboxGame` does once that one was quit.
 */
export function restartLocalSandboxGame(
  gameId: string,
  path: string,
  request: SandboxRestartRequest,
  spec: RequestHandlingSpec<void>,
): ThunkAction {
  return abortableThunk(spec, async (dispatch, getState) => {
    const game = getLastLocalSandboxGame()
    if (game?.gameId !== gameId) {
      logger.warning(`Not restarting game ${gameId}, as its setup isn't known`)
      return
    }
    lastRequest = request
    const map = await copyLocalDemoMap(path)
    const { gameClient } = getState()
    if (
      lastRequest !== request ||
      gameClient.gameId !== gameId ||
      !isInParticipatingGame(gameClient)
    ) {
      // The game asked again after a later save, or the user closed it meanwhile
      return
    }
    // It holds all of the game's position, which the new game is given
    lastRequest = undefined
    await new Promise<void>((resolve, reject) => {
      dispatch(
        launchSandboxGame(
          map,
          setupToRestart(map, game.sandbox, game.slots, request),
          { isLocalMap: true, restart: request, seed: game.seed },
          { signal: spec.signal, onSuccess: resolve, onError: reject },
        ),
      )
    })
  })
}
