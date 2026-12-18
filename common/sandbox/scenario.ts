import { ALL_GAME_TYPES, GameType } from '../games/game-type'
import { ALL_ASSIGNED_RACE_CHARS, AssignedRaceChar } from '../races'
import { ALL_SANDBOX_CHEATS, SandboxCheat } from './sandbox-cheats'

/**
 * The version of the scenario file format this build reads and writes. A file of any other version
 * is refused rather than guessed at.
 */
export const SANDBOX_SCENARIO_FORMAT_VERSION = 1

/** The longest name a scenario can be given in the app. */
export const MAX_SANDBOX_SCENARIO_NAME_LENGTH = 100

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
   * What makes the scenario a drill to be played: its aim, the goals a try has to meet and the
   * coaching shown while trying. A scenario without one is only opened to be edited.
   */
  drill?: ScenarioDrill
}

/** The speeds a drill can be played at, as multiples of the game's Fastest speed. */
export const ALL_DRILL_SPEEDS: ReadonlyArray<number> = [0.25, 0.5, 1]

/**
 * A drill: a scenario played again and again, each try (a rep) starting from the scenario's
 * position, until its goals are met at full speed.
 */
export interface ScenarioDrill {
  /** One line saying what the drill practises. */
  aim: string
  /** What a rep has to do to pass: every one of them. */
  goals: DrillGoal[]
  /**
   * The coaching, shown one step at a time, in order. Once the last is done the coaching goes on
   * from `repeatFrom`, if given.
   */
  steps: DrillStep[]
  /** The step the coaching goes back to once the last is done, as an index into `steps`. */
  repeatFrom?: number
  /**
   * The speeds the reps step up through, slowest first, each one of `ALL_DRILL_SPEEDS`. Two reps
   * passed in a row at one speed move the next rep to the next. A rep at full speed (1) shows no
   * coaching.
   */
  speeds: number[]
}

/**
 * A goal of a drill. `label` names what is counted for the player ("Marines"), in the language
 * the drill is written in; without one, the goal is named generically.
 */
export type DrillGoal =
  /** Kill `count` units of the scenario's player `owner`, of type `unitType` if given. */
  | { kind: 'kill'; count: number; owner: number; unitType?: number; label?: string }
  /** Lose at most `count` of your own units, of type `unitType` if given. */
  | { kind: 'loseAtMost'; count: number; unitType?: number; label?: string }
  /** Meet the other goals within `seconds` of game time. */
  | { kind: 'within'; seconds: number; label?: string }

export const ALL_DRILL_GOAL_KINDS: ReadonlyArray<DrillGoal['kind']> = [
  'kill',
  'loseAtMost',
  'within',
]

/** One step of a drill's coaching. */
export interface DrillStep {
  /** One short line saying what to do. */
  caption?: string
  mark: DrillMark
  /** Whether the game holds still once this step comes up, until the player does it. */
  wait: boolean
}

/**
 * What a step of the coaching marks in the world, and so what doing it means.
 * - `moveTo`: move your units into the circle of `radius` map pixels around `(x, y)`; done when
 *   most of them are inside it.
 * - `attack`: attack the first of the units `targets` names (by `ScenarioUnit.index`) still alive;
 *   done when you order an attack on it or it takes damage.
 * - `none`: no mark, only the caption; done after about three seconds, or by any order while the
 *   game waits on it.
 */
export type DrillMark =
  | { kind: 'none' }
  | { kind: 'moveTo'; x: number; y: number; radius: number }
  | { kind: 'attack'; targets: number[] }

export const ALL_DRILL_MARK_KINDS: ReadonlyArray<DrillMark['kind']> = ['none', 'moveTo', 'attack']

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
}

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
  /** For a Terran building under construction, the `index` of the SCV building it. */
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
  /** Whether the scenario is a drill, which can be played as well as edited. */
  hasDrill: boolean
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
    hasDrill: scenario.drill !== undefined,
  }
}

