import { describe, expect, test } from 'vitest'
import drift from './round-trip-fixtures/drift.json'
import protoss from './round-trip-fixtures/protoss.json'
import terran from './round-trip-fixtures/terran.json'
import zerg from './round-trip-fixtures/zerg.json'
import {
  FailGoal,
  LevelBars,
  MomentMark,
  PassGoal,
  readSandboxScenario,
  SandboxScenario,
  ScenarioLevels,
  ScenarioMoment,
  ScenarioOrder,
  ScenarioPlayer,
  ScenarioRecording,
  ScenarioRecordingEnd,
  ScenarioRuleGroup,
  ScenarioRun,
  ScenarioUnit,
} from './scenario'
import muta from './scenario-muta-sample.json'
import recorded from './scenario-recorded-sample.json'
import replaySample from './scenario-replay-sample.json'
import rules from './scenario-rules-sample.json'
import sample from './scenario-sample.json'

// The scenarios the sandbox round-trip check (`.claude/skills/sandbox-roundtrip`) opens, saves and
// reopens in the game. Between them they hold every state a scenario's unit can be saved in, so a
// format change that leaves one out, or that no longer reads one of them, fails here first. One of
// them holds what a rebuild doesn't bring back exactly as saved: units partway along a patrol, and
// air units over one another.
const FIXTURES = { terran, zerg, protoss, drift }

// The samples the game's tests read as well: one that holds every field and kind of the format,
// one of a position as it is played, one of a position taken from a replay, one with a side the
// author recorded and one with a side played by simple rules.
const SAMPLES = { sample, muta, replaySample, recorded, rules }

// What only a scenario taken from a replay holds. The fixtures are made in the sandbox, so they
// hold none of it, and the replay sample holds it for the checks below.
const REPLAY_ONLY = {
  scenario: ['fromReplay'],
  player: ['explored', 'replayEnd'],
  controllers: ['replay'],
}

const allScenarios = (): SandboxScenario[] =>
  [...Object.values(SAMPLES), ...Object.values(FIXTURES)] as unknown as SandboxScenario[]

type StateField = Exclude<
  keyof ScenarioUnit,
  'index' | 'unitType' | 'owner' | 'x' | 'y' | 'hitPoints' | 'shields' | 'energy' | 'order'
>

// Every state field of a unit. Being a record of them all, this stops compiling when the format
// gains a field, until it is added here and to a fixture.
const STATE_FIELDS: Record<StateField, true> = {
  burrowed: true,
  loadedIn: true,
  attachedTo: true,
  hangar: true,
  spiderMines: true,
  hasNuke: true,
  carrying: true,
  lifted: true,
  larvae: true,
  framesLeft: true,
  into: true,
  builder: true,
  training: true,
  research: true,
  stim: true,
  cloaked: true,
  parasitedBy: true,
  blindedBy: true,
  kills: true,
  rally: true,
}

type Fields<T> = Record<keyof T, true>

/**
 * The fields of each kind of a union of kinds, as a record of them for each kind. Every goal can
 * have a `label`, which is checked for all of them together.
 */
type FieldsByKind<T extends { kind: string }> = {
  [K in T['kind']]: Record<Exclude<keyof Extract<T, { kind: K }>, 'kind' | 'label'>, true>
}

// Like `STATE_FIELDS`, each of these records stops compiling when the format gains a field or a
// kind, until it is added here and to a file the tests below look through.
const SCENARIO_FIELDS: Fields<SandboxScenario> = {
  formatVersion: true,
  id: true,
  name: true,
  description: true,
  createdAt: true,
  updatedAt: true,
  map: true,
  gameType: true,
  gameSubType: true,
  players: true,
  units: true,
  resources: true,
  cheats: true,
  camera: true,
  creep: true,
  seed: true,
  varyLuck: true,
  vision: true,
  areas: true,
  goals: true,
  levels: true,
  reference: true,
  moments: true,
  fromReplay: true,
}

