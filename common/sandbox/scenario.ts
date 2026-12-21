import { ALL_GAME_TYPES, GameType } from '../games/game-type'
import { ALL_ASSIGNED_RACE_CHARS, AssignedRaceChar } from '../races'
import { ALL_SANDBOX_CHEATS, SandboxCheat } from './sandbox-cheats'

/**
 * The version of the scenario file format this build writes. Files of older versions are converted
 * as they are read; a file of a newer version is refused rather than guessed at.
 */
export const SANDBOX_SCENARIO_FORMAT_VERSION = 2

/** The oldest version of the scenario file format that can still be read. */
const OLDEST_READABLE_FORMAT_VERSION = 1

/** The longest name a scenario can be given in the app. */
export const MAX_SANDBOX_SCENARIO_NAME_LENGTH = 100

/**
 * `text` cut to at most `max` UTF-16 units, the way a scenario's text is measured, never between
 * the two halves of a character outside the Basic Multilingual Plane (an emoji, say).
 */
export function cutText(text: string, max: number): string {
  if (text.length <= max) {
    return text
  }
  const cut = text.slice(0, max)
  const last = cut.charCodeAt(cut.length - 1)
  return last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut
}

/**
 * A position built in a sandbox game, saved to be played again later: what is on the map and what
 * each unit was doing, rather than a copy of the game's memory, so that it can be rebuilt by any
 * later build of the game. The game DLL writes the same format (`game/src/sandbox_scenario.rs`); the
 * two are kept in step by tests that read the shared sample, `scenario-sample.json`.
 */
export interface SandboxScenario {
  formatVersion: number
  /** A UUID, which names the scenario's file. */
  id: string
  name: string
  description?: string
  /** When the scenario was first saved, as an ISO 8601 date. */
  createdAt: string
  /** When the scenario was last saved, as an ISO 8601 date. */
  updatedAt: string
  map: ScenarioMap
  /** The game type the sandbox game was set up with. */
  gameType: GameType
  gameSubType?: number
  /** The players, the local player first. Units name their owner by an index into this. */
  players: ScenarioPlayer[]
  units: ScenarioUnit[]
  /**
   * How much is left in each mineral field, geyser and gas building, by where it stands. One the
   * map has that isn't listed here was mined out, and is gone.
   */
  resources: ScenarioResource[]
  /** The cheats that were on. */
  cheats: SandboxCheat[]
  /** The top-left corner of the local player's view, in map pixels. */
  camera: ScenarioPoint
  /**
   * The tiles creep covers, as runs along the map's rows: `[y, x, length]` is `length` tiles of
   * row `y` from column `x` on. Left out where there is none.
   */
  creep?: ScenarioCreepRun[]
  /**
   * The seed the synced RNG starts every run of the scenario from: each attempt, the reference run
   * and each attempt played back. With `varyLuck` an attempt draws its own.
   */
  seed: number
  /** Whether each attempt starts from a seed of its own rather than `seed`, so its luck varies. */
  varyLuck: boolean
  /** What the person sees of the map while playing the scenario. */
  vision: ScenarioVision
  /** Named parts of the map that goals refer to by their index. Left out where there are none. */
  areas?: ScenarioArea[]
  /** What an attempt has to do to pass and what fails it. Left out where there is neither. */
  goals?: ScenarioGoals
  /**
   * How an attempt that passes is measured and placed on the ladder tiers. Only read with pass
   * goals.
   */
  levels?: ScenarioLevels
  /** A recorded run of the scenario that shows how it is played. */
  reference?: ScenarioRun
  /**
   * The coaching: what to do at points of the reference run, shown as hints while trying. Sorted by
   * frame. Left out where there is none.
   */
  moments?: ScenarioMoment[]
  /**
   * The replay the position was taken from, and what its players did there next. Left out for a
   * scenario made in the sandbox.
   */
  fromReplay?: ScenarioReplaySource
}

/**
 * A replay a scenario's position was taken from: the frame it was taken at and the replay's
 * commands from there on, which a player controlled by `replay` plays back. A command names units
 * by the tags they had in the replay, so each tag it names comes with what the unit was in the
 * replay as the command ran, for the unit standing in for it to be found.
 */
export interface ScenarioReplaySource {
  /** The replay frame the position was taken at. */
  frame: number
  /** How many frames of the replay after it the commands cover. */
  frames: number
  /** The tag each of the scenario's units had in the replay, by its index. */
  unitTags: number[]
  /** What each of the scenario's players had selected and in their control groups then. */
  players: ScenarioReplayPlayerState[]
  /** The replay's commands from the frame it was taken at, by frame. */
  commands: ScenarioReplayCommand[]
}

/** A player's selection and control groups, as the tags of the units in them. */
export interface ScenarioReplayPlayerState {
  /** Left out when nothing was selected. */
  selection?: number[]
  /** The groups that hold units, `[group, tags]`. Left out when none do. */
  groups?: Array<[group: number, tags: number[]]>
}

/** A command a player gave in the replay. */
export interface ScenarioReplayCommand {
  /** The frame it ran on, counted from the frame the position was taken at. */
  frame: number
  /** The player it ran as, as an index into the scenario's players. */
  player: number
  /** The command's bytes, in base64. */
  bytes: string
  /** Each unit the command names that lived as it ran. Left out when it names none. */
  units?: ScenarioReplayUnit[]
}

/**
 * A unit of the replay as a command named it: its tag, the scenario's index of the player who had
 * it (`NO_REPLAY_OWNER` for none of them), its unit type and its position.
 */
export type ScenarioReplayUnit = [
  tag: number,
  owner: number,
  unitType: number,
  x: number,
  y: number,
]

/** The owner of a replay unit that none of the scenario's players had. */
export const NO_REPLAY_OWNER = 255

/** What the person sees of the map while playing a scenario. */
export type ScenarioVision = 'fog' | 'revealed'

export const ALL_SCENARIO_VISIONS: ReadonlyArray<ScenarioVision> = ['fog', 'revealed']

/** A named rectangle of the map, in map pixels, its edges included. */
export interface ScenarioArea {
  name: string
  left: number
  top: number
  right: number
  bottom: number
}

/**
 * The goals of a scenario: an attempt passes once every pass goal is met, and fails as soon as one
 * fail goal trips. Both lists are always written, either of them possibly empty.
 */
export interface ScenarioGoals {
  pass: PassGoal[]
  fail: FailGoal[]
}

/**
 * A goal an attempt has to meet to pass. `label` names what is counted for the player ("Marines"),
 * in the language the scenario is written in; without one the goal is named generically. `units`
 * are `ScenarioUnit.index`es, and the units a goal counts are those there are as an attempt starts.
 */
export type PassGoal =
  /**
   * Kill `count` units of the scenario's player `owner` (never the local player): of type
   * `unitType` if given, of the units `units` names if any.
   */
  | {
      kind: 'kill'
      owner: number
      unitType?: number
      units?: number[]
      count: number
      label?: string
    }
  /**
   * Have `count` finished units of type `unitType`, the tech `tech` (`count` 1), or `count` levels
   * of the upgrade `upgrade`: exactly one of the three. By attempt frame `byFrame`, if given.
   */
  | {
      kind: 'have'
      unitType?: number
      tech?: number
      upgrade?: number
      count: number
      byFrame?: number
      label?: string
    }
  /**
   * Have `count` of the local player's units (of type `unitType` if given) inside the area at index
   * `area` at once.
   */
  | { kind: 'reach'; area: number; unitType?: number; count: number; label?: string }
  /** See a unit of type `unitType` of the scenario's player `owner`. */
  | { kind: 'spot'; unitType: number; owner: number; label?: string }
  /** Gather `amount` minerals or gas during the attempt, by attempt frame `byFrame` if given. */
  | {
      kind: 'gather'
      resource: GatheredResource
      amount: number
      byFrame?: number
      label?: string
    }
  /** Reach attempt frame `untilFrame` without failing. */
  | { kind: 'survive'; untilFrame: number; label?: string }

export const ALL_PASS_GOAL_KINDS: ReadonlyArray<PassGoal['kind']> = [
  'kill',
  'have',
  'reach',
  'spot',
  'gather',
  'survive',
]

/**
 * What an attempt that passes is measured by. The times are in game frames, as the goals' are; the
 * others count minerals and gas together. `timeTaken` is how long the attempt took, `valueLost`
 * what the local player lost, `valueKilled` what the opponents lost, `mined` what the local player
 * gathered and `timeSurvived` how long the attempt lasted before it was passed.
 */
export type HeadlineMetric = 'timeTaken' | 'valueLost' | 'valueKilled' | 'mined' | 'timeSurvived'

export const ALL_HEADLINE_METRICS: ReadonlyArray<HeadlineMetric> = [
  'timeTaken',
  'valueLost',
  'valueKilled',
  'mined',
  'timeSurvived',
]

/** Whether a lower headline value is the better one: time taken and value lost. */
export function isLowerBetter(metric: HeadlineMetric): boolean {
  return metric === 'timeTaken' || metric === 'valueLost'
}

/** The tiers of the ladder an attempt is placed on, the lowest first. */
export type LevelTier = 'bronze' | 'silver' | 'gold' | 'platinum' | 'diamond' | 'champion'

export const ALL_LEVEL_TIERS: ReadonlyArray<LevelTier> = [
  'bronze',
  'silver',
  'gold',
  'platinum',
  'diamond',
  'champion',
]

/** The largest headline value the format holds. */
export const MAX_HEADLINE_VALUE = 10_000_000

/**
 * The headline value an attempt needs to reach each tier above Bronze, which any pass reaches. The
 * bars are strictly ordered from Silver to Champion, falling for a metric where lower is better and
 * rising for one where higher is.
 */
export interface LevelBars {
  silver: number
  gold: number
  platinum: number
  diamond: number
  champion: number
}

/** How a scenario's passing attempts are measured and placed on the ladder tiers. */
export interface ScenarioLevels {
  /** The number that measures a passing attempt. */
  headline: HeadlineMetric
  /** The headline value an attempt needs for each level above Bronze, which any pass reaches. */
  bars: LevelBars
  /** Who set the bars. Only the author for now. */
  setBy: 'author'
  /** The headline value of the author's run the bars were spaced from, if they were. */
  run?: number
}

/**
 * The best level reached at a scenario, as the game shows it: `earlier` when it was reached at an
 * earlier version of what the scenario asks.
 */
export interface ScenarioBestShown {
  headline: HeadlineMetric
  value: number
  tier: LevelTier
  mmr: number
  earlier: boolean
}

export type GatheredResource = 'minerals' | 'gas'

export const ALL_GATHERED_RESOURCES: ReadonlyArray<GatheredResource> = ['minerals', 'gas']

/** A goal that fails an attempt as soon as it trips. `label` and `units` are as for `PassGoal`. */
export type FailGoal =
  /**
   * Lose more than `count` of the local player's units (0: lose none): of type `unitType` if
   * given, of the units `units` names if any.
   */
  | { kind: 'loseMoreThan'; unitType?: number; units?: number[]; count: number; label?: string }
  /** A unit of another player enters the area at index `area`, before attempt frame `byFrame`. */
  | { kind: 'enemyEnters'; area: number; byFrame?: number; label?: string }
  /** The attempt reaches attempt frame `frame` before it has passed. */
  | { kind: 'timeRunsOut'; frame: number; label?: string }

export const ALL_FAIL_GOAL_KINDS: ReadonlyArray<FailGoal['kind']> = [
  'loseMoreThan',
  'enemyEnters',
  'timeRunsOut',
]

/**
 * A recorded run of a scenario: the commands of the local player's side, each at the frame it ran
 * on, counted from the run's start.
 */
export interface ScenarioRun {
  /** The seed the synced RNG started the run from. */
  seed: number
  /** How many frames the run lasted. */
  frames: number
  /** In the order they ran, so by frame. */
  commands: ScenarioCommand[]
  /**
   * The state hash of the position the run started from, as 16 lowercase hex digits: a start that
   * hashes otherwise isn't the position the run was recorded from, which it may not play back on.
   */
  startHash?: string
  /**
   * Where the person's view was over the run: a key at each frame it moved, by frame. Absent from
   * files that don't keep one.
   */
  camera?: CameraKey[]
  /**
   * What the players controlled by recorded orders were recorded doing as the run was recorded, as
   * 16 lowercase hex digits: other orders, or another end to them, may not give the run's game.
   * Absent when no player was.
   */
  opponentsHash?: string
}

/**
 * Where the person's view was centred from `frame` of a run on, counted from the run's start as
 * commands' frames are. `x` and `y` are in map pixels, the centre of the view.
 */
export interface CameraKey {
  frame: number
  x: number
  y: number
}

/** A game command as a turn carries it, run as a player at a frame of a run. */
export interface ScenarioCommand {
  /** The frame it ran on, counted from the run's start; it ran before that frame was simulated. */
  frame: number
  /** The player it ran as, as an index into `SandboxScenario.players`. */
  player: number
  /** The command's bytes, in base64. */
  bytes: string
}

/**
 * A point of the reference run the coaching marks: shown as a hint from `frame` for `window`
 * frames while trying, and stopping the reference run while it is watched.
 */
export interface ScenarioMoment {
  /** The frame of the run it comes up on. */
  frame: number
  /** How many frames its hint stays up. */
  window: number
  caption?: string
  marks: MomentMark[]
}

