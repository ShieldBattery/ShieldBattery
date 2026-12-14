import { TFunction } from 'i18next'
import { assertUnreachable } from '../assert-unreachable'
import { AssignedRaceChar } from '../races'
import { SbUserId } from '../users/sb-user-id'

/**
 * The results of a game, as reported by the game client. These results have not yet been reconciled
 * across all players, so they may still contain "in-progress"-type results.
 */
export enum GameClientResult {
  Playing = 0,
  Disconnected = 1,
  Defeat = 2,
  Victory = 3,
}

export const ALL_GAME_CLIENT_RESULTS: ReadonlyArray<GameClientResult> = [
  GameClientResult.Playing,
  GameClientResult.Disconnected,
  GameClientResult.Defeat,
  GameClientResult.Victory,
]

/**
 * The results of a game for a particular player.
 */
export interface GameClientPlayerResult {
  result: GameClientResult
  race: AssignedRaceChar
  apm: number
}

/**
 * Reads a game process's report of each player's unit colour, keeping only the entries that are a
 * positive integer user ID mapped to a `#rrggbb` string. The colours end up in CSS, so nothing else
 * may pass through.
 */
export function sanitizePlayerColors(value: unknown): Record<string, string> {
  const result: Record<string, string> = {}
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return result
  }
  for (const [key, color] of Object.entries(value)) {
    const id = Number(key)
    if (
      /^\d+$/.test(key) &&
      Number.isSafeInteger(id) &&
      id > 0 &&
      String(id) === key &&
      typeof color === 'string' &&
      /^#[0-9a-f]{6}$/i.test(color)
    ) {
      result[key] = color
    }
  }
  return result
}

/**
 * A player's numbers from a game as one game client read them when it ended. They're display only:
 * nothing about a game's outcome or anyone's rating is derived from them.
 */
export interface ReportedPlayerStats {
  unitsProduced: number
  unitsKilled: number
  unitsLost: number
  mineralsGathered: number
  gasGathered: number
  workerKills: number
  workerLosses: number
  /**
   * Actions per minute over every frame the reporting client counted, or `null` before a whole
   * second was counted. Every player's actions are divided by the same frames, so only a player's
   * own client has a fair figure for a player who left early.
   */
  apm: number | null
}

/**
 * A player's result as the local game client reports it to the app when the game ends, with their
 * numbers from the game.
 */
export interface LocalGamePlayerResult extends GameClientPlayerResult {
  stats: ReportedPlayerStats
}

/**
 * The numbers stored for a player once their game has reconciled. Totals come from the longest
 * report the game received, and `apm` from the player's own report (`null` without one).
 */
export interface GamePlayerStats extends ReportedPlayerStats {
  version: 1
  /** The length of the game the totals were read at, in milliseconds. */
  time: number
}

/**
 * The final, reconciled results of a game, after all players' results have been combined.
 */
export type ReconciledResult = 'win' | 'loss' | 'draw' | 'unknown'

export function getResultLabel(result: ReconciledResult, t: TFunction): string {
  if (result === 'win') {
    return t('game.results.win', 'Win')
  } else if (result === 'loss') {
    return t('game.results.loss', 'Loss')
  } else if (result === 'draw') {
    return t('game.results.draw', 'Draw')
  } else if (result === 'unknown') {
    return t('game.results.unknown', 'Unknown')
  }

  return assertUnreachable(result)
}

/**
 * A one-letter form of `getResultLabel` for compact per-player markers. Empty for `'unknown'`,
 * which has no marker.
 */
export function getResultShortLabel(result: ReconciledResult, t: TFunction): string {
  if (result === 'win') {
    return t('game.results.winShort', 'W')
  } else if (result === 'loss') {
    return t('game.results.lossShort', 'L')
  } else if (result === 'draw') {
    return t('game.results.drawShort', 'D')
  } else if (result === 'unknown') {
    return ''
  }

  return assertUnreachable(result)
}

