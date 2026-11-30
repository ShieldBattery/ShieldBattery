import { Counter, exponentialBuckets, Gauge, Histogram } from '@prometheus-io/client'
import { Immutable } from 'immer'
import { nanoid } from 'nanoid'
import { singleton } from 'tsyringe'
import { ReadonlyDeep } from 'type-fest'
import { Result } from 'typescript-result'
import { assertUnreachable } from '../../../common/assert-unreachable'
import { isAbortError, raceAbort } from '../../../common/async/abort-signals'
import createDeferred, { Deferred } from '../../../common/async/deferred'
import swallowNonBuiltins from '../../../common/async/swallow-non-builtins'
import { timeoutPromise } from '../../../common/async/timeout-promise'
import { subtract } from '../../../common/data-structures/sets'
import { GameServerRegionId } from '../../../common/game-server-regions'
import {
  GameConfig,
  GameConfigPlayer,
  GameSource,
  MatchmakingExtra,
} from '../../../common/games/configuration'
import { GamePlayerRank, PlayerInfo } from '../../../common/games/game-launch-config'
import { GameType } from '../../../common/games/game-type'
import { ladderPlayerToMatchmakingDivision } from '../../../common/ladder/ladder'
import { SlotType } from '../../../common/lobbies/slot'
import { MapInfo } from '../../../common/maps'
import {
  getDivisionContext,
  getMatchmakingModeInfo,
  MatchCanceledReason,
  MATCHMAKING_ACCEPT_MATCH_TIME_MS,
  MatchmakingBanReason,
  MatchmakingCompletionType,
  MatchmakingEvent,
  MatchmakingPreferences,
  MatchmakingSeason,
  MatchmakingServiceErrorCode,
  MatchmakingType,
  NUM_PLACEMENT_MATCHES,
  PreferenceData,
  TEAM_SIZES,
} from '../../../common/matchmaking'
import { RaceChar } from '../../../common/races'
import { randomInt, randomItem } from '../../../common/random'
import { MatchFoundMessage, PublishedMatchmakingMessage } from '../../../common/typeshare'
import { FriendActivityStatus } from '../../../common/users/relationships'
import { RestrictionKind } from '../../../common/users/restrictions'
import { makeSbUserId, SbUserId } from '../../../common/users/sb-user-id'
import { withDbClient } from '../db'
import transact from '../db/transaction'
import { Experiment, ExperimentService } from '../experiments/experiments'
import { GameServerRegionsService } from '../game-server-regions/game-server-regions-service'
import {
  GameLoader,
  GameLoadErrorType,
  GameLoadPlayer,
  isGameLoaderError,
} from '../games/game-loader'
import { getRecentMatchmakingOpponents } from '../games/game-models'
import { GameplayActivityRegistry } from '../games/gameplay-activity-registry'
import logger from '../logging/logger'
import { getMapInfos } from '../maps/map-models'
import {
  MatchmakerClient,
  RsAlternateRaceRating,
  RsMatchmakerError,
  RsMatchmakerErrorCode,
  RsQueueRequest,
  RsRecentOpponent,
} from '../matchmaking/matchmaker-rs-client'
import {
  MatchmakingPlayer,
  MatchmakingPlayerData,
  matchmakingRatingToPlayerData,
} from '../matchmaking/matchmaking-entity'
import MatchmakingStatusService from '../matchmaking/matchmaking-status'
import {
  createInitialMatchmakingRating,
  getManyMatchmakingRatings,
  getMatchmakingRatings,
  getMatchmakingRatingsWithLock,
  insertMatchmakingCompletion,
  insertMatchmakingDraftMessages,
  insertMatchmakingMatchFormation,
  MatchmakingMatchFailPhase,
  MatchmakingRating,
} from '../matchmaking/models'
import { NetcodeV2Service } from '../netcode-v2/netcode-v2-service'
import { RedisSubscriber } from '../redis/redis'
import { Clock } from '../time/clock'
import { monotonicNow } from '../time/monotonic-now'
import { ClientIdentifierString } from '../users/client-ids'
import { MachineSupportRegistry } from '../users/machine-support-registry'
import { RestrictionService } from '../users/restriction-service'
import { UserIdentifierManager } from '../users/user-identifier-manager'
import { CacheBehavior, UserService } from '../users/user-service'
import {
  ClientSocketsGroup,
  ClientSocketsManager,
  UserSocketsGroup,
  UserSocketsManager,
} from '../websockets/socket-groups'
import { TypedPublisher } from '../websockets/typed-publisher'
import { DraftState } from './draft-state'
import { createRaceRatingsFromHistory, needsRaceRatingsFromHistory } from './ensure-race-ratings'
import { computeMatchMapCandidates } from './map-selections'
import { GamePenalty, MatchmakingBanService } from './matchmaking-ban-service'
import { getCurrentMapPool } from './matchmaking-map-pools-models'
import { MatchmakingSeasonsService } from './matchmaking-seasons'
import { MatchmakingServiceError } from './matchmaking-service-error'
import {
  getMatchmakingClientPath,
  getMatchmakingUserPath,
  getMatchPath,
} from './matchmaking-socket-paths'
import { getRaceRatings, getRaceRatingsForUser } from './race-rating-models'
import { hasRaceRatings, RaceRating } from './race-rating-models'
import { getCurrentRaceRating, matchmakingUncertainty } from './race-ratings'
import { adjustMatchmakingRatingForInactivity } from './rating'

/** Per-type data held while a player is searching in that mode. */
interface PlayerTypeData {
  race: RaceChar
  playerData: MatchmakingPlayerData
}

/**
 * A queued player's chosen home region and their measured round-trip time to it. Forwarded to the
 * Rust matchmaker as a latency input and later read at session create to home the player's slot.
 */
interface QueuedPlayerRegion {
  region: GameServerRegionId
  /**
   * Undefined when nothing has measured the region yet, which a manual pick allows: the region
   * still places the player's relay, it just carries no latency signal into match-finding.
   */
  rttMs?: number
  /**
   * Whether the region came from the player's manual server-region setting rather than the auto
   * (lowest-RTT) resolution. Recorded onto the game's netcode diagnostics; never an input to
   * matching or placement.
   */
  manual?: boolean
}

/** Data Node.js needs to remember while a player is in queue, separate from the Rust queue. */
interface PlayerQueueData {
  userId: SbUserId
  /** Data for each matchmaking type this player is currently queued for. */
  types: Map<MatchmakingType, PlayerTypeData>
  /** Queue start time (used for metrics), from monotonicNow(). */
  queuedAt: number
  /**
   * The player's desired home region and measured rtt, or undefined if they reported no region (or
   * one no longer in the region list at queue time). Read at session create to place the slot.
   */
  region?: QueuedPlayerRegion
  /**
   * base64 of the player's per-session netcode v2 public key, submitted when they queued. Read at
   * match time to build the coordinator session token; survives a requeue (only `queuedAt` is
   * reset). Kept off the wire-visible `Slot` (like rtt) since no peer needs it.
   */
  clientPubkey: string
  /**
   * The request that queued this player in the Rust matchmaker. A simulated match has no requeue
   * ticket, so this is resent to put the player back in the queue afterwards.
   */
  queueRequest: RsQueueRequest
}

/**
 * The matchmaker's quality breakdown for a formed match (from the Rust `matchFound` event), carried
 * on the in-memory match until it resolves so it can be persisted — keyed by the resulting game id if
 * it launches, or by the phase it failed in if it doesn't (see `insertMatchmakingMatchFormation`).
 */
interface MatchFormationTelemetry {
  quality: number
  skillVariance: number
  ratingVarianceMultiplier: number
  winProbability: number
  teamARating: number
  teamBRating: number
  teamAUserIds: SbUserId[]
  teamBUserIds: SbUserId[]
  teamAPlayerRatings: number[]
  teamBPlayerRatings: number[]
  maxLatency: number
  rematchPenalty: number
}

class Match {
  private acceptTimeStart: number
  private acceptPromises = new Map<SbUserId, Deferred<void>>()
  private acceptTimeout: Promise<void>
  private clearAcceptTimeout: (reason?: any) => void
  private playerIds = new Set<SbUserId>()

  private toBan = new Map<SbUserId, MatchmakingBanReason>()
  private abortController = new AbortController()
  private phase: MatchmakingMatchFailPhase = 'accepting'
  private loadingGameId?: string
  private forcedOut?: { userId: SbUserId; bystanderReason: MatchCanceledReason }
  private disconnectedDuringLoad = new Set<SbUserId>()
  private completed = createDeferred<void>()
  private draftState?: DraftState

  /**
   * @param formation The matchmaker's quality breakdown, or undefined for a simulated match, which
   *   records no telemetry.
   * @param simulatedPlayerIds Players who exist only to fill out a simulated match. They have no
   *   client, never accept, and are never banned.
   */
  constructor(
    readonly id: string,
    readonly type: MatchmakingType,
    readonly teams: Immutable<MatchmakingPlayer[][]>,
    readonly formation: MatchFormationTelemetry | undefined,
    /**
     * In a mirror where both players asked to play their alternate race, the player the matchmaker
     * chose to switch: whichever switch makes the closer match.
     */
    readonly alternateRaceUserId: SbUserId | undefined,
    private publisher: TypedPublisher<ReadonlyDeep<MatchmakingEvent>>,
    private simulatedPlayerIds: ReadonlySet<SbUserId> = new Set(),
  ) {
    for (const p of this.players()) {
      this.acceptPromises.set(p.id, createDeferred())
      this.playerIds.add(p.id)
    }

    this.acceptTimeStart = monotonicNow()
    ;[this.acceptTimeout, this.clearAcceptTimeout] = timeoutPromise(
      MATCHMAKING_ACCEPT_MATCH_TIME_MS + ACCEPT_MATCH_LATENCY,
    )

    this.acceptTimeout
      .then(() => {
        if (this.acceptPromises.size) {
          for (const id of this.acceptPromises.keys()) {
            this.markForBan(id, 'notReady')
          }
          this.abortController.abort()
        }
      })
      .catch(swallowNonBuiltins)
  }

  get isSimulated(): boolean {
    return this.simulatedPlayerIds.size > 0
  }

  isSimulatedPlayer(userId: SbUserId): boolean {
    return this.simulatedPlayerIds.has(userId)
  }

  setPhase(phase: MatchmakingMatchFailPhase): void {
    this.phase = phase
  }

  setLoadingGameId(gameId: string): void {
    this.loadingGameId = gameId
  }

  isLoadingGame(gameId: string): boolean {
    return this.phase === 'loading' && this.loadingGameId === gameId
  }

  get isLoading(): boolean {
    return this.phase === 'loading'
  }

  /**
   * Records that a player's matchmaking client went away while the game loaded. They stay in the
   * match (and out of any new search) until it ends, then leave matchmaking rather than being
   * requeued.
   */
  markDisconnectedDuringLoad(userId: SbUserId): void {
    this.disconnectedDuringLoad.add(userId)
  }

  get playersDisconnectedDuringLoad(): ReadonlySet<SbUserId> {
    return this.disconnectedDuringLoad
  }

  get loadingGame(): string | undefined {
    return this.phase === 'loading' ? this.loadingGameId : undefined
  }

  get signal(): AbortSignal {
    return this.abortController.signal
  }

  get completion(): Promise<void> {
    return this.completed
  }

  complete(): void {
    this.completed.resolve()
  }

  /**
   * The player a ban or restriction issued outside this match forced out of it, and the reason the
   * other players are given for it falling apart.
   */
  get forcedOutPlayer(): { userId: SbUserId; bystanderReason: MatchCanceledReason } | undefined {
    return this.forcedOut
  }

