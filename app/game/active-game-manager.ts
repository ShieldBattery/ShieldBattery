import { HKCU, REG_SZ, WindowsRegistry } from '@shieldbattery/windows-registry'
import { app, screen } from 'electron'
import isDev from 'electron-is-dev'
import { EventEmitter } from 'node:events'
import { promises as fsPromises } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { singleton } from 'tsyringe'
import swallowNonBuiltins from '../../common/async/swallow-non-builtins'
import { getErrorStack } from '../../common/errors'
import { BattleNetLaunchFailure } from '../../common/games/battle-net-launch'
import {
  GameDebugInputEvent,
  GameDebugSandboxAction,
  GameDebugScreenshot,
  GameDebugScreenshotReply,
  GameDebugState,
} from '../../common/games/game-debug'
import {
  GameLaunchConfig,
  isReplayLaunchConfig,
  isReplayMapInfo,
  isSandboxLaunchConfig,
  isSeatlessLaunchConfig,
} from '../../common/games/game-launch-config'
import {
  GameLaunchErrorKind,
  GameNetworkStatus,
  GameStatus,
  GraphicsDeviceLostInfo,
  MAP_DOWNLOAD_FAILED_MESSAGE,
  ReportedGameStatus,
  statusToString,
} from '../../common/games/game-status'
import { NetcodeV2ServerSetup, NetcodeV2Setup } from '../../common/games/netcode-v2'
import { GameClientPlayerResult } from '../../common/games/results'
import {
  GameBlockRequestFailure,
  InGameReportRequest,
  InGameReportResult,
  SandboxPractiseFailure,
  SandboxPractiseRequest,
} from '../../common/ipc'
import { readSandboxScenario } from '../../common/sandbox/scenario'
import { DEFAULT_LOCAL_SETTINGS } from '../../common/settings/default-settings'
import { keepsReplaysAlongsideGames, LocalSettings } from '../../common/settings/local-settings'
import {
  cloneCustomTeamColors,
  resolveFfaColors,
  resolveFfaNeutralColor,
  resolveSeatlessTeamColors,
  resolveTeamColors,
  resolveTeamSelfOverride,
} from '../../common/settings/team-colors'
import { SbUserId } from '../../common/users/sb-user-id'
import { gameLogBaseName } from '../log-paths'
import log from '../logger'
import {
  SandboxScenarioSaveOptions,
  sandboxScenarioStore,
  ScenarioNotYoursError,
} from '../sandbox-scenarios'
import { applyLaunchOverridesToSettings, startsInSd } from '../scr-launch-overrides'
import { LocalSettingsManager, ScrSettingsManager } from '../settings'
import { isRunningUnderWine } from '../wine'
import { noteStarCraftExited, prepareBattleNetLaunch } from './battle-net-launch'
import { checkStarcraftPath } from './check-starcraft-path'
import {
  isCrashExitCode,
  shouldRelaunchAfterExit,
  UNFINISHED_IMPORT_TABLE_EXIT_CODE,
} from './crash-exit-code'
import { GameProcessReaper } from './game-process-reaper'
import { holdHighPerformanceGpu } from './gpu-preference'
import { logGpuResets } from './gpu-resets'
import { MapStore } from './map-store'
import { NetcodeV2KeyRing } from './netcode-v2-key-ring'
import { generateNetcodeV2KeyPair, NetcodeV2KeyPair } from './netcode-v2-keys'
import { findRecentGameCrashEvents } from './windows-crash-events'

// Fixed local UDP port for the game's netcode endpoint (normally ephemeral). A dev aid: pinning a
// known per-client port lets traffic-shaping tools that filter by port (e.g. clumsy) target a
// single client when several run on one machine. Unset/invalid values leave the port ephemeral.
const RALLY_POINT_PORT = Number(process.env.SB_RALLY_POINT_PORT ?? 0)

// How long to wait for a `/game/debug/state` reply before giving up. A release DLL doesn't
// recognize `debugControl` at all, so a query to one never gets a reply and always times out.
const DEBUG_QUERY_TIMEOUT_MS = 5000
// Screenshot capture + PNG encoding is heavier than a state snapshot, so it gets a longer timeout.
// Same "release DLL never replies" semantics as `DEBUG_QUERY_TIMEOUT_MS` apply.
const DEBUG_SCREENSHOT_TIMEOUT_MS = 10000
// How long a launch that needs every other game process gone waits for them to exit on their own.
const RUNNING_GAME_EXIT_WAIT_MS = 5000
// Extra history searched in the Windows event log beyond the crashed process's lifetime.
const CRASH_EVENT_LOOKBACK_PADDING_MS = 30_000
// Windows records a GPU reset a moment after it takes the graphics device away.
const GPU_RESET_LOG_DELAY_MS = 5000
// Windows writes a crash's event log entry a moment after the process dies.
const CRASH_EVENT_RETRY_DELAY_MS = 3000

interface PendingDebugReply<T> {
  resolve: (payload: T) => void
  reject: (err: Error) => void
  timer: ReturnType<typeof setTimeout>
}

interface ActiveGameInfo {
  id: string
  status?: {
    state: GameStatus
    extra: any // TODO(tec27): Type the extra param based on the GameStatus
    launchErrorKind?: GameLaunchErrorKind
  }
  /**
   * A promise for when the game process has been launched, returning an instance of the process.
   */
  promise?: Promise<any>
  /**
   * Which launch of this game its current process is, counting from 1. A game is launched again,
   * once, when its first process crashes before connecting to the app (see
   * {@link shouldRelaunchAfterExit}).
   */
  launchAttempt: number
  /**
   * Why Battle.net didn't launch this game, once a launch of it has asked and not been caught. A
   * later launch of the same game doesn't ask again: nothing about Battle.net changes in the seconds
   * between them, and waiting out another catch uses up most of the time the game has to load.
   */
  battleNetFailure?: BattleNetLaunchFailure
  config?: GameLaunchConfig
  /**
   * The per-session netcode v2 keypair for this game, selected from the manager's key ring once the
   * server's handoff ({@link ActiveGameManager.setNetcodeV2Setup}) names which public key it embedded
   * in this game's session token. The private key is held here (never sent to the server) until it's
   * merged into the game process handoff. Stays set across a relaunch of the same game id -- once a
   * game has adopted a keypair, it keeps it regardless of what the ring holds afterward.
   */
  netcodeV2Keys?: NetcodeV2KeyPair
  /**
   * The complete netcode v2 handoff for the game process (server setup + local private key). For
   * games using netcode v2 this must be delivered before `setupGame`.
   */
  netcodeV2Setup?: NetcodeV2Setup
  /**
   * False while the game's map is still being checked or downloaded. The game process opens the
   * map as soon as it gets `setupGame`, so that waits for this.
   */
  mapReady?: boolean
  /**
   * Whether the current game process has connected and been sent everything `setupGame` depends
   * on (see {@link ActiveGameManager.handleGameConnected}).
   */
  processConfigured?: boolean
  /**
   * Whether the current game process has connected to the app, and so can be sent commands. The
   * game's status can't tell: it is also reset while a connected process keeps running.
   */
  processConnected?: boolean
  /** Whether the current game process has reported losing its graphics device. */
  lostGraphicsDevice?: boolean
  /**
   * The results of the game delivered once our local process has completed.
   */
  result?: {
    result: Record<SbUserId, GameClientPlayerResult>
    /** How long the game was played, in milliseconds. */
    time: number
  }
  /**
   * The path to the temporary replay file that is pending upload. This is the path used by the
   * game DLL when saving a replay for upload purposes.
   */
  tempReplayPath?: string
  /**
   * Whether or not the replay was successfully uploaded to the server by the game process.
   */
  replayUploaded?: boolean
  /**
   * The error code the server refused the game process's replay upload with, for good. A
   * diagnostic report about the replay is sent instead once the game has exited (so its log is
   * complete).
   */
  replayRejectedCode?: string
  /**
   * Which turn transport the game ended up using, reported once via `/game/networkStatus` during
   * game init.
   */
  networkStatus?: GameNetworkStatus
}

function isGameConfig(
  possibleConfig: GameLaunchConfig | Record<string, never>,
): possibleConfig is GameLaunchConfig {
  return !!(possibleConfig as any).setup
}

/** A launch failure the player can fix themselves, named so the client can explain it. */
class GameLaunchError extends Error {
  constructor(
    readonly kind: GameLaunchErrorKind,
    message: string,
  ) {
    super(message)
  }
}

function reportedStatus(game: ActiveGameInfo): ReportedGameStatus {
  return {
    id: game.id,
    state: statusToString(game.status?.state ?? GameStatus.Unknown),
    extra: game.status?.extra,
    launchErrorKind: game.status?.launchErrorKind,
    isReplay: game.config ? isReplayLaunchConfig(game.config) : false,
    isSandbox: game.config ? isSandboxLaunchConfig(game.config) : false,
    networkStatus: game.networkStatus,
  }
}

export interface ResendReplayRequest {
  gameId: string
  userId: SbUserId
  resultCode: string
  replayPath: string
}