/** What a moment draws on the map. */
export type MomentMark =
  /** An arrow to `to`, from `from` or else from the local player's units. */
  | { kind: 'move'; from?: ScenarioPoint; to: ScenarioPoint }
  /** Rings around the units `units` names, as `ScenarioUnit.index`es. */
  | { kind: 'ring'; units: number[] }
  /** A path through `points`. */
  | { kind: 'path'; points: ScenarioPoint[] }
  /** A key to press, shown by the cursor. */
  | { kind: 'key'; text: string }

export const ALL_MOMENT_MARK_KINDS: ReadonlyArray<MomentMark['kind']> = [
  'move',
  'ring',
  'path',
  'key',
]

/**
 * One attempt at a scenario as the app keeps it, the last few of each, to play the last back and
 * to fade the coaching over attempts.
 */
export interface ScenarioAttempt {
  /** The seed the synced RNG started the attempt from. */
  seed: number
  /** How many frames the attempt lasted. */
  frames: number
  outcome: AttemptOutcome
  /**
   * The level a passed attempt reached, at a scenario with levels: its headline value, the tier and
   * the MMR it places at.
   */
  level?: AttemptLevel
  /** The commands of the local player's side, as in `ScenarioRun.commands`. */
  commands: ScenarioCommand[]
  /** How each of the scenario's moments went, by its index. */
  moments: MomentResult[]
  /** What happened to the goals, in the order it happened. */
  events: AttemptEvent[]
  /**
   * Where the person's view was over the attempt: a key at each frame it moved, by frame. Absent
   * from files that don't keep one.
   */
  camera?: CameraKey[]
}

/** The level an attempt reached: its headline value, the tier and the MMR it places at. */
export interface AttemptLevel {
  value: number
  tier: LevelTier
  mmr: number
}

/**
 * How an attempt ended: `passed` with every pass goal met, `failed` by a fail goal, a pass goal
 * that can't be met any more or having no unit left, `stopped` by leaving before either.
 */
export type AttemptOutcome = 'passed' | 'failed' | 'stopped'

export const ALL_ATTEMPT_OUTCOMES: ReadonlyArray<AttemptOutcome> = ['passed', 'failed', 'stopped']

/**
 * How an attempt did at a moment: `done` if the player did what its marks ask within its window,
 * `missed` if the window closed without that, `shown` if it asks nothing that can be told done or
 * the attempt ended before its window closed.
 */
export type MomentResult = 'done' | 'missed' | 'shown'

export const ALL_MOMENT_RESULTS: ReadonlyArray<MomentResult> = ['done', 'missed', 'shown']

/** Something that happened to an attempt's goals, at a frame of the attempt. */
export type AttemptEvent =
  /** The pass goal at index `goal` was met. */
  | { kind: 'met'; frame: number; goal: number }
  /** The pass goal at index `goal` can't be met any more. */
  | { kind: 'missed'; frame: number; goal: number }
  /** The fail goal at index `goal` tripped. */
  | { kind: 'tripped'; frame: number; goal: number }
  /** A unit of another player that a goal counts was killed: its type as the attempt started. */
  | { kind: 'kill'; frame: number; unitType: number }
  /** A unit of the local player's that a goal counts was lost. */
  | { kind: 'loss'; frame: number; unitType: number }

export const ALL_ATTEMPT_EVENT_KINDS: ReadonlyArray<AttemptEvent['kind']> = [
  'met',
  'missed',
  'tripped',
  'kill',
  'loss',
]

export interface ScenarioMap {
  /** The map file's hash, as the app knows it. */
  hash: string
  name: string
  /** The map's size in tiles. */
  width: number
  height: number
}

export interface ScenarioPlayer {
  /** `you` is the local player, of whom there is exactly one, and always first. */
  kind: 'you' | 'computer'
  race: AssignedRaceChar
  /**
   * For a computer: whether its AI was off in the game saved. A game started from a scenario plays
   * every computer with its AI off, since a computer's AI only starts from the starting units the
   * game makes it.
   */
  aiOff: boolean
  /** The team the sandbox setup put them on (0 in a game type without teams). */
  team: number
  minerals: number
  gas: number
  /** Every upgrade they have at least one level of. */
  upgrades: ScenarioUpgrade[]
  /** The ids of every tech they have. */
  tech: number[]
  /** For a computer: who gives its units their orders. */
  controlledBy?: ScenarioControlledBy
  /**
   * For a computer controlled by `recorded`: the orders the scenario's author gave its units while
   * recording, given again at the same frames of every attempt. Present exactly when it is.
   */
  recording?: ScenarioRecording
  /**
   * For a computer controlled by `rules`: the groups of its units and the simple rules each plays
   * by. Present exactly when it is.
   */
  rules?: ScenarioRules
  /**
   * For a computer controlled by `replay`: what its idle units do once the replay's commands have
   * run out, or once the game has drifted too far from the replay's for them to make sense. Left
   * out, they hunt.
   */
  replayEnd?: ScenarioRecordingEnd
  /**
   * The tiles the player has explored, as runs like the scenario's `creep`, for a scenario taken
   * from a replay. Left out, the player starts with the map unexplored, as every game does.
   */
  explored?: ScenarioCreepRun[]
}

/**
 * Who gives the orders of a computer player: `holdStill`, nobody; `replay`, the replay the scenario
 * was taken from, whose next commands its units are given; `recorded`, the player's `recording`; or
 * `rules`, the player's `rules`.
 */
export type ScenarioControlledBy = 'holdStill' | 'replay' | 'recorded' | 'rules'

export const ALL_SCENARIO_CONTROLLERS: ReadonlyArray<ScenarioControlledBy> = [
  'holdStill',
  'replay',
  'recorded',
  'rules',
]

/**
 * The simple rules a computer player plays by: groups of its units, each with timed orders and
 * reactions. Units of the player that are in no group keep still, as `holdStill` does.
 */
export interface ScenarioRules {
  groups: ScenarioRuleGroup[]
}

/** A group of a computer player's units, and the rules they play by together. */
export interface ScenarioRuleGroup {
  /** What the group is called, up to 32 characters. */
  name: string
  /** The `index` of each unit of the group, which must be units of the player. */
  units: number[]
  /** By frame. */
  orders: ScenarioTimedOrder[]
  /**
   * Whether a unit of the group that an enemy it can attack hits attacks back, the whole group with
   * it, and then returns to its current order.
   */
  fightBack: boolean
  /** Left out, the group's units never retreat. */
  retreat?: ScenarioRetreat
  /** Left out, the group's units only attack what their orders and `fightBack` have them attack. */
  chase?: ScenarioChase
  /**
   * Left out, the group's orders run once. Otherwise they start over every this many frames, their
   * frames counted from the start of each time round. It is more than every order's frame.
   */
  repeatEvery?: number
}

/** An order the units of a group are given, at `frame` frames from the start of a run. */
export interface ScenarioTimedOrder {
  frame: number
  /** `none` stops the units. */
  order: ScenarioOrder
}

/**
 * A unit below `below` percent of its hit points and shields moves to the point (`x`, `y`), in
 * pixels, and stays there.
 */
export interface ScenarioRetreat {
  below: number
  x: number
  y: number
}

/** Units attack enemies that come within `range` tiles of them, and give up beyond twice that. */
export interface ScenarioChase {
  range: number
}

/**
 * The orders the author gave a computer player's units in the builder, kept the way a replay's are
 * (see `ScenarioReplaySource`): a command names units by the tags they had as it was recorded, so
 * each tag it names comes with what the unit was then, for the unit standing in for it in an
 * attempt to be found. `selection` and `groups` are what the player had selected and grouped as
 * the recording started.
 */
export interface ScenarioRecording extends ScenarioReplayPlayerState {
  /** How many frames it lasts, counted from the start of a run. */
  frames: number
  /** The tag each of the scenario's units had as it started, by its index; 0 for none. */
  unitTags: number[]
  /** By frame. */
  commands: ScenarioRecordedCommand[]
  /** What the player's units do once it has played to its end. */
  then: ScenarioRecordingEnd
}

/** A command of a recording, given as its player. */
export interface ScenarioRecordedCommand {
  /** The frame it ran on, counted from the start of a run. */
  frame: number
  /** The command's bytes, in base64. */
  bytes: string
  /** Each unit the command names, as it was when the command ran. Left out when it names none. */
  units?: ScenarioReplayUnit[]
}

/**
 * What a recorded player's idle units do once their recording has ended: `stay`, keep their last
 * orders and the game's own reactions; `attackMoveTo`, attack-move to the area at index `area`;
 * `hunt`, attack-move to the nearest enemy they see, or to the nearest enemy anywhere.
 */
export type ScenarioRecordingEnd =
  | { kind: 'stay' }
  | { kind: 'attackMoveTo'; area: number }
  | { kind: 'hunt' }

export const ALL_RECORDING_END_KINDS: ReadonlyArray<ScenarioRecordingEnd['kind']> = [
  'stay',
  'attackMoveTo',
  'hunt',
]

export interface ScenarioUpgrade {
  id: number
  level: number
}

export type ScenarioCreepRun = [y: number, x: number, length: number]

export interface ScenarioPoint {
  x: number
  y: number
}

export interface ScenarioUnit {
  /** The unit's own index in this scenario, which an attack order names it by. */
  index: number
  /** Its units.dat id. */
  unitType: number
  /** Its owner, as an index into `SandboxScenario.players`. */
  owner: number
  /** Where it stands, in map pixels. */
  x: number
  y: number
  /** Its hit points, shields and energy, in the points the game shows (fractions kept). */
  hitPoints: number
  shields: number
  energy: number
  order: ScenarioOrder
  // The state the unit is in beyond what its order gives it, as a player would name it. Each is
  // left out where the unit isn't in it.
  /** Burrowed where it stands. */
  burrowed?: true
  /** Loaded in the transport or Bunker whose `index` this is; `x` and `y` are where that stands. */
  loadedIn?: number
  /** A Terran addon attached to the building whose `index` this is. */
  attachedTo?: number
  /** The Interceptors a Carrier has or the Scarabs a Reaver holds. */
  hangar?: number
  /** The Spider Mines a Vulture has left to lay. */
  spiderMines?: number
  /** A Nuclear Silo holding a Nuclear Missile ready to launch. */
  hasNuke?: true
  /** A worker carrying minerals or gas back. */
  carrying?: 'minerals' | 'gas'
  /** A Terran building lifted off, flying where it stands. */
  lifted?: true
  /** The Larvae a Hatchery, Lair or Hive has, from 1 to 3. */
  larvae?: number
  /**
   * Not finished yet: the game frames left until it is. A building under construction, an addon
   * being built, an egg, a cocoon or a Lurker egg, or a building morphing to `into`.
   */
  framesLeft?: number
  /** The unit type an egg, a cocoon or a Lurker egg hatches into, or a Zerg building morphs to. */
  into?: number
  /**
   * For a Terran building under construction, the `index` of the SCV building it. A Terran
   * building under construction without one stands with its construction halted.
   */
  builder?: number
  /** The units a building is training, the first being trained. */
  training?: ScenarioTraining
  /** The tech or upgrade a building is researching. */
  research?: ScenarioResearch
  /** Stimmed: the game's stim timer, which runs out with the stim. */
  stim?: number
  /** A Ghost or a Wraith cloaked by its own energy. */
  cloaked?: true
  /** The players, as indexes into `SandboxScenario.players`, who parasited it. */
  parasitedBy?: number[]
  /** The players, as indexes into `SandboxScenario.players`, who blinded it with Optical Flare. */
  blindedBy?: number[]
  /** The units it has killed, as its rank counts them. */
  kills?: number
  /** Where a building sends the units it makes: a place, or the `index` of the unit there. */
  rally?: ScenarioRally
}

export interface ScenarioRally {
  x: number
  y: number
  unit?: number
}

export interface ScenarioTraining {
  /** The unit types queued, from 1 to 5. */
  queue: number[]
  /** The frames left until the first is trained. */
  framesLeft: number
}

export interface ScenarioResearch {
  kind: 'tech' | 'upgrade'
  /** The tech's or upgrade's id. */
  id: number
  framesLeft: number
}

/** The units.dat ids of the units that carry others: Dropship, Overlord, Shuttle and Bunker. */
const TRANSPORT_TYPES: ReadonlyArray<number> = [11, 42, 69, 125]
const BUNKER = 125
/** The units.dat ids of the units a Bunker takes: Terran infantry, heroes included. */
const BUNKER_PASSENGERS: ReadonlyArray<number> = [0, 1, 7, 10, 16, 20, 32, 34, 99, 100]
/** Each Terran addon's units.dat id, with the ids of the buildings it attaches to. */
const ADDON_BUILDINGS: ReadonlyMap<number, ReadonlyArray<number>> = new Map([
  // Comsat Station and Nuclear Silo: Command Center.
  [107, [106]],
  [108, [106]],
  // Control Tower: Starport.
  [115, [114]],
  // Covert Ops and Physics Lab: Science Facility.
  [117, [116]],
  [118, [116]],
  // Machine Shop: Factory.
  [120, [113]],
])
/** The units.dat ids of Carriers and Reavers, heroes included, and the most their hangar holds. */
const HANGAR_CAPACITY: ReadonlyMap<number, number> = new Map([
  [72, 8],
  [82, 8],
  [83, 10],
  [81, 10],
])
const VULTURES: ReadonlyArray<number> = [2, 19]
const NUCLEAR_SILO = 108
/** The units.dat ids of the buildings that lift off. */
const LIFTING_BUILDINGS: ReadonlyArray<number> = [106, 111, 113, 114, 116, 122, 130]
/** The units.dat ids of workers. */
const WORKERS: ReadonlyArray<number> = [7, 41, 64]
/** The units.dat ids of the Hatchery, Lair and Hive. */
const HATCHERIES: ReadonlyArray<number> = [131, 132, 133]
/**
 * What each unit that morphs, or hatches, can become: the egg, cocoon and Lurker egg, and the Zerg
 * buildings with a next tier.
 */
