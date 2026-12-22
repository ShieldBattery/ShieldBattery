import {
  FailGoal,
  MomentMark,
  PassGoal,
  ScenarioArea,
  ScenarioAttempt,
  ScenarioControlledBy,
  ScenarioMoment,
  ScenarioRecordingEnd,
  ScenarioRetreat,
  ScenarioVision,
} from '../sandbox/scenario'
import { SbUserId } from '../users/sb-user-id'

/**
 * Debug-only introspection into the state of a running game process. This surface only exists in
 * debug game builds (compiled out of release builds via `#[cfg(debug_assertions)]`) and is only
 * wired up on the app side in dev app sessions (`isDev`). A query sent to a build that doesn't
 * support it never gets a reply, so callers must expect it to time out.
 */

/** One session-roster slot's network turn state, as tracked by the game process. */
export interface GameTurnSlotSnapshot {
  /** The rally-point2 slot number. */
  slot: number
  userId: SbUserId
  /** The BW storm id this slot has been mapped to, or null if it hasn't joined yet. */
  stormId: number | null
  /** Whether this slot gates step readiness (false after a synced leave). */
  required: boolean
  /** Depth of the inbound turn FIFO for this slot. */
  queuedTurns: number
  /** Whether a turn from this slot is present in the current dispatch buffers. */
  hasDispatch: boolean
}

/** One chat line the game process has rendered, recorded at injection time. */
export interface GameChatLogEntry {
  /** The player id the message was attributed to (0-7). */
  senderGameId: number
  /** The message text as injected (already truncated to the classic chat record's capacity). */
  text: string
  /** Whether this client authored the message, as opposed to receiving it from a peer. */
  own: boolean
}

/**
 * This client's own connection state within a {@link GameDisconnectView}. Driven only by the real
 * self-link signal, never by a guess from the remote roster's behavior: an unconfirmed stall (even
 * one covering every remaining remote participant, as in a 1v1 the instant the lone opponent drops)
 * is exactly as likely to be their link as ours, so it is never asserted as a self-connection
 * problem — it shows as a per-peer 'stall' row instead.
 */
export type GameDisconnectSelfState =
  /** Our link is fine; any rows are about peers. */
  | 'ok'
  /** The relay confirmed our own link is down; the driver auto-reconnects. */
  | 'reconnecting'
  /** Our link is down for good; the notice offers to leave the game. */
  | 'disconnected'
  /** The relay evicted us for a desync; the notice says so and offers to leave the game. */
  | 'desynced'

/** Which disconnect tier a {@link GameDisconnectRow} is in. */
export type GameDisconnectTier =
  /** The sim is blocked on this player, but the relay hasn't confirmed a link death — no drop. */
  | 'stall'
  /** The relay confirmed this player's link is down; the drop unlocks past the threshold. */
  | 'confirmed'

/** One row of the in-game disconnect overlay, as the game process derives it. */
export interface GameDisconnectRow {
  /** The rally-point2 slot this row is about; the target of a manual drop. */
  slot: number
  userId: SbUserId
  tier: GameDisconnectTier
  /** How long the condition has run, in whole seconds (confirmed-disconnect wait, or sustained stall). */
  elapsedSeconds: number
  /** Whether the manual drop is available (a confirmed row past the unlock threshold, ~45s). */
  dropUnlocked: boolean
  /** Whether a drop was requested for this slot within the recent acknowledgement window. */
  dropRequested: boolean
}

/** What the survivor disconnect overlay is showing, as tracked by the game process. */
export interface GameDisconnectView {
  selfState: GameDisconnectSelfState
  /** One entry per blocking or relay-confirmed remote player; empty while `selfState` owns the notice. */
  rows: GameDisconnectRow[]
}