/** How reading a scenario went. `newerVersion` is set for a file of a format this build predates. */
export type SandboxScenarioReadResult =
  | { ok: true; scenario: SandboxScenario }
  | { ok: false; reason: string; newerVersion?: boolean }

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

function readPlayer(value: unknown, path: string): ScenarioPlayer {
  const player = record(value, path)
  if (typeof player.aiOff !== 'boolean') {
    fail(`${path}.aiOff`, 'is not true or false')
  }
  return {
    kind: oneOf(player.kind, `${path}.kind`, ['you', 'computer'] as const),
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

/** The creep runs of a scenario on `map`: each on one of its rows, within its columns. */
function readCreep(value: unknown, map: ScenarioMap): ScenarioCreepRun[] {
  return array(value, 'creep', 256 * 256).map((value, i) => {
    const path = `creep[${i}]`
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

const MAX_DRILL_GOALS = 8
const MAX_DRILL_STEPS = 32
/** The longest a drill's aim or a step's caption can be. */
const MAX_DRILL_LINE = 120
/** The longest a goal's label can be. */
const MAX_GOAL_LABEL = 24
/** The longest a drill's time goal can be, in seconds: an hour. */
const MAX_DRILL_SECONDS = 3600

function optionalLine(value: unknown, path: string, maxLength: number): string | undefined {
  return value === undefined ? undefined : string(value, path, maxLength)
}

function readGoal(value: unknown, path: string, players: number): DrillGoal {
  const goal = record(value, path)
  const kind = oneOf(goal.kind, `${path}.kind`, ALL_DRILL_GOAL_KINDS)
  const label = optionalLine(goal.label, `${path}.label`, MAX_GOAL_LABEL)
  const unitType =
    goal.unitType === undefined
      ? undefined
      : integer(goal.unitType, `${path}.unitType`, 0, UNIT_TYPE_COUNT - 1)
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
      // Not bounded by the units the scenario has: a position edited down to fewer still saves,
      // with a drill that can't be passed until the units are put back.
      return {
        kind,
        count: integer(goal.count, `${path}.count`, 1, MAX_UNITS),
        owner,
        ...extras,
      }
    }
    case 'loseAtMost':
      return { kind, count: integer(goal.count, `${path}.count`, 0, MAX_UNITS), ...extras }
    case 'within':
      return {
        kind,
        seconds: integer(goal.seconds, `${path}.seconds`, 1, MAX_DRILL_SECONDS),
        ...(label !== undefined ? { label } : {}),
      }
    default:
      return kind satisfies never
  }
}

function readMark(value: unknown, path: string, unitIndexes: ReadonlySet<number>): DrillMark {
  const mark = record(value, path)
  const kind = oneOf(mark.kind, `${path}.kind`, ALL_DRILL_MARK_KINDS)
  switch (kind) {
    case 'none':
      return { kind }
    case 'moveTo':
      return {
        kind,
        x: pixel(mark.x, `${path}.x`),
        y: pixel(mark.y, `${path}.y`),
        radius: integer(mark.radius, `${path}.radius`, 16, 1024),
      }
    case 'attack': {
      const targets = array(mark.targets, `${path}.targets`, 64).map((target, i) => {
        const index = integer(target, `${path}.targets[${i}]`, 0, MAX_UNITS - 1)
        if (!unitIndexes.has(index)) {
          fail(`${path}.targets[${i}]`, 'names no unit of the scenario')
        }
        return index
      })
      if (!targets.length) {
        fail(`${path}.targets`, 'is empty')
      }
      return { kind, targets }
    }
    default:
      return kind satisfies never
  }
}

function readDrill(
  value: unknown,
  players: number,
  unitIndexes: ReadonlySet<number>,
): ScenarioDrill {
  const drill = record(value, 'drill')
  const goals = array(drill.goals, 'drill.goals', MAX_DRILL_GOALS).map((goal, i) =>
    readGoal(goal, `drill.goals[${i}]`, players),
  )
  if (!goals.length) {
    fail('drill.goals', 'is empty')
  }
  const steps = array(drill.steps, 'drill.steps', MAX_DRILL_STEPS).map((value, i) => {
    const step = record(value, `drill.steps[${i}]`)
    if (typeof step.wait !== 'boolean') {
      fail(`drill.steps[${i}].wait`, 'is not true or false')
    }
    const caption = optionalLine(step.caption, `drill.steps[${i}].caption`, MAX_DRILL_LINE)
    return {
      ...(caption !== undefined ? { caption } : {}),
      mark: readMark(step.mark, `drill.steps[${i}].mark`, unitIndexes),
      wait: step.wait,
    }
  })
  const repeatFrom =
    drill.repeatFrom === undefined
      ? undefined
      : integer(drill.repeatFrom, 'drill.repeatFrom', 0, Math.max(steps.length - 1, 0))
  if (repeatFrom !== undefined && !steps.length) {
    fail('drill.repeatFrom', 'names a step of a drill that has none')
  }
  const speeds = array(drill.speeds, 'drill.speeds', ALL_DRILL_SPEEDS.length).map((speed, i) => {
    if (typeof speed !== 'number' || !ALL_DRILL_SPEEDS.includes(speed)) {
      fail(`drill.speeds[${i}]`, `is not one of ${ALL_DRILL_SPEEDS.join(', ')}`)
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
    aim: string(drill.aim, 'drill.aim', MAX_DRILL_LINE),
    goals,
    steps,
    ...(repeatFrom !== undefined ? { repeatFrom } : {}),
    speeds,
  }
}

/**
 * Checks that `value` (a parsed scenario file) is a scenario this build can rebuild, returning it
 * with only the fields the format has. Refuses a file of another format version.
 */
export function readSandboxScenario(value: unknown): SandboxScenarioReadResult {
  try {
    const file = record(value, 'The file')
    const version = file.formatVersion
    if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) {
      fail('formatVersion', 'is missing')
    }
    if (version !== SANDBOX_SCENARIO_FORMAT_VERSION) {
      return {
        ok: false,
        reason:
          version > SANDBOX_SCENARIO_FORMAT_VERSION
            ? `It was saved by a newer version of ShieldBattery (format ${version}).`
            : `Its format (${version}) is no longer supported.`,
        newerVersion: version > SANDBOX_SCENARIO_FORMAT_VERSION,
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
    const players = rawPlayers.map((value, i) => readPlayer(value, `players[${i}]`))
    if (players[0].kind !== 'you' || players.slice(1).some(p => p.kind === 'you')) {
      fail('players', 'does not have the local player first and only once')
    }
    const units = array(file.units, 'units', MAX_UNITS).map((value, i) =>
      readUnit(value, `units[${i}]`, players.length),
    )
    const indexes = new Set<number>()
    for (const unit of units) {
      if (indexes.has(unit.index)) {
        fail('units', `has index ${unit.index} more than once`)
      }
      indexes.add(unit.index)
    }
    for (const [i, unit] of units.entries()) {
      if (unit.order.kind === 'attackUnit' && !indexes.has(unit.order.target)) {
        fail(`units[${i}].order.target`, 'names no unit of the scenario')
      }
    }
    checkUnitReferences(units)
    const camera = record(file.camera, 'camera')
    const description =
      file.description === undefined ? undefined : string(file.description, 'description', 4096)
    const gameSubType =
      file.gameSubType === undefined ? undefined : integer(file.gameSubType, 'gameSubType', 1, 7)
    const drill =
      file.drill === undefined ? undefined : readDrill(file.drill, players.length, indexes)
    const map = readMap(file.map)
    const creep = file.creep === undefined ? undefined : readCreep(file.creep, map)

    const scenario: SandboxScenario = {
      formatVersion: version,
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
      ...(drill !== undefined ? { drill } : {}),
    }
    if (scenario.gameType === GameType.UseMapSettings) {
      fail('gameType', 'is Use map settings, which scenarios are not saved for')
    }
    return { ok: true, scenario }
  } catch (err) {
    if (err instanceof ScenarioError) {
      return { ok: false, reason: err.message }
    }
    throw err
  }
}
