import { nanoid } from 'nanoid'
import { ReadonlyDeep } from 'type-fest'
import { PlayerInfo } from '../../common/games/game-launch-config'
import { GameType } from '../../common/games/game-type'
import { TypedIpcRenderer } from '../../common/ipc'
import { SlotType } from '../../common/lobbies/slot'
import { MapInfoJson } from '../../common/maps'
import { isInParticipatingGame } from '../active-game/game-client-reducer'
import { openSimpleDialog } from '../dialogs/action-creators'
import { ThunkAction } from '../dispatch-registry'
import { participatingGameAtom } from '../games/game-atoms'
import i18n from '../i18n/i18next'
import { jotaiStore } from '../jotai-store'
import logger from '../logging/logger'
import { makeServerUrl } from '../network/server-url'
import { ensureRelationshipsLoaded } from '../social/action-creators'
import { healthChecked } from '../starcraft/health-checked'

const ipcRenderer = new TypedIpcRenderer()

/**
 * Starts a game on `map` that the local user plays alone, launched entirely from the client. The
 * server has no record of the game, so no results, replay or stats are sent to it.
 */
export function startSandboxGame(map: ReadonlyDeep<MapInfoJson>): ThunkAction {
  return healthChecked((dispatch, getState) => {
    if (isInParticipatingGame(getState().gameClient)) {
      dispatch(
        openSimpleDialog(
          "Can't start sandbox game",
          "A sandbox game can't be started while you're in a game.",
        ),
      )
      return
    }

    // The block list resets on reconnect, so make sure it's loaded before reading it.
    dispatch(
      ensureRelationshipsLoaded(() => {
        const {
          auth: { self },
          relationships,
        } = getState()
        if (!self) {
          return
        }

        const player: PlayerInfo = {
          id: nanoid(),
          type: SlotType.Human,
          typeId: 6,
          race: 't',
          teamId: 0,
          userId: self.user.id,
        }
        const localUser = { id: self.user.id, name: self.user.name, created: self.user.created }
        const setup = {
          // The game process requires game ids to be UUIDs.
          gameId: crypto.randomUUID(),
          name: map.name,
          map: map as MapInfoJson,
          gameType: GameType.Melee,
          gameSubType: 0,
          slots: [player],
          host: player,
          users: [localUser],
          seed: Math.floor(Math.random() * 0x7fffffff),
          isSandbox: true,
        }

        jotaiStore.set(participatingGameAtom, {
          gameId: setup.gameId,
          gameType: setup.gameType,
          mapName: map.name,
          mapImageUrl: map.image1024Url ?? map.image512Url,
          slots: [{ userId: player.userId, race: player.race, type: player.type }],
        })

        ipcRenderer
          .invoke('activeGameSetConfig', {
            localUser,
            blockedUsers: Array.from(relationships.blocks.keys()),
            serverConfig: { serverUrl: makeServerUrl('') },
            setup,
            language: i18n.language,
          })
          ?.catch(err => {
            logger.error(`Error starting sandbox game on map [${map.id}]: ${err?.stack ?? err}`)
            if (jotaiStore.get(participatingGameAtom)?.gameId === setup.gameId) {
              jotaiStore.set(participatingGameAtom, undefined)
            }
            dispatch(
              openSimpleDialog('Error starting sandbox game', 'The game could not be started.'),
            )
          })
      }),
    )
  })
}