export interface ReplayDiagnosticsRequest {
  gameId: string
  replayPath: string
  /** The error code the server rejected the replay with. */
  code: string
}

export type ActiveGameManagerEvents = {
  gameCommand: [gameId: string, command: string, ...args: any[]]
  gameResult: [
    info: {
      gameId: string
      /** A mapping of player user ID -> result. */
      result: Record<SbUserId, GameClientPlayerResult>
      /** The time the game took in milliseconds. */
      time: number
    },
  ]
  gameStatus: [statusInfo: ReportedGameStatus]
  /**
   * A game process that was set to launch through the Battle.net app launched without it, and so
   * without the licenses Battle.net's sign-in grants.
   */
  battleNetLaunchFailed: [gameId: string, reason: BattleNetLaunchFailure]
  /** A game process (participating or watch-only) is about to launch. */
  gameProcessLaunching: [gameId: string]
  /**
   * A game process announced by `gameProcessLaunching` has exited, or failed to launch. Fires
   * whether or not the game is still tracked.
   */
  gameProcessEnded: [gameId: string]
  /**
   * A game process announced by `gameProcessLaunching` showed its window. This can be well after
   * launch: the window doesn't appear until the game has its setup, which can wait on a game
   * server being started.
   */
  gameWindowShown: [gameId: string]
  graphicsDeviceLost: [gameId: string, info: GraphicsDeviceLostInfo]
  replaySaved: [gameId: string, path: string]
  resendReplay: [request: ResendReplayRequest]
  replayDiagnosticsRequested: [request: ReplayDiagnosticsRequest]
  setUserBlocked: [gameId: string, userId: SbUserId, blocked: boolean]
  reportPlayer: [gameId: string, request: InGameReportRequest]
  sandboxPractise: [request: SandboxPractiseRequest]
}

@singleton()
export class ActiveGameManager extends EventEmitter<ActiveGameManagerEvents> {
  /**
   * The game the user takes part in (a matchmaking or lobby game, observers included, since they
   * are part of the game's network session). At most one runs at a time.
   */
  private activeGame: ActiveGameInfo | null = null
  /**
   * Games the user only watches (replays), keyed by game ID. When the settings keep replays
   * alongside other games ({@link keepsReplaysAlongsideGames}), any number of these run alongside
   * each other and alongside {@link activeGame}; otherwise only one game of either kind runs at
   * once.
   */
  private watchOnlyGames = new Map<string, ActiveGameInfo>()
  private keepReplaysAlongsideGames = false
  /**
   * One promise per running game process, tracked or not, that settles once the process has exited
   * and its exit has been recorded.
   */
  private runningGameExits = new Set<Promise<void>>()
  private readonly processReaper = new GameProcessReaper()
  /**
   * Every recent per-session netcode v2 keypair generated by a queue/lobby join (via
   * {@link generateNetcodeV2SessionKeys}), keyed by public key. A player can trigger more than one
   * join in a row before a game launches (double-click, a UI retry), each generating its own
   * keypair and submitting its own pubkey to the server; the server seats the player using whichever
   * join it happened to process, not necessarily the last one generated. Keeping a small ring rather
   * than a single slot means {@link setNetcodeV2Setup} can look the right keypair up by the exact
   * pubkey the server echoes back, instead of guessing it's always the most recent.
   *
   * A launch's adoption retires the selected entry and its superseded predecessors (see
   * {@link NetcodeV2KeyRing.adoptFor}) — leaving them would make every later echo-less selection
   * ambiguous, permanently breaking the old-server fallback after the first game. An entry whose
   * join never reaches a launch at all (search canceled, lobby left) has no adoption to retire it
   * and is deliberately left alone: the private half never leaves this process, and a keypair is
   * only ever adopted by a launched game whose server-side pubkey came from the same join that
   * generated it — so the orphan is harmless and ages out via a later adoption's retirement or
   * the ring's capacity eviction.
   */
  private pendingNetcodeV2Keys = new NetcodeV2KeyRing()
  /** The port of the game server games connect back to, or `undefined` while it isn't listening. */
  private serverPort: number | undefined = undefined
  /** FIFO queues of pending `debugQueryState` requests, keyed by game ID. */
  private pendingDebugQueries = new Map<string, PendingDebugReply<GameDebugState>[]>()
  /** FIFO queues of pending `debugScreenshot` requests, keyed by game ID. */
  private pendingDebugScreenshots = new Map<string, PendingDebugReply<GameDebugScreenshotReply>[]>()

  constructor(
    private mapStore: MapStore,
    private localSettings: LocalSettingsManager,
    private scrSettings: ScrSettingsManager,
  ) {
    super()

    const applySettings = (settings: Readonly<Partial<LocalSettings>>) => {
      this.keepReplaysAlongsideGames = keepsReplaysAlongsideGames(settings)
    }
    localSettings.on('change', applySettings)
    localSettings.get().then(applySettings, err => {
      log.error(`Error reading local settings: ${getErrorStack(err)}`)
    })
  }

  /**
   * Returns the status of the game with the specified ID, or of the participating game if no ID is
   * given, or null if there is no such game.
   */
  getStatus(gameId?: string): ReportedGameStatus | null {
    const game = gameId === undefined ? this.activeGame : this.gameFor(gameId)
    return game ? reportedStatus(game) : null
  }

  /** Returns the tracked game (participating or watch-only) with the specified ID, if any. */
  private gameFor(gameId: string): ActiveGameInfo | undefined {
    return this.activeGame?.id === gameId ? this.activeGame : this.watchOnlyGames.get(gameId)
  }

  private untrackGame(game: ActiveGameInfo) {
    if (this.activeGame === game) {
      this.activeGame = null
    } else if (this.watchOnlyGames.get(game.id) === game) {
      this.watchOnlyGames.delete(game.id)
    }
  }

  /** Sets the port the game server listens on, or `undefined` when it isn't listening. */
  setServerPort(port: number | undefined) {
    this.serverPort = port
  }

  /** Whether games have a game server to connect back to. */
  isGameServerAvailable(): boolean {
    return this.serverPort !== undefined
  }

  clearGameConfig(gameId: string) {
    const game = this.gameFor(gameId)
    if (game) {
      log.verbose(`Got clearGameConfig for ${gameId}, quitting`)
      this.quitGame(game, 'Game config cleared')
    } else {
      log.verbose(`Got clearGameConfig for ${gameId}, but it is not an active game`)
    }
  }

  /**
   * Tells a game's process to quit. `connected` is whether the process had connected to the app,
   * and so can receive the command; one that can't, or that doesn't act on it, is ended.
   */
  private sendQuit(gameId: string, connected: boolean) {
    this.emit('gameCommand', gameId, 'quit')
    this.processReaper.quitRequested(gameId, connected)
  }

  /** Quits a tracked game and stops tracking it, so its later exit is ignored. */
  private quitGame(game: ActiveGameInfo, reason: string) {
    this.sendQuit(game.id, game.processConnected === true)
    this.setStatus(game, GameStatus.Unknown)
    this.untrackGame(game)
    this.rejectPendingDebugQueries(game.id, reason)
  }

  private quitWatchOnlyGames() {
    for (const game of Array.from(this.watchOnlyGames.values())) {
      this.quitGame(game, 'Game quit')
    }
  }

  /**
   * Tells every watch-only game process to quit as the app exits. Once its game has started, a
   * game process outlives the app's connection, and a watch-only one would be left with nothing
   * to close it. Only the processes are told, since there's no renderer left to report to.
   */
  quitWatchOnlyGamesOnAppExit() {
    for (const id of this.watchOnlyGames.keys()) {
      this.emit('gameCommand', id, 'quit')
    }
  }

  private launchGameProcess(
    gameId: string,
    config: GameLaunchConfig,
    attempt = 1,
    skipBattleNet = false,
  ): Promise<void> {
    if (attempt > 1) {
      log.warning(`Launching game ${gameId} again, as attempt ${attempt}`)
    }
    // A game runs in one process: this ends an earlier process of the same game that is still
    // around, since commands and status are addressed by game ID and can't tell two apart. What
    // that earlier launch goes on to report (its process exiting, or failing to start) is not
    // about the game any more.
    const launchId = this.processReaper.launchStarting(gameId)
    this.emit('gameProcessLaunching', gameId)
    return doLaunch(
      gameId,
      attempt,
      skipBattleNet,
      this.serverPort,
      this.localSettings,
      this.scrSettings,
      isSeatlessLaunchConfig(config),
      () => this.waitForRunningGamesToExit(),
    )
      .then(
        async ({ proc, releaseGpuPreference, battleNetFailure }) => {
          if (battleNetFailure) {
            this.emit('battleNetLaunchFailed', gameId, battleNetFailure)
            const game = this.gameFor(gameId)
            if (game) {
              game.battleNetFailure = battleNetFailure
            }
          }
          const launchedAt = Date.now()
          this.processReaper.processStarted(gameId, launchId, proc)
          if (!this.gameFor(gameId)) {
            // The game was quit while its process was still being launched, so nothing was
            // running yet to tell.
            this.processReaper.quitRequested(gameId, false)
          }
          const exited = (async () => {
            try {
              const code = await proc.waitForExit()
              if (this.processReaper.isLatestLaunch(gameId, launchId)) {
                this.handleGameExit(gameId, code, Date.now() - launchedAt)
              } else {
                log.verbose(
                  `An earlier process of game ${gameId} exited with code 0x${code.toString(16)} ` +
                    `after the game was launched again`,
                )
              }
            } catch (err) {
              this.handleGameExitWaitError(gameId, err as Error)
            } finally {
              this.processReaper.launchEnded(gameId, launchId)
              releaseGpuPreference()
              noteStarCraftExited()
            }
          })()
          this.runningGameExits.add(exited)
          try {
            await exited
          } finally {
            this.runningGameExits.delete(exited)
          }
        },
        err => {
          const superseded = !this.processReaper.isLatestLaunch(gameId, launchId)
          this.processReaper.launchEnded(gameId, launchId)
          if (superseded) {
            log.warning(
              `An earlier launch of game ${gameId} failed after the game was launched again: ` +
                getErrorStack(err),
            )
          } else {
            this.handleGameLaunchError(gameId, err)
          }
        },
      )
      .finally(() => this.emit('gameProcessEnded', gameId))
  }

