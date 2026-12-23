import type { Player, ReplayHeader, ShieldBatteryData } from '@shieldbattery/broodrep'
import type {
  Display,
  IpcMainEvent,
  IpcMainInvokeEvent,
  IpcRendererEvent,
  WebContents,
} from 'electron'
import { Promisable } from 'type-fest'
import { GameDeepLink } from './deep-links'
import { DiscordActivity } from './discord-presence'
import { GameServerRegion, GameServerRegionLatencies } from './game-server-regions'
import { BattleNetLaunchFailure } from './games/battle-net-launch'
import {
  GameDebugInputEvent,
  GameDebugSandboxAction,
  GameDebugScreenshot,
  GameDebugState,
} from './games/game-debug'
import { GameLaunchConfig } from './games/game-launch-config'
import { GraphicsDeviceLostInfo, ReportedGameStatus } from './games/game-status'
import { NetcodeV2ServerSetup } from './games/netcode-v2'
import { GameClientPlayerResult } from './games/results'
import { SbLobbyId } from './lobbies/sb-lobby-id'
import {
  LocalMapFolder,
  LocalMapIndexProgress,
  LocalMapLibraryStatus,
  LocalMapQuery,
  LocalMapQueryResult,
} from './map-library'
import { MapDownloadOutcome, MapExtension, MapInfoJson } from './maps'
import { ReplayChat } from './replays'
import {
  ReplayBackfillProgress,
  ReplayLibraryEntry,
  ReplayLibraryFilters,
  ReplayLibraryFolderListing,
  ReplayLibraryStatus,
  ReplayPlaylist,
  ReplayTrashResult,
} from './replays-library'
import {
  LocalScenarioSummary,
  PendingScenarioUpload,
  QueuedScenarioAttempt,
  ScenarioCacheMeta,
  ScenarioCacheResult,
  ScenarioUploaded,
  ScenarioUploadRefused,
} from './sandbox/local-scenarios'
import { SandboxScenarioReadResult } from './sandbox/scenario'
import {
  BlizzardScrSettings,
  BlizzardScrSettingsCopy,
  LocalSettings,
  ScrSettings,
} from './settings/local-settings'
import { ShieldBatteryFileResult } from './shieldbattery-file'
import { ClientProof } from './users/client-proof'
import { SbUserId } from './users/sb-user-id'

const IS_RENDERER = typeof process === 'undefined' || !process || process.type === 'renderer'
const ipcRenderer =
  IS_ELECTRON && IS_RENDERER ? window.SHIELDBATTERY_ELECTRON_API!.ipcRenderer : null
const ipcMain = IS_ELECTRON && !IS_RENDERER ? require('electron').ipcMain : null

/**
 * The result of running the Twitch OAuth flow in the desktop app, which opens the authorize URL in
 * the user's real browser and captures the redirect via a loopback server (see `runTwitchOauthFlow`).
 */
export interface TwitchOauthFlowResult {
  /** The authorization code, present on success. */
  code?: string
  /** The state that was issued, echoed back for validation. */
  state?: string
  /** An OAuth error code (e.g. `access_denied`) if the user declined or the flow failed. */
  error?: string
  /** A human-readable description of `error`, if one was provided. */
  errorDescription?: string
}

/**
 * Flags applied to a replay immediately after `replayLibrarySaveReplay` writes it, matching the
 * destination picked in the "Save replay" menu (Bookmarks, or a specific playlist).
 */
export interface ReplaySaveOrganize {
  bookmark?: boolean
  playlistId?: number
}

/** A block or unblock made with an in-game chat command that couldn't be saved to the server. */
export interface GameBlockRequestFailure {
  userId: SbUserId
  /** Whether the failed request was a block (`true`) or an unblock (`false`). */
  blocked: boolean
  reason: 'limitReached' | 'error'
}

/** The reasons a player can be reported for from in game. */
export const IN_GAME_REPORT_REASONS = ['cheating', 'abandoning', 'griefing', 'abusiveChat'] as const
export type InGameReportReason = (typeof IN_GAME_REPORT_REASONS)[number]

/** A report of another player, filed from in game while the game is being played. */
export interface InGameReportRequest {
  userId: SbUserId
  reason: InGameReportReason
  /** How far into the game the report was made, in seconds of game time. */
  gameSeconds: number
}

/** How filing an `InGameReportRequest` went. */
export interface InGameReportResult {
  userId: SbUserId
  /**
   * `reported` also covers a player the user had already reported in this game, since either way
   * the report is on file.
   */
  result: 'reported' | 'rateLimited' | 'restricted' | 'error'
}

/**
 * A moment of a game a game process asked to practice from: a scenario taken from a replay, or the
 * scenario of a sandbox game it came from with its sides swapped, for the renderer to launch a
 * sandbox game of, never saved unless the user saves it in the game.
 */
export interface SandboxPracticeRequest {
  /** The game the request came from: the replay it was taken from, or the sandbox game. */
  gameId: string
  /** The scenario, unchecked: it is checked against the format as its game launches. */
  scenario: unknown
  /** The replay file the moment was taken from, for a request from a replay. */
  replayPath?: string
  /** The map the sandbox game was played on, for a request from a sandbox game. */
  map?: MapInfoJson
  /**
   * The ShieldBattery game the scenario's position was taken from, for a request from a sandbox
   * game that was itself practiced from a replay of one.
   */
  creditGameId?: string
}

