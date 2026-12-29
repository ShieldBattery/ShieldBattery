import { GameServerRegionId } from '../game-server-regions'
import { SbUserId } from '../users/sb-user-id'

/**
 * One relay endpoint a game client can dial, plus the TLS material to trust it. Relays use direct
 * IPs (no public CA), so the relay's leaf certificate is pinned: the server hands it to the app
 * alongside the session token, and the app forwards it to the game process.
 *
 * Field names match the game process's `NetcodeV2Relay` (game/src/app_messages.rs).
 */
export interface NetcodeV2RelayInfo {
  /**
   * The coordinator's numeric id for this relay. Carried through so the game process can name the
   * relay it believes dead when it asks the coordinator to re-home a session off it.
   */
  relayId: number
  /**
   * Every address the relay can be dialed at, as `ip:port` (IPv6 bracketed), in the relay's
   * preference order: both families on its preferred port, then on any extra port (e.g. UDP/443 for
   * networks that filter the primary one). Never empty. The game races them with a stagger that
   * favors earlier entries.
   */
  addrs: string[]
  /** TLS server name checked against the certificate the relay presents. */
  serverName: string
  /** base64 (standard, padded) of the relay's leaf certificate in DER form. */
  cert: string
}

/**
 * One entry of a session's slot roster: which user occupies a rally-point2 slot. The full roster
 * lets the game process map every player's slot to the network id they're assigned during join.
 */
export interface NetcodeV2RosterEntry {
  slot: number
  userId: SbUserId
  /**
   * The rally-point2 relay this slot was homed on at session create: either its `slot_homes`
   * override, or the session's `home_relay` for every slot without one. A peer's later re-home
   * isn't reflected here — re-homing is per-client-group and not observable by other clients — so
   * this is create-time truth, not live state.
   */
  homeRelayId: number
  /**
   * The game-server region this slot requested at session create, if any. Present only on the
   * receiving player's own entry: a region names where a player physically is, and the handoff
   * reaches clients before the game starts, so other players' entries deliberately omit it (their
   * relays are identified only by the opaque `homeRelayId`). The coordinator doesn't echo back
   * which region a slot actually ended up served from, so a slot whose requested region had no
   * live relay still reports that requested region here even though `homeRelayId` points
   * elsewhere.
   */
  homeRegion?: GameServerRegionId
}

/**
 * The server-provided part of a netcode v2 session handoff for one player: their signed session
 * token, the relay to dial, and the full slot roster. The Electron app combines this with the
 * per-session private key it generated locally (which never leaves the user's machine) to build
 * the complete setup message for the game process.
 */
export interface NetcodeV2ServerSetup {
  /** base64 (standard, padded) of this player's coordinator-signed session token. */
  token: string
  homeRelay: NetcodeV2RelayInfo
  roster: NetcodeV2RosterEntry[]
  /**
   * The turn pipe depth to start the session at. The relay's buffer law starts every session at
   * its tenant's configured minimum and only broadcasts a `BufferDirective` when that computed
   * depth changes, so a client that seeds its own hardcoded default instead of this value can sit
   * one turn ahead of the relay indefinitely if the session never needs to grow past the minimum.
   * Seeding from this value keeps the two in agreement from the first turn.
   */
  initialBufferTurns: number
  /**
   * base64 (standard, padded) of the exact public key the server embedded in this player's session
   * token. A player can submit more than one public key before a game launches (double-click join,
   * a UI retry each generate a fresh per-session keypair), so the app can hold several outstanding
   * private keys at once; this field tells it which one the server actually used, so it merges in
   * the matching private key rather than assuming its most recently generated one. Optional so an
   * older server (or app) that predates this field still interoperates -- an app with only one
   * outstanding keypair has nothing to disambiguate anyway.
   */
  clientPubkey?: string
  /**
   * Whether the session rolls back instead of running lockstep. Every client in the session gets
   * the same value and must run in that mode: a rollback client strips native sync commands and
   * reports state hashes instead, which a lockstep session would treat as a desync. Optional so an
   * older server that predates the field still interoperates (as lockstep).
   */
  rollback?: boolean
}

/**
 * The complete netcode v2 launch handoff the Electron app sends to the game process: the server
 * setup plus the locally-generated per-session private key.
 *
 * Field names match the game process's `NetcodeV2Setup` (game/src/app_messages.rs).
 */
