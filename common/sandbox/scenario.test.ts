import { describe, expect, test } from 'vitest'
import {
  readSandboxScenario,
  SANDBOX_SCENARIO_FORMAT_VERSION,
  summarizeSandboxScenario,
} from './scenario'
import drillSample from './scenario-drill-sample.json'
import sample from './scenario-sample.json'

function copyOfSample(): any {
  return JSON.parse(JSON.stringify(sample))
}

function copyOfDrillSample(): any {
  return JSON.parse(JSON.stringify(drillSample))
}

describe('common/sandbox/scenario', () => {
  test('the shared sample reads back exactly as it is written', () => {
    const result = readSandboxScenario(copyOfSample())
    expect(result.ok).toBe(true)
    if (!result.ok) {
      return
    }
    expect(JSON.parse(JSON.stringify(result.scenario))).toEqual(sample)
  })

  test('the sample is of the format this build writes', () => {
    expect(sample.formatVersion).toBe(SANDBOX_SCENARIO_FORMAT_VERSION)
  })

  test('fields the format lacks are left out', () => {
    const file = copyOfSample()
    file.extra = 'x'
    file.units[0].extra = 5
    const result = readSandboxScenario(file)
    expect(result.ok).toBe(true)
    expect(result.ok && 'extra' in result.scenario).toBe(false)
    expect(result.ok && 'extra' in result.scenario.units[0]).toBe(false)
  })

  test('a newer format is refused as newer', () => {
    const file = copyOfSample()
    file.formatVersion = SANDBOX_SCENARIO_FORMAT_VERSION + 1
    const result = readSandboxScenario(file)
    expect(result).toMatchObject({ ok: false, newerVersion: true })
  })

  test('a file without a format version is refused', () => {
    const file = copyOfSample()
    delete file.formatVersion
    expect(readSandboxScenario(file)).toMatchObject({
      ok: false,
      reason: 'formatVersion is missing',
    })
  })

  test('an attack on a unit the scenario lacks is refused', () => {
    const file = copyOfSample()
    file.units[1].order.target = 99
    expect(readSandboxScenario(file)).toMatchObject({
      ok: false,
      reason: 'units[1].order.target names no unit of the scenario',
    })
  })

  test('an owner past the players is refused', () => {
    const file = copyOfSample()
    file.units[0].owner = 2
    expect(readSandboxScenario(file).ok).toBe(false)
  })

  test('two units with one index are refused', () => {
    const file = copyOfSample()
    file.units[1].index = 0
    expect(readSandboxScenario(file).ok).toBe(false)
  })

  test('a scenario must start with the local player', () => {
    const file = copyOfSample()
    file.players.reverse()
    expect(readSandboxScenario(file).ok).toBe(false)
  })

  test('an unknown order or cheat is refused', () => {
    const order = copyOfSample()
    order.units[0].order = { kind: 'teleport' }
    expect(readSandboxScenario(order).ok).toBe(false)
    const cheat = copyOfSample()
    cheat.cheats = ['showMeTheMoney']
    expect(readSandboxScenario(cheat).ok).toBe(false)
  })

  test('something that is no scenario at all is refused', () => {
    expect(readSandboxScenario(null).ok).toBe(false)
    expect(readSandboxScenario([]).ok).toBe(false)
    expect(readSandboxScenario('scenario').ok).toBe(false)
  })

  describe('drills', () => {
    test('the shared drill sample reads back exactly as it is written', () => {
      const result = readSandboxScenario(copyOfDrillSample())
      expect(result.ok).toBe(true)
      if (!result.ok) {
        return
      }
      expect(result.scenario.drill).toBeDefined()
      expect(JSON.parse(JSON.stringify(result.scenario))).toEqual(drillSample)
    })

    test('a scenario without a drill has none', () => {
      const result = readSandboxScenario(copyOfSample())
      expect(result.ok && 'drill' in result.scenario).toBe(false)
    })

    test('a drill attacking a unit the scenario lacks is refused', () => {
      const file = copyOfDrillSample()
      const step = file.drill.steps.find((s: any) => s.mark.kind === 'attack')
      step.mark.targets = [9999]
      expect(readSandboxScenario(file).ok).toBe(false)
    })

    test('a kill goal of the local player is refused', () => {
      const file = copyOfDrillSample()
      file.drill.goals[0].owner = 0
      expect(readSandboxScenario(file).ok).toBe(false)
    })

    test('speeds must be known and slowest first', () => {
      const unknown = copyOfDrillSample()
      unknown.drill.speeds = [0.3, 1]
      expect(readSandboxScenario(unknown).ok).toBe(false)
      const backwards = copyOfDrillSample()
      backwards.drill.speeds = [1, 0.5]
      expect(readSandboxScenario(backwards).ok).toBe(false)
    })

    test('a drill without goals or with a step past its steps to repeat from is refused', () => {
      const noGoals = copyOfDrillSample()
      noGoals.drill.goals = []
      expect(readSandboxScenario(noGoals).ok).toBe(false)
      const repeat = copyOfDrillSample()
      repeat.drill.repeatFrom = repeat.drill.steps.length
      expect(readSandboxScenario(repeat).ok).toBe(false)
    })

    test('a drill is summarized as one', () => {
      const result = readSandboxScenario(copyOfDrillSample())
      expect(result.ok && summarizeSandboxScenario(result.scenario).hasDrill).toBe(true)
      const plain = readSandboxScenario(copyOfSample())
      expect(plain.ok && summarizeSandboxScenario(plain.scenario).hasDrill).toBe(false)
    })
  })

  describe('unit states', () => {
    /** The sample with a unit added at index 100: a Marine of player 1's, with `fields` over it. */
    function withUnit(fields: Record<string, unknown>): any {
      const file = copyOfSample()
      file.units.push({
        index: 100,
        unitType: 0,
        owner: 1,
        x: 100,
        y: 100,
        hitPoints: 40,
        shields: 0,
        energy: 0,
        order: { kind: 'none' },
        ...fields,
      })
      return file
    }

    /** Adds a unit to `file`, a Marine of player 1's with `fields` over it, and returns it. */
    function unit(file: any, fields: Record<string, unknown>): any {
      file.units.push({
        index: file.units.length + 200,
        unitType: 0,
        owner: 1,
        x: 100,
        y: 100,
        hitPoints: 40,
        shields: 0,
        energy: 0,
        order: { kind: 'none' },
        ...fields,
      })
      return file.units[file.units.length - 1]
    }

    test('a unit in each state reads back exactly as it is written', () => {
      const file = copyOfSample()
      const bunker = unit(file, { unitType: 125 })
      unit(file, { loadedIn: bunker.index })
      const commandCenter = unit(file, { unitType: 106 })
      unit(file, { unitType: 108, attachedTo: commandCenter.index, hasNuke: true })
      unit(file, { unitType: 72, hangar: 8 })
      unit(file, { unitType: 2, spiderMines: 1 })
      unit(file, { unitType: 7, carrying: 'gas' })
      unit(file, { unitType: 111, lifted: true })
      unit(file, { unitType: 103, owner: 0, burrowed: true })
      unit(file, { unitType: 132, owner: 0, larvae: 3 })
      unit(file, { unitType: 36, owner: 0, into: 37, framesLeft: 200 })
      unit(file, { unitType: 131, owner: 0, into: 132, framesLeft: 1000 })
      const scv = unit(file, { unitType: 7 })
      unit(file, { unitType: 109, framesLeft: 300, builder: scv.index })
      unit(file, { unitType: 111, training: { queue: [0, 0, 32], framesLeft: 100 } })
      unit(file, { unitType: 112, research: { kind: 'upgrade', id: 7, framesLeft: 2000 } })
      unit(file, { stim: 20, kills: 4, parasitedBy: [0], blindedBy: [0, 1] })
      unit(file, { unitType: 1, cloaked: true })
      unit(file, { unitType: 111, rally: { x: 300, y: 400, unit: scv.index } })
      const result = readSandboxScenario(file)
      expect(result.ok ? undefined : result.reason).toBe(undefined)
      expect(result.ok && JSON.parse(JSON.stringify(result.scenario))).toEqual(file)
    })

    test('a state set to false reads as unset', () => {
      const result = readSandboxScenario(withUnit({ burrowed: false }))
      expect(result.ok && 'burrowed' in result.scenario.units.at(-1)!).toBe(false)
    })

    test('a loaded unit must name a transport of its owner that takes it', () => {
      const file = copyOfSample()
      const dropship = unit(file, { unitType: 11 })
      const marine = unit(file, { loadedIn: dropship.index })
      expect(readSandboxScenario(file).ok).toBe(true)
      marine.loadedIn = 999
      expect(readSandboxScenario(file).ok).toBe(false)
      marine.loadedIn = marine.index
      expect(readSandboxScenario(file).ok).toBe(false)
      const zergling = unit(file, { unitType: 37, owner: 0 })
      marine.loadedIn = zergling.index
      expect(readSandboxScenario(file).ok).toBe(false)
      dropship.owner = 0
      marine.loadedIn = dropship.index
      expect(readSandboxScenario(file).ok).toBe(false)
      const bunker = unit(file, { unitType: 125, owner: 0 })
      const zealot = unit(file, { unitType: 65, owner: 0, loadedIn: bunker.index })
      marine.loadedIn = undefined
      expect(readSandboxScenario(file).ok).toBe(false)
      zealot.loadedIn = undefined
      expect(readSandboxScenario(file).ok).toBe(true)
    })

    test('an addon must name a building of its owner it attaches to, one addon each', () => {
      const file = copyOfSample()
      const factory = unit(file, { unitType: 113 })
      const shop = unit(file, { unitType: 120, attachedTo: factory.index })
      expect(readSandboxScenario(file).ok).toBe(true)
      const starport = unit(file, { unitType: 114 })
      shop.attachedTo = starport.index
      expect(readSandboxScenario(file).ok).toBe(false)
      shop.attachedTo = factory.index
      unit(file, { unitType: 120, attachedTo: factory.index })
      expect(readSandboxScenario(file).ok).toBe(false)
      file.units.pop()
      factory.owner = 0
      expect(readSandboxScenario(file).ok).toBe(false)
      factory.owner = 1
      factory.lifted = true
      expect(readSandboxScenario(file).ok).toBe(false)
    })

    test('a state is refused on a unit that has no such state', () => {
      expect(readSandboxScenario(withUnit({ attachedTo: 0 })).ok).toBe(false)
      expect(readSandboxScenario(withUnit({ hangar: 2 })).ok).toBe(false)
      expect(readSandboxScenario(withUnit({ unitType: 72, hangar: 9 })).ok).toBe(false)
      expect(readSandboxScenario(withUnit({ spiderMines: 2 })).ok).toBe(false)
      expect(readSandboxScenario(withUnit({ hasNuke: true })).ok).toBe(false)
      expect(readSandboxScenario(withUnit({ carrying: 'minerals' })).ok).toBe(false)
      expect(readSandboxScenario(withUnit({ unitType: 7, carrying: 'ore' })).ok).toBe(false)
      expect(readSandboxScenario(withUnit({ lifted: true })).ok).toBe(false)
      expect(readSandboxScenario(withUnit({ burrowed: 'yes' })).ok).toBe(false)
      expect(readSandboxScenario(withUnit({ larvae: 1 })).ok).toBe(false)
      expect(readSandboxScenario(withUnit({ unitType: 131, larvae: 4 })).ok).toBe(false)
      expect(readSandboxScenario(withUnit({ unitType: 36, framesLeft: 9 })).ok).toBe(false)
      expect(readSandboxScenario(withUnit({ unitType: 36, into: 37 })).ok).toBe(false)
      expect(readSandboxScenario(withUnit({ unitType: 36, into: 0, framesLeft: 9 })).ok).toBe(false)
      expect(readSandboxScenario(withUnit({ framesLeft: 0 })).ok).toBe(false)
      expect(readSandboxScenario(withUnit({ builder: 0, framesLeft: 9 })).ok).toBe(false)
      expect(readSandboxScenario(withUnit({ training: { queue: [], framesLeft: 9 } })).ok).toBe(
        false,
      )
      expect(
        readSandboxScenario(withUnit({ research: { kind: 'tech', id: 44, framesLeft: 9 } })).ok,
      ).toBe(false)
      expect(readSandboxScenario(withUnit({ unitType: 7, stim: 20 })).ok).toBe(false)
      expect(readSandboxScenario(withUnit({ cloaked: true })).ok).toBe(false)
      expect(readSandboxScenario(withUnit({ parasitedBy: [2] })).ok).toBe(false)
      expect(readSandboxScenario(withUnit({ rally: { x: 1, y: 1 } })).ok).toBe(false)
      expect(
        readSandboxScenario(withUnit({ unitType: 111, rally: { x: 1, y: 1, unit: 999 } })).ok,
      ).toBe(false)
    })
  })

  describe('creep', () => {
    test("a run must lie on one of the map's rows, within its columns", () => {
      const file = copyOfSample()
      file.creep = [[127, 120, 8]]
      expect(readSandboxScenario(file).ok).toBe(true)
      file.creep = [[128, 0, 1]]
      expect(readSandboxScenario(file).ok).toBe(false)
      file.creep = [[0, 120, 9]]
      expect(readSandboxScenario(file).ok).toBe(false)
      file.creep = [[0, 0, 0]]
      expect(readSandboxScenario(file).ok).toBe(false)
      file.creep = [[0, 0]]
      expect(readSandboxScenario(file).ok).toBe(false)
    })

    test('no creep reads as none written', () => {
      const file = copyOfSample()
      file.creep = []
      const result = readSandboxScenario(file)
      expect(result.ok && 'creep' in result.scenario).toBe(false)
    })
  })
})
