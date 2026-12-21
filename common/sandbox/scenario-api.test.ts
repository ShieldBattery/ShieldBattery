import { describe, expect, test } from 'vitest'
import { SandboxScenario } from './scenario'
import {
  playableScenarioVersion,
  ScenarioErrorCode,
  scenarioMatchup,
  scenarioPublishBlock,
  scenarioUnitBounds,
} from './scenario-api'
import sample from './scenario-sample.json'

describe('common/sandbox/scenario-api/playableScenarioVersion', () => {
  const listed = { listed: true, currentVersion: 3, publishedVersion: 2 }

  test('its author plays the newest version', () => {
    expect(playableScenarioVersion({ ...listed, isAuthor: true })).toBe(3)
  })

  test('others play the published version while it is listed', () => {
    expect(playableScenarioVersion({ ...listed, isAuthor: false })).toBe(2)
  })

  test('everyone plays the newest version while it is unlisted', () => {
    expect(playableScenarioVersion({ ...listed, listed: false, isAuthor: false })).toBe(3)
  })
})

describe('common/sandbox/scenario-api/scenarioPublishBlock', () => {
  const free = { hasGoals: true, authorPassed: true, delistedByStaff: false, restricted: false }

  test('a passed scenario can be published', () => {
    expect(scenarioPublishBlock(free)).toBeUndefined()
  })

  test('a scenario with goals needs its author to pass it', () => {
    expect(scenarioPublishBlock({ ...free, authorPassed: false })).toBe(ScenarioErrorCode.NotPassed)
    expect(scenarioPublishBlock({ ...free, hasGoals: false, authorPassed: false })).toBeUndefined()
  })

  test("staff's delisting and the publishing restriction block it", () => {
    expect(scenarioPublishBlock({ ...free, delistedByStaff: true })).toBe(
      ScenarioErrorCode.DelistedByStaff,
    )
    expect(scenarioPublishBlock({ ...free, restricted: true, delistedByStaff: true })).toBe(
      ScenarioErrorCode.PublishingRestricted,
    )
  })
})

describe('common/sandbox/scenario-api/scenarioMatchup', () => {
  test('names the player race and the races of the computers on other teams', () => {
    const scenario: SandboxScenario = JSON.parse(JSON.stringify(sample))
    expect(scenarioMatchup(scenario)).toEqual({ race: 'z', opponentRaces: ['t'] })

    scenario.players.push({ ...scenario.players[1], race: 'p', team: scenario.players[0].team })
    scenario.players.push({ ...scenario.players[1], race: 'p' })
    expect(scenarioMatchup(scenario)).toEqual({ race: 'z', opponentRaces: ['p', 't'] })
  })

  test('counts every computer as an opponent in a game type without teams', () => {
    const scenario: SandboxScenario = JSON.parse(JSON.stringify(sample))
    scenario.players = scenario.players.map(p => ({ ...p, team: 0 }))
    expect(scenarioMatchup(scenario)).toEqual({ race: 'z', opponentRaces: ['t'] })
  })
})

describe('common/sandbox/scenario-api/scenarioUnitBounds', () => {
  test('is the box the positions of all the units are in', () => {
    const scenario: SandboxScenario = JSON.parse(JSON.stringify(sample))
    scenario.units = [
      { ...scenario.units[0], x: 300, y: 900 },
      { ...scenario.units[0], x: 120, y: 1000 },
      { ...scenario.units[0], x: 410, y: 640 },
    ]
    expect(scenarioUnitBounds(scenario)).toEqual({ left: 120, top: 640, right: 410, bottom: 1000 })
  })

  test("is left out where there's no unit", () => {
    const scenario: SandboxScenario = JSON.parse(JSON.stringify(sample))
    scenario.units = []
    expect(scenarioUnitBounds(scenario)).toBeUndefined()
  })
})