export interface ReconciledPlayerResult {
  result: ReconciledResult
  race: AssignedRaceChar
  apm: number
}

export interface ReconciledResults {
  /**
   * Whether or not some of the players' results disagree on outcomes. Disputed results should
   * be looked over by an administrator to ensure correctness and that no cheating is occurring.
   */
  disputed: boolean
  /** The elapsed time for the game, in milliseconds. */
  time: number
  /** A map containing the final result info for each player in the game. */
  results: Map<SbUserId, ReconciledPlayerResult>
}

/** Error codes that can result from submitting or accessing game results. */
export enum GameResultErrorCode {
  /** The specified game record could not be found. */
  NotFound = 'NotFound',
  /** Results have already been reported for this game. */
  AlreadyReported = 'AlreadyReported',
  /** The reported results contain one or more invalid players. */
  InvalidPlayers = 'InvalidPlayers',
  /** The specified client could not be found or wasn't valid for this request. */
  InvalidClient = 'InvalidClient',
  /** The game has not been marked as loaded yet, so results cannot be submitted. */
  NotLoaded = 'NotLoaded',
  /**
   * The game is not awaiting manual resolution: its reconciled results were never disputed, or an
   * admin has already resolved it.
   */
  NotDisputable = 'NotDisputable',
  /** The submitted outcomes aren't a valid result for this game (e.g. a draw in matchmaking). */
  InvalidResults = 'InvalidResults',
  /**
   * The uploaded replay isn't a recording of this game. Uploading it again won't change that, so
   * the client should send a diagnostic report instead.
   */
  ReplayRejected = 'ReplayRejected',
  /**
   * The uploaded replay is missing data the game always records, which points at a client bug.
   * Like `ReplayRejected`, it won't be accepted on a retry and calls for a diagnostic report.
   */
  ReplaySeedMissing = 'ReplaySeedMissing',
}

/**
 * The alliance relationship a player declares toward another player, using the same raw numeric
 * values StarCraft reports in its per-player alliance table.
 */
export enum GameClientAllianceState {
  Unallied = 0,
  Allied = 1,
  AlliedVictory = 2,
}

export const ALL_GAME_CLIENT_ALLIANCE_STATES: ReadonlyArray<GameClientAllianceState> = [
  GameClientAllianceState.Unallied,
  GameClientAllianceState.Allied,
  GameClientAllianceState.AlliedVictory,
]

/**
 * The kind of loss the local (reporting) player received, if any, describing how their connection
 * to the game ended. Used by results derivation to decide whether a local disconnect looks like a
 * targeted drop or a mass disconnect (where the reporter is more likely at fault).
 */
export type GameClientLoseType = 'targetedDisconnect' | 'massDisconnect'

export const ALL_GAME_CLIENT_LOSE_TYPES: ReadonlyArray<GameClientLoseType> = [
  'targetedDisconnect',
  'massDisconnect',
]

/**
 * What made the reporting client leave the game, when it was neither the player nor the game's own
 * end:
 *
 * - `graphicsDeviceLost`: the GPU stopped responding, its driver crashed or was updated, or the
 *   system ran out of memory for it. StarCraft can't recover from that, so the game leaves.
 *
 * The client's own claim, kept for statistics and debugging. It has no effect on the outcome.
 */
export type GameClientEndCause = 'graphicsDeviceLost'

export const ALL_GAME_CLIENT_END_CAUSES: ReadonlyArray<GameClientEndCause> = ['graphicsDeviceLost']

/**
 * One player's raw end-of-game evidence, exactly as captured from StarCraft by the reporting game
 * client. This is the pre-digest form: the server derives the per-player verdicts from these.
 */
