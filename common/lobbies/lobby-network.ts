import { assertUnreachable } from '../assert-unreachable'
import { BasicChannelInfo } from '../chat'
import { GameServerRegionId } from '../game-server-regions'
import { GameType } from '../games/game-type'
import { ReconciledResult } from '../games/results'
import { MapImageInfo, MapInfoJson, SbMapId } from '../maps'
import { RaceChar } from '../races'
import { RolledOutcome, RolledOutcomeRequest } from '../rolled-outcomes'
import { SbUser } from '../users/sb-user'
import { SbUserId } from '../users/sb-user-id'
import { BenchedUser, Lobby, LobbyState, LobbyVisibility } from './index'
import {
  BestOfDisplayName,
  BestOfDisplayNameChange,
  BestOfHostResult,
  BestOfSideIndex,
  LobbyBestOfJson,
  LobbyBestOfOverlayJson,
  LobbyBestOfSideNames,
  LobbyBestOfSides,
} from './lobby-best-of'
import { SbLobbyId } from './sb-lobby-id'
import { SlotJson, SlotType } from './slot'

/**
 * Machine-readable codes attached to the error body of failed lobby join requests, so the client
 * can distinguish failures worth explaining specifically.
 */
export enum LobbyJoinErrorCode {
  NoLongerOpen = 'noLongerOpen',
  Full = 'full',
  ObserversFull = 'observersFull',
  Banned = 'banned',
  AlreadyInActivity = 'alreadyInActivity',
}

export enum InviteToLobbyErrorCode {
  AlreadyInLobby = 'alreadyInLobby',
  BannedFromLobby = 'bannedFromLobby',
  /**
   * The target's settings don't allow invites from this sender: either they accept none at all, or
   * only ones from friends and the sender isn't one.
   */
  NotAcceptingInvites = 'notAcceptingInvites',
}

/**
 * Machine-readable codes for every way a lobby operation can fail. Transports translate these into
 * whatever their callers understand (status codes, client-facing error codes), so the messages
 * carried alongside them are the only human-readable part.
 *
 * A few codes are specific to joining (`NoLobby`, `LobbyFull`, `ObserversFull`, `Banned`,
 * `JoinAlreadyInActivity`): joining is the one operation whose failures the
 * client renders individually, so its outcomes are distinguished from the otherwise-identical
 * failures of the host-only operations.
 */
export enum LobbyServiceErrorCode {
  AlreadyInActivity = 'AlreadyInActivity',
  AlreadyInSlot = 'AlreadyInSlot',
  AlreadyStarted = 'AlreadyStarted',
  Banned = 'Banned',
  /** A best-of series was started while another one is still running. */
  BestOfAlreadyRunning = 'BestOfAlreadyRunning',
  /** A best-of series' uploaded logo failed the image safety check. */
  BestOfLogoInappropriate = 'BestOfLogoInappropriate',
  /**
   * A best-of series' uploaded logo isn't a PNG, WebP or SVG image that can be read. An SVG has to
   * be uncompressed UTF-8 text.
   */
  BestOfLogoInvalidFormat = 'BestOfLogoInvalidFormat',
  /**
   * A best-of series' uploaded PNG or WebP logo is more than `BEST_OF_LOGO_MAX_DIMENSION` pixels on
   * its longest side, or an SVG logo declares a size too large to draw.
   */
  BestOfLogoTooLarge = 'BestOfLogoTooLarge',
  /**
   * A best-of series' uploaded SVG logo uses something that is refused for safety: embedded or
   * linked images, references to anything outside the file, inline `data:` documents, entity or
   * attribute-list declarations, character references, CSS escapes or imports, stylesheet links,
   * or a declared text encoding other than UTF-8.
   */
  BestOfLogoUnsupportedSvg = 'BestOfLogoUnsupportedSvg',
  /**
   * A correction named a game or hand-added result that isn't one of the lobby's latest best-of
   * series.
   */
  BestOfResultNotFound = 'BestOfResultNotFound',
  /**
   * A game was started while a game of the running best-of series has no settled result yet (nor
   * one the host set).
   */
  BestOfGamePending = 'BestOfGamePending',
  /**
   * A game was started while the seats aren't arranged for a game between the running best-of
   * series' two sides: a side has nobody in a player seat, someone in a player seat is on neither
   * side, or a team holds players of both sides (see `checkBestOfRoster`). Its response body is a
   * `BestOfRosterMismatchErrorBody`.
   */
  BestOfRosterMismatch = 'BestOfRosterMismatch',
  ChatRestricted = 'ChatRestricted',
  ComputerInObserverSlot = 'ComputerInObserverSlot',
  CountingDown = 'CountingDown',
  ForcedRace = 'ForcedRace',
  GameInProgress = 'GameInProgress',
  /**
   * A best-of series' length, title, sides, side names, display names or caster overlay lines
   * aren't ones it can be played with (its text is checked by `getBestOfTextProblem`), it would be
   * played to its full length without a set length, a change to it changes nothing (a game set to
   * the result it already counts as among them), or a hand-added result would take its score to
   * `BEST_OF_MAX_LENGTH` wins or more.
   */
  InvalidBestOf = 'InvalidBestOf',
  InvalidGameSubType = 'InvalidGameSubType',
  InvalidGameType = 'InvalidGameType',
  InvalidMap = 'InvalidMap',
  InvalidSlotId = 'InvalidSlotId',
  InvalidSlotOperation = 'InvalidSlotOperation',
  InvalidSlotType = 'InvalidSlotType',
  InvalidTeamLayout = 'InvalidTeamLayout',
  JoinAlreadyInActivity = 'JoinAlreadyInActivity',
  LobbyFull = 'LobbyFull',
  MapNotDownloaded = 'MapNotDownloaded',
  NoActiveClient = 'NoActiveClient',
  /** A correction of a best-of series' results was asked of a lobby that has had none. */
  NoBestOf = 'NoBestOf',
  /** A best-of series action needs one to be running, and none is. */
  NoBestOfRunning = 'NoBestOfRunning',
  NoLobby = 'NoLobby',
  NotCountingDown = 'NotCountingDown',
  NotEnoughSides = 'NotEnoughSides',
  NotEveryoneReady = 'NotEveryoneReady',
  NotHost = 'NotHost',
  NotInLobby = 'NotInLobby',
  NotObserverSlot = 'NotObserverSlot',
  NotOwnSlot = 'NotOwnSlot',
  NotSeated = 'NotSeated',
  NotSlotController = 'NotSlotController',
  ObserversFull = 'ObserversFull',
  TargetNoActiveClient = 'TargetNoActiveClient',
  UserOffline = 'UserOffline',
}