export interface NetcodeV2Setup extends NetcodeV2ServerSetup {
  /** base64 (standard, padded) of the PKCS#8 v2 Ed25519 private key for this session. */
  clientPrivateKey: string
}

/**
 * Request body the game process POSTs to `/api/1/games/:gameId/netcode-rehome` when its home relay
 * looks dead and it needs the server to re-home the session. Authenticated exactly like the results
 * and replay submissions: the caller proves it owns the slot by presenting the per-(game, user)
 * `resultCode` the server minted, so no separate credential is needed.
 */
export interface NetcodeV2RehomeRequest {
  userId: SbUserId
  resultCode: string
  /** The coordinator's numeric id for the relay the client believes is dead (its current home). */
  deadRelayId: number
}

/**
 * The server's answer to a re-home request, relayed from the coordinator. `stay` means the named
 * relay is actually still live (keep retrying it); `unavailable` means no relay can take the session
 * over yet; `newTarget` carries the replacement relay to dial (as the standard `NetcodeV2RelayInfo`
 * descriptor, pinned cert included).
 */
export type NetcodeV2RehomeResponse =
  | { decision: 'stay' }
  | { decision: 'unavailable' }
  | { decision: 'newTarget'; relay: NetcodeV2RelayInfo }

/**
 * One relay's stored flight-recorder blob, as listed by the coordinator's `POST /flight/blobs`.
 * The admin flight-recording tool uses `relayId` to name the blob for a follow-up fetch, and
 * cross-references it with the `relayId`s in a game's `netcode_v2_relays` history to identify
 * which relay(s) served the session.
 */
export interface NetcodeV2FlightBlobInfo {
  relayId: number
  /**
   * Whether the blob is stored in the pinned (desynced-session) retention class — true means the
   * game this recording covers desynced.
   */
  pinned: boolean
  /**
   * The stored blob's size in bytes — the *compressed* size at rest, not the size of the JSON a
   * download returns.
   */
  size: number
  /** When the blob was stored, unix-epoch milliseconds. */
  lastModifiedMs: number
}

/** Response body for `GET /games/:gameId/flight-recordings`. */
export interface NetcodeV2FlightBlobsResponse {
  blobs: NetcodeV2FlightBlobInfo[]
}

/**
 * One relay-serving-history event appended to `games.netcode_v2_relays`: either the relay(s) that
 * served a session from creation, or a later rehome that moved the group to a replacement.
 * Discriminated by `kind`; new variants can be added without a version bump since each row carries
 * its own shape.
 */
export interface NetcodeV2HomeRelayEvent {
  kind: 'home'
  relayId: number
  relayAddr: string
  /**
   * The coordinator's region id for this relay (e.g. `"us-east"`), if it had one recorded. Absent
   * for an untagged relay, a coordinator with no region catalog, or an event recorded before this
   * field existed.
   */
  region?: string
  /**
   * The session slots homed on this relay at create. Lets the debug view show where each slot was
   * actually served from, which differs from its requested region when that region had no live
   * relay. Empty for a primary home every slot's override moved off of. Absent on events recorded
   * before this field existed; for those, a game with a single home event had every slot on it.
   */
  slots?: number[]
  /** Unix ms when this event was recorded. */
  at: number
}

export interface NetcodeV2RehomeRelayEvent {
  kind: 'rehome'
  deadRelayId: number
  newRelayId: number
  newRelayAddr: string
  /**
   * The coordinator's region id for `newRelayId` (e.g. `"us-east"`), if it had one recorded. Absent
   * for an untagged relay, a coordinator with no region catalog, or an event recorded before this
   * field existed.
   */
  newRelayRegion?: string
  /** Unix ms when this event was recorded. */
  at: number
}

export type NetcodeV2RelayEvent = NetcodeV2HomeRelayEvent | NetcodeV2RehomeRelayEvent

/**
 * What one session slot's player *asked for* at queue/join time, recorded once per slot in
 * `games.netcode_v2_requested_regions`. Distinct from the relay-serving history
 * ({@link NetcodeV2RelayEvent}), which records where the session was actually served from: a
 * requested region with no live relay is served elsewhere, and only this record shows the gap. An
 * entry carrying no region is itself signal — that player queued region-blind.
 */
