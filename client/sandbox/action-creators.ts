import { nanoid } from 'nanoid'
import { ReadonlyDeep } from 'type-fest'
import { isAbortError, raceAbort } from '../../common/async/abort-signals'
import swallowNonBuiltins from '../../common/async/swallow-non-builtins'
import { GameSetup, PlayerInfo, SandboxOptions } from '../../common/games/game-launch-config'
import { GameType } from '../../common/games/game-type'
import { SandboxRestartRequest } from '../../common/games/sandbox-restart'
import { TypedIpcRenderer } from '../../common/ipc'
import { SlotType } from '../../common/lobbies/slot'
import { MapForce, MapInfoJson } from '../../common/maps'
import { RaceChar } from '../../common/races'
import { SandboxCheat } from '../../common/sandbox/sandbox-cheats'
import { SbUserId } from '../../common/users/sb-user-id'
import { isInNonSandboxGame } from '../active-game/game-client-reducer'
import { waitForActiveGame } from '../active-game/wait-for-active-game'
import { openDialog } from '../dialogs/action-creators'
import { DialogType } from '../dialogs/dialog-type'
import { ThunkAction } from '../dispatch-registry'
import { participatingGameAtom } from '../games/game-atoms'
import i18n from '../i18n/i18next'
import { jotaiStore } from '../jotai-store'
import { abortableThunk, RequestHandlingSpec } from '../network/abortable-thunk'
import { makeServerUrl } from '../network/server-url'
import { ensureRelationshipsLoaded } from '../social/action-creators'
import { copyLocalDemoMap } from './local-demo-map'

const ipcRenderer = new TypedIpcRenderer()

/** How long a sandbox game may take to go from its launch to playing before it counts as failed. */
const START_TIMEOUT_MS = 60 * 1000

/** A computer opponent in a melee sandbox game. */
export interface SandboxComputer {
  race: RaceChar
  /**
   * The start location the computer starts at: the player slot (0-7) the map placed it for
   * (`MapStartLocation.slot`). Left out, the game's own shuffle decides.
   */
  startLocation?: number
  /**
   * Whether the computer's AI is off: its units do only what they are told, and otherwise behave
   * like the units of a player nobody is playing. Left out, it plays with its AI.
   */
  aiOff?: boolean
  /** Whether the computer is on the local user's team, in a game with teams. */
  ally?: boolean
}

/**
 * How the players of a melee sandbox game with computers are teamed up: everyone for themselves
 * (alliances can still be changed in game), or two teams, the local user's with the computers that
 * are their allies against the rest.
 */
export type SandboxTeams = 'freeForAll' | 'teams'

/** What the local user starts with, under any rules. */
interface SandboxConditions {
  /** Minerals and gas the local user starts with. Left out, the game's usual amounts. */
  resources?: number
  /** Cheats that are on from the first frame. */
  cheats: ReadonlyArray<SandboxCheat>
}

/** How a sandbox game is set up. */
export type SandboxSetup = SandboxConditions &
  (
    | {
        /** A melee game against any number of computers (none included). */
        rules: 'melee'
        /** The local user's race. */
        race: RaceChar
        /**
         * The start location the local user starts at: the player slot (0-7) the map placed it for
         * (`MapStartLocation.slot`). Left out, the game's own shuffle decides.
         */
        startLocation?: number
        computers: ReadonlyArray<SandboxComputer>
        teams: SandboxTeams
      }
    | {
        /**
         * Played under the map's own settings (Use Map Settings): its forces, forced races, computer
         * players and triggers.
         */
        rules: 'map'
        /** The local user's race, where the slot they take doesn't force one. */
        race: RaceChar
        /**
         * The map player slot (0-7) the local user takes, which must be one of the map's human slots.
         * Defaults to the first of them.
         */
        umsPlayerId?: number
      }
  )

/**
 * Runs `start`, which starts a sandbox game, once the user agreed to lose the one that's open. With
 * none open there is nothing to ask, nor while one is still starting, as nothing was made in it yet.
 */
export function confirmReplacingSandbox(start: () => void): ThunkAction {
  return (dispatch, getState) => {
    const { status } = getState().gameClient
    if (!status?.isSandbox || status.state !== 'playing') {
      start()
      return
    }
    dispatch(
      openDialog({
        type: DialogType.SandboxReplaceConfirmation,
        initData: {
          onConfirm: () => {
            // A match can have started while the question was up.
            if (!isInNonSandboxGame(getState().gameClient)) {
              start()
            }
          },
        },
      }),
    )
  }
}