/**
 * The parts of a lobby request that identify the acting client session. Lobby membership is tracked
 * per client (not per user), so every mutating request has to say which of the user's clients it is
 * coming from.
 */
export interface LobbyClientRequest {
  clientId: string
}

/**
 * A lobby occupant's netcode inputs, reported when they create or join a lobby: the home region
 * they chose (and the round-trip time they measured to it) plus their per-session netcode v2 public
 * key. All optional — a client with nothing measured, or one that can't reach the app, reports
 * none, and its slot is placed region-blind.
 */
export interface LobbyNetworkParams {
  region?: GameServerRegionId
  rttMs?: number
  /**
   * Whether `region` came from the player's manual server-region setting rather than the auto
   * (lowest-RTT) resolution; recorded for game diagnostics. Present only alongside `region`.
   */
  regionManual?: boolean
  clientPubkey?: string
}

/** The body of a request to create a new lobby. */
export interface CreateLobbyRequest extends LobbyClientRequest, LobbyNetworkParams {
  name: string
  map: SbMapId
  gameType: GameType
  gameSubType?: number
  /** The client's locally remembered race for the host's player slot. */
  race?: RaceChar
  allowObservers?: boolean
  useLegacyLimits?: boolean
  starcraftCompatibleReplays?: boolean
  lockedAlliances?: boolean
  visibility?: LobbyVisibility
  /**
   * When set, a client currently in a different lobby is removed from it in the same operation
   * before hosting this one. Without it, being in any gameplay activity (including another lobby)
   * fails the create.
   */
  leaveCurrentLobby?: boolean
}

/** The response to a successful lobby creation, carrying the new lobby's id. */
export interface CreateLobbyResponse {
  id: SbLobbyId
}

/** The body of a request to join an existing lobby. */
export interface JoinLobbyRequest extends LobbyClientRequest, LobbyNetworkParams {
  /** The client's locally remembered race for the joiner's player slot. */
  race?: RaceChar
  /**
   * When set, the joiner wants an observer seat specifically: they take an open observer slot or
   * the join fails, rather than being seated as a player or benched.
   */
  asObserver?: boolean
  /**
   * When set, a client currently in a different lobby is removed from it in the same operation
   * before being seated in this one. Without it, being in any gameplay activity (including another
   * lobby) fails the join.
   */
  leaveCurrentLobby?: boolean
}

/** The body of a request to invite another user to the lobby the acting client is in. */
export interface InviteToLobbyRequest extends LobbyClientRequest {
  targetId: SbUserId
}

/** The body of a request to send a chat message to a lobby. */
export interface SendLobbyChatRequest extends LobbyClientRequest {
  text: string
  /**
   * Present and `true` for an action line the user sent with `/me`, which renders as
   * `* Name action` instead of `Name: text`. Never carried as `false`.
   */
  emote?: boolean
}

/**
 * The body of a request to have the server settle an outcome (a roll, a coin flip, an 8-ball
 * answer) and announce it to the lobby's chat as an action line.
 */
export type SendLobbyOutcomeRequest = LobbyClientRequest & RolledOutcomeRequest

/**
 * The body of a request to mark the acting client's user as ready for the lobby's next game (or to
 * take that back). Setting the value the user already holds is accepted and changes nothing.
 * The host always counts as ready, so requests from them change nothing.
 */
export interface SetLobbyReadyRequest extends LobbyClientRequest {
  isReady: boolean
}

/**
 * Where a member's copy of the lobby's current map stands, as their app reports it. A game can't
 * load until every member in it has the map file, so a member who is `downloading` or `failed` holds
 * up the start.
 */
export type LobbyMapStatus = 'downloading' | 'ready' | 'failed'

export const ALL_LOBBY_MAP_STATUSES: ReadonlyArray<LobbyMapStatus> = [
  'downloading',
  'ready',
  'failed',
]

/**
 * The map statuses a lobby records for its members. Having the map is the default, so a member the
 * lobby records nothing for has it: either they reported `ready`, or their app predates map status
 * reporting and never reports at all.
 */
export type LobbyMissingMapStatus = Exclude<LobbyMapStatus, 'ready'>

/** One member the lobby records as not having its current map yet. */
export interface LobbyMemberMapStatusJson {
  userId: SbUserId
  status: LobbyMissingMapStatus
}

/**
 * The body of a request reporting where the acting client stands on downloading a lobby map. The
 * report names the map it is about, and one about a map the lobby has since moved off of is ignored.
 */
export interface SetLobbyMapStatusRequest extends LobbyClientRequest {
  mapId: SbMapId
  status: LobbyMapStatus
}

/**
 * The body of a request for a freshly signed download URL for a lobby's map, made when the URL the
 * client was given has expired. The request names the map it is about, so one about a map the lobby
 * has since moved off of is refused rather than answered with another map's URL.
 */
