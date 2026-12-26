/**
 * Represents the status of a game in progress. These are considered "ordered" (that is, a higher
 * number means a later state). Their values/existence do not need to be preserved across versions,
 * as these values are transient and not stored across application launches. Note that they *are*
 * passed to the server in some cases (but not stored in the DB), so they should match between the
 * server and client for a particular version.
 */
export enum GameStatus {
  Unknown = 0,
  Launching,
  Configuring,
  AwaitingPlayers,
  Starting,
  Playing,
  HasResult,
  ResultSent,
  Finished,
  // This constant is being duplicated in game-side code game/src/app_messages.rs
  // They should be kept in sync if this ever needs to changed.
  Error = 666,
}

export function statusToString(status: GameStatus) {
  switch (status) {
    case GameStatus.Unknown:
      return 'unknown'
    case GameStatus.Launching:
      return 'launching'
    case GameStatus.Configuring:
      return 'configuring'
    case GameStatus.AwaitingPlayers:
      return 'awaitingPlayers'
    case GameStatus.Starting:
      return 'starting'
    case GameStatus.Playing:
      return 'playing'
    case GameStatus.HasResult:
      return 'hasResult'
    case GameStatus.ResultSent:
      return 'resultSent'
    case GameStatus.Finished:
      return 'finished'
    case GameStatus.Error:
      return 'error'
    default:
      status satisfies never
      return 'unknown'
  }
}

export type GameStatusString = ReturnType<typeof statusToString>

export function stringToStatus(str: GameStatusString): GameStatus {
  switch (str) {
    case 'unknown':
      return GameStatus.Unknown
    case 'launching':
      return GameStatus.Launching
    case 'configuring':
      return GameStatus.Configuring
    case 'awaitingPlayers':
      return GameStatus.AwaitingPlayers
    case 'starting':
      return GameStatus.Starting
    case 'playing':
      return GameStatus.Playing
    case 'hasResult':
      return GameStatus.HasResult
    case 'resultSent':
      return GameStatus.ResultSent
    case 'finished':
      return GameStatus.Finished
    case 'error':
      return GameStatus.Error
    default:
      str satisfies never
      return GameStatus.Unknown
  }
}

export type GameNetworkTransport = 'netcodeV2' | 'native'

/**
 * Which turn transport a running game ended up on, as reported by the game client once the
 * choice settles during game init. `error` is set when a transport was requested but could not be
 * established.
 */
export interface GameNetworkStatus {
  transport: GameNetworkTransport
  error?: string
}

/**
 * Why a game failed to launch, for the failures that are explained to the player:
 *
 * - `verification`: the game's files couldn't be verified
 * - `gameConnection`: the app has no local connection for the game to talk to it through
 * - `graphicsDeviceLost`: the GPU stopped working for the game while it was loading
 */
export type GameLaunchErrorKind = 'verification' | 'gameConnection' | 'graphicsDeviceLost'

/** What a game that lost its graphics device reports about it. */
export interface GraphicsDeviceLostInfo {
  /** Whether the system had almost no memory left to give out, a likely reason for the loss. */
  lowMemory: boolean
  /** The names of the GPUs that rendered the game and that its monitor is plugged into. */
  gpus: string[]
}

/** The message of the `error` status a game gets when its map couldn't be downloaded. */
export const MAP_DOWNLOAD_FAILED_MESSAGE = 'Map download failed'

export interface ReportedGameStatus {
  id: string
  state: GameStatusString
  extra?: any
  /**
   * Set on an `error` status when the launch failed for a reason the player can act on, so the
   * client can explain that instead of treating it as a bug.
   */
  launchErrorKind?: GameLaunchErrorKind
  isReplay: boolean
  /** Whether the game is a sandbox game, which the server has no record of. */
  isSandbox?: boolean
  /**
   * Which turn transport the game ended up using, reported once via `/game/networkStatus` during
   * game init and carried on every subsequent status report for the game.
   */
  networkStatus?: GameNetworkStatus
}