/** Why a sandbox game couldn't be launched to practice from a moment of a replay. */
export type SandboxPracticeFailure = 'mapNotFound' | 'notOpened'

/** RPCs that can be invoked by the renderer process to run code in the main process. */
interface IpcInvokeables {
  /**
   * Tells the active game (if `gameId` is still the active game) that a block or unblock it asked
   * for via `activeGameSetUserBlocked` couldn't be saved, so it can undo it and tell the user.
   */
  activeGameBlockRequestFailed: (gameId: string, failure: GameBlockRequestFailure) => void
  /**
   * Tells the active game (if `gameId` is still the active game) how a report it asked for via
   * `activeGameReportPlayer` went.
   */
  activeGameReportResult: (gameId: string, result: InGameReportResult) => void
  /**
   * Clears the current game config (e.g. cancels a game launch) provided the current game is
   * `gameId`.
   */
  activeGameClearConfig: (gameId: string) => void
  /**
   * Tells the game `gameId` that the sandbox game it asked for with `activeGameSandboxPractice`
   * couldn't be launched, and why.
   */
  activeGameSandboxPracticeFailed: (gameId: string, reason: SandboxPracticeFailure) => void
  /**
   * Queries the active game process's debug state (debug game builds only). Only registered in
   * development (`isDev`); on a build that doesn't support it the query is never acknowledged, so
   * this rejects on a timeout rather than hanging forever.
   */
  activeGameDebugQueryState: (gameId?: string) => GameDebugState
  /**
   * Captures a screenshot from the active game process's debug build (debug game builds only).
   * Only registered in development (`isDev`); on a build that doesn't support it the request is
   * never acknowledged, so this rejects on a timeout rather than hanging forever.
   */
  activeGameDebugScreenshot: (gameId?: string) => GameDebugScreenshot
  /**
   * Tells the active game process to force a synced leave of a rally-point2 slot (debug game
   * builds only). Only registered in development (`isDev`). Fire-and-forget: there's no reply, so
   * callers should verify the effect via {@link IpcInvokeables.activeGameDebugQueryState} (the
   * slot's `required` flag becomes `false`).
   */
  activeGameForceUnsyncedLeave: (gameId: string, slot: number) => void
  /**
   * Tells the active game process to deliberately desync this client's simulation from its peers by
   * perturbing the local player's minerals (debug game builds only). Only registered in development
   * (`isDev`). Fire-and-forget: there's no reply, the effect is observed in-game / via the netcode
   * behavior it triggers.
   */
  activeGameForceDesync: (gameId: string) => void
  /**
   * Tells the active game process to crash itself with the given fault (debug game builds only), to
   * exercise the DLL's crash handler. Only registered in development (`isDev`). Fire-and-forget:
   * the process dies; verify via the game log's `[CRASH]` lines, a fresh non-empty
   * `latest_crash.dmp`, and the crash exit code the app logs.
   */
  activeGameDebugCrash: (
    gameId: string,
    kind: 'accessViolation' | 'stackOverflow' | 'exceptionExit',
  ) => void
  /**
   * Tells the active game process to send an in-game chat message over its netcode v2 session, as
   * this client (debug game builds only). Only registered in development (`isDev`). Sends to
   * everyone (`ChatTarget::All`) — there's currently no way to pick a narrower scope from here.
   * Fire-and-forget: there's no reply; verify via a peer's rendered chat, or this client's own via
   * {@link IpcInvokeables.activeGameDebugQueryState}'s `turnState.chatLog`.
   */
  activeGameSendChat: (gameId: string, text: string) => void
  /**
   * Tells the active game process to submit a manual drop request for a disconnected rally-point2
   * slot over its netcode v2 session (debug game builds only), the same request the in-game
   * disconnect overlay's Drop button makes. Only registered in development (`isDev`).
   * Fire-and-forget: there's no reply, and the relay honors it only once the slot has been down past
   * its floor. Verify via {@link IpcInvokeables.activeGameDebugQueryState}'s
   * `turnState.disconnect.rows` (the row's `dropRequested`, then the slot's `required` going `false`
   * once the synced leave applies).
   */
  activeGameRequestDrop: (gameId: string, slot: number) => void
  /**
   * Toggles the active game process's in-game network-stats (`/netstat`) overlay (debug game builds
   * only), the same toggle the `/netstat` chat command makes. Only registered in development
   * (`isDev`). Fire-and-forget: there's no reply; verify via
   * {@link IpcInvokeables.activeGameDebugQueryState}'s `turnState.netStats` (the `visible` flag and
   * the per-slot stats under `rows`).
   */
  activeGameToggleNetStats: (gameId: string) => void
  /**
   * Posts a sequence of synthetic key/char/mouse events to the active game process's window (debug
   * game builds only). Only registered in development (`isDev`). Mouse coordinates are game-window
   * client pixels; `wait` events sleep between the others. Fire-and-forget: there's no reply;
   * verify via {@link IpcInvokeables.activeGameDebugScreenshot}. Posted modifiers don't change the
   * game's key state.
   */
  activeGameDebugInput: (gameId: string, events: GameDebugInputEvent[]) => void
  /**
   * Asks the active sandbox game for what one of its overlay controls asks (debug game builds
   * only), queued the way that control queues it. Only registered in development (`isDev`).
   * Fire-and-forget: there's no reply; verify via
   * {@link IpcInvokeables.activeGameDebugQueryState}'s `sandbox`.
   */
  activeGameDebugSandbox: (gameId: string, action: GameDebugSandboxAction) => void
  /**
   * Changes the active game process's rollback harness depth and per-player command delays
   * mid-replay (debug game builds only, in a replay launched with `SB_ROLLBACK_HARNESS` set). Only
   * registered in development (`isDev`). `delays` maps storm player ids to how many frames late
   * their commands arrive; players it leaves out get none. A `depth` of 0 stops rolling back.
   * Fire-and-forget: there's no reply; verify via the game log and the harness CSV's
   * `rollback_frames` column.
   */
  activeGameSetRollback: (gameId: string, depth: number, delays: Record<number, number>) => void
  /**
   * Tells the active game process to quit abruptly (a hard stop that skips BW cleanup / settings
   * save; the only teardown that works mid-game). Only registered in development (`isDev`).
   * Fire-and-forget: there's no reply.
   */
  activeGameForceQuit: (gameId: string) => void
  /**
   * Generates a per-session Ed25519 keypair for netcode v2 and returns the base64 raw public key
   * (to be submitted to the server at queue/lobby-join time). The keypair is held as pending in the
   * main process until the next launched game adopts it; the private key never leaves the main
   * process except in the game-process handoff at launch.
   */
  activeGameGenNetcodeV2SessionKeys: () => string
  activeGameSetConfig: (config: GameLaunchConfig | Record<string, never>) => string | null
  /**
   * Delivers the server's netcode v2 session handoff (token/relays/roster); the main process
   * merges in the locally-held private key and forwards it to the game process.
   */
  activeGameSetNetcodeV2Setup: (gameId: string, setup: NetcodeV2ServerSetup) => void
  /**
   * Replaces the active game's copy of the local user's block list, which hides blocked players'
   * in-game chat. Does nothing if there's no active game.
   */
  activeGameSetBlockedUsers: (blockedUsers: SbUserId[]) => void