export interface GetLobbyMapUrlRequest extends LobbyClientRequest {
  mapId: SbMapId
}

export interface GetLobbyMapUrlResponse {
  mapUrl: string
}

/** The body of a request by the host to start the lobby's game. */
export interface StartLobbyCountdownRequest extends LobbyClientRequest {
  /**
   * When set, the countdown begins even though some of the lobby's seated members have not marked
   * themselves ready. Without it, a lobby that isn't fully ready refuses to start. A seated member
   * who is still downloading the map (or failed to) blocks the start either way, since the game
   * can't load without it.
   */
  force?: boolean
}

/**
 * The request by the host to start a best-of series. Takes a lobby that has none running, and every
 * member of either side has to be in the lobby (seated, observing, or on the bench).
 *
 * Sent as `multipart/form-data`: this object as JSON in the `series` field, and optionally a logo
 * file in the `logo` field. Without a logo file and without `deleteLogo`, the series gets the logo
 * the host last used. Whatever lines and logo the series starts with become the ones the host's next
 * series starts with.
 */
export interface StartLobbyBestOfRequest extends LobbyClientRequest {
  /**
   * A whole number of games from 1 to `BEST_OF_MAX_LENGTH`, odd or even, or `null` for a series with
   * no set length, which runs until the host ends it.
   */
  length: number | null
  /**
   * When set, the series is played to its full length: it ends only once `length` games have
   * counted, not as soon as a side has won a majority of them. Refused for a series with no set
   * length.
   */
  playAll?: boolean
  /**
   * Trimmed, at most `BEST_OF_TITLE_MAX_LENGTH` characters. An empty title is no title. Like every
   * text field of a series, refused for what `getBestOfTextProblem` refuses.
   */
  title?: string
  /** Two sides of 1 to `BEST_OF_MAX_SIDE_SIZE` people each, nobody on both. */
  sides: LobbyBestOfSides
  /**
   * The sides' names, in side order. Each is trimmed and at most `BEST_OF_SIDE_NAME_MAX_LENGTH`
   * characters; `null` or empty means the side has no name. Absent means neither has one.
   */
  sideNames?: LobbyBestOfSideNames
  /**
   * Display names for people on the sides, each trimmed and at most
   * `BEST_OF_DISPLAY_NAME_MAX_LENGTH` characters, and given only for someone on a side, once each.
   * Someone not listed has no display name. Every name given becomes the one the host is remembered
   * to give that person, and an entry with a `null` or empty name forgets the remembered one.
   */
  displayNames?: BestOfDisplayNameChange[]
  /**
   * The caster overlay's first text line. Trimmed, at most `BEST_OF_OVERLAY_LINE_MAX_LENGTH`
   * characters; absent or empty means no first line.
   */
  line1?: string
  /** The caster overlay's second text line, with the same rules as `line1`. */
  line2?: string
  /** Starts the series without a logo and forgets the host's last one. Not allowed with a file. */
  deleteLogo?: boolean
}

/**
 * The request by the host to change the running best-of series. Absent fields are left as they are,
 * and at least one change (a field or a logo file) has to be given; a `length` or `playAll` equal to
 * the series' own is no change.
 *
 * Sent as `multipart/form-data`: this object as JSON in the `changes` field, and optionally a new
 * logo file in the `logo` field. The lines and logo the series has afterwards become the ones the
 * host's next series starts with.
 */
export interface UpdateLobbyBestOfRequest extends LobbyClientRequest {
  /**
   * The new length, with the same rules as when starting one: `null` takes the series' set length
   * away, which also stops it being played to its full length. A length the results already decide
   * ends the series at once; taking the length away never does.
   */
  length?: number | null
  /**
   * Whether the series is played to its full length, as when starting one. Turning it off can end
   * the series at once, when a side already has a majority. Refused when the series has no set
   * length after this change.
   */
  playAll?: boolean
  /** The new title; `null` or an empty title clears it. */
  title?: string | null
  /**
   * The new sides, validated the same way as when starting one, except that people already on
   * either side don't have to still be in the lobby. Games already won stay with the side index.
   * Someone taken off both sides loses their display name.
   */
  sides?: LobbyBestOfSides
  /**
   * The sides' new names, in side order, with the same rules as when starting one: `null` or empty
   * clears a side's name. Both are given whenever either changes.
   */
  sideNames?: LobbyBestOfSideNames
  /**
   * Changes to display names, with the same rules as when starting one, checked against the sides
   * as they are after this change. An entry with a name sets or replaces that person's display name
   * and an entry with a `null` or empty name clears it; people not listed keep theirs. Each entry is
   * remembered or forgotten as when starting one.
   */
  displayNames?: BestOfDisplayNameChange[]
  /**
   * The caster overlay's new first text line, trimmed, at most `BEST_OF_OVERLAY_LINE_MAX_LENGTH`
   * characters; `null` or an empty line clears it.
   */
  line1?: string | null
  /** The caster overlay's new second text line, with the same rules as `line1`. */
  line2?: string | null
  /** Removes the series' logo and forgets the host's last one. Not allowed with a file. */
  deleteLogo?: boolean
}

/**
 * The caster overlay a host's next best-of series starts with: the lines and logo their last one
 * was started or saved with. Empty for someone who has never started one.
 */
export type GetRememberedBestOfOverlayResponse = LobbyBestOfOverlayJson

/**
 * The display names the requesting host last gave each of the asked-for people in a best-of series
 * they started or changed, for prefilling the series page. People the host has given none to, or
 * whose display name the host cleared, are left out.
 */
export interface GetRememberedBestOfDisplayNamesResponse {
  displayNames: BestOfDisplayName[]
}

/**
 * The body of a request by the host to end the running best-of series before its results decide
 * it. Its games with no settled result are no longer counted, and it gets the outcome
 * `getBestOfEndedOutcome` gives.
 */