const MORPHS: ReadonlyMap<number, ReadonlyArray<number>> = new Map([
  // Egg: Zergling, Hydralisk, Ultralisk, Drone, Overlord, Mutalisk, Queen, Defiler, Scourge.
  [36, [37, 38, 39, 41, 42, 43, 45, 46, 47]],
  // Cocoon: Guardian, Devourer.
  [59, [44, 62]],
  // Lurker egg: Lurker.
  [97, [103]],
  // Hatchery: Lair. Lair: Hive. Creep Colony: Sunken and Spore Colony. Spire: Greater Spire.
  [131, [132]],
  [132, [133]],
  [143, [146, 144]],
  [141, [137]],
])
/** The units.dat ids of the units that stim: Marine, Firebat and their heroes. */
const STIMMERS: ReadonlyArray<number> = [0, 10, 20, 32]
/** The units.dat ids of the units that cloak by their own energy: the Ghost and Wraith families. */
const CLOAKERS: ReadonlyArray<number> = [1, 8, 16, 21, 51, 99, 100, 104]
/** The units.dat ids of the buildings that rally the units they make. */
const RALLYING: ReadonlyArray<number> = [106, 111, 113, 114, 130, 131, 132, 133, 154, 155, 160, 167]
/** The units.dat ids of the Egg, Cocoon and Lurker Egg. */
const EGGS: ReadonlyArray<number> = [36, 59, 97]
const SCV = 7
const MAX_FRAMES = 0xffff

/**
 * What a unit was doing, as the player would have ordered it, rather than the steps of the order
 * it was carrying out. The game gives it this order again when the scenario is rebuilt.
 */
export type ScenarioOrder =
  | { kind: 'none' }
  | { kind: 'move'; x: number; y: number }
  | { kind: 'attackMove'; x: number; y: number }
  /** Patrolling between `(x, y)`, where it is headed, and `(returnX, returnY)`. */
  | { kind: 'patrol'; x: number; y: number; returnX: number; returnY: number }
  | { kind: 'hold' }
  /** Attacking the unit whose `ScenarioUnit.index` is `target`. */
  | { kind: 'attackUnit'; target: number }
  /** A worker gathering from the mineral field or gas building standing at `(x, y)`. */
  | { kind: 'gather'; x: number; y: number }

export const ALL_SCENARIO_ORDER_KINDS: ReadonlyArray<ScenarioOrder['kind']> = [
  'none',
  'move',
  'attackMove',
  'patrol',
  'hold',
  'attackUnit',
  'gather',
]

export interface ScenarioResource {
  x: number
  y: number
  amount: number
}

/**
 * A scenario as the list of saved scenarios shows it, without the units it would take reading the
 * whole file to have.
 */
export interface SandboxScenarioSummary {
  id: string
  name: string
  description?: string
  createdAt: string
  updatedAt: string
  mapHash: string
  players: Array<Pick<ScenarioPlayer, 'kind' | 'race' | 'aiOff' | 'team' | 'minerals' | 'gas'>>
  unitCount: number
  cheats: SandboxCheat[]
  /** Whether the scenario has goals to meet. */
  hasGoals: boolean
  /** Whether the scenario has a recorded reference run to watch. */
  hasReference: boolean
}

export function summarizeSandboxScenario(scenario: SandboxScenario): SandboxScenarioSummary {
  return {
    id: scenario.id,
    name: scenario.name,
    description: scenario.description,
    createdAt: scenario.createdAt,
    updatedAt: scenario.updatedAt,
    mapHash: scenario.map.hash,
    players: scenario.players.map(({ kind, race, aiOff, team, minerals, gas }) => ({
      kind,
      race,
      aiOff,
      team,
      minerals,
      gas,
    })),
    unitCount: scenario.units.length,
    cheats: scenario.cheats,
    hasGoals: scenario.goals !== undefined,
    hasReference: scenario.reference !== undefined,
  }
}

/**
 * How reading a scenario went. `newerVersion` is set for a file of a format this build predates.
 * `converted` is set for a file of an older format, which was read as the current one: what the
 * conversion could not carry over is counted in it.
 */
export type SandboxScenarioReadResult =
  | {
      ok: true
      scenario: SandboxScenario
      converted?: { fromVersion: 1; droppedSteps: number }
    }
  | { ok: false; reason: string; newerVersion?: boolean }

/** How reading an attempt went. */
export type ScenarioAttemptReadResult =
  | { ok: true; attempt: ScenarioAttempt }
  | { ok: false; reason: string }

/** The most units a scenario can hold: more than any game can have at once. */
const MAX_UNITS = 3400
/** The largest map coordinate, in pixels: a 256-tile side. */
const MAX_PIXEL = 256 * 32
/** The ids the game has unit types, upgrades and techs for. */
const UNIT_TYPE_COUNT = 228
const UPGRADE_COUNT = 61
const TECH_COUNT = 44
const MAX_PLAYERS = 8
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

class ScenarioError extends Error {}

function fail(path: string, problem: string): never {
  throw new ScenarioError(`${path} ${problem}`)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function record(value: unknown, path: string): Record<string, unknown> {
  if (!isRecord(value)) {
    fail(path, 'is not an object')
  }
  return value
}

function array(value: unknown, path: string, max: number): unknown[] {
  if (!Array.isArray(value)) {
    fail(path, 'is not an array')
  }
  if (value.length > max) {
    fail(path, `has more than ${max} entries`)
  }
  return value
}

function string(value: unknown, path: string, maxLength = 1024): string {
  if (typeof value !== 'string') {
    fail(path, 'is not a string')
  }
  if (value.length > maxLength) {
    fail(path, `is longer than ${maxLength} characters`)
  }
  return value
}

function integer(value: unknown, path: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    fail(path, `is not a whole number from ${min} to ${max}`)
  }
  return value
}

function amount(value: unknown, path: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1_000_000) {
    fail(path, 'is not an amount from 0 to 1000000')
  }
  return value
}

function date(value: unknown, path: string): string {
  const text = string(value, path, 64)
  if (Number.isNaN(Date.parse(text))) {
    fail(path, 'is not a date')
  }
  return text
}

function oneOf<T extends string>(value: unknown, path: string, choices: ReadonlyArray<T>): T {
  if (!choices.includes(value as T)) {
    fail(path, `is not one of ${choices.join(', ')}`)
  }
  return value as T
}

function pixel(value: unknown, path: string): number {
  return integer(value, path, 0, MAX_PIXEL)
}

function readMap(value: unknown): ScenarioMap {
  const map = record(value, 'map')
  return {
    hash: string(map.hash, 'map.hash', 256),
    name: string(map.name, 'map.name'),
    width: integer(map.width, 'map.width', 1, 256),
    height: integer(map.height, 'map.height', 1, 256),
  }
}

function readPlayer(value: unknown, path: string, map: ScenarioMap): ScenarioPlayer {
  const player = record(value, path)
  if (typeof player.aiOff !== 'boolean') {
    fail(`${path}.aiOff`, 'is not true or false')
  }
  const kind = oneOf(player.kind, `${path}.kind`, ['you', 'computer'] as const)
  const controlledBy =
    player.controlledBy === undefined
      ? undefined
      : oneOf(player.controlledBy, `${path}.controlledBy`, ALL_SCENARIO_CONTROLLERS)
  if (controlledBy !== undefined && kind !== 'computer') {
    fail(`${path}.controlledBy`, 'is set on a player that is no computer')
  }
  const explored =
    player.explored === undefined
      ? undefined
      : readCreepRuns(player.explored, `${path}.explored`, map)
  return {
    kind,
    race: oneOf(player.race, `${path}.race`, ALL_ASSIGNED_RACE_CHARS),
    aiOff: player.aiOff,
    team: integer(player.team, `${path}.team`, 0, 255),
    minerals: integer(player.minerals, `${path}.minerals`, 0, 0xffff_ffff),
    gas: integer(player.gas, `${path}.gas`, 0, 0xffff_ffff),
    upgrades: array(player.upgrades, `${path}.upgrades`, UPGRADE_COUNT).map((value, i) => {
      const upgrade = record(value, `${path}.upgrades[${i}]`)
      return {
        id: integer(upgrade.id, `${path}.upgrades[${i}].id`, 0, UPGRADE_COUNT - 1),
        level: integer(upgrade.level, `${path}.upgrades[${i}].level`, 0, 255),
      }
    }),
    tech: array(player.tech, `${path}.tech`, TECH_COUNT).map((value, i) =>
      integer(value, `${path}.tech[${i}]`, 0, TECH_COUNT - 1),
    ),
    ...(controlledBy !== undefined ? { controlledBy } : {}),
    ...(explored?.length ? { explored } : {}),
  }
}

function readOrder(value: unknown, path: string): ScenarioOrder {
  const order = record(value, path)
  const kind = oneOf(order.kind, `${path}.kind`, ALL_SCENARIO_ORDER_KINDS)
  switch (kind) {
    case 'none':
    case 'hold':
      return { kind }
    case 'move':
    case 'attackMove':
    case 'gather':
      return { kind, x: pixel(order.x, `${path}.x`), y: pixel(order.y, `${path}.y`) }
    case 'patrol':
      return {
        kind,
        x: pixel(order.x, `${path}.x`),
        y: pixel(order.y, `${path}.y`),
        returnX: pixel(order.returnX, `${path}.returnX`),
        returnY: pixel(order.returnY, `${path}.returnY`),
      }
    case 'attackUnit':
      return { kind, target: integer(order.target, `${path}.target`, 0, MAX_UNITS - 1) }
    default:
      return kind satisfies never
  }
}

/** An optional flag, which the file holds as `true` where it is set: `false` reads as unset. */
function flag(value: unknown, path: string): true | undefined {
  if (value === undefined || value === false) {
    return undefined
  }
  if (value !== true) {
    fail(path, 'is not true or false')
  }
  return true
}