  /**
   * Gives the game processes that are running a moment to exit, for a launch that needs them gone.
   * Resolves once they all have, or after {@link RUNNING_GAME_EXIT_WAIT_MS} with some still running.
   */
  private async waitForRunningGamesToExit(): Promise<void> {
    const exits = Array.from(this.runningGameExits)
    if (!exits.length) {
      return
    }
    log.verbose(`Waiting for ${exits.length} running game process(es) to exit`)
    let timer: ReturnType<typeof setTimeout> | undefined
    const timedOut = new Promise<void>(resolve => {
      timer = setTimeout(resolve, RUNNING_GAME_EXIT_WAIT_MS)
    })
    try {
      await Promise.race([Promise.allSettled(exits), timedOut])
    } finally {
      clearTimeout(timer)
    }
  }

  /**
   * Sets the current game configuration. If this differs from the previous one, a new game client
   * will be launched. A replay launches as a watch-only game (see {@link watchOnlyGames}); anything
   * else replaces the participating game.
   *
   * @returns the ID of the launched game client, or null if nothing was launched
   */
  setGameConfig(config: GameLaunchConfig | Record<string, never>): string | null {
    if (isGameConfig(config) && isReplayLaunchConfig(config)) {
      return this.launchWatchOnlyGame(config)
    }

    if (isGameConfig(config) && !this.checkSandboxScenario(config)) {
      return null
    }

    const current = this.activeGame
    if (current && current.id !== config.setup?.gameId) {
      // A previous participating game was left hanging somehow; quit it. The server only lets a
      // user hold one queue or lobby at a time, so it already considers that game over.
      this.sendQuit(current.id, current.processConnected === true)
    }
    if (!isGameConfig(config)) {
      if (current) {
        this.setStatus(current, GameStatus.Unknown)
      }
      this.activeGame = null
      return null
    }

    if (!this.keepReplaysAlongsideGames) {
      this.quitWatchOnlyGames()
    }

    const gameId = config.setup.gameId
    const activeGamePromise = this.launchGameProcess(gameId, config)
    // Everything a game process reports (its result, the replay it saved, how that replay's upload
    // went, its transport) belongs to that process alone, so a launch never copies it from the
    // game it replaces: a replay path carried into another game would be uploaded as that game's
    // replay, which the server treats as a forged one.
    //
    // The one exception is a relaunch of the *same* game id, which carries that game's
    // already-selected keypair and session handoff forward — reusing them is correct since it's
    // the same session. A *different* game id must not inherit the old (hung) game's session, so
    // it starts with no keypair adopted yet: {@link setNetcodeV2Setup} selects one from the ring
    // once the server's handoff names which pubkey it actually used, which may not be the most
    // recently generated one.
    const carried = current?.id === gameId ? current : undefined
    this.activeGame = {
      id: gameId,
      promise: activeGamePromise,
      launchAttempt: 1,
      config,
      status: { state: GameStatus.Unknown, extra: null },
      netcodeV2Keys: carried?.netcodeV2Keys,
      netcodeV2Setup: carried?.netcodeV2Setup,
      processConfigured: false,
    }
    log.verbose(`Creating new game ${gameId}`)
    this.setStatus(this.activeGame, GameStatus.Launching)
    this.prepareMap(this.activeGame)
    return gameId
  }

  /**
   * Checks the scenario a sandbox game is to be rebuilt from against the format, here in the main
   * process: the renderer read it from its file earlier, and the game DLL trusts what it is given.
   * A valid one is put back in `config` as checked, with only the fields the format has. An invalid
   * one fails the launch before anything is started or quit: the game's status becomes an error
   * saying why. Returns whether the launch can go on.
   */
  private checkSandboxScenario(config: GameLaunchConfig): boolean {
    const options = isSandboxLaunchConfig(config) ? config.setup.sandboxOptions : undefined
    if (options?.scenario === undefined) {
      return true
    }
    const checked = readSandboxScenario(options.scenario)
    if (checked.ok) {
      options.scenario = checked.scenario
      return true
    }
    const gameId = config.setup.gameId
    log.error(`Not launching sandbox game ${gameId}: its scenario is invalid: ${checked.reason}`)
    this.setStatus(
      { id: gameId, config, launchAttempt: 1 },
      GameStatus.Error,
      new Error(`The scenario can't be played: ${checked.reason}`),
    )
    return false
  }

  /**
   * Makes sure `game`'s map is on disk before its setup goes out, downloading it if it isn't (or
   * joining a download of it that's already running). A map that can't be downloaded fails the
   * game, which tells the server so it cancels the load right away.
   */
  private prepareMap(game: ActiveGameInfo) {
    const { map } = game.config!.setup
    if (isReplayMapInfo(map) || !map.mapUrl) {
      game.mapReady = true
      return
    }
    game.mapReady = false
    const fail = (err: unknown) => {
      if (this.activeGame !== game) {
        return
      }
      log.error(`Couldn't download the map for game ${game.id}: ${getErrorStack(err)}`)
      this.sendQuit(game.id, game.processConnected === true)
      this.setStatus(game, GameStatus.Error, new Error(MAP_DOWNLOAD_FAILED_MESSAGE))
      this.activeGame = null
    }
    this.mapStore.downloadMap(map.hash, map.mapData.format, map.mapUrl).then(outcome => {
      if (outcome === 'urlRejected') {
        // The setup's URL is signed as the game loads, so one that's refused anyway won't be any
        // better on a retry
        fail(new Error('Map download URL was rejected'))
        return
      }
      if (this.gameFor(game.id) !== game) {
        return
      }
      game.mapReady = true
      this.maybeSendGameSetup(game)
    }, fail)
  }

  private launchWatchOnlyGame(config: GameLaunchConfig): string | null {
    const gameId = config.setup.gameId
    if (!this.keepReplaysAlongsideGames) {
      if (this.activeGame) {
        // A replay never closes a game the user takes part in. The renderer refuses this before
        // asking, so getting here means the participating game launched in the meantime.
        log.warning(
          `Not launching replay ${gameId} while game ${this.activeGame.id} is running, since ` +
            'replays are not kept alongside other games',
        )
        return null
      }
      this.quitWatchOnlyGames()
    }

    const game: ActiveGameInfo = {
      id: gameId,
      config,
      status: { state: GameStatus.Unknown, extra: null },
      launchAttempt: 1,
    }
    this.watchOnlyGames.set(gameId, game)
    game.promise = this.launchGameProcess(gameId, config)
    log.verbose(`Creating new watch-only game ${gameId}`)
    this.setStatus(game, GameStatus.Launching)
    return gameId
  }

  /**
   * Generates a fresh per-session netcode v2 keypair, adds it to the ring for a later launched game
   * to adopt, and returns the base64 raw public key (submitted to the server at queue/lobby-join
   * time). The private key never leaves this process except in the game-process handoff.
   */
  generateNetcodeV2SessionKeys(): string {
    const keyPair = generateNetcodeV2KeyPair()
    this.pendingNetcodeV2Keys.push(keyPair)
    return keyPair.publicKey
  }

