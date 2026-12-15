import { nanoid } from 'nanoid'
import { ReadonlyDeep } from 'type-fest'
import { isAbortError, raceAbort } from '../../common/async/abort-signals'
import { PlayerInfo } from '../../common/games/game-launch-config'
import { GameType } from '../../common/games/game-type'
import { TypedIpcRenderer } from '../../common/ipc'
import { SlotType } from '../../common/lobbies/slot'
import { MapForce, MapInfoJson, SbMapId } from '../../common/maps'
import { RaceChar } from '../../common/races'
import { SbUserId } from '../../common/users/sb-user-id'
import { GameClientState, isInParticipatingGame } from '../active-game/game-client-reducer'
import { waitForActiveGame } from '../active-game/wait-for-active-game'
import { openDialog, openSimpleDialog } from '../dialogs/action-creators'
import { DialogType } from '../dialogs/dialog-type'
import { ThunkAction } from '../dispatch-registry'
import { participatingGameAtom } from '../games/game-atoms'
import i18n from '../i18n/i18next'
import { jotaiStore } from '../jotai-store'
import { abortableThunk, RequestHandlingSpec } from '../network/abortable-thunk'
import { makeServerUrl } from '../network/server-url'
import { ensureRelationshipsLoaded } from '../social/action-creators'
import { healthChecked } from '../starcraft/health-checked'

const ipcRenderer = new TypedIpcRenderer()

/** How long a sandbox game may take to go from its launch to playing before it counts as failed. */
const START_TIMEOUT_MS = 60 * 1000

/** How a sandbox game is set up. Everything left out takes its default. */
export interface SandboxOptions {
  /** The local user's race, where the map doesn't force one. Defaults to Terran. */
  race?: RaceChar
  /**
   * Play under the map's own settings (Use Map Settings): its forces, forced races, computer
   * players and triggers. Otherwise the game is melee.
   */
  useMapSettings?: boolean
  /**
   * Under map settings, the map player slot (0-7) the local user takes, which must be one of the
   * map's human slots. Defaults to the first of them.
   */
  umsPlayerId?: number
  /** In a melee game, the start location (the player slot 0-7 it was placed for) to start at. */
  startLocation?: number
  /** In a melee game, the races of the computer opponents to add. */
  computers?: RaceChar[]
  /**
   * In a melee game with one computer opponent, the start location (the player slot 0-7 it was
   * placed for) that computer starts at.
   */
  computerStartLocation?: number
}

/**
 * Returns whether the user takes part in a game other than a sandbox game. A sandbox game can't be
 * started then, while one that replaces a running sandbox game can.
 */
export function isInNonSandboxGame(gameClient: ReadonlyDeep<GameClientState>): boolean {
  return isInParticipatingGame(gameClient) && !gameClient.status?.isSandbox
}

/** Opens the dialog explaining that a sandbox game can't be started while in another game. */
export function openSandboxBlockedDialog() {
  return openSimpleDialog(
    i18n.t('sandbox.blocked.title', "Can't start a sandbox"),
    i18n.t('sandbox.blocked.body', "A sandbox can't be started while you're in a game."),
  )
}

/**
 * Opens the dialog that sets up a sandbox game on the map file `mapId`, unless one can't be started
 * right now, in which case a dialog explaining why opens instead.
 */
export function openSandboxSetupDialog(mapId: SbMapId): ThunkAction {
  return (dispatch, getState) => {
    if (isInNonSandboxGame(getState().gameClient)) {
      dispatch(openSandboxBlockedDialog())
      return
    }
    healthChecked(() =>
      dispatch(openDialog({ type: DialogType.SandboxSetup, initData: { mapId } })),
    )()
  }
}

/**
 * Lays out a melee sandbox game's slots: the local user first, then a computer per race in
 * `computers`, all on one team the way a melee lobby has them.
 */
function meleeSlots(userId: SbUserId, race: RaceChar, computers: ReadonlyArray<RaceChar>) {
  const human: PlayerInfo = {
    id: nanoid(),
    type: SlotType.Human,
    typeId: 6,
    race,
    teamId: 0,
    userId,
  }
  const slots: PlayerInfo[] = [
    human,
    ...computers.map((computerRace): PlayerInfo => ({
      id: nanoid(),
      type: SlotType.Computer,
      typeId: 0,
      race: computerRace,
      teamId: 0,
    })),
  ]
  return { human, slots }
}

/**
 * Lays out a Use Map Settings sandbox game's slots the way a UMS lobby does: one per player of the
 * map's forces, in force order, with the map's computers in theirs and every other human slot left
 * open. The local user takes the human slot `playerId`, or the first one if that isn't one.
 *
 * Returns `undefined` if the map has no human slot.
 */