  /**
   * Ends this match because a player in it became excluded from matchmaking over something outside
   * it. Nobody in this match is blamed for it.
   */
  forceOutExcludedPlayer(userId: SbUserId, bystanderReason: MatchCanceledReason): boolean {
    if (!this.playerIds.has(userId)) return false
    this.forcedOut = { userId, bystanderReason }
    this.clearAcceptTimeout()
    this.draftState?.handleClientLeave()
    this.abortController.abort()
    return true
  }

  get acceptStateChanged(): Promise<void> {
    return raceAbort(
      this.abortController.signal,
      Promise.race(Array.from(this.acceptPromises.values())),
    )
  }

  get acceptTimeLeftMillis(): number {
    return this.acceptTimeStart + MATCHMAKING_ACCEPT_MATCH_TIME_MS - monotonicNow()
  }

  *players(): Generator<Immutable<MatchmakingPlayer>> {
    for (const team of this.teams) {
      yield* team
    }
  }

  get totalPlayers(): number {
    return TEAM_SIZES[this.type] * this.teams.length
  }

  get numAccepted(): number {
    return this.totalPlayers - this.acceptPromises.size
  }

  hasPlayerAccepted(userId: SbUserId) {
    return !this.acceptPromises.has(userId)
  }

  registerAccept(userId: SbUserId) {
    this.acceptPromises.get(userId)?.resolve()
    this.acceptPromises.delete(userId)

    if (this.numAccepted === this.totalPlayers) {
      this.clearAcceptTimeout()
    }
  }

  registerDecline(userId: SbUserId) {
    this.markForBan(userId, 'left')
    this.clearAcceptTimeout()

    // If draft state exists, then we need to abort that too
    this.draftState?.handleClientLeave()
    this.abortController.abort()
  }

  /** Marks a player to be banned, keeping the first reason recorded for them. */
  markForBan(userId: SbUserId, reason: MatchmakingBanReason) {
    if (!this.toBan.has(userId)) {
      this.toBan.set(userId, reason)
    }
  }

  /** The players to remove from matchmaking and ban, and everyone else, who gets requeued. */
  getBansAndRequeues(): [toBan: Map<SbUserId, MatchmakingBanReason>, toRequeue: Set<SbUserId>] {
    return [new Map(this.toBan), subtract(this.playerIds, this.toBan.keys())]
  }

  /**
   * Runs a race draft for team modes, will return a resolved promise for modes without a draft.
   */
  runDraft(activeClients: Map<SbUserId, ClientSocketsGroup>, map: MapInfo): Promise<void> {
    if (this.type === MatchmakingType.Match1v1 || this.type === MatchmakingType.Match1v1Fastest) {
      return Promise.resolve()
    }

    if (this.draftState) {
      throw new Error('Draft state already initialized')
    }

    this.draftState = new DraftState(
      this.id,
      this.teams,
      map,
      this.abortController,
      this.publisher,
      activeClients,
    )
    return raceAbort(this.abortController.signal, this.draftState.completedPromise)
  }

  /**
   * Returns the draft state if this match has one.
   */
  getDraftState(): DraftState | undefined {
    return this.draftState
  }
}

/** The reason to ban a player the game load failed on: they left, or their game failed to load. */
function loadBanReason(match: Match, userId: SbUserId): MatchmakingBanReason {
  return match.playersDisconnectedDuringLoad.has(userId) ? 'left' : 'failedToLoad'
}

/**
 * Determines the cause reported to the players of a match that fell apart after every player
 * accepted it. Only players marked for a ban are blamed for a failure, so a failure that marked
 * nobody is reported as an error.
 */
function getMatchCanceledReason(
  phase: MatchmakingMatchFailPhase,
  err: unknown,
  toBan: ReadonlyMap<SbUserId, MatchmakingBanReason>,
): MatchCanceledReason {
  if (
    phase === 'loading' &&
    err instanceof MatchmakingServiceError &&
    err.code === MatchmakingServiceErrorCode.LoadFailed &&
    isGameLoaderError(err.cause) &&
    err.cause.code === GameLoadErrorType.Timeout &&
    !err.cause.data.unloaded.length
  ) {
    return 'setupUnresolved'
  }

  if (!toBan.size) {
    return 'error'
  }

  if (
    phase === 'loading' &&
    err instanceof MatchmakingServiceError &&
    err.code === MatchmakingServiceErrorCode.LoadFailed &&
    isGameLoaderError(err.cause)
  ) {
    switch (err.cause.code) {
      case GameLoadErrorType.GameAnomaly:
        return 'gameAnomaly'
      case GameLoadErrorType.PlayerFailed:
        return 'playerFailedToLoad'
      case GameLoadErrorType.Timeout:
        return 'loadTimeout'
    }
  }

  return 'playerLeft'
}

interface QueueEntry {
  userId: SbUserId
  /** All matchmaking types this player is currently queued for. */
  types: Set<MatchmakingType>
  matchId?: string
  /**
   * Identifies this search to the Rust matchmaker, which names it in every match it forms from the
   * search. A match naming any other search was formed from one the player has since left.
   */
  searchId: string
  /**
   * Whether the Rust matchmaker has matched this search, which shows that it had the search queued
   * even if the queue request's response never arrived.
   */
  matchedByRust?: boolean
}

// Extra time that is added to the matchmaking accept time to account for latency in getting
// messages back and forth from clients
const ACCEPT_MATCH_LATENCY = 2000

/**
 * Returns the race a player plays in a mirror when they've asked to switch to their alternate race,
 * or `undefined` if they haven't asked or can't. Someone who asked for an alternate race without
 * picking one plays Random.
 */
function getAlternateRace(
  matchmakingType: MatchmakingType,
  race: RaceChar,
  preferenceData: Readonly<PreferenceData>,
): RaceChar | undefined {
  if (
    !getMatchmakingModeInfo(matchmakingType).supportsAlternateRace ||
    race === 'r' ||
    !('useAlternateRace' in preferenceData) ||
    preferenceData.useAlternateRace !== true
  ) {
    return undefined
  }
  const alternateRace = preferenceData.alternateRace ?? 'r'
  return alternateRace !== race ? alternateRace : undefined
}

/**
 * The rating a player queues with in a mode. In race-rated modes that's the rating of the race they
 * queued as, along with their alternate race's rating if they may switch to it, so the matchmaker
 * can judge a mirror by the races that would actually be played.
 */
function getQueueRating({
  mmr,
  race,
  preferenceData,
  raceRatings,
  now,
}: {
  mmr: Readonly<MatchmakingRating>
  race: RaceChar
  preferenceData: Readonly<PreferenceData>
  raceRatings: ReadonlyArray<RaceRating> | undefined
  now: Date
}): { rating: number; uncertainty: number; alternate?: RsAlternateRaceRating } {
  if (!hasRaceRatings(mmr.matchmakingType)) {
    return { rating: mmr.rating, uncertainty: mmr.uncertainty }
  }

  const ratings = raceRatings ?? []
  const main = getCurrentRaceRating(race, mmr, ratings, now)
  const alternateRace = getAlternateRace(mmr.matchmakingType, race, preferenceData)
  const alternate = alternateRace
    ? getCurrentRaceRating(alternateRace, mmr, ratings, now)
    : undefined
  return {
    rating: main.rating,
    uncertainty: matchmakingUncertainty(mmr, main),
    alternate:
      alternateRace && alternate
        ? {
            race: alternateRace,
            rating: alternate.rating,
            uncertainty: matchmakingUncertainty(mmr, alternate),
          }
        : undefined,
  }
}

/**
 * Retrieves each player's standing in `matchmakingType` for the loading screen: their division as
 * the ladder and profile show it, and their rating once they're out of placement matches (which is
 * when the profile starts showing it).
 *
 * In race-rated modes the rating is the one for the race the player is about to play, which is the
 * rating the match was made on. Showing their anchor race's rating instead would make every match
 * on another race look lopsided.
 */
async function getPlayerRanks(
  players: ReadonlyArray<{ userId: SbUserId; race: RaceChar }>,
  matchmakingType: MatchmakingType,
  season: MatchmakingSeason,
  now: Date,
): Promise<GamePlayerRank[]> {
  const userIds = players.map(p => p.userId)
  const mmrs = await getManyMatchmakingRatings(userIds, matchmakingType, season.id)
  const raceRatings = hasRaceRatings(matchmakingType)
    ? await withDbClient(client => getRaceRatings(client, userIds, matchmakingType, season.id))
    : undefined
  const races = new Map(players.map(p => [p.userId, p.race]))
  const divisionContext = getDivisionContext(now, season)
  return mmrs.map(mmr => {
    const race = races.get(mmr.userId)
    const rating =
      raceRatings && race
        ? getCurrentRaceRating(
            race,
            mmr,
            raceRatings.filter(r => r.userId === mmr.userId),
            now,
          ).rating
        : mmr.rating
    return {
      userId: mmr.userId,
      division: ladderPlayerToMatchmakingDivision(mmr, divisionContext),
      rating: mmr.lifetimeGames >= NUM_PLACEMENT_MATCHES ? rating : undefined,
    }
  })
}

/**
 * Selects a map for the given players and matchmaking type, based on the players' stored
 * matchmaking preferences and the current map pool.
 */
async function pickMap(
  matchmakingType: MatchmakingType,
  players: Immutable<MatchmakingPlayer[]>,
): Promise<MapInfo> {
  const currentMapPool = await getCurrentMapPool(matchmakingType)
  if (!currentMapPool) {
    throw new MatchmakingServiceError(
      MatchmakingServiceErrorCode.InvalidMapPool,
      "Map pool doesn't exist",
    )
  }

  const mapPool = computeMatchMapCandidates(
    getMatchmakingModeInfo(matchmakingType).mapSelectionStyle,
    currentMapPool.maps,
    players.map(p => p.mapSelections),
  )

  // For "pick" modes the matchmaker only forms matches whose players share a map, so this should be
  // non-empty; guard anyway (e.g. the map pool changed after the players queued) so we fail with a
  // clean service error rather than an unexpected throw from randomItem on an empty pool.
  if (!mapPool.size) {
    throw new MatchmakingServiceError(
      MatchmakingServiceErrorCode.InvalidMaps,
      'No valid map for the match',
    )
  }

  const chosenMapId = randomItem(Array.from(mapPool))
  const mapInfo = await getMapInfos([chosenMapId])

  if (!mapInfo.length) {
    throw new MatchmakingServiceError(
      MatchmakingServiceErrorCode.InvalidMaps,
      'Some (or all) of the maps not found',
    )
  }

  const chosenMap = mapInfo[0]

  return chosenMap
}

/** How often to poll server-rs for its process token while players are in queue. */
const PROCESS_TOKEN_POLL_INTERVAL_MS = 5000

/**
 * How many consecutive process-token fetch failures we tolerate before assuming server-rs has
 * restarted. A single failure is usually a transient hiccup and shouldn't eject the whole queue.
 */
const MAX_TOKEN_FETCH_FAILURES = 2

/**
 * How far back to look for a player's recent opponents when queuing, for the matchmaker's rematch
 * penalty. At the default 30-minute half-life an older game would count for almost nothing.
 */
const RECENT_OPPONENT_LOOKBACK_MS = 6 * 60 * 60 * 1000

/**
 * How long the identifiers of a started game's players are kept for if the game never reconciles.
 * The reconcile sweep forces every game's results a few hours after it starts, well within this.
 */
const STARTED_GAME_IDENTIFIERS_RETENTION_MS = 6 * 60 * 60 * 1000

interface StartedGameIdentifiers {
  /** When the game started, from the service's clock. */
  startedAt: number
  identifiers: Map<SbUserId, ReadonlyDeep<ClientIdentifierString[]>>
}