/** One remote slot's row of the in-game network-stats (`/netstat`) overlay. */
export interface GameNetStatRow {
  /** The rally-point2 slot this row is about. */
  slot: number
  userId: SbUserId
  /** Milliseconds since this slot's most recent turn arrived, or null if none has yet. */
  lastTurnAgeMs: number | null
  /** The slot's EWMA inter-arrival interval in milliseconds, or null before two turns arrived. */
  ewmaIntervalMs: number | null
  /** The largest inter-arrival gap in the recent (~60s) window, in milliseconds. */
  maxGapMs: number
  /** Milliseconds the sim spent blocked on this slot in the recent (~60s) window. */
  recentStallMs: number
  /** Milliseconds the sim spent blocked on this slot over the whole game so far. */
  lifetimeStallMs: number
  /** How many distinct stall episodes this slot has caused. */
  episodeCount: number
}

/**
 * A compact read of the in-game network-stats (`/netstat`) overlay, as tracked by the game process.
 * Present whether or not the overlay is drawn, so a headless agent can read the stats without a
 * screenshot.
 */
export interface GameNetStatsView {
  /** Whether the overlay is currently toggled on. */
  visible: boolean
  /** The latency buffer depth (in turns) currently in force. */
  bufferTurns: number
  /** How many times the buffer depth has changed since the game started. */
  bufferChangeCount: number
  /** Whether this client's own relay link is currently up. */
  linkUp: boolean
  /** How many times the own link has gone down since the game started. */
  linkDownCount: number
  /** One entry per remote roster slot with a storm mapping. */
  rows: GameNetStatRow[]
}

/** A snapshot of a game process's network turn transport state, if a session is live. */
export interface GameTurnStateSnapshot {
  /** The rally-point2 slot of the local player. */
  localSlot: number
  /** The current latency buffer, in turns. */
  latencyTurns: number
  /** The number of local turns currently in flight. */
  outstandingTurns: number
  /** One entry per session-roster slot. */
  slots: GameTurnSlotSnapshot[]
  /**
   * The last chat lines this client has rendered, oldest first. Optional so a still-running older
   * DLL that predates this field doesn't fail to deserialize.
   */
  chatLog?: GameChatLogEntry[]
  /**
   * What the disconnect overlay is showing. Optional so a still-running older DLL that predates this
   * field doesn't fail to deserialize.
   */
  disconnect?: GameDisconnectView
  /**
   * The network-stats (`/netstat`) overlay's visibility and a compact read of its instrumentation.
   * Optional so a still-running older DLL that predates this field doesn't fail to deserialize.
   */
  netStats?: GameNetStatsView
}

/** The reply payload for a `debugControl`/`queryState` request, sent as `/game/debug/state`. */
export interface GameDebugState {
  /** `null` if there is no live session to report on. */
  turnState: GameTurnStateSnapshot | null
  /**
   * `null` outside a sandbox game. Optional so a still-running older DLL that predates this field
   * doesn't fail to deserialize.
   */
  sandbox?: GameSandboxDebugState | null
}

/** A goal of the scenario played as it stands, its kind as the scenario format names it. */
export interface GameSandboxDebugGoal {
  pass: boolean
  kind: PassGoal['kind'] | FailGoal['kind']
  /** Units, levels or resources counted, or frames for the goals of time. */
  value: number
  target: number
  state: 'pending' | 'met' | 'failed'
}

/**
 * What a sandbox game has done that a check compares. The simulation's state is given as the sync
 * probe reads it, the same text the game log shows, or as the state hash alone: equal states read
 * the same. The lists keep only the most recent entries, numbered by `seq` across all of them, so a
 * check can wait for an entry newer than the last it saw.
 */