  /**
   * The sandbox scenarios on this computer for the map whose hash is `mapHash` that are the
   * account `userId`'s (the logged in account where left out, see `sandboxScenarioSetAccount`), or
   * unclaimed, most recently saved first. Files that aren't scenarios this build can read are left
   * out.
   */
  sandboxScenarioList: (mapHash: string, userId?: SbUserId) => Promise<LocalScenarioSummary[]>
  /** Reads a saved sandbox scenario, checked against the format, to start a game from. */
  sandboxScenarioRead: (id: string) => Promise<SandboxScenarioReadResult>
  /** Renames a scenario of the logged in account's, which the server gets with its next upload. */
  sandboxScenarioRename: (id: string, name: string) => Promise<void>
  /** Deletes a scenario from this computer; the server's copy is left as it is. */
  sandboxScenarioDelete: (id: string) => Promise<void>
  /**
   * Tells the app which account is logged in, or that none is: its scenarios are the ones listed,
   * the ones a game may save over, and the ones whose attempts are queued for the server.
   */
  sandboxScenarioSetAccount: (userId: SbUserId | undefined) => Promise<void>
  /**
   * The scenarios of `userId` whose content the server doesn't have yet, oldest first, after
   * claiming every scenario file nobody has claimed for it.
   */
  sandboxScenarioPendingUploads: (userId: SbUserId) => Promise<PendingScenarioUpload[]>
  /** Records what the server made of an upload of a scenario. */
  sandboxScenarioUploaded: (id: string, uploaded: ScenarioUploaded) => Promise<void>
  /** Records the server's refusal of an upload, which stands until the file changes. */
  sandboxScenarioUploadRefused: (id: string, refused: ScenarioUploadRefused) => Promise<void>
  /**
   * Moves a scenario file to a new id, for one whose id the server knows as another account's
   * scenario. Resolves to the new id.
   */
  sandboxScenarioReassign: (id: string) => Promise<string>
  /**
   * Writes a scenario from the server to this computer as a cache of it, to launch a game from.
   * A file holding its author's changes that the server doesn't have yet is kept unless
   * `options.replace` is set.
   */
  sandboxScenarioCache: (
    scenario: unknown,
    meta: ScenarioCacheMeta,
    options?: { replace?: boolean },
  ) => Promise<ScenarioCacheResult>
  /** The attempts of `userId` ready to be sent to the server, in the order they were made. */
  sandboxScenarioPendingAttempts: (userId: SbUserId) => Promise<QueuedScenarioAttempt[]>
  /** Takes attempts out of the queue once the server has them, or refused them for good. */
  sandboxScenarioAttemptsSent: (ids: string[]) => Promise<void>

  /** Zips up the logs for a bug report, along with a replay file when one is given. */
  bugReportCollectFiles: (options?: { replayPath?: string }) => Promise<Uint8Array<ArrayBuffer>>

  /**
   * Returns whether Rich Presence can show right now: the Discord SDK loaded, and the Discord
   * desktop app it goes through is running on this computer. Otherwise there's nothing to ask the
   * user about.
   */
  discordCanShowActivity: () => boolean

  // TODO(tec27): Add types for options + returning a string if encoding is specified?
  fsReadFile: (filePath: string) => Promise<ArrayBuffer>
  fsUnlink: (filePath: string) => Promise<void>