@singleton()
export class MatchmakingService {
  /** Full player data for players currently in the Rust queue. Keyed by userId. */
  private playerQueueData = new Map<SbUserId, PlayerQueueData>()
  /**
   * Requeue tickets for players who are in an in-progress Match (accept / draft / load).
   * Keyed by userId. Set when the match event arrives; cleared when match ends.
   */
  private requeueTickets = new Map<SbUserId, string>()
  private queueEntries = new Map<SbUserId, QueueEntry>()
  // Maps match ID -> Match
  private matches = new Map<string, Match>()
  /**
   * The client identifiers each player of a started game queued with, keyed by game ID and ordered
   * oldest first. Matchmaking forgets a player once their game starts, but a penalty for how they
   * played it can be issued at any point until it has reconciled.
   */
  private startedGames = new Map<string, StartedGameIdentifiers>()

  private lastKnownProcessToken: string | undefined
  private processTokenWatchdog: ReturnType<typeof setInterval> | undefined
  /** Consecutive process-token fetch failures; reset to 0 on any success. */
  private consecutiveTokenFailures = 0
  /**
   * The latest Rust queue request (queue, requeue or cancel) issued for each player, keyed by
   * userId. Each new request for a player waits for the previous one to settle: the Rust matchmaker
   * handles concurrent requests in no particular order, so a cancel could otherwise land ahead of an
   * earlier requeue (leaving a ghost queue entry) or after a later search's queue request (dropping
   * that search from Rust while it carries on here). Every request settles within the matchmaker
   * client's timeout, which bounds how long a hung one holds up the rest.
   */
  private rustQueueRequests = new Map<SbUserId, Promise<unknown>>()

  private queueSizeMetric = new Gauge({
    name: 'shieldbattery_matchmaker_queue_size',
    labelNames: ['matchmaking_type'],
    help: 'Current number of players in the matchmaking queue',
    collect: () => {
      // The queue itself lives in server-rs now, but Node tracks every searching player, so we can
      // report queue size from `queueEntries` (excluding players already placed in a match).
      const counts = new Map<MatchmakingType, number>()
      for (const entry of this.queueEntries.values()) {
        if (!entry.matchId) {
          // A player queued for multiple types counts toward each type's queue size.
          for (const type of entry.types) {
            counts.set(type, (counts.get(type) ?? 0) + 1)
          }
        }
      }
      this.queueSizeMetric.reset()
      for (const [type, count] of counts) {
        this.queueSizeMetric.labels(type).set(count)
      }
    },
  })

  private matchesRequestedMetric = new Counter({
    name: 'shieldbattery_matchmaker_matches_requested_total',
    labelNames: ['matchmaking_type', 'party_size'],
    help: 'Total number of matches requested',
  })
  private matchesFoundMetric = new Counter({
    name: 'shieldbattery_matchmaker_matches_found_total',
    labelNames: ['matchmaking_type'],
    help: 'Total number of matches found',
  })
  private matchRequestsCanceledMetric = new Counter({
    name: 'shieldbattery_matchmaker_match_requests_canceled_total',
    labelNames: ['matchmaking_type', 'party_size'],
    help: 'Total number of cancellations of match requests',
  })
  private matchSearchTimeMetric = new Histogram({
    name: 'shieldbattery_matchmaker_completion_seconds',
    labelNames: ['matchmaking_type', 'party_size', 'completion_type'],
    help: 'Duration of a matchmaking search in seconds',
    buckets: exponentialBuckets(1, 1.75, 20),
  })
  private matchLaunchedMetric = new Counter({
    name: 'shieldbattery_matchmaker_match_launched_total',
    labelNames: ['matchmaking_type'],
    help: 'Total number of formed matches that made it all the way to game load',
  })
  private matchFailedMetric = new Counter({
    name: 'shieldbattery_matchmaker_match_failed_total',
    // `phase` is where the match fell apart: 'accepting' (ready-up declines/timeouts/disconnects),
    // 'drafting' (race draft canceled), or 'loading' (game failed to load).
    labelNames: ['matchmaking_type', 'phase'],
    help: 'Total number of formed matches that failed before launching, by phase',
  })

  // Injecting this many is fine!
  // eslint-disable-next-line max-params
  constructor(
    private publisher: TypedPublisher<ReadonlyDeep<MatchmakingEvent>>,
    private userSocketsManager: UserSocketsManager,
    private clientSocketsManager: ClientSocketsManager,
    private matchmakingStatus: MatchmakingStatusService,
    private activityRegistry: GameplayActivityRegistry,
    private gameLoader: GameLoader,
    private matchmakingSeasonsService: MatchmakingSeasonsService,
    private clock: Clock,
    private userIdentifierManager: UserIdentifierManager,
    private matchmakingBanService: MatchmakingBanService,
    private restrictionService: RestrictionService,
    private redisSubscriber: RedisSubscriber,
    private gameServerRegionsService: GameServerRegionsService,
    private netcodeV2Service: NetcodeV2Service,
    private matchmakerClient: MatchmakerClient,
    private machineSupport: MachineSupportRegistry,
    private experimentService: ExperimentService,
    private userService: UserService,
  ) {
    this.userSocketsManager.on('newUser', userSockets => {
      userSockets.subscribe<MatchmakingEvent>(getMatchmakingUserPath(userSockets.userId), () => {
        const queueEntry = this.queueEntries.get(userSockets.userId)
        return {
          type: 'queueStatus',
          matchmaking: queueEntry ? { types: [...queueEntry.types] } : undefined,
        }
      })
    })

    this.redisSubscriber
      .subscribe('matchmaking', event => {
        this.handleRsMatchEvent(event)
      })
      .catch(err => logger.error({ err }, 'failed to subscribe to matchmaking'))

    // Admitting a match checks for a restriction too, so this only brings it forward: a player who
    // stays in a search they can no longer get a match from has nothing telling them so
    this.restrictionService.on('restricted', restrictions => {
      for (const { userId, kind } of restrictions) {
        if (kind !== RestrictionKind.Matchmaking) continue
        this.enforceExclusion(userId).catch(err => {
          logger.error({ err, userId }, 'error removing a restricted player from matchmaking')
        })
      }
    })
  }

  /**
   * Adds a user to the matchmaking queue as a solo player.
   */
  async find(
    userId: SbUserId,
    clientId: string,
    identifiers: ReadonlyArray<ClientIdentifierString>,
    allPreferences: MatchmakingPreferences[],
    clientPubkey: string,
    desiredRegion?: { region?: GameServerRegionId; rttMs?: number; regionManual?: boolean },
  ): Promise<void> {
    const clientSockets = this.getClientSocketsOrFail(userId, clientId)
    if (!this.machineSupport.isSupported(userId, clientId)) {
      throw new MatchmakingServiceError(
        MatchmakingServiceErrorCode.UnsupportedMachine,
        'Ranked play is not supported on this machine',
      )
    }
    await this.checkEmailVerification(userId)

    for (const pref of allPreferences) {
      if (!this.matchmakingStatus.isEnabled(pref.matchmakingType)) {
        throw new MatchmakingServiceError(
          MatchmakingServiceErrorCode.MatchmakingDisabled,
          'Matchmaking is currently disabled',
        )
      }
    }

    if (
      !this.activityRegistry.registerActiveClient(userId, clientSockets, {
        status: FriendActivityStatus.InQueue,
      })
    ) {
      throw new MatchmakingServiceError(
        MatchmakingServiceErrorCode.GameplayConflict,
        'User is already active in a gameplay activity',
      )
    }

    try {
      await this.queueSoloPlayer(
        userId,
        clientId,
        identifiers,
        allPreferences,
        clientPubkey,
        desiredRegion,
      )
    } catch (err) {
      // Clear out the activity registry for this user, since they didn't actually make it into the
      // queue
      this.activityRegistry.unregisterClientForUser(userId)
      throw err
    }
  }

  /**
   * Refuses users enrolled in the email verification experiment who haven't verified their email.
   * Users outside the experiment are never looked up. Enrolled users are read past the user cache,
   * which can lag behind a verification that just completed and would wrongly refuse them.
   */
  private async checkEmailVerification(userId: SbUserId): Promise<void> {
    if (!(await this.experimentService.isEnrolled(Experiment.RankedEmailVerification, userId))) {
      return
    }

    const { user } = await this.userService.getSelfUserInfo(userId, CacheBehavior.ForceRefresh)
    if (!user.emailVerified) {
      throw new MatchmakingServiceError(
        MatchmakingServiceErrorCode.EmailVerificationRequired,
        'A verified email address is required to search for a match',
      )
    }
  }