export type EndLobbyBestOfRequest = LobbyClientRequest

/**
 * The body of a request by the host to set the result of a game of the lobby's latest best-of
 * series, running or ended, whether the game's own results have settled or not. Results that
 * settle for the game later change nothing. Setting a game to the result it already counts as is
 * refused.
 *
 * Sent as JSON. Answered with a `LobbyBestOfCorrectionResponse`.
 */
export interface SetLobbyBestOfGameResultRequest extends LobbyClientRequest {
  gameId: string
  result: BestOfHostResult
}

/**
 * The body of a request by the host to add a win for a side to the lobby's latest best-of series,
 * running or ended, with no game behind it. Refused once the series' score adds up to
 * `BEST_OF_MAX_LENGTH` wins.
 *
 * Answered with a `LobbyBestOfCorrectionResponse`.
 */
export interface AddLobbyBestOfResultRequest extends LobbyClientRequest {
  winner: BestOfSideIndex
}

/**
 * The body of a request by the host to remove a result they added by hand from the lobby's latest
 * best-of series, running or ended.
 *
 * Answered with a `LobbyBestOfCorrectionResponse`.
 */
export interface RemoveLobbyBestOfResultRequest extends LobbyClientRequest {
  resultId: string
}

/** The response to a correction of a best-of series' results: the series after it. */
export interface LobbyBestOfCorrectionResponse {
  bestOf: LobbyBestOfJson
}

/**
 * The response body of a game start refused because the seats aren't arranged for a game between
 * the running best-of series' sides: what `checkBestOfRoster` found, for the client to describe in
 * its own words. Only facts travel, never a side's name.
 */
export interface BestOfRosterMismatchErrorBody {
  code: LobbyServiceErrorCode.BestOfRosterMismatch
  /** The sides none of whose members sit in a player seat, in side order. */
  unseatedSides: BestOfSideIndex[]
  /** The people seated as players who are on neither side, in seat order. */
  extra: SbUserId[]
  /** Whether a team of several holds players of both sides. */
  mixedTeams: boolean
}

/** The body of a request that acts on a single slot of a lobby. */
export interface LobbySlotRequest extends LobbyClientRequest {
  slotId: string
}

/** The body of a request to set the race of a single slot of a lobby. */
export interface SetLobbyRaceRequest extends LobbySlotRequest {
  race: RaceChar
}

/** The response describing whether a lobby exists, and whether it can still be joined. */
export interface GetLobbyStateResponse {
  lobbyId: SbLobbyId
  lobbyState: LobbyState
}

/**
 * Where a lobby is in its life: gathering players, counting down or loading into a game, or with a
 * game in progress. A lobby exists until it's empty; games are things a lobby does, so `inGame`
 * flows back into `gathering` when its game ends.
 */
export type LobbyLifecycle = 'gathering' | 'countingDown' | 'loading' | 'inGame'

/**
 * Whether a lobby is in the middle of starting a game. This is a transient state -- within seconds
 * the lobby is either `inGame` or back to `gathering`, depending on whether the launch went
 * through. Its seats belong to the game being started for as long as it lasts, so a join waits on
 * the bench rather than taking one.
 */
export function isLaunchingLifecycle(lifecycle: LobbyLifecycle): boolean {
  return lifecycle === 'countingDown' || lifecycle === 'loading'
}

/** A lobby's countdown to loading its game, as of when it was serialized. */
export interface LobbyCountdownJson {
  /**
   * How much of the countdown is left. A duration rather than the time it ends, so that following
   * it doesn't depend on the client's clock agreeing with the server's.
   */
  remainingMs: number
}

/**
 * How far a lobby that is launching its game has gotten, for a client arriving partway through (a
 * bench join during the countdown or the load).
 */
export type LobbyLaunchJson =
  | { phase: 'countingDown'; countdown: LobbyCountdownJson }
  | { phase: 'loading' }

/** The running game of a lobby that is `inGame`, and which members are still in it. */
export interface LobbyRunStateJson {
  gameId: string
  inGameUsers: SbUserId[]
  /**
   * How long the game has been running when this was serialized, so a client arriving mid-game
   * (a bench join, a reconnect) can show elapsed time without a synchronized wall clock.
   */
  elapsedMs: number
}

/**
 * One participant of a game a lobby played, as its members see it afterwards. Observers are not
 * part of a game's sides, so they don't appear here.
 */
export type LobbySeriesPlayerJson =
  | { type: 'human'; userId: SbUserId; race: RaceChar }
  | { type: 'computer'; race: RaceChar }

/** One side of a game a lobby played. `name` is absent in game types whose teams are unnamed. */
export interface LobbySeriesTeamJson {
  /**
   * The lobby team's own id (`Team.teamId`), so the side is labelled the way the live layout labels
   * it however the roster that played it was arranged.
   */
  teamId: number
  name?: string
  players: LobbySeriesPlayerJson[]
}

/** How a game a lobby played turned out. */
export interface LobbySeriesGameResultJson {
  /**
   * How each player the game's record has a result for fared. Only the people the game itself
   * reported on appear, so a side's computers and anyone whose client never reported are absent.
   */
  outcomes: Array<{ userId: SbUserId; result: ReconciledResult }>
  /** How long the game ran, in milliseconds. */
  durationMs: number
}

/**
 * A game a lobby has played this session. Lobbies persist across games, so a member sees the ones
 * that came before the one they are gathering for now.
 */