  /**
   * Returns the current region -> latency table. Empty before the region latency manager's first
   * sweep completes (unless a previous run's measurements were persisted to disk, in which case
   * those are returned as a stale hint until the first sweep replaces them).
   */
  gameServerRegionsGetLatencies: () => GameServerRegionLatencies
  /**
   * Requests an immediate region latency sweep, skipping the rest of the startup settling delay
   * if it's still pending. For the matchmaking queue path, which can't wait out the full delay
   * when no usable measurement exists yet. See `RegionLatencyManager.ensureSweepNow` for exact
   * semantics.
   */
  gameServerRegionsEnsureSweep: () => void

  /**
   * The third-party license notices that ship next to the game DLL, or undefined if this install
   * has none (e.g. a development build that never ran a release build of the DLL).
   */
  licensesGetGameNotices: () => string | undefined
  /** Returns the Discord Social SDK's license notices, or `undefined` if this build lacks the SDK. */
  licensesGetDiscordSdkNotices: () => string | undefined

  logMessage: (level: string, message: string) => void

  mapStoreDownloadMap: (
    hash: string,
    format: MapExtension,
    mapUrl: string,
  ) => Promise<MapDownloadOutcome>

  pathsGetDocumentsPath: () => Promise<string>
  /** Reveals `path` in the OS file manager (opens its containing folder and selects it). */
  pathsShowItemInFolder: (path: string) => Promise<void>

  replayParseMetadata: (replayPath: string) => Promise<{
    headerData: ReplayHeader
    players: Player[]
    shieldBatteryData?: ShieldBatteryData
  }>

  /**
   * Reads the chat and leaves recorded in a replay file, along with the players needed to
   * attribute them.
   */
  replayParseChat: (replayPath: string) => Promise<ReplayChat>

  /**
   * Returns the page of indexed replays matching `filters` selected by `filters.offset`/
   * `filters.limit`, ordered per `filters.sort` (newest-first by default), plus `total`, the
   * number of matches across all pages.
   */
  replayLibraryQuery: (
    filters: ReplayLibraryFilters,
  ) => Promise<{ entries: ReplayLibraryEntry[]; total: number }>
  /** Current status of the replay index (total indexed, backfill progress, watched folder). */
  replayLibraryStatus: () => Promise<ReplayLibraryStatus>

  /** Returns the page of indexed local map files matching `query`, plus the total match count. */
  localMapsQuery: (query: LocalMapQuery) => Promise<LocalMapQueryResult>
  /**
   * The file in the local map index of the map the replay at `replayPath` was played on, by its
   * path and its hash, or `undefined` if none is.
   */
  localMapsFindReplayMap: (
    replayPath: string,
  ) => Promise<{ path: string; hash: string } | undefined>
  /**
   * Returns the folders directly beneath `parent` that hold map files (at any depth), or the
   * indexed roots when `parent` is unset.
   */
  localMapsFolders: (parent?: string) => Promise<LocalMapFolder[]>
  /** Current status of the local map index (total indexed, progress, indexed folders). */
  localMapsStatus: () => Promise<LocalMapLibraryStatus>
  /**
   * Lists the folders inside `parent` that hold indexed replays, or the watched folders themselves
   * when `parent` is omitted. A `parent` that no longer holds any replays resolves to its nearest
   * ancestor that does (see `ReplayLibraryFolderListing.folder`).
   */
  replayLibraryFolders: (parent?: string) => Promise<ReplayLibraryFolderListing>
  /**
   * Bookmarks or unbookmarks replays in a single transaction. Resolves to the ids whose state
   * actually changed (replays already in the requested state are left out).
   */
  replayLibrarySetBookmarked: (replayIds: number[], bookmarked: boolean) => Promise<number[]>
  /** Lists the local playlists, ordered per their manual arrangement. */
  replayLibraryListPlaylists: () => Promise<ReplayPlaylist[]>
  /** Creates a new, empty playlist, appended after the existing ones. Returns its new id. */
  replayLibraryCreatePlaylist: (name: string) => Promise<number>
  replayLibraryRenamePlaylist: (id: number, name: string) => Promise<void>
  /** Deletes a playlist and its entries. */
  replayLibraryDeletePlaylist: (id: number) => Promise<void>
  /**
   * Appends replays to a playlist (already-present replays are left where they are). Resolves to
   * the ids that were actually added.
   */
  replayLibraryAddToPlaylist: (playlistId: number, replayIds: number[]) => Promise<number[]>
  /** Removes replays from a playlist, closing the gap in the remaining manual order. */
  replayLibraryRemoveFromPlaylist: (playlistId: number, replayIds: number[]) => Promise<void>
  /** Moves a replay to `toIndex` (clamped) within a playlist's manual order. */
  replayLibraryMovePlaylistEntry: (
    playlistId: number,
    replayId: number,
    toIndex: number,
  ) => Promise<void>
  /** Lists the playlists containing a replay, ordered per their manual arrangement. */
  replayLibraryGetPlaylistsForReplay: (
    replayId: number,
  ) => Promise<Array<{ id: number; name: string }>>
  /** Finds the indexed replay produced by a ShieldBattery game, if one has been indexed. */
  replayLibraryFindByGameId: (gameId: string) => Promise<number | undefined>
  /**
   * Saves a downloaded server replay into the watched replay library folder (verifying its hash
   * first), so the local replay library indexes it. If an identical file is already saved there,
   * it's left in place rather than duplicated. Resolves to the absolute path of the saved (or
   * pre-existing) file, plus `alreadyExists: true` when it was already present on disk.
   *
   * `organize` optionally bookmarks and/or files the saved replay into a playlist right away, so
   * the "Save replay" destination the user picked takes effect without a second round trip.
   * `organized` reports whether those flags were both requested and actually applied (they're
   * skipped if the saved file couldn't be indexed); `organizeChanged` further reports whether
   * applying them changed any state — false when the indexed replay already had every requested
   * flag, so a caller offering an undo knows not to strip state the user already had; `replayId`
   * is the resolved index id, when one could be found, regardless of whether `organize` was given.
   */
  replayLibrarySaveReplay: (
    gameId: string,
    filename: string,
    expectedHash: string,
    data: ArrayBuffer,
    organize?: ReplaySaveOrganize,
  ) => Promise<{
    path: string
    alreadyExists: boolean
    replayId?: number
    organized: boolean
    organizeChanged: boolean
  }>
  /**
   * Deletes a replay file previously written by `replayLibrarySaveReplay`, used to undo a fresh
   * "Save replay". Refuses (resolving `false`) unless `path` resolves inside the `ShieldBattery`
   * save subfolder of one of the watched replay folders, or its current content no longer matches
   * `expectedHash` -- so this can never be used to delete an arbitrary or since-modified file.
   * Resolves to whether the file was actually deleted; the index (and any playlist membership) is
   * reconciled by the watcher afterward, not by this call.
   */
  replayLibraryRemoveSavedReplay: (path: string, expectedHash: string) => Promise<boolean>
  /**
   * Moves already-indexed replay files to the Recycle Bin, recoverable unlike
   * `replayLibraryRemoveSavedReplay`'s hard delete. A path that doesn't resolve inside one of the
   * watched replay folders is refused (reported `failed`) -- so this can never be used to trash an
   * arbitrary file. Every path is attempted even if an earlier one fails, and the result reports
   * each path's outcome in order. The index (and any playlist membership) is reconciled by the
   * watcher afterward, not by this call.
   */
  replayLibraryTrashReplays: (paths: string[]) => Promise<ReplayTrashResult[]>