export interface NetcodeV2RequestedRegion {
  slot: number
  userId: SbUserId
  /** Whether this slot watches rather than plays. */
  observer: boolean
  /** Server-authorized development mode, snapshotted for this player's game session. */
  developmentClient?: boolean
  /** The game-server region this player asked to be homed in, absent if they reported none. */
  region?: GameServerRegionId
  /**
   * The player's measured round-trip time (ms) to `region`. Absent when nothing measured it, which a
   * manual pick allows — the region is still requested, it just carries no latency signal.
   */
  rttMs?: number
  /**
   * Whether `region` came from the player's manual server-region setting rather than the auto
   * (lowest-RTT) resolution. Present only alongside `region`, and absent even then when the client
   * didn't report how the pick was made.
   */
  manual?: boolean
}

/**
 * How a player's rally-point2 slot departed a game: a graceful quit vs. an unclean drop
 * (disconnect/crash/force-quit).
 */
export type DepartureKind = 'left' | 'dropped'

/**
 * A departed slot's retained result report, embedded directly in its departure notice. The relay
 * keeps whatever result payload it recorded for that slot (if any) and carries it into the
 * departure record, so a departure is atomic terminal truth for its slot: left/dropped, and here
 * is the result -- or there provably never was one. Same payload/arrival/frame shape as
 * `NetcodeV2ResultNotification`'s own fields, and redundant with any earlier standalone `result`
 * event for the same slot (both the fast path at the victory dialog and this embedded copy can
 * deliver the same report), so ingesting it twice is expected and harmless.
 */
export interface NetcodeV2EmbeddedResult {
  /** base64 of the reporting client's serialized result report JSON, opaque to the relay. */
  payload: string
  /** Unix ms when the relay's connection to the reporting client received the report. */
  arrivalMs: number
  /** The relay's local lockstep frame at arrival, if known. */
  sessionFrame?: number
  /** The reporting slot's last stamped frame, if known. */
  slotFrame?: number
}

/**
 * A mid-game player departure webhook body, POSTed by the rally-point2 coordinator to the app
 * server (as one variant of `NetcodeV2GameEvent`) when a relay decides a player's slot has
 * permanently left a session.
 *
 * `externalId`/`externalRef` are the correlation ids the app server attached at session create
 * (the game's `gameId` and the player's `SbUserId`, respectively) and the coordinator echoes back
 * so the notification is self-describing.
 */
export interface NetcodeV2DepartureNotification {
  event: 'departure'
  tenant: string
  session: number
  /** The `gameId` this session was created for, if the coordinator still has it on record. */
  externalId?: string
  slot: number
  /** The departed player's `SbUserId`, stringified, if the coordinator still has it on record. */
  externalRef?: string
  kind: DepartureKind
  /** The raw BW `pending_leave_reason` value the relay mapped `kind` from; carried for debugging. */
  reason: number
  /** The relay's leave ordering/telemetry sequence number for this session. */
  leaveSeq: number
  /** The departed slot's retained result, if the relay ever recorded one for it. */
  result?: NetcodeV2EmbeddedResult
}

/** One slot the relay observed diverging from the majority sync-checksum lineage. */
export interface NetcodeV2DivergedSlot {
  slot: number
  /** The diverged player's `SbUserId`, stringified, if the coordinator still has it on record. */
  externalRef?: string
}

/**
 * A mid-game desync webhook body, POSTed by the rally-point2 coordinator to the app server (as one
 * variant of `NetcodeV2GameEvent`) when the authority relay's sync-checksum comparator sees a
 * slot's `0x37` sync command diverge from the agreeing majority.
 *
 * `diverged` is empty exactly when `noMajority` is true — the relay deliberately doesn't guess
 * "who's wrong" when there's no strict majority to trust (1v1, or an even split).
 */