const LEVELS_FIELDS: Fields<ScenarioLevels> = {
  headline: true,
  bars: true,
  setBy: true,
  run: true,
}

const LEVEL_BARS_FIELDS: Fields<LevelBars> = {
  silver: true,
  gold: true,
  platinum: true,
  diamond: true,
  champion: true,
}

const PLAYER_FIELDS: Fields<ScenarioPlayer> = {
  kind: true,
  race: true,
  aiOff: true,
  team: true,
  minerals: true,
  gas: true,
  upgrades: true,
  tech: true,
  controlledBy: true,
  explored: true,
  recording: true,
  rules: true,
  replayEnd: true,
}

const RECORDING_FIELDS: Fields<ScenarioRecording> = {
  frames: true,
  unitTags: true,
  selection: true,
  groups: true,
  commands: true,
  then: true,
}

const RULE_GROUP_FIELDS: Fields<ScenarioRuleGroup> = {
  name: true,
  units: true,
  orders: true,
  fightBack: true,
  retreat: true,
  chase: true,
  repeatEvery: true,
}

const RECORDING_END_KINDS: Record<ScenarioRecordingEnd['kind'], true> = {
  stay: true,
  attackMoveTo: true,
  hunt: true,
}

const RUN_FIELDS: Fields<ScenarioRun> = {
  seed: true,
  frames: true,
  commands: true,
  startHash: true,
  camera: true,
  opponentsHash: true,
}

const MOMENT_FIELDS: Fields<ScenarioMoment> = {
  frame: true,
  window: true,
  caption: true,
  marks: true,
}

const PASS_GOAL_FIELDS: FieldsByKind<PassGoal> = {
  kill: { owner: true, unitType: true, units: true, count: true },
  have: { unitType: true, tech: true, upgrade: true, count: true, byFrame: true },
  reach: { area: true, unitType: true, count: true },
  spot: { unitType: true, owner: true },
  gather: { resource: true, amount: true, byFrame: true },
  survive: { untilFrame: true },
}

const FAIL_GOAL_FIELDS: FieldsByKind<FailGoal> = {
  loseMoreThan: { unitType: true, units: true, count: true },
  enemyEnters: { area: true, byFrame: true },
  timeRunsOut: { frame: true },
}

const MARK_FIELDS: FieldsByKind<MomentMark> = {
  move: { from: true, to: true },
  ring: { units: true },
  path: { points: true },
  key: { text: true },
}

const ORDER_KINDS: Record<ScenarioOrder['kind'], true> = {
  none: true,
  move: true,
  attackMove: true,
  patrol: true,
  hold: true,
  attackUnit: true,
  gather: true,
}

const DROPSHIP = 11
const OVERLORD = 42
const SHUTTLE = 69
const BUNKER = 125
const REAVER = 83
const SUPPLY_DEPOT = 109
const PYLON = 156
const PHOTON_CANNON = 162
/** The Refinery, Extractor and Assimilator. */
const GAS_BUILDINGS = [110, 149, 157]

const allUnits = (): ScenarioUnit[] =>
  Object.values(FIXTURES).flatMap(f => f.units as unknown as ScenarioUnit[])

