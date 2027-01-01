import {
  EncodedMatchupString,
  GameDurationFilter,
  GameFormat,
  GameSortOption,
} from './games/game-filters'
import { RaceChar } from './races'
import { SbUserId } from './users/sb-user-id'

/**
 * A single player as recorded in a replay's header. `slot` matches the player's id in the replay,
 * `team` groups players for team games (and matchup computation).
 */
export interface ReplayLibraryPlayer {
  slot: number
  team: number
  name: string
  race: RaceChar
  isComputer: boolean
  /**
   * The player's ShieldBattery user id, if this replay was produced by ShieldBattery and the slot
   * maps to a real user. Absent for Battle.net replays and computer/empty slots.
   */
  sbUserId?: SbUserId
}

/** How a replay's game ended for one of its players. */
export interface ReplayPlayerResult {
  /** The player's `ReplayLibraryPlayer.slot`. */
  slot: number
  result: 'win' | 'loss' | 'draw'
}

/** The results worked out for one indexed replay, by its index id. */
export interface ReplayResults {
  replayId: number
  playerResults: ReplayPlayerResult[]
}

/** What the server answered about the game behind some ShieldBattery replays. */
export interface ReplayGameResults {
  gameId: string
  /**
   * The players' final results. Absent when the server has none to give (it holds no record of the
   * game, or the game never got results), which leaves them to be worked out from the replay file.
   */
  results?: Array<{ userId: SbUserId; result: ReplayPlayerResult['result'] }>
}

/**
 * A single indexed replay, as exposed to the renderer. Everything here is derived from the local
 * replay index (no per-request parsing), and is JSON-safe (timestamps are unix ms, no `Date`/`Map`).
 */
export interface ReplayLibraryEntry {
  /** Stable local id for this replay in the index. */
  id: number
  path: string
  /** Basename of `path`, provided for convenience. */
  fileName: string
  fileSize: number
  /** Game start time as unix ms (derived from the replay's random seed). */
  gameTime: number
  mapName: string
  /** Raw numeric game type, suitable for passing to `replayGameTypeToLabel`. */
  gameType: number
  durationFrames: number
  /**
   * The ShieldBattery game id, if this replay was produced by ShieldBattery. Absent for Battle.net
   * replays.
   */
  sbGameId?: string
  /** True if the replay could not be parsed; only `path`/`fileName`/`fileSize` are meaningful then. */
  parseError: boolean
  players: ReplayLibraryPlayer[]
  /**
   * How the game ended for its players. Absent until it has been worked out, and empty when it was
   * but the replay doesn't show who won.
   */
  playerResults?: ReplayPlayerResult[]
  /** Unix ms when this replay was bookmarked, or `undefined` if it isn't. */
  bookmarkedAt?: number
}

/**
 * What happened to one path passed to `replayLibraryTrashReplays`: `trashed` moved it to the Recycle
 * Bin, `missing` means the file was already gone (nothing to do), and `failed` means it's still on
 * disk (it was outside the watched folders, or the move itself errored).
 */
export type ReplayTrashOutcome = 'trashed' | 'missing' | 'failed'

export interface ReplayTrashResult {
  path: string
  outcome: ReplayTrashOutcome
}

/** A local playlist grouping replays in manual order, as exposed to the renderer. */
export interface ReplayPlaylist {
  id: number
  name: string
  /** Number of replays currently in the playlist. */
  count: number
}

/**
 * Filters applied to a replay library query. All are optional; omitting a field means "don't filter
 * on it". Format/matchup semantics mirror the server's match-history filtering.
 */
export interface ReplayLibraryFilters {
  /** Case-insensitive substring to match against the map name. */
  mapName?: string
  /** Case-insensitive substring to match against any player's name. */
  playerName?: string
  /**
   * A raw numeric game type to match exactly, or `'others'` to match any game type outside
   * `FEATURED_REPLAY_GAME_TYPES`.
   */
  gameType?: number | 'others'
  duration?: GameDurationFilter
  /** When true, excludes replays shorter than `MIN_GAME_LENGTH_MS`. */
  hideShort?: boolean
  /** Team-size shape (e.g. `1v1`). Required for `matchup` to take effect. */
  format?: GameFormat
  /** Encoded matchup filter with wildcards; only applied together with `format`. */
  matchup?: EncodedMatchupString
  /** Only match bookmarked replays. */
  bookmarked?: boolean
  /** Only match replays in this playlist, ordered by the playlist's manual order unless `sort` is set. */
  playlistId?: number
  /**
   * Only match replays directly in this folder (an absolute path, matched case-insensitively), not
   * those in its subfolders.
   */
  folder?: string
  /** Result ordering. Defaults to newest-first when omitted. */
  sort?: GameSortOption
  /** Number of matching entries to skip from the start of the results (for pagination). */
  offset?: number
  /** Maximum number of entries to return. When omitted, all matches are returned. */
  limit?: number
  /** Inclusive lower bound (unix ms) on `gameTime`. */
  gameTimeFrom?: number
  /** Inclusive upper bound (unix ms) on `gameTime`. */
  gameTimeTo?: number
}

/** A folder on disk that holds indexed replays. */
export interface ReplayLibraryFolder {
  /** The folder's absolute path, spelled the way the index spells it. */
  path: string
  name: string
  /** How many indexed replays the folder holds at any depth, with no filters applied. */
  replayCount: number
}

/** The folders inside one folder of the replay library (or inside the top level). */
export interface ReplayLibraryFolderListing {
  /**
   * The folder these are the contents of: the requested folder exactly as it was passed when it
   * still holds indexed replays, otherwise its nearest ancestor within a watched folder that does,
   * or `undefined` for the top level (whose contents are the watched folders themselves).
   */
  folder: string | undefined
  folders: ReplayLibraryFolder[]
  /**
   * How many indexed replays sit directly in `folder` (not in its subfolders), with no filters
   * applied. `0` for the top level.
   */
  directReplayCount: number
}

/**
 * Progress of the replay index's backfill, in the two phases the UI distinguishes: `scanning` while
 * the replay folder is being walked and the amount of work isn't known yet, then `indexing` while
 * the discovered files are parsed (`done`/`total` count files parsed so far). Absent when no
 * backfill is running.
 */
export type ReplayBackfillProgress =
  | { phase: 'scanning' }
  | { phase: 'indexing'; done: number; total: number }

/** High-level status of the replay index, for surfacing indexing progress in the UI. */
export interface ReplayLibraryStatus {
  /** Number of replays currently in the index. */
  totalIndexed: number
  /** Number of replays currently bookmarked. */
  bookmarkedCount: number
  /** Present while an initial/ongoing backfill is running. */
  backfill?: ReplayBackfillProgress
  /** The absolute paths of the folders being indexed. */
  watchedFolders: string[]
}