  /**
   * Checks if a replay with the given ID exists in the cache with the correct hash.
   * Returns the file path if it exists and has correct hash, null otherwise.
   */
  replayStoreGetPath: (id: string, expectedHash: string) => Promise<string | null>

  /**
   * Stores replay data in the cache. Verifies the hash matches before storing.
   * Returns the file path where the replay was stored.
   */
  replayStoreStoreReplay: (id: string, expectedHash: string, data: ArrayBuffer) => Promise<string>

  securityGetClientIds: () => Promise<[number, string][]>
  securityCollectRequest: (nonce: string, requestHash: string) => Promise<ClientProof | undefined>

  settingsLocalGet: () => Promise<Partial<LocalSettings>>
  settingsScrGet: () => Promise<Partial<ScrSettings>>
  settingsLocalMerge: (settings: Readonly<Partial<LocalSettings>>) => void
  settingsScrMerge: (settings: Readonly<Partial<ScrSettings>>) => void
  /** Reads Battle.net's own settings file for the SC:R settings ShieldBattery keeps a copy of. */
  settingsScrGetBlizzard: () => Promise<BlizzardScrSettings>
  /** Replaces the SC:R settings Battle.net's settings file has values for with those values. */
  settingsScrCopyFromBlizzard: () => Promise<BlizzardScrSettingsCopy>

  settingsAutoPickStarcraftPath: () => Promise<boolean>
  settingsCheckStarcraftPath: (path: string) => Promise<{ path: boolean; version: boolean }>
  settingsBrowseForStarcraft: (
    defaultPath: string,
  ) => Promise<{ canceled: boolean; filePaths: string[] }>
  /** Looks for the Battle.net app's executable where it installs itself, ignoring the setting. */
  settingsFindBattleNetPath: () => Promise<string | undefined>
  /** Opens a file picker for the Battle.net app's executable. */
  settingsBrowseForBattleNet: (
    defaultPath: string | undefined,
  ) => Promise<{ canceled: boolean; filePaths: string[] }>
  /** Opens a generic folder-picker dialog. */
  settingsBrowseForFolder: (options: {
    title?: string
    defaultPath?: string
  }) => Promise<{ canceled: boolean; filePaths: string[] }>
  /**
   * Returns the default replay folder path (`Documents/Starcraft/maps/replays`), since the
   * renderer can't compute the OS documents directory itself.
   */
  settingsGetDefaultReplayFolder: () => Promise<string>
  settingsGetPrimaryResolution: () => Promise<{ width: number; height: number }>
  settingsGetMonitorInfo: () => Promise<{ primary: Display; monitors: Display[] }>
  settingsOverwriteBlizzardFile: () => void

  shieldbatteryCheckFiles: () => Promise<ShieldBatteryFileResult[]>
  /**
   * Whether the app's local game server is listening, i.e. whether a launched game has anything to
   * connect back to.
   */
  shieldbatteryCheckGameConnection: () => Promise<boolean>