export interface LobbySeriesGameJson {
  gameId: string
  mapId: SbMapId
  /**
   * Every side's roster and the race each of its players held, as they stood when the game
   * launched. Seats, races, and team makeup all change between a lobby's games, so a finished game
   * carries its own roster rather than pointing at the lobby's current one.
   */
  teams: LobbySeriesTeamJson[]
  /**
   * How the game turned out, once its results have been reconciled. A game's results are settled
   * some time after it ends, and some games (those that report no results at all) never settle, so
   * an entry without this is a game whose outcome the server does not know.
   */
  result?: LobbySeriesGameResultJson
}

export type LobbyEvent =
  | LobbyInitEvent
  | LobbyDiffEvent
  | LobbySlotCreateEvent
  | LobbyRaceChangeEvent
  | LobbyLeaveEvent
  | LobbyKickEvent
  | LobbyBanEvent
  | LobbyHostChangeEvent
  | LobbySlotChangeEvent
  | LobbyStartCountdownEvent
  | LobbyCancelCountdownEvent
  | LobbyCancelLoadingEvent
  | LobbyGameStartedEvent
  | LobbyChatEvent
  | LobbyStatusEvent
  | LobbySettingsChangeEvent
  | LobbyBenchAddEvent
  | LobbyBenchRemoveEvent
  | LobbyMemberGameEndedEvent
  | LobbyRegroupEvent
  | LobbyMapQueueAdvanceEvent
  | LobbySeriesGameUpdatedEvent
  | LobbyReadyChangeEvent
  | LobbyMapStatusChangeEvent
  | LobbyTeamsShuffledEvent
  | LobbyBestOfStartedEvent
  | LobbyBestOfUpdatedEvent
  | LobbyBestOfCorrectedEvent
  | LobbyBestOfEndedEvent

/**
 * A slot as shown to a lobby's previewers: its occupancy and just enough about the occupant to
 * render a preview row. Deliberately narrower than `SlotJson` — anyone holding a lobby's id can
 * watch its preview, so per-member details like chosen regions stay off it. Controlled open/closed
 * slots (team melee/FFA) read as plain open/closed here; UMS computers read as computers.
 */
export type LobbySummarySlotJson =
  | { type: 'open' }
  | { type: 'closed' }
  | { type: 'human'; userId: SbUserId; race: RaceChar }
  | { type: 'computer'; race: RaceChar }
  | { type: 'observer'; userId: SbUserId }

/** A team of a lobby's slot layout, as shown to a lobby's previewers. */
export interface LobbySummaryTeamJson {
  name: string
  isObserver: boolean
  slots: ReadonlyArray<LobbySummarySlotJson>
}

/**
 * The tally of a lobby's player seats: the ones people actually play from, humans and computers
 * alike, counted against every player slot the layout has (open and closed included). Observer
 * seats are counted separately — they're a different kind of spot, and folding them in would make
 * a 4-player map read as an 8-player one.
 */
export interface LobbyPlayerSlotCounts {
  taken: number
  total: number
  open: number
}

/** The tally of a lobby's observer seats: how many are filled, and how many anyone could take. */
export interface LobbyObserverSlotCounts {
  taken: number
  open: number
}

/**
 * A lobby as the public list channel carries it: everything a browser row shows plus what its
 * filters and sorts need, and nothing that changes when someone merely picks a race or swaps seats.
 * The list reaches every subscribed client on every change, so the seat-by-seat layout lives on the
 * per-lobby preview channel ({@link LobbyPreviewJson}) instead.
 */
export interface LobbySummaryJson {
  id: SbLobbyId
  name: string
  map: MapInfoJson
  gameType: GameType
  gameSubType: number
  host: { id: SbUserId }
  useLegacyLimits: boolean
  starcraftCompatibleReplays: boolean
  lockedAlliances: boolean
  playerSlots: LobbyPlayerSlotCounts
  observerSlots: LobbyObserverSlotCounts
  /**
   * Whether the lobby has an observer team at all. Not derivable from `observerSlots`: a team whose
   * seats are all closed tallies 0 taken and 0 open, and still means the lobby allows observers.
   */
  hasObserverTeam: boolean
  /** Every seated person, players and observers alike, in the order they sit. */
  occupantIds: ReadonlyArray<SbUserId>
  /** How many members are waiting on the bench for a seat. */
  benchCount: number
  /** Where the lobby is in its life; a lobby with a game running stays listed and joinable. */
  lifecycle: LobbyLifecycle
  /**
   * How long the lobby's game had been running when this was serialized; only present when
   * `lifecycle` is `inGame`. Clients anchor a local timer on receipt to show a ticking readout.
   */
  elapsedMs?: number
  /** When the lobby was created (Unix millis). */
  createdAt: number
}

/**
 * Whether a listed lobby offers no way in: no open player seat, no open observer seat, and no game
 * in progress. A lobby with a running game never counts as full, since it takes joins onto its
 * bench even with every seat taken. The lobby browser hides full lobbies by default and the
 * open-lobby count leaves them out, so the two agree on what "open" means.
 */
export function isLobbySummaryFull(
  summary: Pick<LobbySummaryJson, 'lifecycle' | 'playerSlots' | 'observerSlots'>,
): boolean {
  return (
    summary.lifecycle !== 'inGame' &&
    summary.playerSlots.open === 0 &&
    summary.observerSlots.open === 0
  )
}

/**
 * A single lobby as its previewers see it: its summary plus the seat-by-seat layout, so a browser
 * can show who is sitting where before joining. Published only on that lobby's preview channel,
 * which a client subscribes to one lobby at a time.
 */
export type LobbyPreviewJson = LobbySummaryJson & {
  teams: ReadonlyArray<LobbySummaryTeamJson>
}

/**
 * The subset of a lobby's map info served to unauthenticated visitors: just enough to render the
 * landing page's map name and thumbnail (`MapImageInfo`). Deliberately excludes `mapUrl` (a
 * time-limited download link for the map file itself) and the uploader/hash/visibility details —
 * anyone holding a lobby link can call the summary endpoint, and they only need to see the map,
 * not fetch it.
 */