export interface NetcodeV2DesyncNotification {
  event: 'desync'
  tenant: string
  session: number
  /** The `gameId` this session was created for, if the coordinator still has it on record. */
  externalId?: string
  /**
   * The per-slot sync ordinal (count of `0x37` commands) the comparator disagreed on, or in a
   * rollback session, the step whose state hash reports it judged.
   */
  syncOrdinal: number
  /** The closest observed `game_frame_count`, for human-meaningful correlation, if known. */
  gameFrame?: number
  /** Unix ms when the relay detected the divergence. */
  detectedAtMs: number
  /** True when no strict majority of compared slots agreed (1v1, or an even split) — undecidable. */
  noMajority: boolean
  /** The diverged minority's slots, empty when `noMajority` is true. */
  diverged: NetcodeV2DivergedSlot[]
  /**
   * In a rollback session, the slots that kept sending turns without the state hash report they
   * owed for the step. At fault like the diverged minority. Absent when empty, and always outside
   * rollback sessions.
   */
  missing?: NetcodeV2DivergedSlot[]
}

/**
 * A game result report webhook body, POSTed by the rally-point2 coordinator to the app server (as
 * one variant of `NetcodeV2GameEvent`) when a relay forwards a client's result report. The report
 * itself is the game client's `RawGameResultsReport` JSON, carried as opaque base64 bytes — rp2
 * never parses it, only relays it.
 *
 * `externalId`/`externalRef` are the correlation ids the app server attached at session create
 * (the game's `gameId` and the reporting player's `SbUserId`, respectively) and the coordinator
 * echoes back so the notification is self-describing.
 */
export interface NetcodeV2ResultNotification {
  event: 'result'
  tenant: string
  session: number
  /** The `gameId` this session was created for, if the coordinator still has it on record. */
  externalId?: string
  slot: number
  /** The reporting player's `SbUserId`, stringified, if the coordinator still has it on record. */
  externalRef?: string
  /** base64 of the reporting client's serialized result report JSON, opaque to the relay. */
  payload: string
  /** Unix ms when the relay's connection to the reporting client received the report. */
  arrivalMs: number
  /** The relay's local lockstep frame at arrival, if known. */
  sessionFrame?: number
  /** The reporting slot's last stamped frame, if known. */
  slotFrame?: number
}

/**
 * The rally-point2 coordinator's final notice for a session, POSTed once every relay that served
 * it has torn down its state. Webhook dispatch is serialized per session, so ingesting this event
 * guarantees every other notice for the session was already delivered or permanently exhausted --
 * nothing for it is still in flight. SB force-reconciles the game immediately on ingest, with
 * whatever evidence has landed, which covers a slot whose result and departure notices were both
 * lost.
 */
export interface NetcodeV2SessionClosedNotification {
  event: 'sessionClosed'
  tenant: string
  session: number
  /** The `gameId` this session was created for, if the coordinator still has it on record. */
  externalId?: string
}

export type NetcodeV2EvidenceInterruption =
  | 'no_answer'
  | 'timeout'
  | 'connection_closed'
  | 'connection_replaced'
  | 'slot_departed'
  | 'revoked'
  | 'session_retired'
  | 'silent_slot'
  | 'desync_evicted'
  | 'lagging_slot'
  | 'lobby_violation'
  | 'stream_closed'

export interface NetcodeV2EvidenceObservation {
  /** Zero or absent for admission; otherwise the periodic challenge ID within this connection. */
  sampleId?: number
  /** Standard padded base64 of the connection's 32-byte identifier. */
  connectionId: string
  sequence: number
  assignmentRevision: number
  verdict: 'missing' | 'unknown_key' | 'invalid' | 'valid'
  /** Why a periodic observation is missing; absent for admission and older relays. */
  interruption?: NetcodeV2EvidenceInterruption
  keyId?: number
  /** Opaque standard padded base64; empty unless the verdict is valid. */
  body: string
}

/** An observation received during gameplay; it does not report a connection or load transition. */
export interface NetcodeV2SlotEvidenceNotification {
  event: 'slotEvidence'
  tenant: string
  session: number
  externalId?: string
  slot: number
  externalRef?: string
  observedAtMs: number
  historical?: boolean
  /** Cumulative failures for the slot; shared by its retained first and latest failures. */
  failureCount?: number
  evidence: NetcodeV2EvidenceObservation
}

export interface NetcodeV2SlotEvidence {
  slot: number
  /** Relay observation time; absent when an older coordinator did not retain it. */
  observedAtMs?: number
  historical?: boolean
  /** Cumulative failures for the slot; take the maximum across entries, never their sum. */
  failureCount?: number
  observation: NetcodeV2EvidenceObservation
}