  /**
   * Runs the Twitch OAuth authorization flow in a dedicated desktop window (the renderer can't open
   * a controllable popup that redirects back to us), resolving with the code/state -- or an error
   * -- captured from the redirect to our callback URL.
   */
  twitchOauthFlow: (authorizeUrl: string) => Promise<TwitchOauthFlowResult>
  /** Settles an in-flight `twitchOauthFlow` early, as if the user had declined. */
  twitchOauthFlowCancel: () => void

  /**
   * Returns whether the user has gone without input to their computer long enough to count as
   * idle (or has locked their screen). Changes are sent as `userIdleChanged`.
   */
  userIdleGetState: () => boolean

  windowGetStatus: () => Promise<{ focused: boolean; maximized: boolean }>
}

/** Events that can be sent from the renderer process to the main process. */
interface IpcRendererSendables {
  /**
   * A new message that should alert the user. Every alert shows a transient tray icon; `urgent`
   * (the message is aimed at this user) picks the urgent variant of that icon and, if
   * `flashTaskbar` allows it, also flashes the taskbar.
   */
  chatNewMessage: (data: { urgent: boolean; flashTaskbar: boolean }) => void
  /**
   * Reports whether any conversation with tracked read state (chat channels, whispers) currently
   * has unread messages, and whether any of that unread state is urgent. Sent on every change,
   * including cases where the messages were read from another of the user's sessions. Urgent means
   * an unread message that demands attention: a channel message mentioning the user, or any unread
   * whisper (whispers are inherently directed at the user).
   */
  chatUnreadState: (data: { hasUnread: boolean; hasUnreadUrgent: boolean }) => void

  /**
   * The Rich Presence activity to show on Discord, or `null` to show none. Sent whenever it
   * changes, including to `null` on logout.
   */
  discordSetActivity: (activity: DiscordActivity | null) => void

  gameServerRegionsSetList: (regions: GameServerRegion[]) => void

  networkSiteConnected: () => void

  /**
   * Sent once the renderer has fully bootstrapped (IPC listeners registered, initial state loaded,
   * and the React app mounted). Messages sent from the main process before a listener exists are
   * silently dropped, so anything the main process wants to deliver around startup (e.g. replay
   * files passed as launch args) must be held until this arrives.
   */
  rendererReady: () => void

  updaterGetState: () => void
  updaterQuitAndInstall: () => void

  userAttentionRequired: () => void

  windowClose: (shouldDisplayCloseHint: boolean) => void
  windowMaximize: () => void
  windowMinimize: () => void
}

/** Events that can be sent from the main process to a renderer process. */
interface IpcMainSendables {
  /**
   * A game that was set to launch through the Battle.net app is launching without it, so it won't
   * have the licenses Battle.net's sign-in grants.
   */
  activeGameBattleNetLaunchFailed: (gameId: string, reason: BattleNetLaunchFailure) => void
  /**
   * A game lost its graphics device, which it can't recover from, so it is ending (or failing to
   * load).
   */
  activeGameGraphicsDeviceLost: (gameId: string, info: GraphicsDeviceLostInfo) => void
  activeGameReplaySaved: (gameId: string, replayPath: string) => void
  /** A sandbox scenario of the map whose hash is `mapHash` was saved, renamed or deleted. */
  sandboxScenariosChanged: (mapHash: string) => void
  /** An attempt at a sandbox scenario was queued to be sent to the server. */
  sandboxScenarioAttemptQueued: () => void
  activeGameResult: (data: {
    gameId: string
    result: Record<string, GameClientPlayerResult>
    time: number
  }) => void
  /**
   * Used if uploading a replay from the game fails for some reason. We pass this off to the
   * renderer process to do because this usually indicates some issue with e.g. the TLS stack of
   * this system, so using the network stack outside the renderer also tends to fail.
   */
  activeGameResendReplay: (request: {
    gameId: string
    userId: SbUserId
    resultCode: string
    replayPath: string
  }) => void
  /**
   * The server rejected a game's replay upload for good (`code` is its error code), so a
   * diagnostic report about it should be sent. Sent once the game process has exited, so its log
   * is complete.
   */
  activeGameReplayDiagnosticsRequested: (request: {
    gameId: string
    replayPath: string
    code: string
  }) => void
  /**
   * The local user blocked or unblocked a player with an in-game chat command. The game has
   * already applied it locally; the renderer saves it to the server, reporting a failure back with
   * `activeGameBlockRequestFailed`.
   */
  activeGameSetUserBlocked: (gameId: string, userId: SbUserId, blocked: boolean) => void
  /**
   * The local user reported a player from in game. The renderer files the report and answers with
   * `activeGameReportResult`.
   */
  activeGameReportPlayer: (gameId: string, request: InGameReportRequest) => void
  /**
   * A game asked to practice from a moment: the renderer launches a sandbox game of the scenario,
   * or answers with `activeGameSandboxPracticeFailed`.
   */
  activeGameSandboxPractice: (request: SandboxPracticeRequest) => void
  activeGameStatus: (status: ReportedGameStatus) => void

  /** Sent after each region latency sweep completes, with the full region -> latency table. */
  gameServerRegionsLatenciesUpdated: (latencies: GameServerRegionLatencies) => void