export interface LobbySummaryMapJson extends MapImageInfo {
  id: SbMapId
}

/**
 * The response of the unauthenticated lobby summary endpoint
 * (`GET /api/1/lobbies/:lobbyId/summary`), used by the logged-out web landing page for a lobby
 * link, and by the logged-in invite cards and join preview. Possessing a lobby's id is what grants
 * access to this data (ids are unguessable, and for unlisted lobbies the shared link is the
 * invite), so it contains only what those views show.
 */
export interface LobbySummaryResponse {
  /**
   * Only what the landing page renders: who is inside (`occupantIds`, `benchCount`) and how the
   * lobby's observer seats are arranged stay off an endpoint that answers anyone holding the link.
   */
  summary: Omit<
    LobbySummaryJson,
    | 'map'
    | 'createdAt'
    | 'observerSlots'
    | 'hasObserverTeam'
    | 'occupantIds'
    | 'benchCount'
    | 'elapsedMs'
    | 'lockedAlliances'
  > & { map: LobbySummaryMapJson }
  host: SbUser
  /**
   * The lobby's join code, normalized (undashed, uppercase). Present whenever the lobby still has
   * one registered; callers format it for display. Deliberately absent from `LobbySummaryJson`,
   * which flows to the authenticated list/preview channels where the code serves no purpose.
   */
  joinCode?: string
  /**
   * Who holds each of the lobby's player seats. Only present for a logged-in caller: it is a subset
   * of what the lobby's preview channel already publishes to any logged-in client holding the
   * lobby's id, but a logged-out caller is never told who is inside a lobby.
   */
  seating?: LobbySeatingJson
}

/** A lobby player seat as its invite card and join preview show it. Closed seats are left out. */
export type LobbyPlayerSeatJson =
  | { type: 'human'; userId: SbUserId }
  | { type: 'computer' }
  | { type: 'open' }

/** A lobby's player seats (see {@link getPlayerSeats}) and the users seated in them. */
export interface LobbySeatingJson {
  seats: LobbyPlayerSeatJson[]
  users: SbUser[]
}

/**
 * Returns a lobby's player seats in seat order (team order, then slot order). Observer teams and
 * closed seats are left out, since neither is a seat a player could hold.
 */
export function getPlayerSeats(lobby: Lobby): LobbyPlayerSeatJson[] {
  const seats: LobbyPlayerSeatJson[] = []
  for (const team of lobby.teams) {
    if (team.isObserver) {
      continue
    }
    for (const slot of team.slots) {
      switch (slot.type) {
        case SlotType.Human:
          seats.push({ type: 'human', userId: slot.userId! })
          break
        case SlotType.Computer:
        case SlotType.UmsComputer:
          seats.push({ type: 'computer' })
          break
        case SlotType.Open:
        case SlotType.ControlledOpen:
          seats.push({ type: 'open' })
          break
        case SlotType.Closed:
        case SlotType.ControlledClosed:
        case SlotType.Observer:
          break
        default:
          assertUnreachable(slot.type)
      }
    }
  }
  return seats
}

export interface LobbyInitEvent {
  type: 'init'
  // TODO(tec27): actually type this. This is the lobby as the server JSON-serialized it, so e.g.
  // `map` is really a `MapInfoJson` rather than the full `MapInfo` that `Lobby` declares.
  lobby: Lobby
  /** The running game, when the lobby is `inGame` (e.g. for someone joining the bench mid-game). */
  runState?: LobbyRunStateJson
  /** The game launch under way, when the lobby is `countingDown` or `loading`. */
  launch?: LobbyLaunchJson
  /** An array of infos for all users that were in the lobby at this point. */
  userInfos: SbUser[]
  /** The members who have marked themselves ready for the lobby's next game. */
  readyUsers: SbUserId[]
  /**
   * How many times the teams have been shuffled since the lobby's last game started, or since the
   * lobby was created if it hasn't played one.
   */
  shuffleCount: number
  /** The members who don't have the lobby's current map yet. Everyone else has it. */
  mapStatuses: LobbyMemberMapStatusJson[]
  /** The games the lobby has played so far, oldest first. */
  series: LobbySeriesGameJson[]
  /** The best-of series the lobby has played, oldest first. Only the last one can be running. */
  bestOfs: LobbyBestOfJson[]
}

export interface LobbyDiffEvent {
  type: 'diff'
  diffEvents: LobbyEvent[]
}

export interface LobbySlotCreateEvent {
  type: 'slotCreate'
  teamIndex: number
  slotIndex: number
  slot: SlotJson
}

export interface LobbyRaceChangeEvent {
  type: 'raceChange'
  teamIndex: number
  slotIndex: number
  newRace: RaceChar
}

export interface LobbyLeaveEvent {
  type: 'leave'
  player: SlotJson
}

export interface LobbyKickEvent {
  type: 'kick'
  player: SlotJson
}

export interface LobbyBanEvent {
  type: 'ban'
  player: SlotJson
}

/** A change of host user also clears the outgoing host's explicit ready mark. */
export interface LobbyHostChangeEvent {
  type: 'hostChange'
  host: SlotJson
}

export interface LobbySlotChangeEvent {
  type: 'slotChange'
  teamIndex: number
  slotIndex: number
  player: SlotJson
}

export interface LobbyStartCountdownEvent {
  type: 'startCountdown'
  countdown: LobbyCountdownJson
}

export interface LobbyCancelCountdownEvent {
  type: 'cancelCountdown'
}

export interface LobbyCancelLoadingEvent {
  type: 'cancelLoading'
  reason?: 'gameAnomaly'
  usersAtFault?: SbUserId[]
}