  /**
   * Delivers the server's netcode v2 session handoff. The first time this fires for a game, it
   * adopts a keypair from the ring (the one matching `setup.clientPubkey`, or — for a server too
   * old to echo the pubkey back — the ring's sole keypair; see
   * {@link NetcodeV2KeyRing.adoptFor}) for the game's lifetime, retiring it and its superseded
   * predecessors from the ring — a later relaunch of the same game id reuses the adopted keypair
   * rather than re-selecting, so it can't drift even if the ring's contents change in between.
   * Once adopted, the keypair is merged with the setup and forwarded to the game process ahead of
   * its game setup.
   */
  setNetcodeV2Setup(gameId: string, setup: NetcodeV2ServerSetup) {
    const current = this.activeGame
    if (!current || current.id !== gameId) {
      log.verbose(`Got setNetcodeV2Setup for ${gameId}, but it is not the active game`)
      return
    }
    const adoption = current.netcodeV2Keys
      ? { keys: current.netcodeV2Keys }
      : this.pendingNetcodeV2Keys.adoptFor(setup.clientPubkey)
    if (!('keys' in adoption)) {
      // Either the server named a pubkey we don't hold (a flow bug, or a ring eviction from an
      // unreasonable number of joins), or it named none while several keypairs are outstanding —
      // guessing among them could pair the server's token with the wrong private key and fail the
      // relay's connection-binding challenge for the whole lobby, so an explicit failure here is
      // strictly better. Quit the (already-launched) game process rather than leaving it orphaned
      // on the loading screen.
      this.sendQuit(gameId, current.processConnected === true)
      this.setStatus(
        current,
        GameStatus.Error,
        new Error(`Received netcode v2 setup with no adoptable keypair (${adoption.failure})`),
      )
      this.activeGame = null
      return
    }

    current.netcodeV2Keys = adoption.keys
    current.netcodeV2Setup = { ...setup, clientPrivateKey: adoption.keys.privateKey }
    this.maybeSendGameSetup(current)
  }

  /**
   * Sends the game setup command (preceded by everything it depends on) once every input has
   * arrived: the config and the map file always, plus the netcode v2 handoff for games using it,
   * and only after the game process has been sent its user, settings and the rest
   * ({@link handleGameConnected}). The game process consumes the netcode v2 setup when its game
   * init starts, so it must be delivered before `setupGame`.
   *
   * Called whenever one of those inputs arrives; the last to arrive sends. Takes the game
   * explicitly (not `this.activeGame`) so callers that suspended across an await operate on the
   * game they captured, not one that replaced it in the meantime.
   */
  private maybeSendGameSetup(game: ActiveGameInfo) {
    if (!game.config || !game.processConfigured || game.mapReady === false) {
      return
    }
    if (game.config.setup.useNetcodeV2 && !game.netcodeV2Setup) {
      return
    }

    if (game.netcodeV2Setup) {
      this.emit('gameCommand', game.id, 'netcodeV2Setup', game.netcodeV2Setup)
    }
    this.emit('gameCommand', game.id, 'setupGame', game.config.setup)
  }

  /** Notifies the manager that a game instance has connected and is ready for configuration. */
  async handleGameConnected(id: string) {
    const game = this.gameFor(id)
    if (!game) {
      // Not our active game, must be one we started before and abandoned
      this.sendQuit(id, true)
      log.verbose(`Game ${id} is not any of our active games, sending quit command`)
      return
    }

    game.processConnected = true
    this.setStatus(game, GameStatus.Configuring)
    const config = game.config!
    const { map } = config.setup
    config.setup.mapPath = isReplayMapInfo(map)
      ? map.path
      : this.mapStore.getPath(map.hash, map.mapData.format)

    const local = await this.localSettings.get()
    // The stored settings should already have every field populated (via the defaults/migration
    // in `app/settings.ts`), but fall back to the defaults for anything that's still missing so
    // the resolvers below always have complete team-color settings to work with.
    const resolvedLocal = {
      ...DEFAULT_LOCAL_SETTINGS,
      ...local,
      customTeamColors:
        local.customTeamColors ?? cloneCustomTeamColors(DEFAULT_LOCAL_SETTINGS.customTeamColors),
      customFfaColors: local.customFfaColors ?? [...DEFAULT_LOCAL_SETTINGS.customFfaColors],
      customFfaNeutralColor:
        local.customFfaNeutralColor ?? DEFAULT_LOCAL_SETTINGS.customFfaNeutralColor,
    }
    // Electron measures displays in DIPs, but the game works in physical pixels, which differ on
    // any display that isn't at 100% scale.
    const desiredDisplay =
      local.monitorId !== undefined
        ? screen.getAllDisplays().find(d => d.id === local.monitorId)
        : undefined
    const desiredMonitorBounds = desiredDisplay
      ? screen.dipToScreenRect(null, desiredDisplay.bounds)
      : undefined
    const monitorBounds = desiredMonitorBounds
      ? [
          desiredMonitorBounds.x,
          desiredMonitorBounds.y,
          desiredMonitorBounds.width,
          desiredMonitorBounds.height,
        ]
      : undefined

    // A viewer with no seat (replay watcher or observer) gets the seatless resolution, which
    // degrades relational palettes that assume a "you" exists.
    const seatless = isSeatlessLaunchConfig(config)
    const resolvedTeamColors = seatless
      ? resolveSeatlessTeamColors(resolvedLocal)
      : resolveTeamColors(resolvedLocal)

    this.emit('gameCommand', id, 'localUser', config.localUser)
    this.emit('gameCommand', id, 'blockedUsers', config.blockedUsers)
    this.emit('gameCommand', id, 'serverConfig', config.serverConfig)
    this.emit('gameCommand', id, 'settings', {
      local,
      scr: applyLaunchOverridesToSettings(await this.scrSettings.get(), {
        alwaysStartSd: startsInSd(resolvedLocal, { seatless }),
      }),
      settingsFilePath: this.scrSettings.gameFilepath,
      monitorBounds,
      replayNameTemplate: config.replayNameTemplate,
      language: config.language,
      // `local` only stores the active preset *names* plus the custom pools; the DLL has no
      // preset tables of its own, so the active preset is mapped to concrete colors here and the
      // DLL only ever receives resolved hex pools.
      teamColors: {
        usage: resolvedLocal.teamColorUsage,
        shuffle: resolvedLocal.shuffleColors,
        team: resolvedTeamColors,
        teamSelf: resolveTeamSelfOverride(resolvedLocal, resolvedTeamColors) ?? null,
        ffa: resolveFfaColors(resolvedLocal),
        ffaSelf: resolvedLocal.ffaSelfColor ?? null,
        ffaNeutral: resolveFfaNeutralColor(resolvedLocal),
      },
    })

    await this.attachSandboxAttempts(config)
    game.processConfigured = true
    this.maybeSendGameSetup(game)
  }

  /**
   * Gives a sandbox game that plays its scenario the attempts made at this version of it, which
   * the game keeps for the person to watch and for the coaching to fade over, and the best level
   * reached at it. A game that can't be given them still launches, with none.
   */
  private async attachSandboxAttempts(config: GameLaunchConfig) {
    const options = isSandboxLaunchConfig(config) ? config.setup.sandboxOptions : undefined
    if (!options?.scenario || !options.play) {
      return
    }
    delete options.attempts
    delete options.best
    try {
      const stored = await sandboxScenarioStore().attempts(
        options.scenario.id,
        options.scenario.updatedAt,
      )
      options.attempts = stored.map(({ at, scenarioUpdatedAt, ...attempt }) => attempt)
      const best = await sandboxScenarioStore().best(options.scenario.id)
      if (best) {
        options.best = best
      }
    } catch (err) {
      log.error(
        `Couldn't read the attempts at sandbox scenario ${options.scenario.id}: ` +
          `${getErrorStack(err)}`,
      )
    }
  }

  handleGameLaunchError(id: string, err: Error) {
    log.error(`Error while launching game ${id}: ${err.stack}`)
    const game = this.gameFor(id)
    if (game) {
      this.setStatus(
        game,
        GameStatus.Error,
        err,
        err instanceof GameLaunchError ? err.kind : undefined,
      )
      this.untrackGame(game)
    }
  }

  handleSetupProgress(gameId: string, info: any) {
    const game = this.gameFor(gameId)
    if (game) {
      const lostGraphicsDevice = info.state === GameStatus.Error && game.lostGraphicsDevice
      this.setStatus(
        game,
        info.state,
        info.extra,
        lostGraphicsDevice ? 'graphicsDeviceLost' : undefined,
      )
    }
  }

  /** The game ends itself after this, or reports an error status if it was still loading. */
  handleGraphicsDeviceLost(gameId: string, info: GraphicsDeviceLostInfo) {
    const game = this.gameFor(gameId)
    if (!game) {
      return
    }
    log.warning(`Game ${gameId} lost its graphics device: ${JSON.stringify(info)}`)
    game.lostGraphicsDevice = true
    setTimeout(() => {
      logGpuResets().catch(swallowNonBuiltins)
    }, GPU_RESET_LOG_DELAY_MS)
    this.emit('graphicsDeviceLost', gameId, info)
  }

  handleGameWindowShown(gameId: string) {
    this.emit('gameWindowShown', gameId)
  }

  handleGameStart(gameId: string) {
    const game = this.gameFor(gameId)
    if (game) {
      this.setStatus(game, GameStatus.Playing)
    }
  }

  handleNetworkStatus(gameId: string, info: GameNetworkStatus) {
    const game = this.gameFor(gameId)
    if (!game) {
      return
    }
    log.verbose(`Game ${gameId} network status: ${JSON.stringify(info)}`)
    game.networkStatus = info
    this.emit('gameStatus', reportedStatus(game))
  }