  /**
   * A lobby link opened via the OS protocol handler (or one still pending from before the
   * renderer was ready). The renderer navigates to that lobby's join preview.
   */
  lobbyDeepLink: (lobbyId: SbLobbyId) => void
  /**
   * A game link opened via the OS protocol handler (or one still pending from before the renderer
   * was ready). The renderer navigates to that game's results page, which offers to watch its
   * replay from the link's timestamp.
   */
  gameDeepLink: (link: GameDeepLink) => void

  /** Sent whenever the replay index changes (files added/removed/updated). */
  replayLibraryChanged: () => void
  /**
   * Sent as the replay index backfills, so the UI can show progress. `undefined` signals the
   * backfill has finished (or had no work), letting the UI clear the indicator without a separate
   * status fetch.
   */
  replayLibraryBackfillProgress: (progress: ReplayBackfillProgress | undefined) => void

  /** Sent whenever the local map index changes (files added, removed or updated). */
  localMapsChanged: () => void
  /**
   * Sent as the local map index scans and indexes files. `undefined` means it finished (or had no
   * work).
   */
  localMapsIndexProgress: (progress: LocalMapIndexProgress | undefined) => void

  replaysOpen: (replayPaths: string[]) => void

  settingsLocalChanged: (settings: Readonly<Partial<LocalSettings>>) => void
  settingsScrChanged: (settings: Readonly<Partial<ScrSettings>>) => void

  updaterDownloadError: () => void
  updaterDownloadProgress: (progressInfo: {
    bytesTransferred: number
    totalBytes: number
    bytesPerSecond: number
  }) => void
  updaterNewVersionDownloaded: () => void
  updaterNewVersionFound: () => void
  updaterUpToDate: () => void

  /** Sent whenever the user becomes idle or comes back (see `userIdleGetState`). */
  userIdleChanged: (idle: boolean) => void

  /** Sent when the window is focused or unfocused. */
  windowFocusChanged: (focused: boolean) => void
  windowMaximizedState: (isMaximized: boolean) => void
}

/**
 * A wrapper around Electron's `ipcMain` that provides strongly typed events and invokes.
 */
export class TypedIpcMain {
  /**
   * Adds a handler for an `invoke`able IPC. This handler will be called whenever a
   * renderer calls `ipcRenderer.invoke(channel, ...args)`.
   *
   * If `listener` returns a Promise, the eventual result of the promise will be
   * returned as a reply to the remote caller. Otherwise, the return value of the
   * listener will be used as the value of the reply.
   *
   * The `event` that is passed as the first argument to the handler is the same as
   * that passed to a regular event listener. It includes information about which
   * WebContents is the source of the invoke request.
   */
  handle<K extends keyof IpcInvokeables>(
    channel: K,
    listener: (
      event: IpcMainInvokeEvent,
      ...args: Parameters<IpcInvokeables[K]>
    ) => Promisable<ReturnType<IpcInvokeables[K]>>,
  ): void {
    ipcMain?.handle(channel, listener as any)
  }

  /**
   * Handles a single `invoke`able IPC message, then removes the listener. See
   * `ipcMain.handle(channel, listener)`.
   */
  handleOnce<K extends keyof IpcInvokeables>(
    channel: K,
    listener: (
      event: IpcMainInvokeEvent,
      ...args: Parameters<IpcInvokeables[K]>
    ) => Promisable<ReturnType<IpcInvokeables[K]>>,
  ): void {
    ipcMain?.handleOnce(channel, listener as any)
  }

  /**
   * Removes any handler for `channel`, if present.
   */
  removeHandler(channel: keyof IpcInvokeables): void {
    ipcMain?.removeHandler(channel)
  }

  /**
   * Listens to `channel`, when a new message arrives `listener` would be called with
   * `listener(event, args...)`.
   */
  on<K extends keyof IpcRendererSendables>(
    channel: K,
    listener: (
      event: IpcMainEvent,
      ...args: Parameters<IpcRendererSendables[K]>
    ) => ReturnType<IpcRendererSendables[K]>,
  ): this {
    ipcMain?.on(channel, listener as any)
    return this
  }

  /**
   * Adds a one time `listener` function for the event. This `listener` is invoked
   * only the next time a message is sent to `channel`, after which it is removed.
   */
  once<K extends keyof IpcRendererSendables>(
    channel: K,
    listener: (
      event: IpcMainEvent,
      ...args: Parameters<IpcRendererSendables[K]>
    ) => ReturnType<IpcRendererSendables[K]>,
  ): this {
    ipcMain?.once(channel, listener as any)
    return this
  }

  /**
   * Removes listeners of the specified `channel`.
   */
  removeAllListeners(channel: keyof IpcRendererSendables): this {
    ipcMain?.removeAllListeners(channel)
    return this
  }

  /**
   * Removes the specified `listener` from the listener array for the specified
   * `channel`.
   */
  removeListener<K extends keyof IpcRendererSendables>(
    channel: K,
    listener: IpcRendererSendables[K],
  ): this {
    ipcMain?.removeListener(channel, listener)
    return this
  }
}

/**
 * A wrapper around an Electron `WebContents` for sending strongly-typed events to the renderer
 * process. This should be initialized with a particular window's `WebContents`, or `event.sender`
 * if it's for responding to a particular event (in which case `invoke` may be a better approach).
 */
export class TypedIpcSender {
  constructor(private sender?: WebContents) {}