export interface LobbyGameStartedEvent {
  type: 'gameStarted'
  runState: LobbyRunStateJson
}

/** A member's game ended and they are back in the lobby; the game itself may still be running. */
export interface LobbyMemberGameEndedEvent {
  type: 'memberGameEnded'
  userId: SbUserId
}

/**
 * The lobby's game is over for every member, and the lobby is gathering again with its seats and
 * races kept. Carries the finished game as the lobby's series now records it — including who played
 * it, which the lobby's current seats no longer describe once people move around.
 *
 * The game's outcome is not known yet at this point (results settle later, or never), so it arrives
 * separately in a {@link LobbySeriesGameUpdatedEvent} if it arrives at all.
 */
export interface LobbyRegroupEvent {
  type: 'regroup'
  game: LobbySeriesGameJson
}

/**
 * The lobby, having just regrouped, moved on to the next map in its queue. Published right after
 * the {@link LobbyRegroupEvent} it follows from. Changing the map can rearrange every seat, so the
 * event carries the complete new lobby, as a {@link LobbySettingsChangeEvent} does.
 *
 * Queued maps that didn't fit the lobby's settings when their turn came (e.g. a map with no UMS
 * forces in a UMS lobby) were dropped from the queue without being played, and are named in
 * `skippedMapIds`. If every queued map was skipped, the lobby kept the map it had and its queue is
 * empty. Otherwise the map the lobby moved on from is at the back of the carried lobby's queue.
 */
export interface LobbyMapQueueAdvanceEvent {
  type: 'mapQueueAdvance'
  skippedMapIds: SbMapId[]
  // TODO(tec27): actually type this. This is the lobby as the server JSON-serialized it, so e.g.
  // `map` is really a `MapInfoJson` rather than the full `MapInfo` that `Lobby` declares.
  lobby: Lobby
}

/** The results of a game in the lobby's series have settled. */
export interface LobbySeriesGameUpdatedEvent {
  type: 'seriesGameUpdated'
  gameId: string
  result: LobbySeriesGameResultJson
}

/** The host started a best-of series, which is now the lobby's running one. */
export interface LobbyBestOfStartedEvent {
  type: 'bestOfStarted'
  bestOf: LobbyBestOfJson
}

/**
 * A best-of series changed without the host correcting it and without its outcome changing: the
 * host edited its title, sides, names or caster overlay, one of its games launched (published after
 * the {@link LobbyGameStartedEvent}), or one of its games settled (published after the
 * {@link LobbySeriesGameUpdatedEvent}) without deciding it anew. Carries the whole series, which can
 * have an `outcome` (a game of a series a correction decided can settle afterwards), to replace the
 * one with the same `id`.
 */
export interface LobbyBestOfUpdatedEvent {
  type: 'bestOfUpdated'
  bestOf: LobbyBestOfJson
}

/** A correction the host made to a best-of series' results or format. */
export type LobbyBestOfCorrection =
  /** The host set the result of one of its games. */
  | { kind: 'gameResult'; gameId: string; result: BestOfHostResult }
  /** The host added a win for `winner` with no game behind it. */
  | { kind: 'resultAdded'; winner: BestOfSideIndex }
  /** The host removed a win for `winner` they had added by hand. */
  | { kind: 'resultRemoved'; winner: BestOfSideIndex }
  /**
   * The host changed the series' length or whether it is played to its full length. `length` is
   * `null` when the series now has no set length, and `playAll` is then always false.
   */
  | { kind: 'format'; length: number | null; playAll: boolean }

/**
 * The host corrected a best-of series' results or format. Carries the whole series as it is
 * afterwards, outcome included, to replace the one with the same `id`. When the correction decides
 * the series anew (it had no outcome, or a different one), a {@link LobbyBestOfEndedEvent} follows.
 */
export interface LobbyBestOfCorrectedEvent {
  type: 'bestOfCorrected'
  bestOf: LobbyBestOfJson
  correction: LobbyBestOfCorrection
  /** The series had been won or drawn and the correction left it undecided, so it runs again. */
  reopened: boolean
}

/**
 * A best-of series ended, or ended differently: its results decided it (published after the
 * {@link LobbySeriesGameUpdatedEvent} of the deciding game, or after the
 * {@link LobbyBestOfCorrectedEvent} of the deciding correction), or the host ended it early. It is
 * published only when a series' outcome changes to one it didn't have, so a correction that leaves
 * a series ended the same way publishes none. Carries the whole series with its `outcome` set, to
 * replace the one with the same `id`.
 */
export interface LobbyBestOfEndedEvent {
  type: 'bestOfEnded'
  bestOf: LobbyBestOfJson
}

/**
 * The host shuffled the lobby's teams. This is published after the slot changes of the shuffle
 * itself, and only the host can shuffle.
 *
 * The count starts over when a game starts, without an event of its own: the game start is
 * described by its own event, so a client applies the same rule when it handles that.
 */
export interface LobbyTeamsShuffledEvent {
  type: 'teamsShuffled'
  /** How many times the teams have been shuffled, including this shuffle. */
  shuffleCount: number
}

/**
 * One member marked themselves ready for the lobby's next game, or took that back. The host
 * counts as ready independently of these marks; a host change clears the outgoing host's mark.
 *
 * The lobby also drops everyone's ready mark at once, without an event of its own: it happens
 * whenever the host changes a setting that alters the game being set up (see
 * `changesGameSettings`), and when a game starts (the
 * launch is what the marks were for). Both of those are described by events of their own, so a
 * client applies the same rule when it handles them.
 */
export interface LobbyReadyChangeEvent {
  type: 'readyChange'
  userId: SbUserId
  isReady: boolean
}

