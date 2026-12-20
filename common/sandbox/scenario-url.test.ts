import { describe, expect, test } from 'vitest'
import { encodePrettyId } from '../pretty-id'
import { makeSbCampaignId } from './campaign-api'
import { makeSbScenarioId } from './scenario-api'
import {
  campaignIdFromSegment,
  scenarioIdFromSegment,
  scenarioSlug,
  ScenariosTabPage,
  urlForCampaign,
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

  test('urlForCampaign and campaignIdFromSegment', () => {
    const campaignId = makeSbCampaignId('01a294a6-4605-7511-ba40-285c645a067a')
    expect(urlForCampaign(campaignId, 'Zerg basics')).toBe(
      `/campaigns/${encodePrettyId(campaignId)}/zerg-basics`,
    )
    expect(urlForCampaign(campaignId, 'A', 'r1')).toBe(
      `/campaigns/${encodePrettyId(campaignId)}/a?report=r1`,
    )
    expect(campaignIdFromSegment(encodePrettyId(campaignId))).toBe(campaignId)
    expect(campaignIdFromSegment('nope')).toBeUndefined()
  })
})