export interface GameSandboxDebugState {
  /** `setup` at 0:00, `run` once the game has run on from there, paused or not. */
  mode: 'setup' | 'run' | 'opening' | 'watch' | 'try' | 'review'
  /** How many frames the game has run on from the setup. */
  clock: number
  paused: boolean
  /** Whether going back to the setup would drop something changed since. */
  edited: boolean
  /** The frame the last logic step left the simulation at, or `null` before the first. */
  frame: number | null
  /**
   * Whether the units of the scenario the game was started from have been made and brought to
   * their saved states. Always `true` in a game started without a scenario.
   */
  settled: boolean
  /** The other player the person acts as, or `null` while they are themselves. */
  actingAs: number | null
  /**
   * How bringing the scenario's units to their saved states went, or `null` where none had a state
   * to be brought to.
   */
  settle: {
    steps: number
    reached: number
    total: number
    /** Each state given up on: the scenario unit's index, the state and why. */
    givenUp: string[]
  } | null
  /** Each time the setup was kept to come back to, as the game ran from it, or put back. */
  positions: Array<{ seq: number; kind: 'kept' | 'putBack'; frame: number; state: string }>
  /**
   * What happened to the runs of the scenario played, with the state hash (16 hex digits) it left
   * the world in and the frame of the run. A rewind also gives the hash its keyframe was taken with.
   */
  runs: Array<{
    seq: number
    run: 'reference' | 'attempt'
    event:
      | 'start'
      | 'end'
      | 'seek'
      | 'rewind'
      | 'tryFromHere'
      | 'record'
      | 'recorded'
      | 'recordedSides'
      | 'playback'
      | 'rules'
    frame: number
    state: string
    keyframe: string | null
    /** For `playback`: what the playback of the computer players' recorded orders did. */
    playback?: {
      played: number
      dropped: number
      foundByPlace: number
      converted: number
      retried: number
      sentOn: number
    }
    /** For `rules`: what the simple rules of the computer players' sides did. */
    rules?: {
      orders: number
      repeats: number
      foughtBack: number
      retreated: number
      chased: number
      gaveUp: number
      returned: number
    }
  }>
  /** Each attempt ended, as the app keeps it. */
  attempts: Array<{ seq: number; attempt: ScenarioAttempt }>
  /** The scenario played as it stands, or `null` while none is. */
  session: {
    shown: 'reference' | 'attempt' | null
    runFrame: number
    runFrames: number | null
    /** The moment watching stopped at. */
    heldAt: number | null
    referenceMatches: boolean
    attempts: number
    canRewind: boolean
    /** Whether it is the builder looking over the reference run. */
    preview: boolean
    goals: GameSandboxDebugGoal[]
    /** The goals in the reference run at the same frame, while an attempt is shown. */
    referenceGoals: GameSandboxDebugGoal[] | null
    moments: Array<{ state: 'upcoming' | 'up' | 'done' | 'missed' | 'shown'; hinted: boolean }>
    /**
     * How far the reference run has been followed through as the session opened, and whether
     * something asked for waits for it, until it has.
     */
    following: { frame: number; frames: number; waiting: boolean } | null
  } | null
  /** The state hash at each frame of the reference run as it was last played: frame 1 first. */
  referenceHashes: string[]
  /** Each save the app answered, or that failed before it could be sent. */
  saves: Array<{ seq: number; id: string | null; error: string | null }>
  /** What the check of walls shows, or `null` while it is off. */
  walls: {
    /**
     * The gaps beside buildings: the line across each in map pixels, and the ids of the kinds of
     * unit that get through, all of them where it is `open`.
     */
    gaps: Array<{ from: [number, number]; to: [number, number]; fits: number[]; open: boolean }>
    /** Every unit that isn't a building. */
    units: Array<{ unitType: number; player: number; x: number; y: number }>
  } | null
}

/**
 * What a `debugControl`/`sandbox` request asks of a sandbox game, queued the way the overlay control
 * that asks the same queues it. `command` sends what the local player's input sends to give the
 * units of `unitType` of the player the person acts as (see `actAs`) the game command `command`
 * (its bytes): a selection of them, then the command. Goals, areas and moments added are in the
 * game's own terms: players by game player id, units by the game's unique ids.
 */