function readUnit(value: unknown, path: string, players: number): ScenarioUnit {
  const unit = record(value, path)
  const unitType = integer(unit.unitType, `${path}.unitType`, 0, UNIT_TYPE_COUNT - 1)
  const burrowed = flag(unit.burrowed, `${path}.burrowed`)
  const loadedIn =
    unit.loadedIn === undefined
      ? undefined
      : integer(unit.loadedIn, `${path}.loadedIn`, 0, MAX_UNITS - 1)
  const attachedTo =
    unit.attachedTo === undefined
      ? undefined
      : integer(unit.attachedTo, `${path}.attachedTo`, 0, MAX_UNITS - 1)
  if (attachedTo !== undefined && !ADDON_BUILDINGS.has(unitType)) {
    fail(`${path}.attachedTo`, 'is set on a unit that is no addon')
  }
  const hangarCapacity = HANGAR_CAPACITY.get(unitType)
  const hangar =
    unit.hangar === undefined ? undefined : integer(unit.hangar, `${path}.hangar`, 0, 10)
  if (hangar !== undefined && (hangarCapacity === undefined || hangar > hangarCapacity)) {
    fail(`${path}.hangar`, 'is more than the unit can hold')
  }
  const spiderMines =
    unit.spiderMines === undefined
      ? undefined
      : integer(unit.spiderMines, `${path}.spiderMines`, 0, 3)
  if (spiderMines !== undefined && !VULTURES.includes(unitType)) {
    fail(`${path}.spiderMines`, 'is set on a unit that is no Vulture')
  }
  const hasNuke = flag(unit.hasNuke, `${path}.hasNuke`)
  if (hasNuke && unitType !== NUCLEAR_SILO) {
    fail(`${path}.hasNuke`, 'is set on a unit that is no Nuclear Silo')
  }
  const carrying =
    unit.carrying === undefined
      ? undefined
      : oneOf(unit.carrying, `${path}.carrying`, ['minerals', 'gas'] as const)
  if (carrying !== undefined && !WORKERS.includes(unitType)) {
    fail(`${path}.carrying`, 'is set on a unit that is no worker')
  }
  const lifted = flag(unit.lifted, `${path}.lifted`)
  if (lifted && !LIFTING_BUILDINGS.includes(unitType)) {
    fail(`${path}.lifted`, 'is set on a unit that can not lift off')
  }
  const larvae =
    unit.larvae === undefined ? undefined : integer(unit.larvae, `${path}.larvae`, 1, 3)
  if (larvae !== undefined && !HATCHERIES.includes(unitType)) {
    fail(`${path}.larvae`, 'is set on a unit that is no Hatchery, Lair or Hive')
  }
  const framesLeft =
    unit.framesLeft === undefined
      ? undefined
      : integer(unit.framesLeft, `${path}.framesLeft`, 1, MAX_FRAMES)
  const into =
    unit.into === undefined ? undefined : integer(unit.into, `${path}.into`, 0, UNIT_TYPE_COUNT - 1)
  if (into !== undefined && !MORPHS.get(unitType)?.includes(into)) {
    fail(`${path}.into`, 'is not a unit this unit becomes')
  }
  if (EGGS.includes(unitType) && into === undefined) {
    fail(`${path}.into`, 'is not set on an egg')
  }
  if (into !== undefined && framesLeft === undefined) {
    fail(`${path}.framesLeft`, 'is not set on a unit that is morphing')
  }
  const builder =
    unit.builder === undefined
      ? undefined
      : integer(unit.builder, `${path}.builder`, 0, MAX_UNITS - 1)
  if (builder !== undefined && (framesLeft === undefined || into !== undefined)) {
    fail(`${path}.builder`, 'is set on a unit that is not under construction')
  }
  const training = unit.training === undefined ? undefined : readTraining(unit.training, path)
  const stim = unit.stim === undefined ? undefined : integer(unit.stim, `${path}.stim`, 1, 255)
  if (stim !== undefined && !STIMMERS.includes(unitType)) {
    fail(`${path}.stim`, 'is set on a unit that does not stim')
  }
  const cloaked = flag(unit.cloaked, `${path}.cloaked`)
  if (cloaked && !CLOAKERS.includes(unitType)) {
    fail(`${path}.cloaked`, 'is set on a unit that does not cloak itself')
  }
  const playerList = (value: unknown, field: string) =>
    array(value, `${path}.${field}`, MAX_PLAYERS).map((player, i) =>
      integer(player, `${path}.${field}[${i}]`, 0, players - 1),
    )
  const parasitedBy =
    unit.parasitedBy === undefined ? undefined : playerList(unit.parasitedBy, 'parasitedBy')
  const blindedBy =
    unit.blindedBy === undefined ? undefined : playerList(unit.blindedBy, 'blindedBy')
  const kills = unit.kills === undefined ? undefined : integer(unit.kills, `${path}.kills`, 1, 255)
  let rally: ScenarioRally | undefined
  if (unit.rally !== undefined) {
    const value = record(unit.rally, `${path}.rally`)
    if (!RALLYING.includes(unitType)) {
      fail(`${path}.rally`, 'is set on a unit that does not rally')
    }
    rally = {
      x: pixel(value.x, `${path}.rally.x`),
      y: pixel(value.y, `${path}.rally.y`),
      ...(value.unit !== undefined
        ? { unit: integer(value.unit, `${path}.rally.unit`, 0, MAX_UNITS - 1) }
        : {}),
    }
  }
  const research = unit.research === undefined ? undefined : readResearch(unit.research, path)
  return {
    index: integer(unit.index, `${path}.index`, 0, MAX_UNITS - 1),
    unitType,
    owner: integer(unit.owner, `${path}.owner`, 0, players - 1),
    x: pixel(unit.x, `${path}.x`),
    y: pixel(unit.y, `${path}.y`),
    hitPoints: amount(unit.hitPoints, `${path}.hitPoints`),
    shields: amount(unit.shields, `${path}.shields`),
    energy: amount(unit.energy, `${path}.energy`),
    order: readOrder(unit.order, `${path}.order`),
    ...(burrowed ? { burrowed } : {}),
    ...(loadedIn !== undefined ? { loadedIn } : {}),
    ...(attachedTo !== undefined ? { attachedTo } : {}),
    ...(hangar !== undefined ? { hangar } : {}),
    ...(spiderMines !== undefined ? { spiderMines } : {}),
    ...(hasNuke ? { hasNuke } : {}),
    ...(carrying !== undefined ? { carrying } : {}),
    ...(lifted ? { lifted } : {}),
    ...(larvae !== undefined ? { larvae } : {}),
    ...(framesLeft !== undefined ? { framesLeft } : {}),
    ...(into !== undefined ? { into } : {}),
    ...(builder !== undefined ? { builder } : {}),
    ...(training !== undefined ? { training } : {}),
    ...(research !== undefined ? { research } : {}),
    ...(stim !== undefined ? { stim } : {}),
    ...(cloaked ? { cloaked } : {}),
    ...(parasitedBy?.length ? { parasitedBy } : {}),
    ...(blindedBy?.length ? { blindedBy } : {}),
    ...(kills !== undefined ? { kills } : {}),
    ...(rally !== undefined ? { rally } : {}),
  }
}

function readTraining(value: unknown, unitPath: string): ScenarioTraining {
  const path = `${unitPath}.training`
  const training = record(value, path)
  const queue = array(training.queue, `${path}.queue`, 5).map((type, i) =>
    integer(type, `${path}.queue[${i}]`, 0, UNIT_TYPE_COUNT - 1),
  )
  if (!queue.length) {
    fail(`${path}.queue`, 'is empty')
  }
  return {
    queue,
    framesLeft: integer(training.framesLeft, `${path}.framesLeft`, 1, MAX_FRAMES),
  }
}

function readResearch(value: unknown, unitPath: string): ScenarioResearch {
  const path = `${unitPath}.research`
  const research = record(value, path)
  const kind = oneOf(research.kind, `${path}.kind`, ['tech', 'upgrade'] as const)
  return {
    kind,
    id: integer(research.id, `${path}.id`, 0, (kind === 'tech' ? TECH_COUNT : UPGRADE_COUNT) - 1),
    framesLeft: integer(research.framesLeft, `${path}.framesLeft`, 1, MAX_FRAMES),
  }
}

/** Runs of tiles on `map` at `listPath`: each on one of its rows, within its columns. */
function readCreepRuns(value: unknown, listPath: string, map: ScenarioMap): ScenarioCreepRun[] {
  return array(value, listPath, 256 * 256).map((value, i) => {
    const path = `${listPath}[${i}]`
    const run = array(value, path, 3)
    if (run.length !== 3) {
      fail(path, 'is not a row, a column and a length')
    }
    const y = integer(run[0], `${path}[0]`, 0, map.height - 1)
    const x = integer(run[1], `${path}[1]`, 0, map.width - 1)
    const length = integer(run[2], `${path}[2]`, 1, map.width - x)
    return [y, x, length]
  })
}

/** The creep runs of a scenario on `map`. */
function readCreep(value: unknown, map: ScenarioMap): ScenarioCreepRun[] {
  return readCreepRuns(value, 'creep', map)
}

/**
 * Checks the units the units' states name: a loaded unit's transport, and an addon's building,
 * each a unit of the scenario of the same owner that can hold it.
 */
function checkUnitReferences(units: ReadonlyArray<ScenarioUnit>) {
  const byIndex = new Map(units.map(unit => [unit.index, unit]))
  const addonOf = new Map<number, number>()
  for (const [i, unit] of units.entries()) {
    if (unit.loadedIn !== undefined) {
      const path = `units[${i}].loadedIn`
      const transport = byIndex.get(unit.loadedIn)
      if (!transport || transport.index === unit.index) {
        fail(path, 'names no other unit of the scenario')
      }
      if (!TRANSPORT_TYPES.includes(transport.unitType) || transport.loadedIn !== undefined) {
        fail(path, 'names a unit that carries no others')
      }
      if (transport.owner !== unit.owner) {
        fail(path, "names another player's unit")
      }
      if (transport.unitType === BUNKER && !BUNKER_PASSENGERS.includes(unit.unitType)) {
        fail(path, 'names a Bunker, which takes no unit of this type')
      }
      if (TRANSPORT_TYPES.includes(unit.unitType) || ADDON_BUILDINGS.has(unit.unitType)) {
        fail(path, 'is set on a unit no transport carries')
      }
    }
    if (unit.rally?.unit !== undefined && !byIndex.has(unit.rally.unit)) {
      fail(`units[${i}].rally.unit`, 'names no unit of the scenario')
    }
    if (unit.builder !== undefined) {
      const builder = byIndex.get(unit.builder)
      if (!builder || builder.unitType !== SCV || builder.owner !== unit.owner) {
        fail(`units[${i}].builder`, "names no SCV of the unit's owner")
      }
    }
    if (unit.attachedTo !== undefined) {
      const path = `units[${i}].attachedTo`
      const building = byIndex.get(unit.attachedTo)
      if (!building) {
        fail(path, 'names no unit of the scenario')
      }
      if (!ADDON_BUILDINGS.get(unit.unitType)?.includes(building.unitType) || building.lifted) {
        fail(path, 'names a unit this addon does not attach to')
      }
      if (building.owner !== unit.owner) {
        fail(path, "names another player's unit")
      }
      if (addonOf.has(unit.attachedTo)) {
        fail(path, 'names a building another addon is attached to')
      }
      addonOf.set(unit.attachedTo, unit.index)
    }
  }
}

/** The most frames a goal, a run or a moment can reach: two hours of game time at 24 a second. */
const MAX_FRAME = 24 * 60 * 60 * 2
const MAX_AREAS = 16
const MAX_AREA_NAME = 32
const MAX_GOALS = 16
/** The longest a goal's label can be. */
const MAX_GOAL_LABEL = 24
const MAX_GATHER_AMOUNT = 1_000_000
const MAX_RUN_COMMANDS = 100_000
const MAX_COMMAND_BYTES = 128
const MAX_MOMENTS = 64
/** The longest a moment's hint can stay up, in frames: a minute. */
const MAX_MOMENT_WINDOW = 24 * 60
const MAX_MOMENT_CAPTION = 120
const MAX_MOMENT_MARKS = 8
const MAX_RING_UNITS = 64
const MIN_PATH_POINTS = 2
const MAX_PATH_POINTS = 32
const MAX_KEY_TEXT = 24
const MAX_ATTEMPT_EVENTS = 100_000
/** The most keys a recorded camera track can hold. */
export const MAX_CAMERA_KEYS = 4000
const MAX_SEED = 0xffff_ffff
const MAX_LEVEL_MMR = 10_000
const HEX_HASH_PATTERN = /^[0-9a-f]{16}$/
const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/

function optionalLine(value: unknown, path: string, maxLength: number): string | undefined {
  return value === undefined ? undefined : string(value, path, maxLength)
}

/** What the parts of a scenario that refer to its other parts are checked against. */
interface ScenarioContext {
  map: ScenarioMap
  playerCount: number
  /** The scenario's units by their `index`. */
  units: ReadonlyMap<number, ScenarioUnit>
  areaCount: number
}

function mapX(value: unknown, path: string, map: ScenarioMap): number {
  return integer(value, path, 0, map.width * 32 - 1)
}

function mapY(value: unknown, path: string, map: ScenarioMap): number {
  return integer(value, path, 0, map.height * 32 - 1)
}

function readPoint(value: unknown, path: string, map: ScenarioMap): ScenarioPoint {
  const point = record(value, path)
  return { x: mapX(point.x, `${path}.x`, map), y: mapY(point.y, `${path}.y`, map) }
}

function readAreas(value: unknown, map: ScenarioMap): ScenarioArea[] {
  const names = new Set<string>()
  return array(value, 'areas', MAX_AREAS).map((value, i) => {
    const path = `areas[${i}]`
    const area = record(value, path)
    const name = string(area.name, `${path}.name`, MAX_AREA_NAME)
    if (!name.length) {
      fail(`${path}.name`, 'is empty')
    }
    if (names.has(name)) {
      fail(`${path}.name`, 'is the name of another area')
    }
    names.add(name)
    const left = mapX(area.left, `${path}.left`, map)
    const right = mapX(area.right, `${path}.right`, map)
    const top = mapY(area.top, `${path}.top`, map)
    const bottom = mapY(area.bottom, `${path}.bottom`, map)
    if (left > right) {
      fail(`${path}.left`, "is right of the area's right edge")
    }
    if (top > bottom) {
      fail(`${path}.top`, "is below the area's bottom edge")
    }
    return { name, left, top, right, bottom }
  })
}

function readFrame(value: unknown, path: string, min = 1): number {
  return integer(value, path, min, MAX_FRAME)
}

function optionalFrame(value: unknown, path: string): number | undefined {
  return value === undefined ? undefined : readFrame(value, path)
}

function optionalUnitType(value: unknown, path: string): number | undefined {
  return value === undefined ? undefined : integer(value, path, 0, UNIT_TYPE_COUNT - 1)
}

function readArea(value: unknown, path: string, ctx: ScenarioContext): number {
  const area = integer(value, path, 0, MAX_AREAS - 1)
  if (area >= ctx.areaCount) {
    fail(path, 'names no area of the scenario')
  }
  return area
}

/** The `ScenarioUnit.index`es of a goal's `units`, each a unit of `owner` the scenario has. */
function readGoalUnits(
  value: unknown,
  path: string,
  ctx: ScenarioContext,
  owner: number,
): number[] {
  const units = array(value, path, MAX_UNITS).map((value, i) => {
    const index = integer(value, `${path}[${i}]`, 0, MAX_UNITS - 1)
    const unit = ctx.units.get(index)
    if (!unit) {
      fail(`${path}[${i}]`, 'names no unit of the scenario')
    }
    if (unit.owner !== owner) {
      fail(`${path}[${i}]`, `names a unit that player ${owner} does not own`)
    }
    return index
  })
  if (!units.length) {
    fail(path, 'is empty')
  }
  if (new Set(units).size !== units.length) {
    fail(path, 'names a unit more than once')
  }
  return units
}