/**
 * A member's app reported a change in where it stands on downloading the lobby's current map.
 * `ready` means the lobby no longer records anything for them.
 *
 * The lobby also forgets every member's map status at once, without an event of its own, whenever
 * its map changes: through a settings change that includes `map`, or a map queue advance that
 * lands on a different map. Members' apps download the new map and report again. A member leaving
 * the lobby takes their status with them, also without an event of its own.
 */
export interface LobbyMapStatusChangeEvent {
  type: 'mapStatusChange'
  userId: SbUserId
  status: LobbyMapStatus
}

export interface LobbyChatMessage {
  lobbyName: string
  time: number
  from: SbUserId
  text: string
  /**
   * Present and `true` for an action line the user sent with `/me`, which renders as
   * `* Name action` instead of `Name: text`. Never carried as `false`.
   */
  emote?: boolean
  /**
   * Present on an action line announcing something the server settled for the user (a roll, a coin
   * flip, an 8-ball answer, a unit quote). Only the server puts it there; the chat endpoint
   * refuses it.
   */
  outcome?: RolledOutcome
}

export interface LobbyChatEvent {
  type: 'chat'
  message: LobbyChatMessage
  mentions: SbUser[]
  channelMentions: BasicChannelInfo[]
}

export interface LobbyStatusEvent {
  type: 'status'
}

/**
 * The body of a request by the host to change a gathering lobby's settings. Absent fields are left
 * as they are. Changing the map, game type, or sub-type rebuilds the slot layout and reconciles the
 * current members into it (seats kept where the layout allows, overflow to observer slots and then
 * the bench).
 */
export interface UpdateLobbySettingsRequest {
  clientId: string
  name?: string
  visibility?: LobbyVisibility
  map?: SbMapId
  gameType?: GameType
  gameSubType?: number
  useLegacyLimits?: boolean
  starcraftCompatibleReplays?: boolean
  lockedAlliances?: boolean
  allowObservers?: boolean
  /**
   * The maps to play after the current one, in order, replacing whatever was queued before. An
   * empty list clears the queue.
   */
  mapQueue?: SbMapId[]
}

/** A lobby setting whose value changed, as reported in a `LobbySettingsChangeEvent`. */
export type LobbyChangedSetting =
  | 'name'
  | 'visibility'
  | 'map'
  | 'gameType'
  | 'gameSubType'
  | 'useLegacyLimits'
  | 'starcraftCompatibleReplays'
  | 'lockedAlliances'
  | 'allowObservers'
  | 'mapQueue'

/**
 * Settings that describe the lobby rather than the game it will play next. Changing only these
 * leaves every seat where it was and nobody has to ready up again.
 */
const LOBBY_ONLY_SETTINGS: ReadonlySet<LobbyChangedSetting> = new Set([
  'name',
  'visibility',
  'mapQueue',
])

/**
 * Whether a settings change touches the game being set up (and so rearranges slots and resets
 * everyone's ready marks), rather than only the lobby's name, visibility, or map queue.
 */
export function changesGameSettings(changedSettings: ReadonlyArray<LobbyChangedSetting>): boolean {
  return changedSettings.some(setting => !LOBBY_ONLY_SETTINGS.has(setting))
}

/**
 * Published to a lobby when the host changes its settings. Slot reconciliation can restructure the
 * whole layout, so the event carries the complete new lobby rather than a diff; `changedSettings`
 * names what the host actually changed so clients can call it out.
 */
export interface LobbySettingsChangeEvent {
  type: 'settingsChange'
  changedSettings: LobbyChangedSetting[]
  // TODO(tec27): actually type this. This is the lobby as the server JSON-serialized it, so e.g.
  // `map` is really a `MapInfoJson` rather than the full `MapInfo` that `Lobby` declares.
  lobby: Lobby
}

/**
 * The body of a request by the host to move a seated player into another slot. An unoccupied
 * destination is a plain move; an occupied one swaps the two occupants.
 */
export interface MoveSlotRequest {
  clientId: string
  fromSlotId: string
  toSlotId: string
}

/** A diff event: someone joined the bench (joined while full, or was displaced by a layout change). */
export interface LobbyBenchAddEvent {
  type: 'benchAdd'
  user: BenchedUser
}

/**
 * A diff event: a bench member got a seat, left, or was removed by the host. Bench members hold no
 * slot, so unlike seated members they get no `leave`/`kick`/`ban` event — for anything but a
 * seating, this event is the only report of their departure, and `reason` says why they're gone.
 * An absent `reason` means they were seated, described by the slot events accompanying this one.
 */
export interface LobbyBenchRemoveEvent {
  type: 'benchRemove'
  userId: SbUserId
  reason?: 'left' | 'kicked' | 'banned'
}

/** The body of a request to update the current user's saved lobby creation preferences. */
export interface UpdateLobbyPreferencesRequest {
  name?: string
  gameType?: GameType
  gameSubType?: number
  recentMaps: SbMapId[]
  selectedMap?: SbMapId | null
  useLegacyLimits?: boolean
  starcraftCompatibleReplays?: boolean
  lockedAlliances?: boolean
  visibility?: LobbyVisibility
  allowObservers?: boolean
}

/**
 * The current user's saved lobby creation preferences, with `recentMaps` resolved to full map
 * info instead of just ids.
 */
export interface LobbyPreferencesResponse {
  userId: SbUserId
  name?: string
  gameType?: GameType
  gameSubType?: number
  recentMaps: MapInfoJson[]
  /**
   * The last-selected map's id, or `null` if it's no longer present among `recentMaps` (e.g. it
   * was removed from recent maps by a later save).
   */
  selectedMap?: SbMapId | null
  useLegacyLimits?: boolean
  starcraftCompatibleReplays?: boolean
  lockedAlliances?: boolean
  visibility?: LobbyVisibility
  allowObservers?: boolean
}