  /**
   * Helper that deals with actually putting a solo player into the queue. This should only be
   * called *after* the player's request has been validated and they've been registered as the
   * active gameplay client.
   */
  private async queueSoloPlayer(
    userId: SbUserId,
    clientId: string,
    identifiers: ReadonlyArray<ClientIdentifierString>,
    allPreferences: MatchmakingPreferences[],
    clientPubkey: string,
    desiredRegion?: { region?: GameServerRegionId; rttMs?: number; regionManual?: boolean },
  ): Promise<void> {
    const clientSockets = this.getClientSocketsOrFail(userId, clientId)
    const season = await this.matchmakingSeasonsService.getCurrentSeason()

    // Latency is an input to match-finding: the matchmaker estimates a candidate match's latency
    // from each player's chosen region and measured rtt to it (see `region`/`rttMs` below). The
    // client reports these when it queues; validate the region against the live region list and drop
    // it if it's unknown (the list can change between the client fetching it and queueing). An
    // absent or unknown region is tolerated — the player simply carries no latency signal. So is a
    // region with no rtt (an unmeasured manual pick): it still places the player's relay.
    const region = await this.resolveQueuedRegion(desiredRegion)

    const { ratings, raceRatings } = await this.retrieveMmrs(
      userId,
      allPreferences.map(pref => pref.matchmakingType),
      season,
      identifiers,
    )
    const now = new Date(this.clock.now())
    const recentOpponents = await this.retrieveRecentOpponents(
      userId,
      allPreferences.map(pref => pref.matchmakingType),
    )

    const typeDataEntries = allPreferences.map(pref => {
      const { matchmakingType: type, race, mapSelections, data: preferenceData } = pref
      const mmr = ratings.get(type)!
      const queueRating = getQueueRating({
        mmr,
        race,
        preferenceData,
        raceRatings: raceRatings.get(type),
        now,
      })
      const playerData = matchmakingRatingToPlayerData({
        mmr: { ...mmr, rating: queueRating.rating },
        race,
        mapSelections: mapSelections.slice(),
        preferenceData,
        identifiers,
      })
      return { type, race, queueRating, playerData }
    })

    const searchId = nanoid()
    const queueRequest: RsQueueRequest = {
      id: userId,
      searchId,
      modeRatings: typeDataEntries.map(d => ({
        mode: d.type,
        race: d.race,
        rating: d.queueRating.rating,
        uncertainty: d.queueRating.uncertainty,
        alternate: d.queueRating.alternate,
        // Only "pick" modes constrain matching on maps; the matchmaker uses these selections to
        // avoid pairing players who share no map. Veto/fixed modes send null.
        mapSelections:
          getMatchmakingModeInfo(d.type).mapSelectionStyle === 'pick'
            ? d.playerData.mapSelections.slice()
            : null,
        recentOpponents: recentOpponents.get(d.type) ?? [],
      })),
      // The matchmaker estimates a candidate match's latency from each player's chosen region and
      // measured rtt to it, plus a static region-to-region backbone table (see `match_latency` in
      // Rust). A player with no region contributes no latency signal (dev loopback / no configured
      // regions).
      region: region?.region,
      rttMs: region?.rttMs,
    }

    // Store the full player data and queue entry for use when the match event arrives from Rust.
    // Both must be set *before* queuing in Rust: the Rust search loop runs independently, so a
    // `matchFound` event can arrive as soon as the player is in the Rust queue — possibly while we're
    // still awaiting below. handleMatchFound needs the queue entry to already exist so it can set
    // `matchId`; otherwise the player ends up in a running match with no `matchId`, fails `accept()`
    // with `NoActiveMatch`, and gets banned for the resulting accept timeout.
    this.playerQueueData.set(userId, {
      userId,
      types: new Map(
        typeDataEntries.map(d => [d.type, { race: d.race, playerData: d.playerData }]),
      ),
      queuedAt: monotonicNow(),
      region,
      clientPubkey,
      queueRequest,
    })
    const queueEntry: QueueEntry = {
      types: new Set(typeDataEntries.map(d => d.type)),
      userId,
      searchId,
    }
    this.queueEntries.set(userId, queueEntry)

    // For the first queuer, fetch the process token as a baseline for the watchdog, then queue the
    // player in the Rust matchmaker with per-mode ratings. The token comes first so that a server-rs
    // restart between the two requests leaves a baseline from the old process, which the watchdog
    // then flags; the other order would baseline the new process and never notice that the queue
    // entry was lost with the old one.
    let result: Result<unknown, RsMatchmakerError> = Result.ok()
    if (this.lastKnownProcessToken === undefined) {
      const tokenResult = await this.matchmakerClient.getProcessToken()
      if (tokenResult.isOk()) {
        this.lastKnownProcessToken ??= tokenResult.value
      }
      result = tokenResult
    }
    if (result.isOk()) {
      result = await this.sequenceRustQueueRequest(userId, () => {
        if (this.queueEntries.get(userId) !== queueEntry) {
          // A search that ended before its turn to be queued is never sent, since whatever ended it
          // issued its cancel first
          return Promise.resolve(Result.ok())
        }
        if (queueEntry.matchId) {
          // A simulated match took the search before it was queued. The player isn't to be matched
          // while they're in it, and it puts them in the queue itself if they're requeued afterwards.
          return Promise.resolve(Result.ok())
        }
        return this.queuePlayerInRust(queueRequest)
      })
    }
    if (this.queueEntries.get(userId) !== queueEntry) {
      // The search was ended (canceled, disconnected, or removed) while it was being queued, and
      // whatever ended it has already cleaned up after it and any search that followed
      return
    }
    if (result.isError() && !queueEntry.matchedByRust) {
      this.playerQueueData.delete(userId)
      this.queueEntries.delete(userId)
      // The player may be in the Rust queue anyway (e.g. the queue request was handled but its
      // response was lost); best-effort cancel it so we don't leave a ghost entry behind.
      this.cancelPlayerInRust(userId, searchId).catch(err => {
        logger.error({ err, userId }, 'error canceling player in Rust matchmaker')
      })
      throw result.error
    }

    this.startProcessTokenWatchdog()
    this.subscribeUserToQueueUpdates(
      clientSockets,
      typeDataEntries.map(d => ({ matchmakingType: d.type, race: d.race })),
    )
    // We count a request against every queued mode. A player who queues for multiple modes and then
    // matches in one of them is pulled out of the Rust queue for *all* of their modes, but only the
    // matched mode records a completion (`handleMatchFound` below). The non-matched modes therefore
    // have a request with no corresponding completion, so per-mode `requested` will intentionally
    // exceed `found + canceled` by the number of superseded multiqueue searches. This is expected:
    // there's no meaningful per-mode terminal state to record for a search that was abandoned
    // because the player matched elsewhere.
    for (const d of typeDataEntries) {
      this.matchesRequestedMetric.labels(d.type, '1').inc()
    }
  }

  /**
   * Looks up the opponents from a player's recent games in each of `types`, for the matchmaker's
   * rematch penalty. A failed lookup queues the player without that history rather than failing
   * their search.
   */
  private async retrieveRecentOpponents(
    userId: SbUserId,
    types: ReadonlyArray<MatchmakingType>,
  ): Promise<Map<MatchmakingType, RsRecentOpponent[]>> {
    const now = this.clock.now()
    const byType = new Map<MatchmakingType, RsRecentOpponent[]>()
    try {
      const opponents = await getRecentMatchmakingOpponents(
        userId,
        types,
        new Date(now - RECENT_OPPONENT_LOOKBACK_MS),
      )
      for (const { matchmakingType, opponentId, gameStartTime } of opponents) {
        let list = byType.get(matchmakingType)
        if (!list) {
          list = []
          byType.set(matchmakingType, list)
        }
        list.push({
          userId: opponentId,
          secondsAgo: Math.max(0, (now - gameStartTime.getTime()) / 1000),
        })
      }
    } catch (err) {
      logger.error({ err, userId }, 'error looking up recent matchmaking opponents')
    }
    return byType
  }

  /**
   * Queues a player in the Rust matchmaker, recovering from an orphaned queue entry left behind by
   * a previous attempt (e.g. a Node restart that dropped local state, or a cancel that
   * failed). If Rust reports the player is already queued, we cancel the stale entry and retry once
   * — otherwise the player could never re-enter matchmaking until their ghost entry happened to get
   * matched.
   */
  private async queuePlayerInRust(
    request: RsQueueRequest,
  ): Promise<Result<void, RsMatchmakerError>> {
    const result = await this.matchmakerClient.queue(request)
    if (!(result.isError() && result.error.code === RsMatchmakerErrorCode.AlreadyInQueue)) {
      return result
    }

    logger.warn(
      { userId: request.id },
      'player already in Rust queue — canceling stale entry and retrying',
    )
    // Whichever search the stale entry is from, it isn't one the player is still in
    const cancelResult = await this.matchmakerClient.cancel(request.id)
    if (cancelResult.isError()) {
      return cancelResult
    }
    return await this.matchmakerClient.queue(request)
  }

  async cancel(userId: SbUserId): Promise<void> {
    const clientSockets = this.activityRegistry.getClientForUser(userId)
    if (!clientSockets || !this.queueEntries.has(userId)) {
      throw new MatchmakingServiceError(
        MatchmakingServiceErrorCode.NotInQueue,
        'User does not have an active matchmaking queue',
      )
    } else if (this.queueEntries.get(userId)?.matchId) {
      throw new MatchmakingServiceError(
        MatchmakingServiceErrorCode.MatchAlreadyStarting,
        'Match is already starting and cannot be canceled',
      )
    }

    this.removeClientFromMatchmaking(clientSockets, false)
  }

  /**
   * Finds a searching player a match whose other players are simulated and never accept it. The
   * player goes through the normal accept phase: if they accept, they're requeued once the match
   * falls apart, and if they don't, they get the usual accept-timeout ban. Simulated players are
   * never banned, and the match records no telemetry.
   *
   * @param matchmakingType The queued type to find the match in. Defaults to a random one.
   * @param opponentLeavesAfterMs If set, a simulated player leaves this long after the match is
   *   found, rather than letting the accept time run out.
   */
  async simulateMatchPop(
    userId: SbUserId,
    {
      matchmakingType,
      opponentLeavesAfterMs,
    }: { matchmakingType?: MatchmakingType; opponentLeavesAfterMs?: number } = {},
  ): Promise<void> {
    const entry = this.queueEntries.get(userId)
    const isSearching = () => this.queueEntries.get(userId) === entry && !entry?.matchId
    if (!entry || !isSearching()) {
      throw new MatchmakingServiceError(
        MatchmakingServiceErrorCode.NotInQueue,
        'User does not have an active matchmaking search',
      )
    }
    const type = matchmakingType ?? randomItem([...entry.types])
    const typeData = this.playerQueueData.get(userId)?.types.get(type)
    if (!typeData) {
      throw new MatchmakingServiceError(
        MatchmakingServiceErrorCode.NotInQueue,
        'User is not searching in that matchmaking type',
      )
    }

    // Admitting a real match drops an excluded player, so a simulated one isn't found for them
    // either
    if (await this.matchmakingBanService.isExcluded(userId)) {
      throw new MatchmakingServiceError(
        MatchmakingServiceErrorCode.UserBanned,
        'This account is currently banned from matchmaking',
      )
    }
    if (!isSearching()) return

    await this.cancelPlayerInRust(userId, entry.searchId)
    // The search may have ended, or the matchmaker found a real match, while that was in flight
    if (!isSearching()) return

    const player: MatchmakingPlayer = {
      ...typeData.playerData,
      interval: { low: typeData.playerData.rating, high: typeData.playerData.rating },
      searchIterations: 0,
    }
    const simulatedIds: SbUserId[] = []
    const simulatedPlayer = (): MatchmakingPlayer => {
      // Negative ids can't belong to a real user
      const id = makeSbUserId(-(simulatedIds.length + 1))
      simulatedIds.push(id)
      return { ...player, id, identifiers: [] }
    }
    const teamSize = TEAM_SIZES[type]
    const teamA = [player, ...Array.from({ length: teamSize - 1 }, simulatedPlayer)]
    const teamB = Array.from({ length: teamSize }, simulatedPlayer)

    const match = new Match(
      nanoid(),
      type,
      [teamA, teamB],
      undefined,
      undefined,
      this.publisher,
      new Set(simulatedIds),
    )
    this.matches.set(match.id, match)
    entry.matchId = match.id

    if (opponentLeavesAfterMs !== undefined) {
      const leaver = teamB[0].id
      const timer = setTimeout(() => match.registerDecline(leaver), opponentLeavesAfterMs)
      match.completion.then(() => clearTimeout(timer)).catch(swallowNonBuiltins)
    }

    this.runMatch(match.id).catch(swallowNonBuiltins)
  }

  /**
   * The client identifiers a user queued with, if they're currently searching or in a match.
   * Matchmaking only learns a client's identifiers when it queues, so a user who isn't in
   * matchmaking has none to give.
   */
  currentIdentifiers(userId: SbUserId): ReadonlyDeep<ClientIdentifierString[]> | undefined {
    const entry = this.queueEntries.get(userId)
    const match = entry?.matchId ? this.matches.get(entry.matchId) : undefined
    if (match) {
      for (const p of match.players()) {
        if (p.id === userId) return p.identifiers
      }
    }
    // Every type a player queues for carries the same identifiers, from the one queue request
    const [typeData] = this.playerQueueData.get(userId)?.types.values() ?? []
    return typeData?.playerData.identifiers
  }

  /**
   * Returns the client identifiers each player of a started matchmaking game queued with, keeping
   * them for later. Undefined for a game that isn't remembered: one that is still loading, didn't
   * come from matchmaking, was already taken, or started before a server restart.
   */
  getStartedGameIdentifiers(
    gameId: string,
  ): ReadonlyMap<SbUserId, ReadonlyDeep<ClientIdentifierString[]>> | undefined {
    return this.startedGames.get(gameId)?.identifiers
  }

  /**
   * Returns the client identifiers each player of a started matchmaking game queued with, and
   * forgets them. Undefined for a game that isn't remembered: one that is still loading, didn't come
   * from matchmaking, was already taken, or started before a server restart.
   */
  takeStartedGameIdentifiers(
    gameId: string,
  ): ReadonlyMap<SbUserId, ReadonlyDeep<ClientIdentifierString[]>> | undefined {
    const started = this.startedGames.get(gameId)
    this.startedGames.delete(gameId)
    return started?.identifiers
  }

  private rememberStartedGame(gameId: string, match: Match): void {
    const now = this.clock.now()
    for (const [id, started] of this.startedGames) {
      if (now - started.startedAt < STARTED_GAME_IDENTIFIERS_RETENTION_MS) break
      this.startedGames.delete(id)
    }

    this.startedGames.set(gameId, {
      startedAt: now,
      identifiers: new Map(Array.from(match.players(), p => [p.id, p.identifiers])),
    })
  }