/** A player of the scenario other than the local one. */
function readOpponent(value: unknown, path: string, ctx: ScenarioContext): number {
  const owner = integer(value, path, 0, ctx.playerCount - 1)
  if (owner === 0) {
    fail(path, 'is the local player, whose units are not there to be killed or seen')
  }
  return owner
}

function readPassGoal(value: unknown, path: string, ctx: ScenarioContext): PassGoal {
  const goal = record(value, path)
  const kind = oneOf(goal.kind, `${path}.kind`, ALL_PASS_GOAL_KINDS)
  const label = optionalLine(goal.label, `${path}.label`, MAX_GOAL_LABEL)
  const extras = label !== undefined ? { label } : {}
  switch (kind) {
    case 'kill': {
      const owner = readOpponent(goal.owner, `${path}.owner`, ctx)
      const unitType = optionalUnitType(goal.unitType, `${path}.unitType`)
      const units =
        goal.units === undefined
          ? undefined
          : readGoalUnits(goal.units, `${path}.units`, ctx, owner)
      const count = integer(goal.count, `${path}.count`, 1, MAX_UNITS)
      if (units !== undefined && count > units.length) {
        fail(`${path}.count`, 'is more than the units the goal names')
      }
      return {
        kind,
        owner,
        ...(unitType !== undefined ? { unitType } : {}),
        ...(units !== undefined ? { units } : {}),
        count,
        ...extras,
      }
    }
    case 'have': {
      const unitType = optionalUnitType(goal.unitType, `${path}.unitType`)
      const tech =
        goal.tech === undefined ? undefined : integer(goal.tech, `${path}.tech`, 0, TECH_COUNT - 1)
      const upgrade =
        goal.upgrade === undefined
          ? undefined
          : integer(goal.upgrade, `${path}.upgrade`, 0, UPGRADE_COUNT - 1)
      if ([unitType, tech, upgrade].filter(v => v !== undefined).length !== 1) {
        fail(path, 'does not have exactly one of unitType, tech and upgrade')
      }
      // A tech is had or not; an upgrade has up to 255 levels; units are as many as a game holds.
      let mostCount = MAX_UNITS
      if (tech !== undefined) {
        mostCount = 1
      } else if (upgrade !== undefined) {
        mostCount = 255
      }
      const count = integer(goal.count, `${path}.count`, 1, mostCount)
      const byFrame = optionalFrame(goal.byFrame, `${path}.byFrame`)
      return {
        kind,
        ...(unitType !== undefined ? { unitType } : {}),
        ...(tech !== undefined ? { tech } : {}),
        ...(upgrade !== undefined ? { upgrade } : {}),
        count,
        ...(byFrame !== undefined ? { byFrame } : {}),
        ...extras,
      }
    }
    case 'reach': {
      const unitType = optionalUnitType(goal.unitType, `${path}.unitType`)
      return {
        kind,
        area: readArea(goal.area, `${path}.area`, ctx),
        ...(unitType !== undefined ? { unitType } : {}),
        count: integer(goal.count, `${path}.count`, 1, MAX_UNITS),
        ...extras,
      }
    }
    case 'spot':
      return {
        kind,
        unitType: integer(goal.unitType, `${path}.unitType`, 0, UNIT_TYPE_COUNT - 1),
        owner: readOpponent(goal.owner, `${path}.owner`, ctx),
        ...extras,
      }
    case 'gather': {
      const byFrame = optionalFrame(goal.byFrame, `${path}.byFrame`)
      return {
        kind,
        resource: oneOf(goal.resource, `${path}.resource`, ALL_GATHERED_RESOURCES),
        amount: integer(goal.amount, `${path}.amount`, 1, MAX_GATHER_AMOUNT),
        ...(byFrame !== undefined ? { byFrame } : {}),
        ...extras,
      }
    }
    case 'survive':
      return { kind, untilFrame: readFrame(goal.untilFrame, `${path}.untilFrame`), ...extras }
    default:
      return kind satisfies never
  }
}

function readFailGoal(value: unknown, path: string, ctx: ScenarioContext): FailGoal {
  const goal = record(value, path)
  const kind = oneOf(goal.kind, `${path}.kind`, ALL_FAIL_GOAL_KINDS)
  const label = optionalLine(goal.label, `${path}.label`, MAX_GOAL_LABEL)
  const extras = label !== undefined ? { label } : {}
  switch (kind) {
    case 'loseMoreThan': {
      const unitType = optionalUnitType(goal.unitType, `${path}.unitType`)
      const units =
        goal.units === undefined ? undefined : readGoalUnits(goal.units, `${path}.units`, ctx, 0)
      return {
        kind,
        ...(unitType !== undefined ? { unitType } : {}),
        ...(units !== undefined ? { units } : {}),
        count: integer(goal.count, `${path}.count`, 0, MAX_UNITS),
        ...extras,
      }
    }
    case 'enemyEnters': {
      const byFrame = optionalFrame(goal.byFrame, `${path}.byFrame`)
      return {
        kind,
        area: readArea(goal.area, `${path}.area`, ctx),
        ...(byFrame !== undefined ? { byFrame } : {}),
        ...extras,
      }
    }
    case 'timeRunsOut':
      return { kind, frame: readFrame(goal.frame, `${path}.frame`), ...extras }
    default:
      return kind satisfies never
  }
}

function readLevels(value: unknown): ScenarioLevels {
  const levels = record(value, 'levels')
  const headline = oneOf(levels.headline, 'levels.headline', ALL_HEADLINE_METRICS)
  const bars = record(levels.bars, 'levels.bars')
  const read = (key: keyof LevelBars) =>
    integer(bars[key], `levels.bars.${key}`, 0, MAX_HEADLINE_VALUE)
  const result: LevelBars = {
    silver: read('silver'),
    gold: read('gold'),
    platinum: read('platinum'),
    diamond: read('diamond'),
    champion: read('champion'),
  }
  const lower = isLowerBetter(headline)
  const keys = ALL_LEVEL_TIERS.slice(1) as Array<keyof LevelBars>
  for (let i = 1; i < keys.length; i++) {
    const before = result[keys[i - 1]]
    const after = result[keys[i]]
    if (lower ? after >= before : after <= before) {
      fail(
        `levels.bars.${keys[i]}`,
        `is not ${lower ? 'lower' : 'higher'} than ${keys[i - 1]}, as ${headline} needs`,
      )
    }
  }
  if (levels.setBy !== 'author') {
    fail('levels.setBy', 'is not author')
  }
  return {
    headline,
    bars: result,
    setBy: 'author',
    ...(levels.run !== undefined
      ? { run: integer(levels.run, 'levels.run', 0, MAX_HEADLINE_VALUE) }
      : {}),
  }
}

/** The goals of a scenario, both lists written. */
function readGoals(value: unknown, ctx: ScenarioContext): ScenarioGoals {
  const goals = record(value, 'goals')
  return {
    pass: array(goals.pass, 'goals.pass', MAX_GOALS).map((goal, i) =>
      readPassGoal(goal, `goals.pass[${i}]`, ctx),
    ),
    fail: array(goals.fail, 'goals.fail', MAX_GOALS).map((goal, i) =>
      readFailGoal(goal, `goals.fail[${i}]`, ctx),
    ),
  }
}

/** The length in bytes of what the base64 `text` decodes to, or `undefined` if it is no base64. */
function base64ByteLength(text: string): number | undefined {
  if (text.length % 4 !== 0 || !BASE64_PATTERN.test(text)) {
    return undefined
  }
  const padding = text.length - text.replace(/=+$/, '').length
  return (text.length / 4) * 3 - padding
}

/** The commands of a run or an attempt of `frames` frames, in the order they ran. */
function readCommands(
  value: unknown,
  path: string,
  playerCount: number,
  frames: number,
): ScenarioCommand[] {
  let previousFrame = 0
  return array(value, path, MAX_RUN_COMMANDS).map((value, i) => {
    const commandPath = `${path}[${i}]`
    const command = record(value, commandPath)
    const frame = integer(command.frame, `${commandPath}.frame`, 0, frames)
    if (frame < previousFrame) {
      fail(`${commandPath}.frame`, 'is before the frame of the command before it')
    }
    previousFrame = frame
    const bytes = string(
      command.bytes,
      `${commandPath}.bytes`,
      Math.ceil(MAX_COMMAND_BYTES / 3) * 4,
    )
    const byteLength = base64ByteLength(bytes)
    if (byteLength === undefined) {
      fail(`${commandPath}.bytes`, 'is not base64')
    }
    if (byteLength < 1 || byteLength > MAX_COMMAND_BYTES) {
      fail(`${commandPath}.bytes`, `is not from 1 to ${MAX_COMMAND_BYTES} bytes`)
    }
    return {
      frame,
      player: integer(command.player, `${commandPath}.player`, 0, playerCount - 1),
      bytes,
    }
  })
}

const MAX_REPLAY_COMMAND_UNITS = 13
const MAX_REPLAY_GROUPS = 10
const MAX_REPLAY_TAGS = 12
const MAX_REPLAY_GROUP_TAGS = 12
const MAX_REPLAY_FRAMES = 0xffff_ffff

function readTags(value: unknown, path: string, max: number): number[] {
  return array(value, path, max).map((tag, i) => integer(tag, `${path}[${i}]`, 0, 0xffff_ffff))
}

function readReplayPlayerState(value: unknown, path: string): ScenarioReplayPlayerState {
  const state = record(value, path)
  const selection =
    state.selection === undefined
      ? undefined
      : readTags(state.selection, `${path}.selection`, MAX_REPLAY_TAGS)
  const seen = new Set<number>()
  const groups =
    state.groups === undefined
      ? undefined
      : array(state.groups, `${path}.groups`, MAX_REPLAY_GROUPS).map((value, i) => {
          const groupPath = `${path}.groups[${i}]`
          const entry = array(value, groupPath, 2)
          if (entry.length !== 2) {
            fail(groupPath, 'is not a group and its units')
          }
          const group = integer(entry[0], `${groupPath}[0]`, 0, 9)
          if (seen.has(group)) {
            fail(`${groupPath}[0]`, `is group ${group} again`)
          }
          seen.add(group)
          const tags = readTags(entry[1], `${groupPath}[1]`, MAX_REPLAY_GROUP_TAGS)
          return [group, tags] as [number, number[]]
        })
  return {
    ...(selection?.length ? { selection } : {}),
    ...(groups?.length ? { groups } : {}),
  }
}

function readReplayUnit(value: unknown, path: string, playerCount: number): ScenarioReplayUnit {
  const unit = array(value, path, 5)
  if (unit.length !== 5) {
    fail(path, 'is not a tag, an owner, a unit type and a position')
  }
  const owner = integer(unit[1], `${path}[1]`, 0, NO_REPLAY_OWNER)
  if (owner >= playerCount && owner !== NO_REPLAY_OWNER) {
    fail(`${path}[1]`, 'is no player of the scenario')
  }
  return [
    integer(unit[0], `${path}[0]`, 0, 0xffff_ffff),
    owner,
    integer(unit[2], `${path}[2]`, 0, 0xffff),
    integer(unit[3], `${path}[3]`, -0x8000, 0x7fff),
    integer(unit[4], `${path}[4]`, -0x8000, 0x7fff),
  ]
}

/** The replay a scenario with `unitCount` units and `playerCount` players was taken from. */
function readReplaySource(
  value: unknown,
  unitCount: number,
  playerCount: number,
): ScenarioReplaySource {
  const path = 'fromReplay'
  const source = record(value, path)
  const frame = integer(source.frame, `${path}.frame`, 0, MAX_REPLAY_FRAMES)
  const frames = integer(source.frames, `${path}.frames`, 0, MAX_REPLAY_FRAMES)
  const unitTags = readTags(source.unitTags, `${path}.unitTags`, MAX_UNITS)
  if (unitTags.length !== unitCount) {
    fail(`${path}.unitTags`, 'does not have a tag for each unit of the scenario')
  }
  const players = array(source.players, `${path}.players`, MAX_PLAYERS).map((value, i) =>
    readReplayPlayerState(value, `${path}.players[${i}]`),
  )
  if (players.length !== playerCount) {
    fail(`${path}.players`, 'does not have a state for each player of the scenario')
  }
  const commands = readTaggedCommands(source.commands, `${path}.commands`, frames, playerCount).map(
    ({ command, read }, i) => ({
      frame: read.frame,
      player: integer(command.player, `${path}.commands[${i}].player`, 0, playerCount - 1),
      bytes: read.bytes,
      ...(read.units ? { units: read.units } : {}),
    }),
  )
  return { frame, frames, unitTags, players, commands }
}

/**
 * Commands of `frames` frames that name units by tags of their own, each with the units it names
 * (see `ScenarioReplayCommand`), in the order they ran: each command's record and what was read of
 * it.
 */