/**
 * A slot-connected webhook body, POSTed by the rally-point2 coordinator to the app server (as one
 * variant of `NetcodeV2GameEvent`) when a home relay activates that slot's link. The
 * first connection is always reported; later reconnects also report retained observations when
 * available, with `resumed` identifying a re-established link.
 *
 * This is the app server's evidence that a player's client got as far as reaching the relay, which
 * is what lets a load that never finishes name the slots that never did.
 *
 * `externalId`/`externalRef` are the correlation ids the app server attached at session create
 * (the game's `gameId` and the player's `SbUserId`, respectively) and the coordinator echoes back
 * so the notification is self-describing.
 */
export interface NetcodeV2SlotConnectedNotification {
  event: 'slotConnected'
  tenant: string
  session: number
  /** The `gameId` this session was created for, if the coordinator still has it on record. */
  externalId?: string
  slot: number
  /** The connecting player's `SbUserId`, stringified, if the coordinator still has it on record. */
  externalRef?: string
  /** Whether this activation re-established a link the slot had already held once. */
  resumed: boolean
  /** Unix ms when the relay activated this slot's link. */
  connectedAtMs: number
  /** The IP address the slot's link comes from, if the relay reported one. */
  clientAddr?: string
  evidence?: NetcodeV2EvidenceObservation
}

/**
 * A session-start webhook body, POSTed by the rally-point2 coordinator to the app server (as one
 * variant of `NetcodeV2GameEvent`) once every expected slot is connected and the authority relay
 * has issued the session-start directive to the games. It says the session as a whole was released
 * to run; whether any individual slot's game loop then began is carried per-slot by
 * {@link NetcodeV2SlotStartedNotification}.
 */
export interface NetcodeV2SessionStartedNotification {
  event: 'sessionStarted'
  tenant: string
  session: number
  /** The `gameId` this session was created for, if the coordinator still has it on record. */
  externalId?: string
  /** Unix ms when the authority relay issued the session-start directive. */
  startedAtMs: number
  /** The turn pipe depth the session was released at, if the coordinator recorded one. */
  initialBufferTurns?: number
}

/**
 * A slot-start webhook body, POSTed by the rally-point2 coordinator to the app server (as one
 * variant of `NetcodeV2GameEvent`) when a slot's client sends its `GameStarted` control frame over
 * the relay — that slot's game loop is running. For a networked game this is what the app
 * server treats as the player having finished loading; the client's own status report to the
 * server is not, since a client that never reached the relay can't be distinguished from one that
 * did by asking the client.
 *
 * `externalId`/`externalRef` are the correlation ids the app server attached at session create
 * (the game's `gameId` and the player's `SbUserId`, respectively) and the coordinator echoes back
 * so the notification is self-describing.
 */
export interface NetcodeV2SlotStartedNotification {
  event: 'slotStarted'
  tenant: string
  session: number
  /** The `gameId` this session was created for, if the coordinator still has it on record. */
  externalId?: string
  slot: number
  /** The starting player's `SbUserId`, stringified, if the coordinator still has it on record. */
  externalRef?: string
  /** Unix ms when the relay's connection to this slot received the start frame. */
  arrivalMs: number
  /** The relay's local lockstep frame at arrival, if known. */
  sessionFrame?: number
  /** The starting slot's last stamped frame, if known. */
  slotFrame?: number
}

/**
 * A home relay evicted this slot for sending a lobby command its session's lobby policy doesn't
 * admit, before the slot started its game.
 */
export interface NetcodeV2LobbyViolationNotification {
  event: 'lobbyViolation'
  tenant: string
  session: number
  externalId?: string
  slot: number
  externalRef?: string
  arrivalMs: number
}

/**
 * The rally-point2 coordinator's game notification webhook body — a slot connect, session start,
 * slot start, lobby violation, departure, desync, result, or sessionClosed event, discriminated by
 * `event`. POSTed to `POST /webhooks/netcode-v2/game-events`.
 */
export type NetcodeV2GameEvent =
  | NetcodeV2SlotEvidenceNotification
  | NetcodeV2LobbyViolationNotification
  | NetcodeV2SlotConnectedNotification
  | NetcodeV2SessionStartedNotification
  | NetcodeV2SlotStartedNotification
  | NetcodeV2DepartureNotification
  | NetcodeV2DesyncNotification
  | NetcodeV2ResultNotification
  | NetcodeV2SessionClosedNotification