  /**
   * Applies a lobby-violation penalty to the offender's live matchmaking state and tells them about
   * it. This is the only place the offender hears about their penalty: the match their violation
   * cancelled just removes them from it, telling them a penalty is pending.
   */
  async enforceLobbyViolationPenalty({
    gameId,
    userId,
    penalty,
  }: {
    gameId: string
    userId: SbUserId
    penalty: GamePenalty
  }): Promise<void> {
    // The violating match's own failure handling removes the offender from the queue; wait it out so
    // this neither races it nor treats the offender's place in it as a new search to cut short.
    for (;;) {
      const entry = this.queueEntries.get(userId)
      const match = entry?.matchId ? this.matches.get(entry.matchId) : undefined
      if (!match?.isLoadingGame(gameId)) break
      await match.completion
    }

    const queueRemoved =
      penalty === 'lossAndBan' ? await this.removeExcludedPlayer(userId, 'gameAnomaly') : false
    this.publishToUser(userId, { type: 'lobbyViolationPenalty', gameId, penalty, queueRemoved })
  }

  /**
   * Applies a matchmaking ban or restriction issued while the user may be searching or in a match
   * to their live matchmaking state, so it takes effect now rather than at their next search. Its
   * own notification is what explains it to them; their client is only told to put away the search
   * or match it ended.
   */
  async enforceExclusion(userId: SbUserId): Promise<void> {
    if (await this.removeExcludedPlayer(userId, 'playerLeft')) {
      this.publishToUser(userId, { type: 'removedByBan' })
    }
  }

  /**
   * Removes a user who is excluded from matchmaking from their live search, or from a match of
   * theirs that hasn't started playing, requeueing that match's other players. A game that is
   * already being played is left alone.
   *
   * @param bystanderReason What the other players in a match this ends are told caused it
   * @returns whether the user was removed from a search or match
   */
  private async removeExcludedPlayer(
    userId: SbUserId,
    bystanderReason: MatchCanceledReason,
  ): Promise<boolean> {
    if (!(await this.matchmakingBanService.isExcluded(userId))) {
      return false
    }

    const entry = this.queueEntries.get(userId)
    let removed = false
    if (entry?.matchId) {
      const match = this.matches.get(entry.matchId)
      if (match) {
        const loadingGameId = match.loadingGame
        if (loadingGameId && !this.gameLoader.cancelLoadingWithoutBlame(loadingGameId)) {
          // That game finished loading in the meantime, so it's being played and stays that way
          return false
        }
        if (match.forceOutExcludedPlayer(userId, bystanderReason)) {
          removed = true
          await match.completion
        }
      }
    }

    const queued = this.queueEntries.get(userId)
    if (queued && !queued.matchId) {
      const data = this.playerQueueData.get(userId)
      // The player can leave (and start something else) while the search is being removed, so the
      // registration is only released, or the search restored, if it's still the one they searched
      // with
      const client = this.activityRegistry.getClientForUser(userId)
      this.queueEntries.delete(userId)
      this.playerQueueData.delete(userId)
      try {
        await this.cancelPlayerInRust(userId, queued.searchId)
      } catch (err) {
        if (
          !this.queueEntries.has(userId) &&
          this.activityRegistry.getClientForUser(userId) === client
        ) {
          this.queueEntries.set(userId, queued)
          if (data) this.playerQueueData.set(userId, data)
        }
        throw err
      }
      if (this.activityRegistry.getClientForUser(userId) === client) {
        this.unregisterActivity(userId)
      }
      removed = true
    }

    return removed
  }

  /**
   * Accepts the match `matchId` for a player. Naming the match keeps an accept that arrives after
   * its match fell apart from readying the player up for whatever match they're in by then.
   */
  async accept(userId: SbUserId, matchId: string): Promise<void> {
    this.getPlayerMatch(userId, matchId).registerAccept(userId)
  }

  async updateProvisionalRace(userId: SbUserId, matchId: string, race: RaceChar): Promise<void> {
    this.getPlayerDraft(userId, matchId).updateProvisionalRace(userId, race)
  }

  async lockInPick(userId: SbUserId, matchId: string, race: RaceChar): Promise<void> {
    this.getPlayerDraft(userId, matchId).lockInPick(userId, race)
  }

  async sendDraftChatMessage(userId: SbUserId, matchId: string, message: string): Promise<void> {
    const draftState = this.getPlayerDraft(userId, matchId)

    const isChatRestricted = await this.restrictionService.isRestricted(
      userId,
      RestrictionKind.Chat,
    )
    if (isChatRestricted) {
      throw new MatchmakingServiceError(
        MatchmakingServiceErrorCode.UserChatRestricted,
        'User is chat restricted',
      )
    }

    await draftState.sendChatMessage(userId, message)
  }

  /**
   * Validates a client-reported desired region against the live region list. Returns the region
   * whenever it still exists, with whatever measured rtt came with it — a region with no rtt is
   * kept, since placement and region warming need only the region, and the player simply carries no
   * latency signal into matching. Returns undefined when no region was reported, or when the
   * reported one is no longer in the list: the list can change between the client fetching it and
   * queueing, so an unknown region degrades to no-region rather than rejecting the queue.
   */
  private async resolveQueuedRegion(desiredRegion?: {
    region?: GameServerRegionId
    rttMs?: number
    regionManual?: boolean
  }): Promise<QueuedPlayerRegion | undefined> {
    const region = desiredRegion?.region
    if (region === undefined) {
      return undefined
    }

    const regions = await this.gameServerRegionsService.getRegions()
    if (!regions.some(r => r.id === region)) {
      return undefined
    }

    return { region, rttMs: desiredRegion?.rttMs, manual: desiredRegion?.regionManual }
  }

  /**
   * Retrieves the user's MMR for each of the given matchmaking types, creating an initial rating for
   * any type they don't have one in yet, along with their race ratings in race-rated types. The
   * result has an entry for every requested type. Mode ratings in types without race ratings are
   * adjusted for inactivity.
   *
   * Everything runs on a single shared connection: a player can queue for every matchmaking type at
   * once, and taking a pool connection per type (plus more for the missing ones) can starve
   * unrelated requests.
   */
  private async retrieveMmrs(
    userId: SbUserId,
    types: ReadonlyArray<MatchmakingType>,
    season: MatchmakingSeason,
    identifiers: ReadonlyArray<ClientIdentifierString>,
  ): Promise<{
    ratings: Map<MatchmakingType, MatchmakingRating>
    raceRatings: Map<MatchmakingType, RaceRating[]>
  }> {
    const now = new Date(this.clock.now())
    const raceRatedTypes = types.filter(t => hasRaceRatings(t))
    const { ratings, raceRatings } = await withDbClient(async client => {
      const existing = new Map(
        (await getMatchmakingRatings(userId, types, season.id, client)).map(mmr => [
          mmr.matchmakingType,
          mmr,
        ]),
      )

      // Other accounts played from the same machine, used to seed a new rating from their history.
      // The lookup only depends on the identifiers, so it's done at most once and only if some type
      // actually needs a new rating.
      let sameUsers: SbUserId[] | undefined
      for (const type of types) {
        if (existing.has(type)) {
          continue
        }

        sameUsers ??= await this.userIdentifierManager.findUsersWithIdentifiers(identifiers, client)
        existing.set(
          type,
          await createInitialMatchmakingRating(userId, type, season, sameUsers, client),
        )
      }

      return {
        ratings: existing,
        raceRatings: await getRaceRatingsForUser(client, userId, raceRatedTypes, season.id),
      }
    })

    // A mode rating from before race ratings existed is split into race ratings the first time the
    // player queues with it. That's checked again under the row lock, since a game result for the
    // player may be doing the same.
    for (const type of raceRatedTypes) {
      if (!needsRaceRatingsFromHistory(ratings.get(type)!, raceRatings.get(type) ?? [])) {
        continue
      }
      const split = await transact(async client => {
        const [locked] = await getMatchmakingRatingsWithLock(client, [userId], type, season.id)
        const lockedRaceRatings = await getRaceRatings(client, [userId], type, season.id, {
          forUpdate: true,
        })
        return needsRaceRatingsFromHistory(locked, lockedRaceRatings)
          ? await createRaceRatingsFromHistory(client, locked, now)
          : { mmr: locked, ratings: lockedRaceRatings }
      })
      ratings.set(type, split.mmr)
      raceRatings.set(type, split.ratings)
    }

    // Race-rated modes queue on race ratings, which apply their own inactivity (including when a race
    // is seeded from the mode rating), so their mode ratings are left as stored.
    for (const [type, mmr] of ratings) {
      if (!hasRaceRatings(type)) {
        ratings.set(type, adjustMatchmakingRatingForInactivity(mmr, now))
      }
    }
    return { ratings, raceRatings }
  }

  private subscribeUserToQueueUpdates(
    clientSockets: ClientSocketsGroup,
    searchedTypes: Array<{ matchmakingType: MatchmakingType; race: RaceChar }>,
  ): void {
    clientSockets.subscribe<MatchmakingEvent>(
      getMatchmakingClientPath(clientSockets),
      () => ({
        type: 'startSearch',
        searchedTypes,
      }),
      sockets => this.removeClientFromMatchmaking(sockets, true),
    )
  }