  /**
   * The game a debug request that names none targets: the participating game if there is one,
   * otherwise the most recently launched watch-only game.
   */
  private defaultDebugGameId(): string | undefined {
    return this.activeGame?.id ?? Array.from(this.watchOnlyGames.keys()).at(-1)
  }

  /**
   * Queries the active game process's debug state (debug game builds only). Defaults `gameId` to
   * {@link defaultDebugGameId}, rejecting if there isn't one or it doesn't match. Rejects on a
   * {@link DEBUG_QUERY_TIMEOUT_MS} timeout since a build that doesn't support the underlying
   * `debugControl` command never replies.
   */
  debugQueryState(gameId?: string): Promise<GameDebugState> {
    const id = gameId ?? this.defaultDebugGameId()
    if (!id || !this.gameFor(id)) {
      return Promise.reject(
        new Error(
          gameId ? `No active game matching '${gameId}' to query` : 'No active game to query',
        ),
      )
    }

    const result = this.enqueuePendingDebugReply(
      this.pendingDebugQueries,
      id,
      DEBUG_QUERY_TIMEOUT_MS,
      `Timed out waiting for debug state from game ${id} (it may not be a debug build)`,
    )
    this.emit('gameCommand', id, 'debugControl', { type: 'queryState' })
    return result
  }

  /** Resolves the oldest pending `debugQueryState` request for `gameId`, if any. */
  handleDebugState(gameId: string, payload: GameDebugState) {
    this.resolvePendingDebugReply(this.pendingDebugQueries, gameId, payload, 'debug state')
  }

  /**
   * Tells the active game process to force a synced leave of a rally-point2 slot (debug game
   * builds only). Fire-and-forget: there's no reply, callers verify the effect via
   * {@link debugQueryState}.
   */
  forceGameLeave(gameId: string, slot: number): void {
    if (!this.gameFor(gameId)) {
      log.verbose(`Got forceGameLeave for ${gameId}, but it is not an active game`)
      return
    }

    this.emit('gameCommand', gameId, 'debugControl', { type: 'forceUnsyncedLeave', slot })
  }

  /**
   * Tells the active game process to deliberately desync this client's simulation from its peers by
   * perturbing the local player's minerals (debug game builds only). Fire-and-forget: there's no
   * reply, the effect is observed in-game / via the netcode behavior it triggers.
   */
  forceGameDesync(gameId: string): void {
    if (!this.gameFor(gameId)) {
      log.verbose(`Got forceGameDesync for ${gameId}, but it is not an active game`)
      return
    }

    this.emit('gameCommand', gameId, 'debugControl', { type: 'forceDesync' })
  }

  /**
   * Tells the active game process to crash itself with the given fault (debug game builds only), so
   * the DLL's crash handling can be exercised end to end. Fire-and-forget: the process dies, and
   * the usual exit handling (including the crash dump check) runs.
   */
  debugCrashGame(
    gameId: string,
    kind: 'accessViolation' | 'stackOverflow' | 'exceptionExit',
  ): void {
    if (!this.gameFor(gameId)) {
      log.verbose(`Got debugCrashGame for ${gameId}, but it is not an active game`)
      return
    }

    this.emit('gameCommand', gameId, 'debugControl', { type: 'crash', kind })
  }

  /**
   * Tells the active game process to send an in-game chat message over its netcode v2 session, as
   * this client (debug game builds only), through the same send path the in-game chat box's own
   * Enter-key send uses. Fire-and-forget: there's no reply; verify via a peer's rendered chat, or
   * this client's own via {@link debugQueryState}'s `turnState.chatLog`.
   */
  sendGameChat(gameId: string, text: string): void {
    if (!this.gameFor(gameId)) {
      log.verbose(`Got sendGameChat for ${gameId}, but it is not an active game`)
      return
    }

    this.emit('gameCommand', gameId, 'debugControl', { type: 'sendChat', text })
  }

  /**
   * Tells the active game process to submit a manual drop request for a disconnected rally-point2
   * slot over its netcode v2 session (debug game builds only), the same request the in-game
   * disconnect overlay's Drop button makes. Fire-and-forget: there's no reply; the relay honors it
   * only once the slot has been down past its floor, and confirms it solely via the slot's synced
   * leave. Verify via {@link debugQueryState}'s `turnState.disconnect.rows`.
   */
  requestGameDrop(gameId: string, slot: number): void {
    if (!this.gameFor(gameId)) {
      log.verbose(`Got requestGameDrop for ${gameId}, but it is not an active game`)
      return
    }

    this.emit('gameCommand', gameId, 'debugControl', { type: 'requestDrop', slot })
  }

  /**
   * Toggles the active game process's in-game network-stats (`/netstat`) overlay (debug game builds
   * only), the same toggle the `/netstat` chat command makes. Fire-and-forget: there's no reply;
   * verify via {@link debugQueryState}'s `turnState.netStats` (the `visible` flag, plus the per-slot
   * stats under `rows`).
   */
  toggleGameNetStats(gameId: string): void {
    if (!this.gameFor(gameId)) {
      log.verbose(`Got toggleGameNetStats for ${gameId}, but it is not an active game`)
      return
    }

    this.emit('gameCommand', gameId, 'debugControl', { type: 'toggleNetStats' })
  }

  /**
   * Posts a sequence of synthetic key/char/mouse events to the active game process's window (debug
   * game builds only). `wait` events sleep between the others so a click can span frames.
   * Fire-and-forget: there's no reply; verify via a screenshot. Posted modifier keys don't change
   * the game's key state, so shifted combinations can't be driven this way.
   */
  debugInput(gameId: string, events: GameDebugInputEvent[]): void {
    if (!this.gameFor(gameId)) {
      log.verbose(`Got debugInput for ${gameId}, but it is not an active game`)
      return
    }

    this.emit('gameCommand', gameId, 'debugControl', { type: 'input', events })
  }

  /**
   * Asks the active sandbox game for what one of its overlay controls asks (debug game builds
   * only), queued the way that control queues it. Fire-and-forget: there's no reply; verify via
   * {@link debugQueryState}'s `sandbox`.
   */
  debugSandbox(gameId: string, action: GameDebugSandboxAction): void {
    if (!this.gameFor(gameId)) {
      log.verbose(`Got debugSandbox for ${gameId}, but it is not an active game`)
      return
    }

    this.emit('gameCommand', gameId, 'debugControl', { type: 'sandbox', action })
  }

  /**
   * Changes the active game process's rollback harness depth and per-player command delays
   * mid-replay (debug game builds only). `delays` maps storm player ids to frames of delay.
   * Fire-and-forget: there's no reply; verify via the game log and the harness CSV.
   */
  setGameRollback(gameId: string, depth: number, delays: Record<number, number>): void {
    if (!this.gameFor(gameId)) {
      log.verbose(`Got setGameRollback for ${gameId}, but it is not an active game`)
      return
    }

    this.emit('gameCommand', gameId, 'debugControl', {
      type: 'setRollback',
      depth,
      delays: Object.entries(delays).map(([player, frames]) => ({
        player: Number(player),
        frames,
      })),
    })
  }

  /**
   * Tells the active game process to quit abruptly (debug game builds only, but the underlying
   * `quit` command ships in all builds). This is a hard stop: it cancels the game process's async
   * runtime so the process exits even mid-game (when a graceful `cleanup_and_quit` can't run,
   * because the game thread is blocked inside the game loop) — so it does NOT run BW's exit cleanup
   * or save settings. Routes through the app so this manager tears down its own state cleanly,
   * unlike an external process kill. Fire-and-forget.
   */
  forceQuitGame(gameId: string): void {
    const game = this.gameFor(gameId)
    if (!game) {
      log.verbose(`Got forceQuitGame for ${gameId}, but it is not an active game`)
      return
    }

    this.sendQuit(gameId, game.processConnected === true)
  }

  /**
   * Captures a screenshot from the active game process (debug game builds only). Defaults
   * `gameId` to {@link defaultDebugGameId}, rejecting if there isn't one or it doesn't match. Rejects
   * on a {@link DEBUG_SCREENSHOT_TIMEOUT_MS} timeout since a build that doesn't support the
   * underlying `debugControl` command never replies, and rejects if the DLL reports a capture
   * error. On success, decodes the PNG and writes it to a file in the OS temp dir, resolving its
   * path and dimensions.
   */
  async debugScreenshot(gameId?: string): Promise<GameDebugScreenshot> {
    const id = gameId ?? this.defaultDebugGameId()
    if (!id || !this.gameFor(id)) {
      throw new Error(
        gameId
          ? `No active game matching '${gameId}' to screenshot`
          : 'No active game to screenshot',
      )
    }

    const replyPromise = this.enqueuePendingDebugReply(
      this.pendingDebugScreenshots,
      id,
      DEBUG_SCREENSHOT_TIMEOUT_MS,
      `Timed out waiting for debug screenshot from game ${id} (it may not be a debug build)`,
    )
    this.emit('gameCommand', id, 'debugControl', { type: 'screenshot' })
    const reply = await replyPromise

    if (!reply.screenshot) {
      throw new Error(reply.error ?? 'Game process reported a screenshot capture error')
    }

    const { width, height, pngBase64 } = reply.screenshot
    const filePath = path.join(os.tmpdir(), `sb-game-screenshot-${id}-${Date.now()}.png`)
    await fsPromises.writeFile(filePath, Buffer.from(pngBase64, 'base64'))

    return { path: filePath, width, height }
  }

