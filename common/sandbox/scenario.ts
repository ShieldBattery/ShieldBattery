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
}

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
}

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

function readUnit(value: unknown, path: string, players: number): ScenarioUnit {
  const unit = record(value, path)
  return {
    index: integer(unit.index, `${path}.index`, 0, MAX_UNITS - 1),
    unitType: integer(unit.unitType, `${path}.unitType`, 0, UNIT_TYPE_COUNT - 1),
    owner: integer(unit.owner, `${path}.owner`, 0, players - 1),
    x: pixel(unit.x, `${path}.x`),
    y: pixel(unit.y, `${path}.y`),
    hitPoints: amount(unit.hitPoints, `${path}.hitPoints`),
    shields: amount(unit.shields, `${path}.shields`),
    energy: amount(unit.energy, `${path}.energy`),
    order: readOrder(unit.order, `${path}.order`),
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
    const camera = record(file.camera, 'camera')
    const description =
      file.description === undefined ? undefined : string(file.description, 'description', 4096)
    const gameSubType =
      file.gameSubType === undefined ? undefined : integer(file.gameSubType, 'gameSubType', 1, 7)

    const scenario: SandboxScenario = {
      formatVersion: version,
      id,
      name: string(file.name, 'name', 256),
      ...(description !== undefined ? { description } : {}),
      createdAt: date(file.createdAt, 'createdAt'),
      updatedAt: date(file.updatedAt, 'updatedAt'),
      map: readMap(file.map),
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
      cheats: array(file.cheats, 'cheats', ALL_SANDBOX_CHEATS.length).map((value, i) =>
        oneOf(value, `cheats[${i}]`, ALL_SANDBOX_CHEATS),
      ),
      camera: { x: pixel(camera.x, 'camera.x'), y: pixel(camera.y, 'camera.y') },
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