  // NOTE(tec27): This just makes the general usage bit less awkward by avoiding the `new` keyword
  static from(sender?: WebContents) {
    return new TypedIpcSender(sender)
  }

  /**
   * Send an asynchronous message to the renderer process via `channel`, along with
   * arguments. Arguments will be serialized with the Structured Clone Algorithm,
   * just like `postMessage`, so prototype chains will not be included. Sending
   * Functions, Promises, Symbols, WeakMaps, or WeakSets will throw an exception.
   *
   * > **NOTE**: Sending non-standard JavaScript types such as DOM objects or special
   * Electron objects will throw an exception.
   *
   * The renderer process can handle the message by listening to `channel` with the
   * `ipcRenderer` module.
   */
  send<K extends keyof IpcMainSendables>(
    channel: K,
    ...args: Parameters<IpcMainSendables[K]>
  ): void {
    this.sender?.send(channel, ...args)
  }
}

/**
 * A wrapper around Electron's `ipcRenderer` that provides strongly typed events and invokes. This
 * is safe to import and use in code that is potentially run on the web too (it will just no-op in
 * that case).
 */
export class TypedIpcRenderer {
  /**
   * Resolves with the response from the main process.
   *
   * Send a message to the main process via `channel` and expect a result
   * asynchronously. Arguments will be serialized with the Structured Clone
   * Algorithm, just like `window.postMessage`, so prototype chains will not be
   * included. Sending Functions, Promises, Symbols, WeakMaps, or WeakSets will throw
   * an exception.
   *
   * > **NOTE:** Sending non-standard JavaScript types such as DOM objects or special
   * Electron objects will throw an exception.
   *
   * Since the main process does not have support for DOM objects such as
   * `ImageBitmap`, `File`, `DOMMatrix` and so on, such objects cannot be sent over
   * Electron's IPC to the main process, as the main process would have no way to
   * decode them. Attempting to send such objects over IPC will result in an error.
   *
   * The main process should listen for `channel` with `ipcMain.handle()`.
   *
   * If you need to transfer a `MessagePort` to the main process, use
   * `ipcRenderer.postMessage`.
   *
   * If you do not need a response to the message, consider using `send`.
   */
  invoke<K extends keyof IpcInvokeables>(
    channel: K,
    ...args: Parameters<IpcInvokeables[K]>
  ): Promise<Awaited<ReturnType<IpcInvokeables[K]>>> | undefined {
    return ipcRenderer?.invoke(channel, ...args)
  }

  /**
   * Send an asynchronous message to the main process via `channel`, along with
   * arguments. Arguments will be serialized with the Structured Clone Algorithm,
   * just like `window.postMessage`, so prototype chains will not be included.
   * Sending Functions, Promises, Symbols, WeakMaps, or WeakSets will throw an
   * exception.
   *
   * > **NOTE:** Sending non-standard JavaScript types such as DOM objects or special
   * Electron objects will throw an exception.
   *
   * Since the main process does not have support for DOM objects such as
   * `ImageBitmap`, `File`, `DOMMatrix` and so on, such objects cannot be sent over
   * Electron's IPC to the main process, as the main process would have no way to
   * decode them. Attempting to send such objects over IPC will result in an error.
   *
   * The main process handles it by listening for `channel` with the `ipcMain`
   * module.
   *
   * If you need to transfer a `MessagePort` to the main process, use
   * `ipcRenderer.postMessage`.
   *
   * If you want to receive a single response from the main process, like the result
   * of a method call, consider using `ipcRenderer.invoke`.
   */
  send<K extends keyof IpcRendererSendables>(
    channel: K,
    ...args: Parameters<IpcRendererSendables[K]>
  ): void {
    ipcRenderer?.send(channel, ...args)
  }

  /**
   * Listens to `channel`, when a new message arrives `listener` would be called with
   * `listener(event, args...)`.
   */
  on<K extends keyof IpcMainSendables>(
    channel: K,
    listener: (
      event: IpcRendererEvent,
      ...args: Parameters<IpcMainSendables[K]>
    ) => ReturnType<IpcMainSendables[K]>,
  ): this {
    ipcRenderer?.on(channel, listener as any)
    return this
  }

  /**
   * Adds a one time `listener` function for the event. This `listener` is invoked
   * only the next time a message is sent to `channel`, after which it is removed.
   */
  once<K extends keyof IpcMainSendables>(
    channel: K,
    listener: (
      event: IpcRendererEvent,
      ...args: Parameters<IpcMainSendables[K]>
    ) => ReturnType<IpcMainSendables[K]>,
  ): this {
    ipcRenderer?.once(channel, listener as any)
    return this
  }

  /**
   * Removes listeners of the specified `channel`.
   */
  removeAllListeners(channel: keyof IpcMainSendables): this {
    ipcRenderer?.removeAllListeners(channel)
    return this
  }

  /**
   * Removes the specified `listener` from the listener array for the specified
   * `channel`.
   */
  removeListener<K extends keyof IpcMainSendables>(
    channel: K,
    listener: (
      event: IpcRendererEvent,
      ...args: Parameters<IpcMainSendables[K]>
    ) => ReturnType<IpcMainSendables[K]>,
  ): this {
    ipcRenderer?.removeListener(channel, listener as any)
    return this
  }
}