  /** Resolves the oldest pending `debugScreenshot` request for `gameId`, if any. */
  handleDebugScreenshot(gameId: string, payload: GameDebugScreenshotReply) {
    this.resolvePendingDebugReply(this.pendingDebugScreenshots, gameId, payload, 'debug screenshot')
  }

  /**
   * Registers a pending debug reply for `gameId` in `map`, returning a promise that resolves when
   * a matching reply arrives (via {@link resolvePendingDebugReply}) or rejects after `timeoutMs`
   * with `timeoutMessage`, or on game teardown (via {@link rejectPendingDebugQueries}).
   */
  private enqueuePendingDebugReply<T>(
    map: Map<string, PendingDebugReply<T>[]>,
    gameId: string,
    timeoutMs: number,
    timeoutMessage: string,
  ): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const entry: PendingDebugReply<T> = {
        resolve,
        reject,
        timer: setTimeout(() => {
          this.removePendingDebugReply(map, gameId, entry)
          reject(new Error(timeoutMessage))
        }, timeoutMs),
      }

      const queue = map.get(gameId) ?? []
      queue.push(entry)
      map.set(gameId, queue)
    })
  }

  /** Resolves the oldest pending entry for `gameId` in `map`, if any. */
  private resolvePendingDebugReply<T>(
    map: Map<string, PendingDebugReply<T>[]>,
    gameId: string,
    payload: T,
    logLabel: string,
  ) {
    const queue = map.get(gameId)
    const entry = queue?.shift()
    if (!entry) {
      log.verbose(`Got ${logLabel} for ${gameId} but none was pending`)
      return
    }
    if (queue!.length === 0) {
      map.delete(gameId)
    }

    clearTimeout(entry.timer)
    entry.resolve(payload)
  }

  private removePendingDebugReply<T>(
    map: Map<string, PendingDebugReply<T>[]>,
    gameId: string,
    entry: PendingDebugReply<T>,
  ) {
    const queue = map.get(gameId)
    if (!queue) {
      return
    }
    const index = queue.indexOf(entry)
    if (index !== -1) {
      queue.splice(index, 1)
    }
    if (queue.length === 0) {
      map.delete(gameId)
    }
  }

  /** Rejects and clears any pending debug queries or screenshots for `gameId`. */
  private rejectPendingDebugQueries(gameId: string, reason: string) {
    for (const map of [this.pendingDebugQueries, this.pendingDebugScreenshots]) {
      const queue = map.get(gameId)
      if (!queue) {
        continue
      }
      map.delete(gameId)
      for (const entry of queue) {
        clearTimeout(entry.timer)
        entry.reject(new Error(reason))
      }
    }
  }

  handleGameResult(
    gameId: string,
    result: Record<SbUserId, GameClientPlayerResult>,
    time: number,
    tempReplayPath?: string,
  ) {
    const game = this.gameFor(gameId)
    if (!game) {
      return
    }

    log.verbose(`Game results: ${JSON.stringify({ result, time })}`)

    game.result = { result, time }
    game.tempReplayPath = tempReplayPath
    this.setStatus(game, GameStatus.HasResult)

    this.emit('gameResult', { gameId, result, time })
  }

  handleGameFinished(gameId: string) {
    const game = this.gameFor(gameId)
    if (!game) {
      return
    }

    this.setStatus(game, GameStatus.Finished)
    this.emit('gameCommand', gameId, 'cleanup_and_quit')
  }

  /**
   * Replaces every active game's block list, both in its stored config (which is what's sent once
   * the game process connects) and in the game process itself if it's already running.
   */
  setBlockedUsers(blockedUsers: SbUserId[]) {
    const games = this.activeGame ? [this.activeGame] : []
    games.push(...this.watchOnlyGames.values())
    for (const game of games) {
      if (game.config) {
        game.config = { ...game.config, blockedUsers }
      }
      this.emit('gameCommand', game.id, 'blockedUsers', blockedUsers)
    }
  }

  handleSetUserBlocked(gameId: string, userId: SbUserId, blocked: boolean) {
    if (!this.gameFor(gameId)) {
      return
    }

    this.emit('setUserBlocked', gameId, userId, blocked)
  }

  /**
   * Saves the scenario a sandbox game captured, then tells the game how that went. `scenario` comes
   * straight from the game and is checked against the format before it is written.
   */
  handleSandboxScenarioSave(
    gameId: string,
    requestId: number,
    scenario: unknown,
    options: SandboxScenarioSaveOptions,
  ) {
    const game = this.gameFor(gameId)
    if (!game) {
      return
    }
    const reply = (saved: { id: string; name: string; error?: string; refused?: 'notYours' }) =>
      this.emit('gameCommand', gameId, 'sandboxScenarioSaved', { requestId, ...saved })
    const checked = readSandboxScenario(scenario)
    if (!checked.ok) {
      log.error(`Sandbox scenario from game ${gameId} is invalid: ${checked.reason}`)
      reply({ id: '', name: '', error: checked.reason })
      return
    }
    const store = sandboxScenarioStore()
    const sandboxOptions =
      game.config && isSandboxLaunchConfig(game.config)
        ? game.config.setup.sandboxOptions
        : undefined
    // A scenario saved as a new one keeps the credit of the one the game was launched from.
    const credit = async () =>
      sandboxOptions?.creditGameId ??
      (sandboxOptions?.scenario ? await store.creditOf(sandboxOptions.scenario.id) : undefined)
    credit()
      .then(creditGameId => store.save(checked.scenario, { ...options, creditGameId }))
      .then(saved => {
        log.info(
          `Saved sandbox scenario ${saved.id} ("${saved.name}") from game ${gameId}: ` +
            `${saved.units.length} units`,
        )
        reply({ id: saved.id, name: saved.name })
      })
      .catch(err => {
        if (err instanceof ScenarioNotYoursError) {
          log.warning(`Refused to save over sandbox scenario ${err.scenarioId} from game ${gameId}`)
          reply({
            id: checked.scenario.id,
            name: checked.scenario.name,
            error: err.message,
            refused: 'notYours',
          })
          return
        }
        log.error(`Error saving sandbox scenario from game ${gameId}: ${getErrorStack(err)}`)
        reply({ id: checked.scenario.id, name: checked.scenario.name, error: String(err) })
      })
  }

  /**
   * Keeps an attempt a sandbox game reports at its scenario. `attempt` comes straight from the
   * game and is checked against the scenario before it is written.
   */
  handleSandboxAttempt(
    gameId: string,
    scenarioId: string,
    scenarioUpdatedAt: string,
    attempt: unknown,
  ) {
    if (!this.gameFor(gameId)) {
      return
    }
    sandboxScenarioStore()
      .addAttempt(scenarioId, scenarioUpdatedAt, attempt)
      .catch(err => {
        log.error(
          `Error keeping sandbox attempt from game ${gameId} at scenario ${scenarioId}: ` +
            `${getErrorStack(err)}`,
        )
      })
  }

  handleReportPlayer(gameId: string, request: InGameReportRequest) {
    if (!this.gameFor(gameId)) {
      return
    }

    this.emit('reportPlayer', gameId, request)
  }

  reportResult(gameId: string, result: InGameReportResult) {
    if (!this.gameFor(gameId)) {
      return
    }

    this.emit('gameCommand', gameId, 'reportResult', result)
  }

  /**
   * Passes on a game's ask to practise from a moment: a scenario taken from the replay it plays, or
   * the scenario of the sandbox game it is with its sides swapped. The renderer launches the sandbox
   * game, which is where the scenario is checked.
   */
  handleSandboxPractise(gameId: string, scenario: object) {
    const game = this.gameFor(gameId)
    const map = game?.config?.setup.map
    if (!map) {
      return
    }
    log.info(`Game ${gameId} asked to practise from a moment`)
    const creditGameId =
      game?.config && isSandboxLaunchConfig(game.config)
        ? game.config.setup.sandboxOptions?.creditGameId
        : undefined
    this.emit(
      'sandboxPractise',
      isReplayMapInfo(map)
        ? { gameId, scenario, replayPath: map.path }
        : { gameId, scenario, map, ...(creditGameId ? { creditGameId } : {}) },
    )
  }

  /** Tells the game `gameId` that the sandbox game it asked to practise in couldn't be launched. */
  sandboxPractiseFailed(gameId: string, reason: SandboxPractiseFailure) {
    if (!this.gameFor(gameId)) {
      return
    }

    this.emit('gameCommand', gameId, 'sandboxPractiseFailed', { reason })
  }

  blockRequestFailed(gameId: string, failure: GameBlockRequestFailure) {
    if (!this.gameFor(gameId)) {
      return
    }

    this.emit('gameCommand', gameId, 'blockRequestFailed', failure)
  }

  handleReplaySaved(gameId: string, path: string) {
    if (!this.gameFor(gameId)) {
      return
    }

    log.verbose(`Replay saved to: ${path}`)
    this.emit('replaySaved', gameId, path)
  }

  handleReplayUploaded(gameId: string) {
    const game = this.gameFor(gameId)
    if (!game) {
      return
    }

    log.verbose(`Replay uploaded successfully for game ${gameId}`)
    game.replayUploaded = true
  }

  handleReplayRejected(gameId: string, code: string) {
    const game = this.gameFor(gameId)
    if (!game) {
      return
    }

    log.warning(`Server rejected the replay for game ${gameId} (${code})`)
    game.replayRejectedCode = code
  }

  /** `ranForMs` is how long the process lived, when known. */
  handleGameExit(id: string, exitCode: number, ranForMs?: number) {
    const game = this.gameFor(id)
    if (!game) {
      return
    }

    const hexCode = exitCode.toString(16)
    log.verbose(
      `Game ${id} exited with code 0x${hexCode}` +
        (ranForMs !== undefined ? ` after ${Math.round(ranForMs)} ms` : ''),
    )
    if (isCrashExitCode(exitCode)) {
      logCrashEvidence(ranForMs).catch(err => {
        log.warning(`Error checking for a crash dump: ${getErrorStack(err)}`)
      })
      logGpuResets().catch(swallowNonBuiltins)
    }

    if (shouldRelaunchAfterExit(exitCode, game.launchAttempt, game.status?.state)) {
      if (exitCode >>> 0 === UNFINISHED_IMPORT_TABLE_EXIT_CODE) {
        log.warning(
          `Game ${id} crashed on an unfinished import table before its init, launching it again`,
        )
      } else {
        log.warning(
          `Game ${id} exited with crash code 0x${(exitCode >>> 0).toString(16)} before ` +
            `connecting, launching it again`,
        )
      }
      this.relaunchGameProcess(game)
      return
    }

    let status = game.status?.state ?? GameStatus.Unknown
    if (status < GameStatus.Finished) {
      if (status >= GameStatus.Playing) {
        this.setStatus(game, GameStatus.Unknown)
      } else {
        this.setStatus(
          game,
          GameStatus.Error,
          new Error(`Game exited unexpectedly with code 0x${exitCode.toString(16)}`),
        )
      }
    }

    status = game.status?.state ?? GameStatus.Unknown

    // Check if we need to retry uploading the replay. `Error` sorts above every other status, but
    // it's only ever set on a game that never got to play, which has no replay of its own.
    const resultCode = game.config?.setup.resultCode
    if (
      status >= GameStatus.Playing &&
      status !== GameStatus.Error &&
      game.config &&
      resultCode &&
      game.tempReplayPath &&
      !game.replayUploaded &&
      !game.replayRejectedCode
    ) {
      this.emit('resendReplay', {
        gameId: game.id,
        userId: game.config.localUser.id,
        resultCode,
        replayPath: game.tempReplayPath,
      })
    }
    if (game.replayRejectedCode && game.tempReplayPath) {
      this.emit('replayDiagnosticsRequested', {
        gameId: game.id,
        replayPath: game.tempReplayPath,
        code: game.replayRejectedCode,
      })
    }

    this.untrackGame(game)
    this.rejectPendingDebugQueries(id, 'Game exited')

    // Every game process shares the settings file, so it's only read back once none is left
    // running; otherwise a replay closing mid-match could overwrite settings changed in the match.
    if (!this.activeGame && this.watchOnlyGames.size === 0) {
      Promise.resolve()
        .then(() => this.scrSettings.syncWithGameSettingsFile())
        .catch(err => {
          log.error(`Error syncing settings with game settings file: ${err?.stack ?? err}`)
        })
    }
  }

  /**
   * Launches `game` again in a new process once its exited process has finished ending, so every
   * `gameProcessLaunching` is still followed by its own `gameProcessEnded`. The game stays tracked
   * with its status, config and netcode v2 handoff untouched, so nothing outside sees a failure,
   * and the new process is sent everything on connecting that the first one would have been.
   */
  private relaunchGameProcess(game: ActiveGameInfo) {
    const attempt = game.launchAttempt + 1
    game.launchAttempt = attempt
    game.processConfigured = false
    game.processConnected = false
    game.lostGraphicsDevice = false
    game.networkStatus = undefined
    game.promise = Promise.resolve(game.promise).then(() => {
      if (this.gameFor(game.id) !== game) {
        log.verbose(`Not launching game ${game.id} again, as it was quit or replaced meanwhile`)
        return undefined
      }
      return this.launchGameProcess(
        game.id,
        game.config!,
        attempt,
        game.battleNetFailure !== undefined,
      )
    })
  }

  handleGameExitWaitError(id: string, err: Error) {
    log.error(`Error while waiting for game ${id} to exit: ${String(err.stack ?? err)}`)
  }

  private setStatus(
    game: ActiveGameInfo,
    state: GameStatus,
    extra: any = null,
    launchErrorKind?: GameLaunchErrorKind,
  ) {
    game.status = { state, extra, launchErrorKind }
    this.emit('gameStatus', reportedStatus(game))
    log.verbose(
      `Game ${game.id} status updated to '${statusToString(state)}' [${JSON.stringify(extra)}]`,
    )
  }
}

