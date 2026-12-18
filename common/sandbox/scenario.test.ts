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
})