describe('common/sandbox/round-trip-fixtures', () => {
  for (const [name, fixture] of Object.entries({ ...FIXTURES, ...SAMPLES })) {
    test(`${name} reads back exactly as it is written`, () => {
      const result = readSandboxScenario(JSON.parse(JSON.stringify(fixture)))
      const read = result.ok ? JSON.parse(JSON.stringify(result.scenario)) : result.reason
      expect(read).toEqual(fixture)
    })
  }

  test('each race is played as the person in one of them', () => {
    const races = Object.values(FIXTURES).map(f => f.players.find(p => p.kind === 'you')?.race)
    expect([...new Set(races)].sort()).toEqual(['p', 't', 'z'])
  })

  test('every state field is held by some unit', () => {
    const units = allUnits()
    const missing = Object.keys(STATE_FIELDS).filter(field => !units.some(u => field in u))
    expect(missing).toEqual([])
  })

  test('every kind of order is given to some unit', () => {
    const kinds = new Set(allUnits().map(u => u.order.kind))
    expect(Object.keys(ORDER_KINDS).filter(k => !kinds.has(k as ScenarioOrder['kind']))).toEqual([])
  })

  test('the variants of each state are covered', () => {
    const fixtures = Object.values(FIXTURES)
    const transportsLoaded = new Set(
      fixtures.flatMap(f =>
        (f.units as unknown as ScenarioUnit[])
          .filter(u => u.loadedIn !== undefined)
          .map(u => f.units[u.loadedIn!].unitType),
      ),
    )
    expect([...transportsLoaded].sort((a, b) => a - b)).toEqual(
      [DROPSHIP, OVERLORD, SHUTTLE, BUNKER].sort((a, b) => a - b),
    )
    const units = allUnits()
    expect(new Set(units.flatMap(u => (u.carrying ? [u.carrying] : [])))).toEqual(
      new Set(['minerals', 'gas']),
    )
    expect(new Set(units.flatMap(u => (u.research ? [u.research.kind] : [])))).toEqual(
      new Set(['tech', 'upgrade']),
    )
    expect(units.some(u => u.rally && u.rally.unit === undefined)).toBe(true)
    expect(units.some(u => u.rally?.unit !== undefined)).toBe(true)
    expect(units.some(u => u.unitType === REAVER && u.hangar)).toBe(true)
    expect(units.some(u => u.attachedTo !== undefined && u.framesLeft !== undefined)).toBe(true)
    // A building under construction: by an SCV, by none, and a Protoss one warping in, needing a
    // Pylon's power or not.
    const building = (u: ScenarioUnit) => u.framesLeft !== undefined && u.into === undefined
    expect(units.some(u => building(u) && u.builder !== undefined)).toBe(true)
    expect(units.some(u => building(u) && u.unitType === SUPPLY_DEPOT && !u.builder)).toBe(true)
    expect(units.some(u => building(u) && u.unitType === PHOTON_CANNON)).toBe(true)
    expect(units.some(u => building(u) && u.unitType === PYLON)).toBe(true)
    expect(fixtures.some(f => 'creep' in f && f.creep.length > 0)).toBe(true)
  })

  // A gas building is the geyser it was built on, so the geyser isn't on the map beside it. A
  // fixture that listed what both hold at one place would have the round trip pass a rebuild that
  // leaves the geyser under a gas building it makes.
  test('each place holding resources is listed once, a completed gas building among them', () => {
    for (const fixture of Object.values(FIXTURES)) {
      const places = fixture.resources.map(r => `${r.x},${r.y}`)
      expect(places.filter((place, i) => places.indexOf(place) !== i)).toEqual([])
      const gasBuildings = (fixture.units as unknown as ScenarioUnit[]).filter(
        u => GAS_BUILDINGS.includes(u.unitType) && u.framesLeft === undefined,
      )
      expect(gasBuildings.length).toBeGreaterThan(0)
      for (const building of gasBuildings) {
        expect(places).toContain(`${building.x},${building.y}`)
      }
    }
  })

  test('the fixtures hold nothing that only a scenario taken from a replay has', () => {
    const scenarios = Object.values(FIXTURES) as unknown as SandboxScenario[]
    expect(scenarios.flatMap(s => REPLAY_ONLY.scenario.filter(field => field in s))).toEqual([])
    const players = scenarios.flatMap(s => s.players)
    expect(players.flatMap(p => REPLAY_ONLY.player.filter(field => field in p))).toEqual([])
    expect(players.flatMap(p => (p.controlledBy ? [p.controlledBy] : []))).not.toContain(
      REPLAY_ONLY.controllers[0],
    )
    const sampleScenario = replaySample as unknown as SandboxScenario
    expect(REPLAY_ONLY.scenario.every(field => field in sampleScenario)).toBe(true)
    expect(sampleScenario.players.some(p => p.controlledBy === 'replay')).toBe(true)
  })

  test('every field of a scenario is held by some file', () => {
    const scenarios = allScenarios()
    const missing = Object.keys(SCENARIO_FIELDS).filter(
      field => !scenarios.some(scenario => field in scenario),
    )
    expect(missing).toEqual([])
  })

  test('every field of a player, a run and a moment is held by some file', () => {
    const scenarios = allScenarios()
    const players = scenarios.flatMap(s => s.players)
    const runs = scenarios.flatMap(s => (s.reference ? [s.reference] : []))
    const moments = scenarios.flatMap(s => s.moments ?? [])
    const missing = (fields: object, objects: object[]) =>
      Object.keys(fields).filter(field => !objects.some(o => field in o))
    expect(missing(PLAYER_FIELDS, players)).toEqual([])
    expect(missing(RUN_FIELDS, runs)).toEqual([])
    expect(missing(MOMENT_FIELDS, moments)).toEqual([])
  })

  test('every field of the levels, and of their bars, is held by some file', () => {
    const levels = allScenarios().flatMap(s => (s.levels ? [s.levels] : []))
    const bars = levels.map(l => l.bars)
    const missing = (fields: object, objects: object[]) =>
      Object.keys(fields).filter(field => !objects.some(o => field in o))
    expect(missing(LEVELS_FIELDS, levels)).toEqual([])
    expect(missing(LEVEL_BARS_FIELDS, bars)).toEqual([])
  })

  test('every field of a recording, and every kind of its end, is held by some file', () => {
    const recordings = allScenarios().flatMap(s =>
      s.players.flatMap(p => (p.recording ? [p.recording] : [])),
    )
    expect(Object.keys(RECORDING_FIELDS).filter(f => !recordings.some(r => f in r))).toEqual([])
    const kinds = new Set(recordings.map(r => r.then.kind))
    expect(Object.keys(RECORDING_END_KINDS).filter(k => !kinds.has(k as never))).toEqual([])
    const commands = recordings.flatMap(r => r.commands)
    expect(commands.some(c => c.units?.length)).toBe(true)
  })

  test('every field of a rule group, and every kind of its orders, is held by some file', () => {
    const groups = allScenarios().flatMap(s => s.players.flatMap(p => p.rules?.groups ?? []))
    expect(Object.keys(RULE_GROUP_FIELDS).filter(f => !groups.some(g => f in g))).toEqual([])
    expect(new Set(groups.map(g => g.fightBack))).toEqual(new Set([true, false]))
    const kinds = new Set(groups.flatMap(g => g.orders.map(o => o.order.kind)))
    const wanted = ['move', 'attackMove', 'patrol', 'hold', 'attackUnit', 'none']
    expect(wanted.filter(k => !kinds.has(k as never))).toEqual([])
  })

  test('every kind of goal and mark is held by some file, with each of its fields', () => {
    const scenarios = allScenarios()
    const pass = scenarios.flatMap(s => s.goals?.pass ?? [])
    const fail = scenarios.flatMap(s => s.goals?.fail ?? [])
    const marks = scenarios.flatMap(s => (s.moments ?? []).flatMap(m => m.marks))
    const uncovered = (fieldsByKind: Record<string, object>, goals: Array<{ kind: string }>) =>
      Object.entries(fieldsByKind).flatMap(([kind, fields]) => {
        const ofKind = goals.filter(g => g.kind === kind)
        if (!ofKind.length) {
          return [`${kind} (the kind)`]
        }
        return Object.keys(fields)
          .filter(field => !ofKind.some(g => field in g))
          .map(field => `${kind}.${field}`)
      })
    expect(uncovered(PASS_GOAL_FIELDS, pass)).toEqual([])
    expect(uncovered(FAIL_GOAL_FIELDS, fail)).toEqual([])
    expect(uncovered(MARK_FIELDS, marks)).toEqual([])
    expect([...pass, ...fail].some(goal => 'label' in goal)).toBe(true)
  })
})