function readTaggedCommands(
  value: unknown,
  path: string,
  frames: number,
  playerCount: number,
): Array<{ command: Record<string, unknown>; read: ScenarioRecordedCommand }> {
  let previousFrame = 0
  return array(value, path, MAX_RUN_COMMANDS).map((value, i) => {
    const commandPath = `${path}[${i}]`
    const command = record(value, commandPath)
    const commandFrame = integer(command.frame, `${commandPath}.frame`, 0, frames)
    if (commandFrame < previousFrame) {
      fail(`${commandPath}.frame`, 'is before the frame of the command before it')
    }
    previousFrame = commandFrame
    const bytes = string(
      command.bytes,
      `${commandPath}.bytes`,
      Math.ceil(MAX_COMMAND_BYTES / 3) * 4,
    )
    const byteLength = base64ByteLength(bytes)
    if (byteLength === undefined) {
      fail(`${commandPath}.bytes`, 'is not base64')
    }
    if (byteLength < 1 || byteLength > MAX_COMMAND_BYTES) {
      fail(`${commandPath}.bytes`, `is not from 1 to ${MAX_COMMAND_BYTES} bytes`)
    }
    const units =
      command.units === undefined
        ? undefined
        : array(command.units, `${commandPath}.units`, MAX_REPLAY_COMMAND_UNITS).map((unit, j) =>
            readReplayUnit(unit, `${commandPath}.units[${j}]`, playerCount),
          )
    return {
      command,
      read: { frame: commandFrame, bytes, ...(units?.length ? { units } : {}) },
    }
  })
}

/** The most groups a computer player's rules can have. */
const MAX_RULE_GROUPS = 16
const MAX_RULE_GROUP_NAME = 32
/** The most timed orders one rule group can have. */
const MAX_GROUP_ORDERS = 64
const MIN_REPEAT_EVERY = 24
const MAX_CHASE_RANGE = 32

/** The rules of the player with index `playerIndex`, at `path`. */
function readRules(
  value: unknown,
  path: string,
  playerIndex: number,
  ctx: ScenarioContext,
): ScenarioRules {
  const rules = record(value, path)
  const inGroup = new Set<number>()
  const groups = array(rules.groups, `${path}.groups`, MAX_RULE_GROUPS).map((value, i) => {
    const groupPath = `${path}.groups[${i}]`
    const group = record(value, groupPath)
    const name = string(group.name, `${groupPath}.name`, MAX_RULE_GROUP_NAME)
    if (!name.trim()) {
      fail(`${groupPath}.name`, 'is empty')
    }
    const units = array(group.units, `${groupPath}.units`, MAX_UNITS).map((value, j) => {
      const unitPath = `${groupPath}.units[${j}]`
      const index = integer(value, unitPath, 0, MAX_UNITS - 1)
      const unit = ctx.units.get(index)
      if (!unit) {
        fail(unitPath, 'names no unit of the scenario')
      }
      if (unit.owner !== playerIndex) {
        fail(unitPath, 'names a unit of another player')
      }
      if (inGroup.has(index)) {
        fail(unitPath, 'names a unit that is already in a group')
      }
      inGroup.add(index)
      return index
    })
    let previousFrame = 0
    const orders = array(group.orders, `${groupPath}.orders`, MAX_GROUP_ORDERS).map((value, j) => {
      const orderPath = `${groupPath}.orders[${j}]`
      const timed = record(value, orderPath)
      const frame = integer(timed.frame, `${orderPath}.frame`, 0, MAX_FRAMES)
      if (frame < previousFrame) {
        fail(`${orderPath}.frame`, 'is before the frame of the order before it')
      }
      previousFrame = frame
      const order = readOrder(timed.order, `${orderPath}.order`)
      if (order.kind === 'attackUnit' && !ctx.units.has(order.target)) {
        fail(`${orderPath}.order.target`, 'names no unit of the scenario')
      }
      return { frame, order }
    })
    if (typeof group.fightBack !== 'boolean') {
      fail(`${groupPath}.fightBack`, 'is not true or false')
    }
    let retreat: ScenarioRetreat | undefined
    if (group.retreat !== undefined) {
      const retreatPath = `${groupPath}.retreat`
      const read = record(group.retreat, retreatPath)
      retreat = {
        below: integer(read.below, `${retreatPath}.below`, 1, 99),
        x: mapX(read.x, `${retreatPath}.x`, ctx.map),
        y: mapY(read.y, `${retreatPath}.y`, ctx.map),
      }
    }
    let chase: ScenarioChase | undefined
    if (group.chase !== undefined) {
      const chasePath = `${groupPath}.chase`
      const read = record(group.chase, chasePath)
      chase = { range: integer(read.range, `${chasePath}.range`, 1, MAX_CHASE_RANGE) }
    }
    const repeatEvery =
      group.repeatEvery === undefined
        ? undefined
        : integer(group.repeatEvery, `${groupPath}.repeatEvery`, MIN_REPEAT_EVERY, MAX_FRAMES)
    if (repeatEvery !== undefined && orders.some(o => o.frame >= repeatEvery)) {
      fail(`${groupPath}.repeatEvery`, 'is not more than the frame of every order of the group')
    }
    return {
      name,
      units,
      orders,
      fightBack: group.fightBack,
      ...(retreat !== undefined ? { retreat } : {}),
      ...(chase !== undefined ? { chase } : {}),
      ...(repeatEvery !== undefined ? { repeatEvery } : {}),
    }
  })
  return { groups }
}

/**
 * The recording of the player at `path`, in a scenario with `unitCount` units, `playerCount`
 * players and `areaCount` areas.
 */
function readRecording(
  value: unknown,
  path: string,
  unitCount: number,
  playerCount: number,
  areaCount: number,
): ScenarioRecording {
  const recording = record(value, path)
  const frames = readFrame(recording.frames, `${path}.frames`)
  const unitTags = readTags(recording.unitTags, `${path}.unitTags`, MAX_UNITS)
  if (unitTags.length !== unitCount) {
    fail(`${path}.unitTags`, 'does not have a tag for each unit of the scenario')
  }
  const state = readReplayPlayerState(recording, path)
  const commands = readTaggedCommands(
    recording.commands,
    `${path}.commands`,
    frames,
    playerCount,
  ).map(x => x.read)
  return {
    frames,
    unitTags,
    ...state,
    commands,
    then: readRecordingEnd(recording.then, `${path}.then`, areaCount),
  }
}

function readRecordingEnd(value: unknown, path: string, areaCount: number): ScenarioRecordingEnd {
  const end = record(value, path)
  const kind = oneOf(end.kind, `${path}.kind`, ALL_RECORDING_END_KINDS)
  switch (kind) {
    case 'stay':
    case 'hunt':
      return { kind }
    case 'attackMoveTo': {
      const area = integer(end.area, `${path}.area`, 0, MAX_AREAS - 1)
      if (area >= areaCount) {
        fail(`${path}.area`, 'names no area of the scenario')
      }
      return { kind, area }
    }
    default:
      return kind satisfies never
  }
}

function readCameraTrack(
  value: unknown,
  path: string,
  frames: number,
  map: ScenarioMap,
): CameraKey[] {
  let previous = -1
  return array(value, path, MAX_CAMERA_KEYS).map((value, i) => {
    const keyPath = `${path}[${i}]`
    const key = record(value, keyPath)
    const frame = integer(key.frame, `${keyPath}.frame`, 0, frames)
    if (frame <= previous) {
      fail(`${keyPath}.frame`, 'is not after the frame of the key before it')
    }
    previous = frame
    return { frame, ...readPoint(key, keyPath, map) }
  })
}

function readRun(value: unknown, playerCount: number, map: ScenarioMap): ScenarioRun {
  const run = record(value, 'reference')
  const frames = readFrame(run.frames, 'reference.frames')
  const startHash =
    run.startHash === undefined ? undefined : string(run.startHash, 'reference.startHash', 16)
  if (startHash !== undefined && !HEX_HASH_PATTERN.test(startHash)) {
    fail('reference.startHash', 'is not 16 lowercase hex digits')
  }
  const opponentsHash =
    run.opponentsHash === undefined
      ? undefined
      : string(run.opponentsHash, 'reference.opponentsHash', 16)
  if (opponentsHash !== undefined && !HEX_HASH_PATTERN.test(opponentsHash)) {
    fail('reference.opponentsHash', 'is not 16 lowercase hex digits')
  }
  return {
    seed: integer(run.seed, 'reference.seed', 0, MAX_SEED),
    frames,
    commands: readCommands(run.commands, 'reference.commands', playerCount, frames),
    ...(startHash !== undefined ? { startHash } : {}),
    ...(run.camera !== undefined
      ? { camera: readCameraTrack(run.camera, 'reference.camera', frames, map) }
      : {}),
    ...(opponentsHash !== undefined ? { opponentsHash } : {}),
  }
}

function readMark(value: unknown, path: string, ctx: ScenarioContext): MomentMark {
  const mark = record(value, path)
  const kind = oneOf(mark.kind, `${path}.kind`, ALL_MOMENT_MARK_KINDS)
  switch (kind) {
    case 'move': {
      const from =
        mark.from === undefined ? undefined : readPoint(mark.from, `${path}.from`, ctx.map)
      return {
        kind,
        ...(from !== undefined ? { from } : {}),
        to: readPoint(mark.to, `${path}.to`, ctx.map),
      }
    }
    case 'ring': {
      const units = array(mark.units, `${path}.units`, MAX_RING_UNITS).map((unit, i) => {
        const index = integer(unit, `${path}.units[${i}]`, 0, MAX_UNITS - 1)
        if (!ctx.units.has(index)) {
          fail(`${path}.units[${i}]`, 'names no unit of the scenario')
        }
        return index
      })
      if (!units.length) {
        fail(`${path}.units`, 'is empty')
      }
      return { kind, units }
    }
    case 'path': {
      const points = array(mark.points, `${path}.points`, MAX_PATH_POINTS).map((point, i) =>
        readPoint(point, `${path}.points[${i}]`, ctx.map),
      )
      if (points.length < MIN_PATH_POINTS) {
        fail(`${path}.points`, `has fewer than ${MIN_PATH_POINTS} points`)
      }
      return { kind, points }
    }
    case 'key': {
      const text = string(mark.text, `${path}.text`, MAX_KEY_TEXT)
      if (!text.length) {
        fail(`${path}.text`, 'is empty')
      }
      return { kind, text }
    }
    default:
      return kind satisfies never
  }
}

function readMoments(value: unknown, ctx: ScenarioContext): ScenarioMoment[] {
  let previousFrame = 0
  return array(value, 'moments', MAX_MOMENTS).map((value, i) => {
    const path = `moments[${i}]`
    const moment = record(value, path)
    const frame = readFrame(moment.frame, `${path}.frame`, 0)
    if (frame < previousFrame) {
      fail(`${path}.frame`, 'is before the frame of the moment before it')
    }
    previousFrame = frame
    const caption = optionalLine(moment.caption, `${path}.caption`, MAX_MOMENT_CAPTION)
    return {
      frame,
      window: integer(moment.window, `${path}.window`, 1, MAX_MOMENT_WINDOW),
      ...(caption !== undefined ? { caption } : {}),
      marks: array(moment.marks, `${path}.marks`, MAX_MOMENT_MARKS).map((mark, j) =>
        readMark(mark, `${path}.marks[${j}]`, ctx),
      ),
    }
  })
}

function readAttemptEvent(
  value: unknown,
  path: string,
  frames: number,
  passGoals: number,
  failGoals: number,
): AttemptEvent {
  const event = record(value, path)
  const kind = oneOf(event.kind, `${path}.kind`, ALL_ATTEMPT_EVENT_KINDS)
  const frame = integer(event.frame, `${path}.frame`, 0, frames)
  switch (kind) {
    case 'met':
    case 'missed':
      return { kind, frame, goal: integer(event.goal, `${path}.goal`, 0, passGoals - 1) }
    case 'tripped':
      return { kind, frame, goal: integer(event.goal, `${path}.goal`, 0, failGoals - 1) }
    case 'kill':
    case 'loss':
      return {
        kind,
        frame,
        unitType: integer(event.unitType, `${path}.unitType`, 0, UNIT_TYPE_COUNT - 1),
      }
    default:
      return kind satisfies never
  }
}

/**
 * Checks that `value` (a parsed attempt) is an attempt at `scenario`, returning it with only the
 * fields the format has: its moments are among the scenario's, and its events name goals the
 * scenario has.
 */
export function readScenarioAttempt(
  value: unknown,
  scenario: SandboxScenario,
): ScenarioAttemptReadResult {
  try {
    const attempt = record(value, 'The attempt')
    const frames = integer(attempt.frames, 'frames', 0, MAX_FRAME)
    const passGoals = scenario.goals?.pass.length ?? 0
    const failGoals = scenario.goals?.fail.length ?? 0
    const outcome = oneOf(attempt.outcome, 'outcome', ALL_ATTEMPT_OUTCOMES)
    let level: AttemptLevel | undefined
    if (attempt.level !== undefined) {
      if (outcome !== 'passed') {
        fail('level', 'is set on an attempt that did not pass')
      }
      if (!scenario.levels) {
        fail('level', 'is set at a scenario without levels')
      }
      const read = record(attempt.level, 'level')
      level = {
        value: integer(read.value, 'level.value', 0, MAX_HEADLINE_VALUE),
        tier: oneOf(read.tier, 'level.tier', ALL_LEVEL_TIERS),
        mmr: integer(read.mmr, 'level.mmr', 0, MAX_LEVEL_MMR),
      }
    }
    return {
      ok: true,
      attempt: {
        seed: integer(attempt.seed, 'seed', 0, MAX_SEED),
        frames,
        outcome,
        ...(level !== undefined ? { level } : {}),
        commands: readCommands(attempt.commands, 'commands', scenario.players.length, frames),
        moments: array(attempt.moments, 'moments', scenario.moments?.length ?? 0).map((result, i) =>
          oneOf(result, `moments[${i}]`, ALL_MOMENT_RESULTS),
        ),
        events: array(attempt.events, 'events', MAX_ATTEMPT_EVENTS).map((event, i) =>
          readAttemptEvent(event, `events[${i}]`, frames, passGoals, failGoals),
        ),
        ...(attempt.camera !== undefined
          ? { camera: readCameraTrack(attempt.camera, 'camera', frames, scenario.map) }
          : {}),
      },
    }
  } catch (err) {
    if (err instanceof ScenarioError) {
      return { ok: false, reason: err.message }
    }
    throw err
  }
}

