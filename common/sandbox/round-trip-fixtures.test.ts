import { describe, expect, test } from 'vitest'
import protoss from './round-trip-fixtures/protoss.json'
import terran from './round-trip-fixtures/terran.json'
import zerg from './round-trip-fixtures/zerg.json'
import { readSandboxScenario, ScenarioOrder, ScenarioUnit } from './scenario'

// The scenarios the sandbox round-trip check (`.claude/skills/sandbox-roundtrip`) opens, saves and
// reopens in the game. Between them they hold every state a scenario's unit can be saved in, so a
// format change that leaves one out, or that no longer reads one of them, fails here first.
const FIXTURES = { terran, zerg, protoss }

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

const allUnits = (): ScenarioUnit[] =>
  Object.values(FIXTURES).flatMap(f => f.units as unknown as ScenarioUnit[])

describe('common/sandbox/round-trip-fixtures', () => {
  for (const [name, fixture] of Object.entries(FIXTURES)) {
    test(`${name} reads back exactly as it is written`, () => {
      const result = readSandboxScenario(JSON.parse(JSON.stringify(fixture)))
      const read = result.ok ? JSON.parse(JSON.stringify(result.scenario)) : result.reason
      expect(read).toEqual(fixture)
    })
  }

  test('each race is played as the person in one of them', () => {
    const races = Object.values(FIXTURES).map(f => f.players.find(p => p.kind === 'you')?.race)
    expect(races.sort()).toEqual(['p', 't', 'z'])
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
    expect(fixtures.some(f => 'creep' in f && f.creep.length > 0)).toBe(true)
  })
})