export type GameDebugSandboxAction =
  /**
   * Saves over the scenario the game was started from or last saved as. Once the game has run on
   * from the setup, that is the moment it has reached, made the setup, or with `start` the setup.
   */
  | { kind: 'save'; start?: boolean }
  | {
      kind:
        /** Stands the game on the setup again, paused, ending a take or a scenario played. */
        | 'backToSetup'
        /** Goes back to the setup, running on from it if the game was running. */
        | 'restart'
        /** Makes the moment the game has reached the setup, and stands the game on it. */
        | 'startFromHere'
        | 'record'
        | 'watch'
        | 'try'
        | 'continue'
        | 'rewind'
        | 'stop'
        | 'flip'
        | 'tryFromHere'
        | 'stepFrame'
        | 'preview'
        /** In a scenario taken from a replay: opens it as played by its next player. */
        | 'swapSides'
        /** In a scenario taken from a replay and never saved: saves it as launched. */
        | 'saveLaunched'
    }
  /** In a scenario taken from a replay: the other sides play the replay, or hold still. */
  | { kind: 'setOpponent'; fromReplay: boolean }
  | { kind: 'seek'; frame: number }
  /** Pauses, or resumes: on the setup, the game runs from it. */
  | { kind: 'setPaused'; paused: boolean }
  /** Shows which units get through the gaps beside buildings, or stops. */
  | { kind: 'checkWalls'; on: boolean }
  | { kind: 'setSpeed'; quarters: 1 | 2 | 4 | 8 | 16 | 32 }
  | { kind: 'setReveal'; on: boolean }
  | { kind: 'setHints'; hints: 'always' | 'fading' | 'off' }
  | { kind: 'command'; unitType: number; command: number[] }
  | { kind: 'removeGoal'; goal: number }
  | { kind: 'addPassGoal'; goal: PassGoal }
  | { kind: 'addFailGoal'; goal: FailGoal }
  | { kind: 'addArea'; area: ScenarioArea }
  | { kind: 'addMoment'; moment: ScenarioMoment }
  | { kind: 'removeMoment'; moment: number }
  | { kind: 'setMomentCaption'; moment: number; caption: string }
  | { kind: 'addMark'; moment: number; mark: MomentMark }
  | { kind: 'spawn'; unitType: number; player: number; count: number; x: number; y: number }
  | { kind: 'setUpgrade'; player: number; upgrade: number; level: number }
  | { kind: 'setTech'; player: number; tech: number; on: boolean }
  | { kind: 'setVaryLuck'; on: boolean }
  | { kind: 'setVision'; vision: ScenarioVision }
  /** Kills every unit inside the map pixels given, the map's resources left alone. */
  | { kind: 'killInArea'; left: number; top: number; right: number; bottom: number }
  /** Acts as a game player, or as the person themselves for `null`. */
  | { kind: 'actAs'; player: number | null }
  | { kind: 'setControlledBy'; player: number; controlledBy: ScenarioControlledBy }
  | { kind: 'setRecordingEnd'; player: number; then: ScenarioRecordingEnd }
  /**
   * Makes a group of a computer player's units (by the game's unique ids, or those of them
   * selected for `null`) and opens it, the side following simple rules from then on.
   */
  | { kind: 'newRulesGroup'; player: number; units: number[] | null }
  /** Opens a group of a side's rules, or closes the one open for `null`. */
  | { kind: 'openRulesGroup'; player: number; group: number | null }
  /** Sets the frame an order given to the open group's side on the setup is kept at. */
  | { kind: 'setOrderCursor'; frame: number }
  /** Sets a group's reactions and repeat. */
  | {
      kind: 'setRulesGroup'
      player: number
      group: number
      fightBack: boolean
      retreat: ScenarioRetreat | null
      chase: number | null
      repeatEvery: number | null
    }

/** The reply payload for a `debugControl`/`screenshot` request, sent as `/game/debug/screenshot`. */
export interface GameDebugScreenshotReply {
  /** `null` if capture failed; `error` then says why. */
  screenshot: { width: number; height: number; pngBase64: string } | null
  error: string | null
}

/** The result of a debug screenshot request: the captured frame written to a PNG on disk. */
export interface GameDebugScreenshot {
  path: string
  width: number
  height: number
}

/**
 * One step of a debug `input` sequence posted to the game window. Mouse coordinates are client-area
 * pixels of the game window, as in a screenshot.
 */
export type GameDebugInputEvent =
  | { type: 'key'; vkey: number; down: boolean }
  | { type: 'char'; code: number }
  | { type: 'mouseMove'; x: number; y: number }
  | { type: 'mouseButton'; x: number; y: number; button: 'left' | 'right'; down: boolean }
  | { type: 'wait'; ms: number }