// The version 1 format held what is now the goals as a drill, with coaching steps and speeds that
// have no place in version 2. A version 1 file is checked by the rules it was written under, then
// converted.

const MAX_V1_DRILL_GOALS = 8
const MAX_V1_DRILL_STEPS = 32
/** The longest a version 1 drill's aim or a step's caption can be. */
const MAX_V1_DRILL_LINE = 120
/** The longest a version 1 drill's time goal can be, in seconds: an hour. */
const MAX_V1_DRILL_SECONDS = 3600
const V1_DRILL_SPEEDS: ReadonlyArray<number> = [0.25, 0.5, 1]
/** The time a game frame takes at the Fastest speed, in milliseconds. */
const FRAME_MILLISECONDS = 42

type V1DrillGoal =
  | { kind: 'kill'; count: number; owner: number; unitType?: number; label?: string }
  | { kind: 'loseAtMost'; count: number; unitType?: number; label?: string }
  | { kind: 'within'; seconds: number; label?: string }

interface V1Drill {
  aim: string
  goals: V1DrillGoal[]
  stepCount: number
}

function readV1Goal(value: unknown, path: string, players: number): V1DrillGoal {
  const goal = record(value, path)
  const kind = oneOf(goal.kind, `${path}.kind`, ['kill', 'loseAtMost', 'within'] as const)
  const label = optionalLine(goal.label, `${path}.label`, MAX_GOAL_LABEL)
  const unitType = optionalUnitType(goal.unitType, `${path}.unitType`)
  const extras = {
    ...(unitType !== undefined ? { unitType } : {}),
    ...(label !== undefined ? { label } : {}),
  }
  switch (kind) {
    case 'kill': {
      const owner = integer(goal.owner, `${path}.owner`, 0, players - 1)
      if (owner === 0) {
        fail(`${path}.owner`, 'is the local player, whose units are not there to be killed')
      }
      return { kind, count: integer(goal.count, `${path}.count`, 1, MAX_UNITS), owner, ...extras }
    }
    case 'loseAtMost':
      return { kind, count: integer(goal.count, `${path}.count`, 0, MAX_UNITS), ...extras }
    case 'within':
      return {
        kind,
        seconds: integer(goal.seconds, `${path}.seconds`, 1, MAX_V1_DRILL_SECONDS),
        ...(label !== undefined ? { label } : {}),
      }
    default:
      return kind satisfies never
  }
}

/** Checks the mark of a version 1 coaching step, which is not kept. */
function checkV1Mark(value: unknown, path: string, unitIndexes: ReadonlySet<number>) {
  const mark = record(value, path)
  const kind = oneOf(mark.kind, `${path}.kind`, ['none', 'moveTo', 'attack'] as const)
  switch (kind) {
    case 'none':
      return
    case 'moveTo':
      pixel(mark.x, `${path}.x`)
      pixel(mark.y, `${path}.y`)
      integer(mark.radius, `${path}.radius`, 16, 1024)
      return
    case 'attack': {
      const targets = array(mark.targets, `${path}.targets`, 64)
      for (const [i, target] of targets.entries()) {
        const index = integer(target, `${path}.targets[${i}]`, 0, MAX_UNITS - 1)
        if (!unitIndexes.has(index)) {
          fail(`${path}.targets[${i}]`, 'names no unit of the scenario')
        }
      }
      if (!targets.length) {
        fail(`${path}.targets`, 'is empty')
      }
      return
    }
    default:
      kind satisfies never
  }
}

function readV1Drill(value: unknown, players: number, unitIndexes: ReadonlySet<number>): V1Drill {
  const drill = record(value, 'drill')
  const goals = array(drill.goals, 'drill.goals', MAX_V1_DRILL_GOALS).map((goal, i) =>
    readV1Goal(goal, `drill.goals[${i}]`, players),
  )
  if (!goals.length) {
    fail('drill.goals', 'is empty')
  }
  const steps = array(drill.steps, 'drill.steps', MAX_V1_DRILL_STEPS)
  for (const [i, value] of steps.entries()) {
    const step = record(value, `drill.steps[${i}]`)
    if (typeof step.wait !== 'boolean') {
      fail(`drill.steps[${i}].wait`, 'is not true or false')
    }
    optionalLine(step.caption, `drill.steps[${i}].caption`, MAX_V1_DRILL_LINE)
    checkV1Mark(step.mark, `drill.steps[${i}].mark`, unitIndexes)
  }
  if (drill.repeatFrom !== undefined) {
    integer(drill.repeatFrom, 'drill.repeatFrom', 0, Math.max(steps.length - 1, 0))
    if (!steps.length) {
      fail('drill.repeatFrom', 'names a step of a drill that has none')
    }
  }
  const speeds = array(drill.speeds, 'drill.speeds', V1_DRILL_SPEEDS.length).map((speed, i) => {
    if (typeof speed !== 'number' || !V1_DRILL_SPEEDS.includes(speed)) {
      fail(`drill.speeds[${i}]`, `is not one of ${V1_DRILL_SPEEDS.join(', ')}`)
    }
    return speed
  })
  if (!speeds.length) {
    fail('drill.speeds', 'is empty')
  }
  if (speeds.some((speed, i) => i > 0 && speed <= speeds[i - 1])) {
    fail('drill.speeds', 'is not slowest first, each speed once')
  }
  if (!speeds.includes(1)) {
    fail('drill.speeds', 'does not hold full speed, 1, which a drill is passed at')
  }
  return {
    aim: string(drill.aim, 'drill.aim', MAX_V1_DRILL_LINE),
    goals,
    stepCount: steps.length,
  }
}

/**
 * The goals a version 1 drill's goals come to: kills pass, losses fail, and a time limit either
 * fails the attempt (where there are kills to make in it) or is a span to survive.
 */
function convertV1Goals(drill: V1Drill): ScenarioGoals {
  const hasKill = drill.goals.some(goal => goal.kind === 'kill')
  const pass: PassGoal[] = []
  const failing: FailGoal[] = []
  for (const goal of drill.goals) {
    const labelled = goal.label !== undefined ? { label: goal.label } : {}
    switch (goal.kind) {
      case 'kill':
        pass.push({
          kind: 'kill',
          owner: goal.owner,
          ...(goal.unitType !== undefined ? { unitType: goal.unitType } : {}),
          count: goal.count,
          ...labelled,
        })
        break
      case 'loseAtMost':
        failing.push({
          kind: 'loseMoreThan',
          ...(goal.unitType !== undefined ? { unitType: goal.unitType } : {}),
          count: goal.count,
          ...labelled,
        })
        break
      case 'within': {
        const frame = Math.round((goal.seconds * 1000) / FRAME_MILLISECONDS)
        if (hasKill) {
          failing.push({ kind: 'timeRunsOut', frame, ...labelled })
        } else {
          pass.push({ kind: 'survive', untilFrame: frame, ...labelled })
        }
        break
      }
      default:
        goal satisfies never
    }
  }
  return { pass, fail: failing }
}