function umsSlots(
  forces: ReadonlyDeep<MapForce[]>,
  userId: SbUserId,
  race: RaceChar,
  playerId: number | undefined,
) {
  const humanIds = forces.flatMap(f => f.players.filter(p => !p.computer).map(p => p.id))
  const takenId = playerId !== undefined && humanIds.includes(playerId) ? playerId : humanIds[0]
  if (takenId === undefined) {
    return undefined
  }
  let human: PlayerInfo | undefined
  const slots = forces.flatMap(force =>
    force.players.map((player): PlayerInfo => {
      const forcedRace = player.race !== 'any' ? player.race : undefined
      if (player.computer) {
        return {
          id: nanoid(),
          type: SlotType.UmsComputer,
          typeId: player.typeId,
          race: forcedRace ?? 'r',
          playerId: player.id,
          teamId: force.teamId,
        }
      } else if (player.id === takenId) {
        human = {
          id: nanoid(),
          type: SlotType.Human,
          typeId: 6,
          race: forcedRace ?? race,
          playerId: player.id,
          teamId: force.teamId,
          userId,
        }
        return human
      } else {
        return {
          id: nanoid(),
          type: SlotType.Open,
          typeId: 6,
          race: forcedRace ?? 'r',
          playerId: player.id,
          teamId: force.teamId,
        }
      }
    }),
  )
  return { human: human!, slots }
}

/**
 * Starts a game on `map` that the local user plays alone, launched entirely from the client. The
 * server has no record of the game, so no results, replay or stats are sent to it. A sandbox game
 * that is already running is replaced.
 *
 * Succeeds once the game is playing. Fails with an `ActiveGameError` if the game reported an error,
 * an `ActiveGameQuitError` if the app quit it before it got that far, or another error if it
 * couldn't be launched or took too long.
 */
export function startSandboxGame(
  map: ReadonlyDeep<MapInfoJson>,
  options: SandboxOptions,
  spec: RequestHandlingSpec<void>,
): ThunkAction {
  return abortableThunk(spec, async (dispatch, getState) => {
    // The block list resets on reconnect, so make sure it's loaded before reading it.
    await new Promise<void>(resolve => dispatch(ensureRelationshipsLoaded(resolve)))
    const {
      auth: { self },
      relationships,
    } = getState()
    if (!self) {
      throw new Error('Not logged in')
    }

    const race = options.race ?? 't'
    const layout = options.useMapSettings
      ? umsSlots(map.mapData.umsForces, self.user.id, race, options.umsPlayerId)
      : meleeSlots(self.user.id, race, options.computers ?? [])
    if (!layout) {
      throw new Error('The map has no player slot a person can take under its own settings')
    }
    const { human, slots } = layout
    const localUser = { id: self.user.id, name: self.user.name, created: self.user.created }
    const setup = {
      // The game process requires game ids to be UUIDs.
      gameId: crypto.randomUUID(),
      name: map.name,
      map: map as MapInfoJson,
      gameType: options.useMapSettings ? GameType.UseMapSettings : GameType.Melee,
      gameSubType: 0,
      slots,
      host: human,
      users: [localUser],
      seed: Math.floor(Math.random() * 0x7fffffff),
      isSandbox: true,
      startLocation: options.useMapSettings ? undefined : options.startLocation,
      computerStartLocation:
        options.useMapSettings || options.computers?.length !== 1
          ? undefined
          : options.computerStartLocation,
    }

    jotaiStore.set(participatingGameAtom, {
      gameId: setup.gameId,
      gameType: setup.gameType,
      mapName: map.name,
      mapImageUrl: map.image1024Url ?? map.image512Url,
      slots: slots
        .filter(
          s =>
            s.type === SlotType.Human ||
            s.type === SlotType.Computer ||
            s.type === SlotType.UmsComputer,
        )
        .map(s => ({ userId: s.userId, race: s.race, type: s.type })),
    })

    try {
      await ipcRenderer.invoke('activeGameSetConfig', {
        localUser,
        blockedUsers: Array.from(relationships.blocks.keys()),
        serverConfig: { serverUrl: makeServerUrl('') },
        setup,
        language: i18n.language,
      })
    } catch (err) {
      if (jotaiStore.get(participatingGameAtom)?.gameId === setup.gameId) {
        jotaiStore.set(participatingGameAtom, undefined)
      }
      throw err
    }

    try {
      await raceAbort(AbortSignal.timeout(START_TIMEOUT_MS), waitForActiveGame(setup.gameId))
    } catch (err) {
      throw isAbortError(err) ? new Error('Timed out waiting for the sandbox game to start') : err
    }
  })
}