// Dev builds can inject the DLLs from another directory, so a long-running test can pin the build
// it runs against while `game/dist` gets rebuilt.
export const gameDirectory =
  isDev && process.env.SB_GAME_DLL_DIR
    ? path.resolve(process.env.SB_GAME_DLL_DIR)
    : path.resolve(app.getAppPath(), '../game/dist')
const injectPath32 = path.join(gameDirectory, 'shieldbattery.dll')
const injectPath64 = path.join(gameDirectory, 'shieldbattery_64.dll')

// Dev builds can vary the environment each launched game gets without restarting the app: a JSON
// object of variables (a null value unsets one) read from this file right before every launch, so
// a test runner can drive many differently configured games through one logged-in app.
const devGameEnvFile = isDev ? process.env.SB_GAME_ENV_FILE : undefined
/** The variables the previous launch's env file set, unset again if the next file drops them. */
let devGameEnvKeys: string[] = []

async function applyDevGameEnv() {
  if (!devGameEnvFile) {
    return
  }
  const vars: Record<string, string | null> = JSON.parse(
    await fsPromises.readFile(devGameEnvFile, 'utf8'),
  )
  for (const key of devGameEnvKeys) {
    if (!(key in vars)) {
      delete process.env[key]
    }
  }
  for (const [key, value] of Object.entries(vars)) {
    if (value === null) {
      delete process.env[key]
    } else {
      process.env[key] = value
    }
  }
  devGameEnvKeys = Object.keys(vars)
}