  private async runMatch(matchId: string) {
    const match = this.matches.get(matchId)!
    let phase: MatchmakingMatchFailPhase = 'accepting'
    match.setPhase(phase)

    const activeClients = new Map<SbUserId, ClientSocketsGroup>()

    try {
      for (const p of match.players()) {
        if (match.isSimulatedPlayer(p.id)) continue
        const client = this.activityRegistry.getClientForUser(p.id)
        if (!client) {
          // Client disconnected before we got here
          // NOTE(tec27): `match.acceptStateChanged` will immediately throw after this (below)
          match.registerDecline(p.id)
          continue
        }
        activeClients.set(p.id, client)
        client.subscribe<MatchmakingEvent>(getMatchPath(match.id), sockets => {
          return {
            type: 'matchFound',
            matchId: match.id,
            matchmakingType: match.type,
            numPlayers: match.totalPlayers,
            acceptedPlayers: match.numAccepted,

            acceptTimeTotalMillis: MATCHMAKING_ACCEPT_MATCH_TIME_MS,
            acceptTimeLeftMillis: match.acceptTimeLeftMillis,

            hasAccepted: match.hasPlayerAccepted(sockets.userId),
          }
        })
      }

      // The map is picked while the players accept. A match whose map can't be picked can't launch,
      // so it falls apart as soon as that's known rather than once everyone has accepted it, and
      // nobody is blamed for it.
      const mapPromise = match.isSimulated ? undefined : pickMap(match.type, match.teams.flat())
      const mapFailure = mapPromise?.then(() => new Promise<never>(() => {}))
      // A match that falls apart for another reason stops waiting on its map, so a failure that
      // comes later has nothing left to fail
      mapFailure?.catch(swallowNonBuiltins)

      while (match.numAccepted < match.totalPlayers) {
        await (mapFailure
          ? Promise.race([match.acceptStateChanged, mapFailure])
          : match.acceptStateChanged)

        this.publishToMatch(match, {
          type: 'playerAccepted',
          acceptedPlayers: match.numAccepted,
        })
      }

      if (!mapPromise) {
        // Simulated players never accept, so a simulated match can only leave the loop above by
        // falling apart
        throw new Error('A simulated match cannot launch')
      }
      const mapInfo = await mapPromise
      match.signal.throwIfAborted()
      phase = 'drafting'
      match.setPhase(phase)
      await match.runDraft(activeClients, mapInfo)

      match.signal.throwIfAborted()
      phase = 'loading'
      match.setPhase(phase)
      const gameId = await this.doGameLoad(match, mapInfo)

      this.matchLaunchedMetric.labels(match.type).inc()

      // Record the matchmaker's formation decision keyed by the game it produced, so it can later be
      // joined to the game's actual outcome for calibration (the failed-to-start counterpart is
      // recorded in the catch below). Done here, only once `doGameLoad` has fully succeeded, so the
      // launch and failure inserts stay mutually exclusive by construction. Best-effort: a failure
      // here must not affect game flow.
      if (match.formation) {
        insertMatchmakingMatchFormation({
          gameId,
          matchmakingType: match.type,
          ...match.formation,
        }).catch(err => logger.error({ err }, 'error while logging matchmaking match formation'))
      }

      // Draft chat can't be sent once the game has launched, so the log is complete here.
      // Best-effort: a failure here must not affect game flow.
      insertMatchmakingDraftMessages(gameId, match.getDraftState()?.getChatLog() ?? []).catch(err =>
        logger.error({ err }, 'error while saving matchmaking draft messages'),
      )
    } catch (err: any) {
      if (!isAbortError(err) && !(err instanceof MatchmakingServiceError)) {
        logger.error({ err }, 'error while processing match')
      }

      // `phase` is the stage the match was in when it threw, so this records *where* formed matches
      // fall apart — `accepting` failures are the ready-up funnel dropouts.
      if (match.formation) {
        this.matchFailedMetric.labels(match.type, phase).inc()

        // Persist the formation decision for this failed-to-start match, mirroring the launch path
        // below so failed cohorts carry the same quality/win-prob/rating/latency inputs (keyed by the
        // phase it fell apart in, since there's no game id). Best-effort: a failure here must not
        // affect flow.
        insertMatchmakingMatchFormation({
          failPhase: phase,
          matchmakingType: match.type,
          ...match.formation,
        }).catch(err => logger.error({ err }, 'error while logging matchmaking match formation'))
      }

      // Players whose client went away during the load leave matchmaking with the match. With no
      // queue entry, the requeue below treats them like any other player who left.
      for (const id of match.playersDisconnectedDuringLoad) {
        if (this.matchQueueEntry(id, match)) {
          this.queueEntries.delete(id)
          this.unregisterActivity(id)
        }
      }

      const forcedOut = match.forcedOutPlayer
      if (forcedOut !== undefined) {
        // A ban or restriction issued outside this match makes this participant unavailable.
        // Failure/decline reports racing this cancellation must not turn it into additional
        // penalties for this roster.
        for (const player of match.players()) {
          const entry = this.matchQueueEntry(player.id, match)
          if (!entry) continue
          if (player.id === forcedOut.userId) {
            this.queueEntries.delete(player.id)
            this.unregisterActivity(player.id)
            continue
          }
          entry.matchId = undefined
          if (phase === 'drafting' || phase === 'loading') {
            this.publishToActiveClient(player.id, {
              type: phase === 'drafting' ? 'draftCancel' : 'cancelLoading',
              reason: forcedOut.bystanderReason,
            })
          }
          this.publishToActiveClient(player.id, { type: 'requeue' })
          const ticket = this.requeueTickets.get(player.id)
          this.requeueTickets.delete(player.id)
          if (ticket) this.requeuePlayerInRust(player.id, ticket)
        }
        return
      }

      const [toBan, toRequeue] = match.getBansAndRequeues()
      const reason = getMatchCanceledReason(phase, err, toBan)

      const matchPlayers = Array.from(match.players())

      for (const [id, banReason] of toBan) {
        if (match.isSimulatedPlayer(id)) continue
        // Someone who has already moved on to another search is left to it
        if (this.matchQueueEntry(id, match)) {
          this.queueEntries.delete(id)
          if (phase === 'accepting') {
            this.publishToActiveClient(id, {
              type: 'acceptTimeout',
            })
          } else if (phase === 'drafting') {
            this.publishToActiveClient(id, {
              type: 'draftCancel',
              reason,
            })
          } else if (phase === 'loading') {
            this.publishToActiveClient(id, {
              type: 'cancelLoading',
              reason,
              // The violation's penalty is applied, and announced, by `LobbyViolationService`
              penalty: reason === 'gameAnomaly' ? 'pending' : undefined,
            })
          }
          this.unregisterActivity(id)
        }

        const player = matchPlayers.find(p => p.id === id)
        if (!player) {
          logger.error(
            { err: new Error(`Tried to ban user ${id} but they were not in the match`) },
            'error processing matchmaking bans',
          )
          continue
        }
        // NOTE(tec27): We only ban the current identifiers and not all connected identifiers, to
        // reduce the potential risk of a user on a shared machine getting a ton of people banned
        // at once. We store the user ID alongside these anyway so at the very least this account
        // should always be hit by the ban.
        if (reason === 'gameAnomaly') {
          // A lobby violation's ban comes from its durable evidence, in `LobbyViolationService`
          continue
        }
        this.matchmakingBanService.banUser(player.id, player.identifiers, banReason).catch(err => {
          logger.error({ err }, 'error while issuing matchmaking ban to user')
        })
        // The ban service notifies them of the ban it issued, which reaches them even if they've
        // disconnected
      }

      for (const id of toRequeue) {
        const queueEntry = this.matchQueueEntry(id, match)
        if (!queueEntry) {
          // This client must have disconnected/left
          continue
        }

        queueEntry.matchId = undefined

        if (phase === 'drafting') {
          this.publishToActiveClient(id, {
            type: 'draftCancel',
            reason,
          })
        } else if (phase === 'loading') {
          this.publishToActiveClient(id, {
            type: 'cancelLoading',
            reason,
          })
        }

        this.publishToActiveClient(id, {
          type: 'requeue',
        })

        // Update queuedAt to current time (player is re-entering the queue)
        const existingData = this.playerQueueData.get(id)
        if (existingData) {
          existingData.queuedAt = monotonicNow()
        }

        if (match.isSimulated) {
          // The simulated match took the player out of the Rust queue itself, so there's no ticket
          if (existingData) {
            this.requeueSimulatedPlayer(id, existingData.queueRequest)
          }
          continue
        }

        const ticket = this.requeueTickets.get(id)
        this.requeueTickets.delete(id)

        if (!ticket) {
          logger.error({ userId: id }, 'no requeue ticket found for player — cannot requeue')
          continue
        }

        this.requeuePlayerInRust(id, ticket)
      }
    } finally {
      for (const client of activeClients.values()) {
        client.unsubscribe(getMatchPath(match.id))
      }
      this.matches.delete(match.id)

      // Clean up player data for matched players who are no longer queued
      for (const p of match.players()) {
        if (!this.queueEntries.has(p.id)) {
          this.playerQueueData.delete(p.id)
          this.requeueTickets.delete(p.id)
        }
      }
      match.complete()
    }
  }

  private async doGameLoad(match: Match, mapInfo: MapInfo) {
    /**
     * Each participant paired with the race they'll actually play, grouped into the game's teams.
     * The shapes the game loader, the game process and the persisted game config each need are all
     * derived from this below.
     */
    let playersInTeams: Array<Array<{ userId: SbUserId; race: RaceChar }>>
    const players = Array.from(match.players())
    const clients: ClientSocketsGroup[] = []
    let declined = false
    for (const p of players) {
      const client = this.activityRegistry.getClientForUser(p.id)
      if (!client) {
        match.registerDecline(p.id)
        declined = true
      } else {
        clients.push(client)
      }
    }
    if (declined) {
      throw new MatchmakingServiceError(
        MatchmakingServiceErrorCode.ClientDisconnected,
        'client disconnected before game load',
      )
    }

    if (match.type === MatchmakingType.Match1v1 || match.type === MatchmakingType.Match1v1Fastest) {
      const firstPlayer = players[0]
      // NOTE(tec27): alternate race selection is not available for random users. We block this
      // from being set elsewhere, but ignore it here just in case
      const playersHaveSameRace =
        firstPlayer.race !== 'r' && players.every(p => p.race === firstPlayer.race)
      if (playersHaveSameRace && players.every(p => p.preferenceData.useAlternateRace === true)) {
        // All players have the same race and all of them want to use an alternate race: one of
        // them plays their alternate race, leaving the other on their main race. The matchmaker
        // picks the switch that makes the closer match from the players' race ratings; a match it
        // didn't pick a switch for (such as a simulated one) picks at random.
        const chosenIndex = players.findIndex(p => p.id === match.alternateRaceUserId)
        const switchingIndex = chosenIndex >= 0 ? chosenIndex : randomInt(0, players.length)
        playersInTeams = [
          players.map((p, i) => ({
            userId: p.id,
            // `alternateRace` is optional in stored preferences, so someone who asked for one
            // without picking it plays random.
            race: (i === switchingIndex ? p.preferenceData.alternateRace : p.race) ?? 'r',
          })),
        ]
      } else if (
        playersHaveSameRace &&
        players.some(p => p.preferenceData.useAlternateRace === true)
      ) {
        // All players have the same main race and one of them wants to use an alternate race
        playersInTeams = [
          players.map(p => ({
            userId: p.id,
            race:
              (p.preferenceData.useAlternateRace ? p.preferenceData.alternateRace : p.race) ?? 'r',
          })),
        ]
      } else {
        // No alternate race selection, so everyone gets their selected race
        playersInTeams = [players.map(p => ({ userId: p.id, race: p.race }))]
      }
    } else {
      // For team modes, use draft results if available, otherwise use original race selections
      const draftState = match.getDraftState()
      const finalRaces = draftState?.getFinalRaces()

      playersInTeams = match.teams.map(team =>
        team.map(p => ({
          userId: p.id,
          race: finalRaces?.get(p.id) ?? p.race,
        })),
      )
    }

    // Matchmaking games are always plain human players on a non-UMS map, so the UMS-only fields BW
    // needs are their neutral values: `playerId` is unused outside UMS (BW takes the slot's index
    // in this list), and 6 is the BW slot type id for a regular player.
    const playerInfos: PlayerInfo[] = playersInTeams.flatMap((team, teamId) =>
      team.map(p => ({
        id: nanoid(),
        userId: p.userId,
        race: p.race,
        playerId: 0,
        teamId,
        type: SlotType.Human,
        typeId: 6,
      })),
    )
    const teams: GameConfigPlayer[][] = playersInTeams.map(team =>
      team.map(p => ({ id: p.userId, race: p.race, isComputer: false })),
    )

    // Carry each player's queued home region, measured round-trip time, and netcode v2 public key
    // through to the game loader. Region is forwarded to the coordinator to place the player's
    // relay and was validated against the live region list when they queued; a player with no
    // recorded region is placed region-blind. rtt is combined with every other player's region/rtt
    // to estimate the session's worst pairwise latency. Whether the region was hand-picked rides
    // along for the game's netcode diagnostics only. The pubkey was submitted when the player
    // queued and is required for every human slot of a multi-human (netcode v2) game — a missing
    // one fails the load fast.
    const gameLoadPlayers: GameLoadPlayer[] = playersInTeams.flat().map(p => ({
      userId: p.userId,
      isObserver: false,
      region: this.playerQueueData.get(p.userId)?.region?.region,
      rttMs: this.playerQueueData.get(p.userId)?.region?.rttMs,
      regionManual: this.playerQueueData.get(p.userId)?.region?.manual,
      netcodeV2Pubkey: this.playerQueueData.get(p.userId)?.clientPubkey,
    }))

    const chosenMap = mapInfo

    let gameSourceExtra: MatchmakingExtra
    switch (match.type) {
      case MatchmakingType.Match1v1:
      case MatchmakingType.Match1v1Fastest:
        gameSourceExtra = {
          type: match.type,
        }
        break
      case MatchmakingType.Match2v2:
        gameSourceExtra = {
          type: match.type,
          // Every player queues alone, so each is their own party in this stored game config
          parties: Array.from(match.players(), p => [p.id]),
        }
        break
      case MatchmakingType.Match2v2Bgh:
      case MatchmakingType.Match2v2Hunters:
      case MatchmakingType.Match2v2Fastest:
      case MatchmakingType.Match3v3Bgh:
      case MatchmakingType.Match3v3Hunters:
      case MatchmakingType.Match3v3Fastest:
        gameSourceExtra = {
          type: match.type,
        }
        break
      default:
        gameSourceExtra = assertUnreachable(match.type)
    }

    let gameType: GameType
    let gameSubType: number
    switch (match.type) {
      case MatchmakingType.Match1v1:
      case MatchmakingType.Match1v1Fastest:
        gameType = GameType.OneVsOne
        gameSubType = 0
        break
      case MatchmakingType.Match2v2:
      case MatchmakingType.Match2v2Bgh:
      case MatchmakingType.Match2v2Hunters:
      case MatchmakingType.Match2v2Fastest:
      case MatchmakingType.Match3v3Bgh:
      case MatchmakingType.Match3v3Hunters:
      case MatchmakingType.Match3v3Fastest:
        gameType = GameType.TopVsBottom
        gameSubType = TEAM_SIZES[match.type]
        break
      default:
        gameType = assertUnreachable(match.type)
        gameSubType = 0
    }

    const gameConfig: GameConfig = {
      gameType,
      gameSubType,
      gameSource: GameSource.Matchmaking,
      gameSourceExtra,
      teams,
      lockedAlliances: true,
    }

    // Ranks are only shown on the loading screen, so failing to look them up doesn't stop the load
    const ranks = await this.matchmakingSeasonsService
      .getCurrentSeason()
      .then(season =>
        getPlayerRanks(playersInTeams.flat(), match.type, season, new Date(this.clock.now())),
      )
      .catch(err => {
        logger.error({ err }, 'failed to retrieve player ranks for the loading screen')
        return undefined
      })

    for (const client of clients) {
      this.publishToActiveClient(client.userId, { type: 'matchReady' })
    }

    const loadResult = await this.gameLoader.loadGame({
      players: gameLoadPlayers,
      playerInfos,
      mapId: chosenMap.id,
      gameConfig,
      ranks,
      signal: match.signal,
      onGameRegistered: gameId => match.setLoadingGameId(gameId),
    })

    if (loadResult.isError()) {
      if (loadResult.error.code === GameLoadErrorType.Timeout) {
        for (const user of loadResult.error.data.unloaded) {
          match.markForBan(user, loadBanReason(match, user))
        }
      } else if (loadResult.error.code === GameLoadErrorType.PlayerFailed) {
        const userId = loadResult.error.data.userId
        match.markForBan(userId, loadBanReason(match, userId))
      } else if (loadResult.error.code === GameLoadErrorType.GameAnomaly) {
        // The lobby violation flow issues its own penalty; the mark only identifies who to cancel
        match.markForBan(loadResult.error.data.userId, 'failedToLoad')
      }

      throw new MatchmakingServiceError(
        MatchmakingServiceErrorCode.LoadFailed,
        'Game load failed',
        { cause: loadResult.error },
      )
    }

    this.rememberStartedGame(loadResult.value.gameId, match)
    for (const player of match.players()) {
      // Someone who has already moved on to another search is left to it
      if (!this.matchQueueEntry(player.id, match)) continue
      this.queueEntries.delete(player.id)
      this.publishToActiveClient(player.id, { type: 'gameStarted' })
      this.unregisterActivity(player.id)
    }

    return loadResult.value.gameId
  }