/** Returns `map` without its images, which only the app can load for a map file on this PC. */
function withoutImages(map: MapInfoJson): MapInfoJson {
  return {
    ...map,
    image256Url: undefined,
    image512Url: undefined,
    image1024Url: undefined,
    image2048Url: undefined,
  }
}

/** Whether a melee sandbox game with `computers` set up as `teams` is played in teams. */
function hasTeams(computers: ReadonlyArray<SandboxComputer>, teams: SandboxTeams): boolean {
  return teams === 'teams' && computers.length > 0
}

/**
 * Returns the index into `computers` of the computer in each computer slot of a melee sandbox game,
 * in slot order: as given, or in a game with teams, the local user's allies before the rest, as a
 * Top vs Bottom lobby seats its top team first.
 */
export function meleeComputerOrder(
  computers: ReadonlyArray<SandboxComputer>,
  teams: SandboxTeams,
): number[] {
  const order = computers.map((_c, i) => i)
  if (!hasTeams(computers, teams)) {
    return order
  }
  return [...order.filter(i => computers[i].ally), ...order.filter(i => !computers[i].ally)]
}

/**
 * Lays out a melee sandbox game's slots the way a lobby of its game type has them: the local user
 * first, then a computer per entry of `computers`, in {@link meleeComputerOrder}. Free for all is a
 * Free For All game, in which every player fights every other (a Melee game allies its computers
 * with each other), and teams are a Top vs Bottom game with the user and their allies on the top
 * team.
 */
export function meleeSlots(
  userId: SbUserId,
  race: RaceChar,
  computers: ReadonlyArray<SandboxComputer>,
  teams: SandboxTeams,
) {
  const versus = hasTeams(computers, teams)
  // Team games number their teams from 1, as their lobbies do; a Free For All game's one team is 0.
  const topTeam = versus ? 1 : 0
  const bottomTeam = versus ? 2 : 0
  const human: PlayerInfo = {
    id: nanoid(),
    type: SlotType.Human,
    typeId: 6,
    race,
    teamId: topTeam,
    userId,
  }
  const ordered = meleeComputerOrder(computers, teams).map(i => computers[i])
  const slots: PlayerInfo[] = [
    human,
    ...ordered.map((computer): PlayerInfo => ({
      id: nanoid(),
      type: SlotType.Computer,
      typeId: 0,
      race: computer.race,
      teamId: computer.ally ? topTeam : bottomTeam,
    })),
  ]
  return {
    human,
    slots,
    gameType: versus ? GameType.TopVsBottom : GameType.FreeForAll,
    // A Top vs Bottom game's sub-type is the size of its top team.
    gameSubType: versus ? 1 + ordered.filter(c => c.ally).length : 0,
  }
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
  return { human: human!, slots, gameType: GameType.UseMapSettings, gameSubType: 0 }
}

/**
 * Returns the launch's sandbox options for `sandbox`. A melee game's slots are laid out by
 * {@link meleeSlots}: the user first, then the computers in {@link meleeComputerOrder}, which is
 * what the start locations' slot indexes refer to.
 */
export function sandboxOptionsFor(sandbox: SandboxSetup): SandboxOptions {
  const options: SandboxOptions = {}
  if (sandbox.rules === 'melee') {
    const startLocations: Array<{ slot: number; location: number }> = []
    if (sandbox.startLocation !== undefined) {
      startLocations.push({ slot: 0, location: sandbox.startLocation })
    }
    const ordered = meleeComputerOrder(sandbox.computers, sandbox.teams).map(
      i => sandbox.computers[i],
    )
    ordered.forEach((computer, i) => {
      if (computer.startLocation !== undefined) {
        startLocations.push({ slot: i + 1, location: computer.startLocation })
      }
    })
    if (startLocations.length) {
      options.startLocations = startLocations
    }
    const computersWithoutAi = ordered.flatMap((computer, i) => (computer.aiOff ? [i + 1] : []))
    if (computersWithoutAi.length) {
      options.computersWithoutAi = computersWithoutAi
    }
  }
  if (sandbox.resources !== undefined) {
    options.resources = sandbox.resources
  }
  if (sandbox.cheats.length) {
    options.cheats = Array.from(sandbox.cheats)
  }
  return options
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
  sandbox: SandboxSetup,
  spec: RequestHandlingSpec<void>,
): ThunkAction {
  return launchSandboxGame(map, sandbox, { isLocalMap: false }, spec)
}