export interface RawPlayerResult {
  /** The player's user ID, or `null` for a computer player. */
  userId: SbUserId | null
  /** The player's index in StarCraft's `players` array (0-7). */
  bwPlayerId: number
  /**
   * The player's storm (networking) id (0-11 — players share the storm id space with observers),
   * or `null` for a computer player.
   */
  stormId: number | null
  race: AssignedRaceChar
  /** The raw StarCraft victory state (shares numeric values with `GameClientResult`). */
  victoryState: GameClientResult
  /** The raw alliance state toward each of the 8 BW player slots (exactly 8 entries). */
  alliances: GameClientAllianceState[]
}

/** A player's row in a version 3 report: their evidence plus their numbers from the game. */
export interface RawPlayerResultWithStats extends RawPlayerResult, ReportedPlayerStats {}

/** The final network status of one storm slot, as observed by the reporting client. */
export interface RawNetPlayer {
  stormId: number
  /** Whether this slot was dropped for any reason (checksum mismatch, lag, etc). */
  wasDropped: boolean
  /** Whether this slot left the game voluntarily. */
  hasQuit: boolean
}

/** The parts of a raw report that every report version has. */
interface RawGameResultsFields {
  /** The elapsed time of the game, in milliseconds. */
  time: number
  /**
   * The reporting client's view of each storm slot's final network status (one row per storm id,
   * ≤12 rows — players and observers alike).
   */
  netPlayers: RawNetPlayer[]
  /** How the local (reporting) player lost, if applicable. */
  localPlayerLoseType: GameClientLoseType | null
  /** What made the reporting client leave, if it wasn't the player or the game's own end. */
  endCause?: GameClientEndCause
}

/** A raw report from a game client that reports no stats. */
export interface StoredRawGameResultsV2 extends RawGameResultsFields {
  version: 2
  /** Every non-observer human (with a BW player id) plus every computer player (≤8 rows). */
  players: RawPlayerResult[]
}

/** A raw report that carries every player's numbers from the game. */
export interface StoredRawGameResultsV3 extends RawGameResultsFields {
  version: 3
  /** Every non-observer human (with a BW player id) plus every computer player (≤8 rows). */
  players: RawPlayerResultWithStats[]
}

/** The stored form of a raw report (the wire report minus `userId`/`resultCode`). */
export type StoredRawGameResults = StoredRawGameResultsV2 | StoredRawGameResultsV3

/** The credentials a game client submits its report with. */
interface RawGameResultsReportAuth {
  /** The ID of the user submitting results. */
  userId: SbUserId
  /** The secret code the user was given to submit results with. */
  resultCode: string
}

/**
 * The end-of-game report a game client submits, reaching the server via the netcode-v2 relay's
 * signed webhook. It carries the undigested BW evidence, and the server derives the per-player
 * verdicts from it. Version 3 adds every player's numbers from the game; game clients from before
 * it send version 2.
 */
export type RawGameResultsReport =
  | (StoredRawGameResultsV2 & RawGameResultsReportAuth)
  | (StoredRawGameResultsV3 & RawGameResultsReportAuth)

/**
 * The stored form of a digested report, which game clients sent before they sent raw reports.
 * Nothing writes this form any more, but old games' rows still hold it. It's read to show those
 * games' reports and to resolve their disputes, never to reconcile them.
 */
export interface StoredLegacyGameResults {
  time: number
  playerResults: Array<[SbUserId, GameClientPlayerResult]>
}

/**
 * What a game user's `reported_results` jsonb can hold: either a legacy digested report or a raw
 * report. The two are distinguished by the presence of `version`.
 */
export type StoredGameResults = StoredLegacyGameResults | StoredRawGameResults

/** Whether a stored report is the raw form rather than the legacy digested form. */
export function isRawStoredGameResults(stored: StoredGameResults): stored is StoredRawGameResults {
  return 'version' in stored
}

export interface SubmitGameReplayRequest {
  /** The ID of the user submitting the replay. */
  userId: SbUserId
  /** The secret code the user was given to submit results with. */
  resultCode: string
  // NOTE(tec27): This request must also contain `replay`, but this is a file that will be accessed
  // separately
}