async function doLaunch(
  gameId: string,
  attempt: number,
  skipBattleNet: boolean,
  serverPort: number | undefined,
  localSettings: LocalSettingsManager,
  scrSettings: ScrSettingsManager,
  seatless: boolean,
  waitForRunningGamesToExit: () => Promise<void>,
) {
  if (serverPort === undefined) {
    // A game launched without a port would retry a connection to nothing until it gave up, which
    // the server counts as the player failing to load.
    throw new GameLaunchError(
      'gameConnection',
      'The game server is not listening, so the game has nothing to connect to',
    )
  }
  const settings = await localSettings.get()
  const injectPath = settings.launch32Bit ? injectPath32 : injectPath64
  try {
    await fsPromises.access(injectPath)
  } catch (err) {
    throw new Error(`Could not access/find shieldbattery dll at ${injectPath}`, { cause: err })
  }
  let { starcraftPath } = settings
  if (!starcraftPath) {
    throw new Error('No Starcraft path set')
  }
  const checkResult = await checkStarcraftPath(starcraftPath)
  if (!checkResult.path || !checkResult.version) {
    throw new Error(`StarCraft path ${starcraftPath} not valid: ` + JSON.stringify(checkResult))
  }

  let appPath = settings.launch32Bit
    ? path.join(starcraftPath, 'x86', 'StarCraft.exe')
    : path.join(starcraftPath, 'x86_64', 'StarCraft.exe')
  if (app.isPackaged) {
    const { verifyGame } = await import('virtual:sb-security-impl')
    try {
      await verifyGame?.(injectPath, appPath, msg => log.error(msg))
    } catch (err) {
      throw new GameLaunchError('verification', err instanceof Error ? err.message : String(err))
    }
  }

  // Ensure that our local settings file is up-to-date with the current settings
  await scrSettings.writeGameSettingsFile(startsInSd(settings, { seatless }))

  const userDataPath = app.getPath('userData')
  try {
    // Attempt to resolve the real path, just to ensure our capitalization matches Windows' for the
    // compat settings registry key
    ;[appPath, starcraftPath] = await Promise.all([
      fsPromises.realpath(appPath),
      fsPromises.realpath(starcraftPath),
    ])
  } catch (err) {
    log.warn(`Failed to resolve real path for StarCraft executable: ${getErrorStack(err)}`)
    // If we can't resolve the real path, we just use the original path we had
  }

  log.debug(`Attempting to launch "${appPath}" with StarCraft path: "${starcraftPath}"`)

  const legacyCursorSizingArg = settings.legacyCursorSizing ? '-legacy-cursor-sizing' : ''
  // The DLL writes its log to `<name>.<slot>.log`; tell it the SB_SESSION-namespaced base so
  // concurrent dev instances don't share a log file. Prod (no SB_SESSION) → plain `game`.
  const logNameArg = `-log-name=${gameLogBaseName()}`
  const rallyPointPortArg =
    Number.isInteger(RALLY_POINT_PORT) && RALLY_POINT_PORT > 0 && RALLY_POINT_PORT <= 0xffff
      ? `-rally-point-port=${RALLY_POINT_PORT}`
      : ''
  if (rallyPointPortArg) {
    log.debug(`Pinning the game's netcode UDP port to ${RALLY_POINT_PORT} (SB_RALLY_POINT_PORT)`)
  }
  // Tells the DLL which launch of this game it is in, so its log and crash handling can say so.
  const launchAttemptArg = attempt > 1 ? `-launch-attempt=${attempt}` : ''
  // Dev builds can hand SC:R extra arguments, e.g. `--renderer=legacy` to test the legacy DX9
  // renderer on a machine that wouldn't pick it on its own.
  const devScrArgs = (isDev && process.env.SB_SCR_EXTRA_ARGS) || ''
  // `-uid s1` makes SC:R sign in online with the launch token Battle.net leaves in the registry.
  // That token is single-use and lasts only seconds, so this runs after every slow launch step.
  let battleNetFailure: BattleNetLaunchFailure | undefined
  const throughBattleNet = settings.launchThroughBattleNet && !skipBattleNet
  if (settings.launchThroughBattleNet && skipBattleNet) {
    log.verbose(
      `Launching game ${gameId} without asking Battle.net, which didn't launch its last attempt`,
    )
  }
  if (throughBattleNet) {
    // Battle.net only launches StarCraft while no copy of it is running. Games that have been told
    // to quit get a moment to do it on their own, which also gets their exits recorded for the
    // wait Battle.net needs to notice them. Whatever still runs after that is closed as part of
    // the Battle.net launch.
    await waitForRunningGamesToExit()
    battleNetFailure = await prepareBattleNetLaunch(gameDirectory, settings.battleNetPath)
  }
  const battleNetTokenArg = throughBattleNet && !battleNetFailure ? '-uid s1' : ''
  // NOTE(tec27): SC:R uses -launch as an argument to skip bnet launcher.
  const args =
    `"${appPath}" ${gameId} ${serverPort} "${userDataPath}" ` +
    `-launch ${legacyCursorSizingArg} ${logNameArg} ${rallyPointPortArg} ${launchAttemptArg} ` +
    `${battleNetTokenArg} ${devScrArgs}`

  // NOTE(tec27): We dynamically import this so that it doesn't crash the process on startup if
  // an antivirus decides to delete the native module
  const { launchProcess } = await import('./native/process/index')

  // People sometimes turn on compatibility settings for the game process for misguided reasons,
  // which then cause issues that they blame on us. So, we turn them off by overwriting the registry
  // key with a blank string, launch the game, and then restore whatever value they had set. This is
  // best effort, if it fails we just continue trying to launch
  const registry = new WindowsRegistry()
  const initialCompatLayer = process.env.__COMPAT_LAYER
  let compatValue: string | undefined
  try {
    compatValue = (await registry.read(
      HKCU,
      'Software\\Microsoft\\Windows NT\\CurrentVersion\\AppCompatFlags\\Layers',
      appPath,
    )) as string | undefined
    if (compatValue !== undefined && typeof compatValue !== 'string') {
      throw new Error(
        'Got unexpected type for compatibility settings: ' + JSON.stringify(compatValue),
      )
    }
  } catch (err) {
    log.warn(`Failed to read compatibility settings from registry: ${getErrorStack(err)}`)
    compatValue = undefined
  }

  try {
    if (compatValue) {
      log.debug(`Found compatibility settings for StarCraft: "${compatValue}"`)
      log.debug(`Overriding compatibility settings before launch...`)
      try {
        await registry.write(
          HKCU,
          'Software\\Microsoft\\Windows NT\\CurrentVersion\\AppCompatFlags\\Layers',
          appPath,
          REG_SZ,
          '',
        )
      } catch (err) {
        log.warn(`Failed to write blank compatibility settings to registry: ${getErrorStack(err)}`)
      }
    }

    await applyDevGameEnv()
    // Compatibility settings applied "for all users" live in HKLM, which we can't overwrite without
    // admin. A RunAsInvoker layer in the environment the game inherits cancels the elevation
    // request from a RUNASADMIN layer there (which otherwise makes CreateProcess fail with
    // ERROR_ELEVATION_REQUIRED), though any other HKLM layers still apply alongside it.
    process.env.__COMPAT_LAYER = 'RunAsInvoker'
    const releaseGpuPreference = settings.preferHighPerformanceGpu
      ? await holdHighPerformanceGpu(appPath)
      : () => {}
    try {
      const proc = await launchProcess({
        appPath,
        args: args as any,
        currentDir: starcraftPath,
        dllPath: injectPath,
        dllFunc: 'OnInject',
        logCallback: ((msg: string) => log.verbose(`[Inject] ${msg}`)) as any,
      })
      log.verbose('Process launched')
      return { proc, releaseGpuPreference, battleNetFailure }
    } catch (err) {
      releaseGpuPreference()
      throw err
    }
  } finally {
    if (initialCompatLayer === undefined) {
      delete process.env.__COMPAT_LAYER
    } else {
      process.env.__COMPAT_LAYER = initialCompatLayer
    }
    if (compatValue) {
      log.debug(`Restoring compatibility settings after launch...`)
      try {
        await registry.write(
          HKCU,
          'Software\\Microsoft\\Windows NT\\CurrentVersion\\AppCompatFlags\\Layers',
          appPath,
          REG_SZ,
          compatValue,
        )
      } catch (err) {
        log.warn(`Failed to restore compatibility settings to registry: ${getErrorStack(err)}`)
      }
    }
  }
}

/**
 * Records what evidence a crash that just ended the game process left. When the game DLL left no
 * crash dump, Windows' own record of the fault is copied into the log, since third-party code can
 * kill the process in a way its crash handler never sees.
 */
async function logCrashEvidence(ranForMs: number | undefined): Promise<void> {
  const foundDump = await logCrashDumpPresence()
  if (foundDump || (await isRunningUnderWine())) {
    return
  }
  await logWindowsCrashEvents(Math.max(ranForMs ?? 0, 0) + CRASH_EVENT_LOOKBACK_PADDING_MS)
}

/**
 * Logs the Application Error entries Windows recorded for the game executable within the last
 * `sinceMs`. Windows writes the entry a moment after the crash, so an empty result is retried once.
 */
async function logWindowsCrashEvents(sinceMs: number): Promise<void> {
  try {
    let events = await findRecentGameCrashEvents(sinceMs)
    if (events.length === 0) {
      await new Promise(resolve => setTimeout(resolve, CRASH_EVENT_RETRY_DELAY_MS))
      events = await findRecentGameCrashEvents(sinceMs + CRASH_EVENT_RETRY_DELAY_MS)
    }
    if (events.length === 0) {
      log.verbose('Windows recorded no application error for StarCraft.exe')
      return
    }
    for (const event of events) {
      log.warning(
        `Windows recorded StarCraft.exe faulting in ${event.moduleName} at offset ` +
          `${withHexPrefix(event.faultOffset)} with exception ` +
          `${withHexPrefix(event.exceptionCode)} at ${event.timeCreated} ` +
          `(module path: ${event.modulePath ?? 'unknown'})`,
      )
    }
  } catch (err) {
    log.warning(`Error reading the Windows application error log: ${getErrorStack(err)}`)
  }
}

function withHexPrefix(value: string): string {
  return /^0x/i.test(value) ? value : `0x${value}`
}

/**
 * Records whether the game DLL managed to leave a crash dump for a crash that just ended the
 * process, so bug reports without a dump say whether one was ever written. Returns whether a fresh,
 * non-empty dump was found.
 */
async function logCrashDumpPresence(): Promise<boolean> {
  const dumpPath = path.join(app.getPath('userData'), 'logs', 'latest_crash.dmp')
  let stats
  try {
    stats = await fsPromises.stat(dumpPath)
  } catch (err) {
    if ((err as any)?.code === 'ENOENT') {
      log.warning('Game exited with a crash code but no crash dump was written')
      return false
    }
    throw err
  }

  const ageMs = Date.now() - stats.mtimeMs
  if (ageMs > 2 * 60 * 1000) {
    log.warning(
      `Game exited with a crash code but the only crash dump is ${Math.round(ageMs / 1000)}s ` +
        `old (${stats.size} bytes)`,
    )
    return false
  } else if (stats.size === 0) {
    log.warning('Game exited with a crash code and the crash dump is empty')
    return false
  }
  log.verbose(`Crash dump written (${stats.size} bytes)`)
  return true
}