/**
 * Starts a game like {@link startSandboxGame} does, on the map file at `path` on this PC as it is
 * now, set up as `chooseSetup` says for its map. Nothing about the file is sent to the server. Also
 * fails with a `LocalDemoMapError` if the file can't be played.
 */
export function startLocalSandboxGame(
  path: string,
  chooseSetup: (map: ReadonlyDeep<MapInfoJson>) => SandboxSetup,
  spec: RequestHandlingSpec<void>,
): ThunkAction {
  return abortableThunk(spec, async dispatch => {
    const map = await copyLocalDemoMap(path)
    await new Promise<void>((resolve, reject) => {
      dispatch(
        launchSandboxGame(
          map,
          chooseSetup(map),
          { isLocalMap: true },
          { signal: spec.signal, onSuccess: resolve, onError: reject },
        ),
      )
    })
  })
}

/** A sandbox game launched on a map file on this PC. */
export interface LocalSandboxGame {
  gameId: string
  sandbox: SandboxSetup
  slots: PlayerInfo[]
  seed: number
}

/** The sandbox game last launched on a map file on this PC. */
let lastLocalGame: LocalSandboxGame | undefined

export function getLastLocalSandboxGame() {
  return lastLocalGame
}

/**
 * Launches a sandbox game on `map` right away, replacing the one that's running. With `restart`, it
 * goes on from the game that asked for that, and with that game's `seed`, StarCraft makes the
 * same random choices. Settles as {@link startSandboxGame} does.
 */
export function launchSandboxGame(
  map: ReadonlyDeep<MapInfoJson>,
  sandbox: SandboxSetup,
  {
    isLocalMap,
    restart,
    seed = Math.floor(Math.random() * 0x7fffffff),
  }: { isLocalMap: boolean; restart?: SandboxRestartRequest; seed?: number },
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

    let layout
    switch (sandbox.rules) {
      case 'map':
        layout = umsSlots(map.mapData.umsForces, self.user.id, sandbox.race, sandbox.umsPlayerId)
        break
      case 'melee':
        layout = meleeSlots(self.user.id, sandbox.race, sandbox.computers, sandbox.teams)
        break
      default:
        layout = sandbox satisfies never
    }
    if (!layout) {
      throw new Error('The map has no player slot a person can take under its own settings')
    }
    const { human, slots, gameType, gameSubType } = layout
    const localUser = { id: self.user.id, name: self.user.name, created: self.user.created }
    const setup: GameSetup = {
      // The game process requires game ids to be UUIDs.
      gameId: crypto.randomUUID(),
      name: map.name,
      map: isLocalMap ? withoutImages(map as MapInfoJson) : (map as MapInfoJson),
      isLocalMap,
      gameType,
      gameSubType,
      slots,
      host: human,
      users: [localUser],
      seed,
      isSandbox: true,
      sandboxOptions: { ...sandboxOptionsFor(sandbox), carriedOver: restart?.carriedOver },
    }
    lastLocalGame = isLocalMap ? { gameId: setup.gameId, sandbox, slots, seed } : undefined

    const forgetGame = () => {
      if (jotaiStore.get(participatingGameAtom)?.gameId === setup.gameId) {
        jotaiStore.set(participatingGameAtom, undefined)
      }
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
        openBehind: restart ? !restart.inFront : undefined,
      })
    } catch (err) {
      forgetGame()
      throw err
    }

    try {
      await raceAbort(AbortSignal.timeout(START_TIMEOUT_MS), waitForActiveGame(setup.gameId))
    } catch (err) {
      if (isAbortError(err)) {
        // A game that's still launching would only open later, after it no longer counts.
        ipcRenderer.invoke('activeGameClearConfig', setup.gameId)?.catch(swallowNonBuiltins)
        forgetGame()
        throw new Error('Timed out waiting for the sandbox game to start', { cause: err })
      }
      throw err
    }
  })
}