/** A seed for a converted scenario, the same each time the scenario is read: 32-bit FNV-1a. */
function seedFromId(id: string): number {
  let hash = 0x811c9dc5
  for (const char of id.toLowerCase()) {
    hash ^= char.charCodeAt(0)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash
}

/**
 * Checks that `value` (a parsed scenario file) is a scenario this build can rebuild, returning it
 * with only the fields the format has. A file of an older format is checked by the rules it was
 * written under and converted to the current one; a file of a newer format is refused.
 */
export function readSandboxScenario(value: unknown): SandboxScenarioReadResult {
  try {
    const file = record(value, 'The file')
    const version = file.formatVersion
    if (
      typeof version !== 'number' ||
      !Number.isInteger(version) ||
      version < OLDEST_READABLE_FORMAT_VERSION
    ) {
      fail('formatVersion', 'is missing')
    }
    if (version > SANDBOX_SCENARIO_FORMAT_VERSION) {
      return {
        ok: false,
        reason: `It was saved by a newer version of ShieldBattery (format ${version}).`,
        newerVersion: true,
      }
    }

    const id = string(file.id, 'id', 64)
    if (!UUID_PATTERN.test(id)) {
      fail('id', 'is not a UUID')
    }
    const rawPlayers = array(file.players, 'players', MAX_PLAYERS)
    if (!rawPlayers.length) {
      fail('players', 'is empty')
    }
    const map = readMap(file.map)
    const readPlayers = rawPlayers.map((value, i) => readPlayer(value, `players[${i}]`, map))
    if (readPlayers[0].kind !== 'you' || readPlayers.slice(1).some(p => p.kind === 'you')) {
      fail('players', 'does not have the local player first and only once')
    }
    let players: ScenarioPlayer[] =
      version === 1
        ? readPlayers.map(p =>
            p.kind === 'computer' ? { ...p, controlledBy: 'holdStill' as const } : p,
          )
        : readPlayers
    const units = array(file.units, 'units', MAX_UNITS).map((value, i) =>
      readUnit(value, `units[${i}]`, players.length),
    )
    const byIndex = new Map<number, ScenarioUnit>()
    for (const unit of units) {
      if (byIndex.has(unit.index)) {
        fail('units', `has index ${unit.index} more than once`)
      }
      byIndex.set(unit.index, unit)
    }
    for (const [i, unit] of units.entries()) {
      if (unit.order.kind === 'attackUnit' && !byIndex.has(unit.order.target)) {
        fail(`units[${i}].order.target`, 'names no unit of the scenario')
      }
    }
    checkUnitReferences(units)
    const camera = record(file.camera, 'camera')
    let description =
      file.description === undefined ? undefined : string(file.description, 'description', 4096)
    const gameSubType =
      file.gameSubType === undefined ? undefined : integer(file.gameSubType, 'gameSubType', 1, 7)
    const creep = file.creep === undefined ? undefined : readCreep(file.creep, map)

    let converted: { fromVersion: 1; droppedSteps: number } | undefined
    let seed: number
    let varyLuck: boolean
    let vision: ScenarioVision
    let areas: ScenarioArea[] | undefined
    let goals: ScenarioGoals | undefined
    let levels: ScenarioLevels | undefined
    let reference: ScenarioRun | undefined
    let moments: ScenarioMoment[] | undefined
    let fromReplay: ScenarioReplaySource | undefined
    if (version === 1) {
      const drill =
        file.drill === undefined
          ? undefined
          : readV1Drill(file.drill, players.length, new Set(byIndex.keys()))
      converted = { fromVersion: 1, droppedSteps: drill?.stepCount ?? 0 }
      seed = seedFromId(id)
      varyLuck = false
      vision = 'fog'
      if (drill) {
        goals = convertV1Goals(drill)
        description ??= drill.aim
      }
    } else {
      seed = integer(file.seed, 'seed', 0, MAX_SEED)
      if (typeof file.varyLuck !== 'boolean') {
        fail('varyLuck', 'is not true or false')
      }
      varyLuck = file.varyLuck
      vision = oneOf(file.vision, 'vision', ALL_SCENARIO_VISIONS)
      areas = file.areas === undefined ? undefined : readAreas(file.areas, map)
      const ctx: ScenarioContext = {
        map,
        playerCount: players.length,
        units: byIndex,
        areaCount: areas?.length ?? 0,
      }
      goals = file.goals === undefined ? undefined : readGoals(file.goals, ctx)
      if (goals && !goals.pass.length && !goals.fail.length) {
        goals = undefined
      }
      if (file.levels !== undefined) {
        levels = readLevels(file.levels)
        if (!goals?.pass.length) {
          fail('levels', 'need a pass goal')
        }
      }
      reference =
        file.reference === undefined ? undefined : readRun(file.reference, players.length, map)
      moments = file.moments === undefined ? undefined : readMoments(file.moments, ctx)
      fromReplay =
        file.fromReplay === undefined
          ? undefined
          : readReplaySource(file.fromReplay, units.length, players.length)
      players = players.map((player, i) => {
        const path = `players[${i}]`
        const rawPlayer = rawPlayers[i] as Record<string, unknown>
        const rules = rawPlayer.rules
        if (rules === undefined) {
          if (player.controlledBy === 'rules') {
            fail(`${path}.controlledBy`, 'is rules, but the player has no rules')
          }
        } else if (player.controlledBy !== 'rules') {
          fail(`${path}.rules`, 'is set on a player not controlled by it')
        }
        const recording = rawPlayer.recording
        if (recording === undefined) {
          if (player.controlledBy === 'recorded') {
            fail(`${path}.controlledBy`, 'is recorded, but the player has no recording')
          }
        } else if (player.controlledBy !== 'recorded') {
          fail(`${path}.recording`, 'is set on a player not controlled by it')
        }
        const replayEnd = rawPlayer.replayEnd
        if (replayEnd !== undefined && player.controlledBy !== 'replay') {
          fail(`${path}.replayEnd`, 'is set on a player not controlled by the replay')
        }
        return {
          ...player,
          ...(replayEnd !== undefined
            ? {
                replayEnd: readRecordingEnd(replayEnd, `${path}.replayEnd`, areas?.length ?? 0),
              }
            : {}),
          ...(recording !== undefined
            ? {
                recording: readRecording(
                  recording,
                  `${path}.recording`,
                  units.length,
                  players.length,
                  areas?.length ?? 0,
                ),
              }
            : {}),
          ...(rules !== undefined ? { rules: readRules(rules, `${path}.rules`, i, ctx) } : {}),
        }
      })
    }

    const scenario: SandboxScenario = {
      formatVersion: SANDBOX_SCENARIO_FORMAT_VERSION,
      id,
      name: string(file.name, 'name', 256),
      ...(description !== undefined ? { description } : {}),
      createdAt: date(file.createdAt, 'createdAt'),
      updatedAt: date(file.updatedAt, 'updatedAt'),
      map,
      gameType: oneOf(file.gameType, 'gameType', ALL_GAME_TYPES),
      ...(gameSubType !== undefined ? { gameSubType } : {}),
      players,
      units,
      resources: array(file.resources, 'resources', MAX_UNITS).map((value, i) => {
        const resource = record(value, `resources[${i}]`)
        return {
          x: pixel(resource.x, `resources[${i}].x`),
          y: pixel(resource.y, `resources[${i}].y`),
          amount: integer(resource.amount, `resources[${i}].amount`, 0, 0xffff),
        }
      }),
      cheats: array(file.cheats, 'cheats', ALL_SANDBOX_CHEATS.length).map((value, i, all) => {
        const cheat = oneOf(value, `cheats[${i}]`, ALL_SANDBOX_CHEATS)
        if (all.indexOf(value) !== i) {
          fail(`cheats[${i}]`, 'names a cheat named before it')
        }
        return cheat
      }),
      camera: { x: pixel(camera.x, 'camera.x'), y: pixel(camera.y, 'camera.y') },
      ...(creep?.length ? { creep } : {}),
      seed,
      varyLuck,
      vision,
      ...(areas?.length ? { areas } : {}),
      ...(goals !== undefined ? { goals } : {}),
      ...(levels !== undefined ? { levels } : {}),
      ...(reference !== undefined ? { reference } : {}),
      ...(moments?.length ? { moments } : {}),
      ...(fromReplay !== undefined ? { fromReplay } : {}),
    }
    if (scenario.gameType === GameType.UseMapSettings) {
      fail('gameType', 'is Use map settings, which scenarios are not saved for')
    }
    return { ok: true, scenario, ...(converted ? { converted } : {}) }
  } catch (err) {
    if (err instanceof ScenarioError) {
      return { ok: false, reason: err.message }
    }
    throw err
  }
}

/** Fields of a scenario that say nothing of what an attempt is asked to do. */
const CHALLENGE_LEFT_OUT: ReadonlySet<string> = new Set([
  'formatVersion',
  'id',
  'name',
  'description',
  'createdAt',
  'updatedAt',
  'camera',
  'moments',
  'reference',
])

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(item => canonicalJson(item) ?? 'null').join(',')}]`
  }
  if (typeof value === 'object' && value !== null) {
    const entries = Object.keys(value)
      .sort()
      .flatMap(key => {
        const text = canonicalJson((value as Record<string, unknown>)[key])
        return text === undefined ? [] : [`${JSON.stringify(key)}:${text}`]
      })
    return `{${entries.join(',')}}`
  }
  return JSON.stringify(value)
}

/** The `index` of each unit `unit` names, with the field that names it. */
function unitReferences(unit: ScenarioUnit): Array<[field: string, index: number]> {
  const references: Array<[string, number]> = []
  if (unit.order.kind === 'attackUnit') {
    references.push(['target', unit.order.target])
  }
  if (unit.loadedIn !== undefined) {
    references.push(['loadedIn', unit.loadedIn])
  }
  if (unit.attachedTo !== undefined) {
    references.push(['attachedTo', unit.attachedTo])
  }
  if (unit.builder !== undefined) {
    references.push(['builder', unit.builder])
  }
  if (unit.rally?.unit !== undefined) {
    references.push(['rally', unit.rally.unit])
  }
  return references
}

/** `unit` with its own index and each index it names another unit by given by `renumber`. */
function renumberUnit(unit: ScenarioUnit, renumber: (index: number) => number): ScenarioUnit {
  const renumbered: ScenarioUnit = { ...unit, index: renumber(unit.index) }
  if (unit.order.kind === 'attackUnit') {
    renumbered.order = { kind: 'attackUnit', target: renumber(unit.order.target) }
  }
  if (unit.loadedIn !== undefined) {
    renumbered.loadedIn = renumber(unit.loadedIn)
  }
  if (unit.attachedTo !== undefined) {
    renumbered.attachedTo = renumber(unit.attachedTo)
  }
  if (unit.builder !== undefined) {
    renumbered.builder = renumber(unit.builder)
  }
  if (unit.rally?.unit !== undefined) {
    renumbered.rally = { ...unit.rally, unit: renumber(unit.rally.unit) }
  }
  if (unit.parasitedBy) {
    renumbered.parasitedBy = sortedNumbers(unit.parasitedBy)
  }
  if (unit.blindedBy) {
    renumbered.blindedBy = sortedNumbers(unit.blindedBy)
  }
  return renumbered
}

function sortedNumbers(values: ReadonlyArray<number>): number[] {
  return [...values].sort((a, b) => a - b)
}

/** `order` with the unit it attacks, if any, given by `renumber`. */
function renumberOrder(order: ScenarioOrder, renumber: (index: number) => number): ScenarioOrder {
  return order.kind === 'attackUnit'
    ? { kind: 'attackUnit', target: renumber(order.target) }
    : order
}

/** The tiles `runs` cover, as the runs along rows a capture writes: by row, then column. */
function canonicalRuns(runs: ReadonlyArray<ScenarioCreepRun>): ScenarioCreepRun[] {
  const sorted = [...runs].sort((a, b) => a[0] - b[0] || a[1] - b[1])
  const merged: ScenarioCreepRun[] = []
  for (const [y, x, length] of sorted) {
    const last = merged.at(-1)
    if (last && last[0] === y && x <= last[1] + last[2]) {
      last[2] = Math.max(last[2], x + length - last[1])
    } else {
      merged.push([y, x, length])
    }
  }
  return merged
}

function compareText(a: string, b: string): number {
  if (a === b) {
    return 0
  }
  return a < b ? -1 : 1
}

/**
 * The order of `units` by what each is, its `index` aside: by the unit itself, the units it names
 * and those that name it, and `labels`, what else names each of them (goals, rules groups, the tags
 * recordings know it by). Returns positions in `units`. Units alike in all of that keep the order
 * they had, which only units no saved position tells apart can be left in.
 */
function unitOrder(units: ReadonlyArray<ScenarioUnit>, labels: ReadonlyArray<string[]>): number[] {
  const positionOf = new Map(units.map((unit, i) => [unit.index, i]))
  const references = units.map(unit =>
    unitReferences(unit).flatMap(([field, index]) => {
      const target = positionOf.get(index)
      return target === undefined ? [] : [[field, target] as const]
    }),
  )
  const referrers = units.map((): Array<readonly [string, number]> => [])
  references.forEach((named, i) => {
    for (const [field, target] of named) {
      referrers[target].push([field, i])
    }
  })
  // Each round tells apart the units whose neighbours were told apart in the round before, until
  // a round tells none more apart.
  const rank = (keys: string[]): number[] => {
    const ranks = new Map([...new Set(keys)].sort(compareText).map((key, i) => [key, i]))
    return keys.map(key => ranks.get(key)!)
  }
  let ranks = rank(
    units.map((unit, i) =>
      canonicalJson([renumberUnit(unit, () => 0), [...labels[i]].sort(compareText)]),
    ),
  )
  let kinds = new Set(ranks).size
  for (let round = 0; round < units.length; round++) {
    const next = rank(
      units.map((_, i) =>
        canonicalJson([
          ranks[i],
          references[i].map(([field, target]) => `${field}>${ranks[target]}`),
          referrers[i].map(([field, from]) => `${field}<${ranks[from]}`).sort(compareText),
        ]),
      ),
    )
    const nextKinds = new Set(next).size
    ranks = next
    if (nextKinds === kinds) {
      break
    }
    kinds = nextKinds
  }
  return units.map((_, i) => i).sort((a, b) => ranks[a] - ranks[b] || a - b)
}

/**
 * `scenario` with what the order of doesn't matter put in an order of its own, so that the same
 * position captured twice reads the same whatever order the game listed its units and resources
 * in. Units are ordered by what they are (see `unitOrder`) and given their place in that order as
 * their index, every index that names a unit given with them; resources, creep, explored tiles and
 * the lists that are sets are sorted.
 */
function inChallengeOrder(scenario: SandboxScenario): SandboxScenario {
  const { units } = scenario
  const positionOf = new Map(units.map((unit, i) => [unit.index, i]))
  const labels = units.map((): string[] => [])
  const label = (index: number, text: string) => {
    const position = positionOf.get(index)
    if (position !== undefined) {
      labels[position].push(text)
    }
  }
  scenario.goals?.pass.forEach(
    (goal, i) => goal.kind === 'kill' && goal.units?.forEach(x => label(x, `pass${i}`)),
  )
  scenario.goals?.fail.forEach(
    (goal, i) => goal.kind === 'loseMoreThan' && goal.units?.forEach(x => label(x, `fail${i}`)),
  )
  scenario.players.forEach((player, p) => {
    player.rules?.groups.forEach((group, g) => {
      group.units.forEach(x => label(x, `group${p}.${g}`))
      group.orders.forEach(
        ({ order }, o) => order.kind === 'attackUnit' && label(order.target, `order${p}.${g}.${o}`),
      )
    })
    const tags = player.recording?.unitTags
    if (tags) {
      units.forEach(unit => label(unit.index, `recorded${p}:${tags[unit.index] ?? 0}`))
    }
  })
  const replayTags = scenario.fromReplay?.unitTags
  if (replayTags) {
    units.forEach(unit => label(unit.index, `replay:${replayTags[unit.index] ?? 0}`))
  }

  const order = unitOrder(units, labels)
  const newIndex = new Map(order.map((position, i) => [units[position].index, i]))
  const renumber = (index: number) => newIndex.get(index) ?? index
  const renumberAll = (indexes: ReadonlyArray<number>) => sortedNumbers(indexes.map(renumber))
  const reorderTags = (tags: ReadonlyArray<number>) =>
    order.map(position => tags[units[position].index] ?? 0)
  const renumberGoal = <G extends PassGoal | FailGoal>(goal: G): G =>
    'units' in goal && goal.units ? { ...goal, units: renumberAll(goal.units) } : goal

  return {
    ...scenario,
    players: scenario.players.map(player => ({
      ...player,
      upgrades: [...player.upgrades].sort((a, b) => a.id - b.id || a.level - b.level),
      tech: sortedNumbers(player.tech),
      ...(player.recording
        ? { recording: { ...player.recording, unitTags: reorderTags(player.recording.unitTags) } }
        : {}),
      ...(player.rules
        ? {
            rules: {
              groups: player.rules.groups.map(group => ({
                ...group,
                units: renumberAll(group.units),
                orders: group.orders.map(timed => ({
                  ...timed,
                  order: renumberOrder(timed.order, renumber),
                })),
              })),
            },
          }
        : {}),
      ...(player.explored ? { explored: canonicalRuns(player.explored) } : {}),
    })),
    units: order.map(position => renumberUnit(units[position], renumber)),
    resources: [...scenario.resources].sort(
      (a, b) => a.x - b.x || a.y - b.y || a.amount - b.amount,
    ),
    cheats: [...scenario.cheats].sort(compareText),
    ...(scenario.creep ? { creep: canonicalRuns(scenario.creep) } : {}),
    ...(scenario.goals
      ? {
          goals: {
            pass: scenario.goals.pass.map(renumberGoal),
            fail: scenario.goals.fail.map(renumberGoal),
          },
        }
      : {}),
    ...(scenario.fromReplay
      ? {
          fromReplay: {
            ...scenario.fromReplay,
            unitTags: reorderTags(scenario.fromReplay.unitTags),
          },
        }
      : {}),
  }
}

const FNV_OFFSET = 0xcbf29ce484222325n
const FNV_PRIME = 0x100000001b3n
const UINT64_MASK = 0xffffffffffffffffn

/**
 * A hash of what a scenario asks of an attempt: its position, opponents, goals and levels. A best
 * kept at one version is known to be of an earlier one once any of those change. The scenario's
 * name, camera, coaching and reference run don't change it, nor does the order its units and
 * resources are listed in (see `inChallengeOrder`). It is 16 lowercase hex digits.
 */
export function scenarioChallengeHash(scenario: SandboxScenario): string {
  const kept: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(inChallengeOrder(scenario))) {
    if (!CHALLENGE_LEFT_OUT.has(key)) {
      kept[key] = value
    }
  }
  let hash = FNV_OFFSET
  for (const byte of new TextEncoder().encode(canonicalJson(kept))) {
    hash = ((hash ^ BigInt(byte)) * FNV_PRIME) & UINT64_MASK
  }
  return hash.toString(16).padStart(16, '0')
}