  private handleRsMatchEvent(message: PublishedMatchmakingMessage): void {
    if (message.type === 'matchFound') {
      this.handleMatchFound(message.data).catch(err => {
        logger.error({ err }, 'failed to admit proposed matchmaking roster')
      })
    }
  }

  private async handleMatchFound(event: MatchFoundMessage): Promise<void> {
    const allEntries = [...event.teamA, ...event.teamB]
    // Only the search the match was formed from, while it's still waiting for a match, can take this
    // one. The entry of a player who is already in a match outlives it if they're requeued, so they're
    // left out here rather than compared by identity after the exclusion check.
    const expected = new Map(
      allEntries.map(p => {
        const userId = makeSbUserId(p.id)
        const entry = this.queueEntries.get(userId)
        return [
          userId,
          entry?.searchId === p.searchId && !entry.matchId ? entry : undefined,
        ] as const
      }),
    )
    let excluded: Set<SbUserId>
    try {
      excluded = await this.matchmakingBanService.findExcludedUsers([...expected.keys()])
    } catch (err) {
      // An unavailable exclusion check cannot authorize a match or assign blame. Return each
      // still-current search to Rust; a later proposal can retry admission when the database is
      // available.
      for (const player of allEntries) {
        const id = makeSbUserId(player.id)
        const entry = this.queueEntries.get(id)
        if (entry && entry === expected.get(id) && !entry.matchId) {
          this.requeuePlayerInRust(id, player.ticket)
        }
      }
      logger.error({ err }, 'could not check proposed matchmaking roster for excluded players')
      return
    }
    let rosterChanged = false
    for (const [id, oldEntry] of expected) {
      const entry = this.queueEntries.get(id)
      if (!entry || entry !== oldEntry || entry.matchId) rosterChanged = true
    }
    if (excluded.size || rosterChanged) {
      for (const player of allEntries) {
        const id = makeSbUserId(player.id)
        const entry = this.queueEntries.get(id)
        if (!entry || entry !== expected.get(id) || entry.matchId) continue
        if (excluded.has(id)) {
          this.queueEntries.delete(id)
          this.playerQueueData.delete(id)
          this.requeueTickets.delete(id)
          this.unregisterActivity(id)
        } else {
          this.requeuePlayerInRust(id, player.ticket)
        }
      }
      return
    }

    const buildTeam = (entries: Array<{ id: number; ticket: string }>): MatchmakingPlayer[] => {
      return entries.flatMap(entry => {
        const userId = makeSbUserId(entry.id)
        const data = this.playerQueueData.get(userId)
        if (!data) {
          logger.warn({ userId }, 'received match event for player with no queue data')
          return []
        }
        // Use the player data for the matched mode specifically
        const typeData = data.types.get(event.mode)
        if (!typeData) {
          logger.warn(
            { userId, mode: event.mode },
            'received match event for mode not in player queue data',
          )
          return []
        }
        return [
          {
            ...typeData.playerData,
            interval: { low: typeData.playerData.rating, high: typeData.playerData.rating },
            searchIterations: 0,
          } satisfies MatchmakingPlayer,
        ]
      })
    }

    const teamA = buildTeam(event.teamA)
    const teamB = buildTeam(event.teamB)

    if (
      !teamA.length ||
      !teamB.length ||
      teamA.length !== event.teamA.length ||
      teamB.length !== event.teamB.length
    ) {
      // At least one player's queue data is gone (e.g. they canceled in the tiny window before this
      // event arrived), so we can't form this match. Players who still have valid queue data are
      // innocent: Rust already removed them from its queue when it formed the match, so we requeue
      // them with the ticket from this event rather than ejecting them with an error.
      for (const entry of allEntries) {
        const userId = makeSbUserId(entry.id)
        if (this.playerQueueData.has(userId) && this.queueEntries.has(userId)) {
          this.requeuePlayerInRust(userId, entry.ticket)
        } else {
          this.playerQueueData.delete(userId)
          this.requeueTickets.delete(userId)
          this.queueEntries.delete(userId)
          // Only surface an error if the player still looks active. A player who cleanly
          // canceled/disconnected into this race window already had their activity unregistered, so
          // telling them "matchmaking failed" would be a spurious dialog after a normal cancel.
          if (this.activityRegistry.getClientForUser(userId)) {
            this.unregisterActivity(userId)
            this.publishToUser(userId, { type: 'matchmakingServiceError' })
          }
        }
      }
      logger.error({ event }, 'received match event with missing player data — match dropped')
      return
    }

    // Store requeue tickets before starting the match
    for (const entry of allEntries) {
      const userId = makeSbUserId(entry.id)
      this.requeueTickets.set(userId, entry.ticket)
    }

    const matchInfo = new Match(
      nanoid(),
      event.mode,
      [teamA, teamB],
      {
        quality: event.quality,
        skillVariance: event.skillVariance,
        ratingVarianceMultiplier: event.ratingVarianceMultiplier,
        winProbability: event.winProbability,
        teamARating: event.teamARating,
        teamBRating: event.teamBRating,
        teamAUserIds: teamA.map(p => p.id),
        teamBUserIds: teamB.map(p => p.id),
        teamAPlayerRatings: teamA.map(p => p.rating),
        teamBPlayerRatings: teamB.map(p => p.rating),
        maxLatency: event.maxLatency,
        rematchPenalty: event.rematchPenalty,
      },
      event.alternateRaceUserId !== undefined &&
        [...teamA, ...teamB].some(p => p.id === event.alternateRaceUserId)
        ? event.alternateRaceUserId
        : undefined,
      this.publisher,
    )
    this.matches.set(matchInfo.id, matchInfo)

    for (const p of matchInfo.players()) {
      const queueEntry = this.queueEntries.get(p.id)
      if (queueEntry) {
        queueEntry.matchId = matchInfo.id
        queueEntry.matchedByRust = true
      }
    }

    // Log matchmaking completion metrics. Only the matched mode (`event.mode`) gets a completion;
    // any other modes the player was queued for are abandoned without one — see the note where
    // `matchesRequestedMetric` is incremented in `queueSoloPlayer`.
    const completionTime = new Date(this.clock.now())
    for (const p of matchInfo.players()) {
      const data = this.playerQueueData.get(p.id)
      const searchTimeMillis = data ? monotonicNow() - data.queuedAt : 0
      insertMatchmakingCompletion({
        userId: p.id,
        matchmakingType: event.mode,
        completionType: MatchmakingCompletionType.Found,
        searchTimeMillis,
        completionTime,
        rating: data?.types.get(event.mode)?.playerData.rating,
      }).catch(err => logger.error({ err }, 'error while logging matchmaking completion'))

      // `party_size` is always 1 since every player queues alone; the label is kept so the metric's
      // existing series continue
      this.matchSearchTimeMetric
        .labels(event.mode, '1', MatchmakingCompletionType.Found)
        .observe(searchTimeMillis / 1000)
    }
    this.matchesFoundMetric.labels(event.mode).inc()

    // Give the matched players' relays time to start during acceptance and any draft.
    const regions = new Set<GameServerRegionId>()
    for (const player of matchInfo.players()) {
      const region = this.playerQueueData.get(player.id)?.region
      if (region) {
        regions.add(region.region)
      }
    }
    if (regions.size > 0) {
      this.netcodeV2Service.warmRegions([...regions])
    }

    this.runMatch(matchInfo.id).catch(swallowNonBuiltins)
  }

  private startProcessTokenWatchdog(): void {
    if (this.processTokenWatchdog) return
    this.processTokenWatchdog = setInterval(() => {
      this.checkProcessToken().catch(swallowNonBuiltins)
    }, PROCESS_TOKEN_POLL_INTERVAL_MS)
  }

