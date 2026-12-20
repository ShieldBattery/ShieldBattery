import { describe, expect, test } from 'vitest'
import { encodePrettyId } from '../pretty-id'
import { makeSbScenarioId } from './scenario-api'
import {
  scenarioIdFromSegment,
  scenarioSlug,
  ScenariosTabPage,
  urlForScenario,
  urlForScenariosTab,
} from './scenario-url'

const ID = makeSbScenarioId('f2711872-03ac-4b64-8059-b596a3ab0d5e')

describe('common/sandbox/scenario-url', () => {
  test('urlForScenario uses the pretty id and a slug of the name', () => {
    expect(urlForScenario(ID, 'Muta micro vs. marines 1.5')).toBe(
      `/scenarios/${encodePrettyId(ID)}/muta-micro-vs-marines-1-5`,
    )
  })

  test('urlForScenario has a placeholder slug without a name', () => {
    expect(urlForScenario(ID)).toBe(`/scenarios/${encodePrettyId(ID)}/_`)
    expect(scenarioSlug('...')).toBe('_')
  })

  test('urlForScenario adds the report param', () => {
    expect(urlForScenario(ID, 'A', 'r1')).toBe(`/scenarios/${encodePrettyId(ID)}/a?report=r1`)
  })

  test('scenarioIdFromSegment reads pretty ids and UUIDs', () => {
    expect(scenarioIdFromSegment(encodePrettyId(ID))).toBe(ID)
    expect(scenarioIdFromSegment(ID.toUpperCase())).toBe(ID)
    expect(scenarioIdFromSegment('nope')).toBeUndefined()
  })

  test('urlForScenariosTab', () => {
    expect(urlForScenariosTab()).toBe('/play/scenarios')
    expect(urlForScenariosTab(ScenariosTabPage.Public, 'q=muta')).toBe(
      '/play/scenarios/public?q=muta',
    )
  })
})