  private stopProcessTokenWatchdog(): void {
    if (this.processTokenWatchdog) {
      clearInterval(this.processTokenWatchdog)
      this.processTokenWatchdog = undefined
    }
    // Clear the baseline so the next queued player refetches it. Otherwise a server-rs restart
    // during an idle period (e.g. a routine deploy) would leave us comparing against a token from
    // the previous process, falsely flagging the next queuer as a restart victim.
    this.lastKnownProcessToken = undefined
    this.consecutiveTokenFailures = 0
  }

  private async checkProcessToken(): Promise<void> {
    if (this.playerQueueData.size === 0) {
      this.stopProcessTokenWatchdog()
      return
    }

    const tokenResult = await this.matchmakerClient.getProcessToken()
    if (tokenResult.isError()) {
      this.consecutiveTokenFailures += 1
      if (this.consecutiveTokenFailures < MAX_TOKEN_FETCH_FAILURES) {
        // A single failed fetch is usually a transient hiccup — don't eject everyone over it.
        logger.warn(
          { err: tokenResult.error },
          'failed to fetch Rust matchmaker process token — will retry',
        )
        return
      }
      logger.error(
        { err: tokenResult.error },
        'failed to fetch Rust matchmaker process token repeatedly — assuming restart',
      )
      this.consecutiveTokenFailures = 0
      this.lastKnownProcessToken = undefined
      this.handleRsRestart(this.getSearchingPlayerIds())
      return
    }

    const token = tokenResult.value
    this.consecutiveTokenFailures = 0

    if (this.lastKnownProcessToken !== undefined && token !== this.lastKnownProcessToken) {
      // Adopt the new process as our baseline before ejecting searching players, so players who get
      // matched/requeued afterwards are compared against the correct (current) process.
      this.lastKnownProcessToken = token
      this.handleRsRestart(this.getSearchingPlayerIds())
    } else {
      this.lastKnownProcessToken = token
    }
  }

  /**
   * Returns the userIds of players who are currently *searching* (queued in Rust but not yet placed
   * in a match). Players who already have a `matchId` run their match independently of the Rust
   * queue, so a server-rs restart must not touch them — doing so would delete their queue entry,
   * make `accept()` throw `NoActiveMatch`, and ultimately ban them for an accept timeout they could
   * not have avoided.
   */
  private getSearchingPlayerIds(): SbUserId[] {
    const ids: SbUserId[] = []
    for (const [userId, entry] of this.queueEntries) {
      if (!entry.matchId) {
        ids.push(userId)
      }
    }
    return ids
  }

  private handleRsRestart(userIds: SbUserId[]): void {
    if (userIds.length === 0) {
      return
    }
    logger.warn({ userIds }, 'Rust matchmaker restart detected — surfacing failure')
    for (const userId of userIds) {
      const searchId = this.queueEntries.get(userId)?.searchId
      this.playerQueueData.delete(userId)
      this.requeueTickets.delete(userId)
      this.queueEntries.delete(userId)
      this.unregisterActivity(userId)
      this.publishToUser(userId, { type: 'matchmakingServiceError' })

      // Best-effort removal from the Rust queue. On a genuine restart this 404s (the new process
      // never knew the player), but if we reached here via a false positive — e.g. a stale token
      // baseline — the player really is still queued, and skipping this would leave a ghost entry
      // that fails all their future `find()`s with `alreadyInQueue`.
      this.sequenceRustQueueRequest(userId, () => this.matchmakerClient.cancel(userId, searchId))
        .then(result => {
          if (result.isError()) {
            logger.error(
              { err: result.error, userId },
              'failed to cancel player in Rust matchmaker after restart',
            )
          }
        })
        .catch(swallowNonBuiltins)
    }
  }

  /**
   * Re-queues a player in the Rust matchmaker after a match they were placed in failed to start,
   * using the ticket the matchmaker issued with that match.
   */
  private requeuePlayerInRust(userId: SbUserId, ticket: string): void {
    this.trackRequeue(
      userId,
      this.sequenceRustQueueRequest(userId, () => this.matchmakerClient.requeue(ticket)),
    )
  }

  /** Puts a player back in the Rust queue after a simulated match, which issues no ticket. */
  private requeueSimulatedPlayer(userId: SbUserId, request: RsQueueRequest): void {
    this.trackRequeue(
      userId,
      this.sequenceRustQueueRequest(userId, () => this.queuePlayerInRust(request)),
    )
  }

  /**
   * Handles the result of a requeue. A failure is treated as a server-rs restart and surfaces a
   * matchmaking error to the player, unless they've already left the search it was for.
   */
  private trackRequeue(userId: SbUserId, requeue: Promise<Result<void, RsMatchmakerError>>): void {
    const entry = this.queueEntries.get(userId)
    requeue
      .then(result => {
        if (result.isError()) {
          // A stale ticket is the expected signal that server-rs restarted; anything else is a real
          // failure worth logging. Either way the player can't be requeued, so surface a restart.
          if (result.error.code !== RsMatchmakerErrorCode.StaleTicket) {
            logger.error(
              { err: result.error, userId },
              'failed to requeue player in Rust matchmaker',
            )
          }
          // A player who has since canceled, been ejected, or been matched has no search to eject,
          // and the search or match they've moved on to isn't this requeue's to end
          if (entry && this.queueEntries.get(userId) === entry && !entry.matchId) {
            this.handleRsRestart([userId])
          }
        }
      })
      .catch(swallowNonBuiltins)
  }

  /**
   * Sends a Rust queue request for a player once every earlier one for them has settled (see
   * `rustQueueRequests`).
   */
  private sequenceRustQueueRequest<T>(userId: SbUserId, request: () => Promise<T>): Promise<T> {
    const previous = this.rustQueueRequests.get(userId) ?? Promise.resolve()
    const result = previous.then(request)
    const settled = result.then(
      () => {},
      () => {},
    )
    this.rustQueueRequests.set(userId, settled)
    settled
      .finally(() => {
        if (this.rustQueueRequests.get(userId) === settled) {
          this.rustQueueRequests.delete(userId)
        }
      })
      .catch(swallowNonBuiltins)
    return result
  }

  /**
   * Removes a player's search from the Rust matchmaker queue, after any earlier request for them.
   * Only an entry for that search is removed, so even a removal that times out and lands later
   * can't take out the player's next search.
   */
  private async cancelPlayerInRust(userId: SbUserId, searchId: string): Promise<void> {
    const result = await this.sequenceRustQueueRequest(userId, () =>
      this.matchmakerClient.cancel(userId, searchId),
    )
    if (result.isError()) {
      throw result.error
    }
  }

  /** The match `matchId`, if the player is in it. Any other match the player is in isn't returned. */
  private getPlayerMatch(userId: SbUserId, matchId: string): Match {
    const match =
      this.queueEntries.get(userId)?.matchId === matchId ? this.matches.get(matchId) : undefined
    if (!match) {
      throw new MatchmakingServiceError(
        MatchmakingServiceErrorCode.NoActiveMatch,
        'No active match found',
      )
    }
    return match
  }

  /** The draft of the match `matchId`, if the player is in that match and it's being drafted. */
  private getPlayerDraft(userId: SbUserId, matchId: string): DraftState {
    const draftState = this.getPlayerMatch(userId, matchId).getDraftState()
    if (!draftState) {
      throw new MatchmakingServiceError(
        MatchmakingServiceErrorCode.NoActiveDraft,
        'No active draft found',
      )
    }
    return draftState
  }

  /** A player's queue entry, if it still belongs to `match` rather than to a later search. */
  private matchQueueEntry(userId: SbUserId, match: Match): QueueEntry | undefined {
    const entry = this.queueEntries.get(userId)
    return entry?.matchId === match.id ? entry : undefined
  }

  private unregisterActivity(userId: SbUserId) {
    const activeClient = this.activityRegistry.getClientForUser(userId)
    this.activityRegistry.unregisterClientForUser(userId)
    this.publishToUser(userId, {
      type: 'queueStatus',
      matchmaking: undefined,
    })

    activeClient?.unsubscribe(getMatchmakingClientPath(activeClient))
  }

  private removeClientFromMatchmaking(client: ClientSocketsGroup, isDisconnect = true) {
    // NOTE(2Pac): Client can leave, i.e. disconnect, while searching, accepting, drafting, or
    // while loading
    const entry = this.queueEntries.get(client.userId)
    const loadingMatch = entry?.matchId ? this.matches.get(entry.matchId) : undefined
    if (loadingMatch?.isLoading) {
      // Once the game is loading, the game client's own connection to its relay is what matters,
      // so the load carries on and its relay evidence decides whether this player is at fault for
      // any failure. The match keeps the player until it ends, so they can't start another search
      // that its cleanup would then tear down.
      loadingMatch.markDisconnectedDuringLoad(client.userId)
      return
    }

    const toUnregister = [client.userId]
    // If we didn't find an entry, this client wasn't actually in matchmaking (probably already
    // got removed just before this)
    if (entry) {
      this.queueEntries.delete(client.userId)

      if (!entry.matchId) {
        // Player is still searching — remove from Rust queue
        const data = this.playerQueueData.get(client.userId)
        this.playerQueueData.delete(client.userId)

        this.cancelPlayerInRust(client.userId, entry.searchId).catch(err => {
          logger.error({ err, userId: client.userId }, 'error canceling player in Rust matchmaker')
        })

        if (data) {
          const searchTimeMillis = monotonicNow() - data.queuedAt
          const completionTime = new Date(this.clock.now())
          const completionType = isDisconnect
            ? MatchmakingCompletionType.Disconnect
            : MatchmakingCompletionType.Cancel

          for (const [type, typeData] of data.types) {
            insertMatchmakingCompletion({
              userId: client.userId,
              matchmakingType: type,
              completionType,
              searchTimeMillis,
              completionTime,
              rating: typeData.playerData.rating,
            }).catch(err => logger.error({ err }, 'error while logging matchmaking completion'))

            this.matchSearchTimeMetric
              .labels(type, '1', completionType)
              .observe(searchTimeMillis / 1000)
            this.matchRequestsCanceledMetric.labels(type, '1').inc()
          }
        }
      } else {
        // Player is in a match — they are already removed from Rust queue. Decline the match.
        this.matches.get(entry.matchId)?.registerDecline(client.userId)
      }
    }

    for (const userId of toUnregister) {
      this.unregisterActivity(userId)
    }
  }

  private getUserSocketsOrFail(userId: SbUserId): UserSocketsGroup {
    const userSockets = this.userSocketsManager.getById(userId)
    if (!userSockets) {
      throw new MatchmakingServiceError(MatchmakingServiceErrorCode.UserOffline, 'User is offline')
    }

    return userSockets
  }

  private getClientSocketsOrFail(userId: SbUserId, clientId: string): ClientSocketsGroup {
    const clientSockets = this.clientSocketsManager.getById(userId, clientId)
    if (!clientSockets) {
      throw new MatchmakingServiceError(
        MatchmakingServiceErrorCode.UserOffline,
        'Client could not be found',
      )
    }
    if (clientSockets.clientType !== 'electron') {
      throw new MatchmakingServiceError(MatchmakingServiceErrorCode.InvalidClient, 'Invalid client')
    }

    return clientSockets
  }

  private publishToUser(userId: SbUserId, data?: ReadonlyDeep<MatchmakingEvent>) {
    this.publisher.publish(getMatchmakingUserPath(userId), data)
  }

  private publishToActiveClient(userId: SbUserId, data?: ReadonlyDeep<MatchmakingEvent>): boolean {
    const client = this.activityRegistry.getClientForUser(userId)
    if (client) {
      this.publisher.publish(getMatchmakingClientPath(client), data)
      return true
    } else {
      return false
    }
  }

  private publishToMatch(match: Match, data?: ReadonlyDeep<MatchmakingEvent>) {
    this.publisher.publish(getMatchPath(match.id), data)
  }
}
