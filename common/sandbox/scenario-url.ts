import slug from 'slug'
import { decodePrettyId, encodePrettyId, isPrettyId } from '../pretty-id'
import { urlPath } from '../urls'
import { makeSbCampaignId, SbCampaignId } from './campaign-api'
import { makeSbScenarioId, SbScenarioId } from './scenario-api'

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** The path of the Play page's Scenarios tab. */
export const SCENARIOS_TAB_PATH = '/play/scenarios'

/** The pages of the Play page's Scenarios tab past its front page, as the segment after its path. */
export enum ScenariosTabPage {
  Official = 'official',
  Public = 'public',
  Yours = 'yours',
  /** Every listed campaign, official ones first. */
  Campaigns = 'campaigns',
}

export const ALL_SCENARIOS_TAB_PAGES: ReadonlyArray<ScenariosTabPage> =
  Object.values(ScenariosTabPage)

/**
 * Returns the URL of the Scenarios tab of the Play page, or of one of its pages, with an optional
 * query string (without the `?`).
 */
export function urlForScenariosTab(page?: ScenariosTabPage, search?: string): string {
  const base = page ? SCENARIOS_TAB_PATH + urlPath`/${page}` : SCENARIOS_TAB_PATH
  return search ? `${base}?${search}` : base
}

/**
 * The query param of a scenario's page that names the scenario report for staff to review there.
 */
export const SCENARIO_REPORT_PARAM = 'report'

/**
 * Returns the URL slug for a scenario's name. Like a map page's, it's decorative: the page looks the
 * scenario up by its id and replaces a slug that doesn't match this one.
 */
export function scenarioSlug(name: string | undefined): string {
  // Dots become separators so version numbers stay readable ("1.75" -> "1-75", not "175")
  const cleaned = name ? name.replace(/\./g, ' ').trim() : ''
  return (cleaned ? slug(cleaned) : '') || '_'
}

/**
 * Returns the URL of a scenario's page. Without the scenario's name the slug is a placeholder,
 * which the page replaces once the scenario has loaded. `reportId` makes the page show that
 * scenario report to staff, who can resolve it there.
 */
export function urlForScenario(id: SbScenarioId, name?: string, reportId?: string): string {
  const url = urlPath`/scenarios/${encodePrettyId(id)}/${scenarioSlug(name)}`
  return reportId ? url + urlPath`?${SCENARIO_REPORT_PARAM}=${reportId}` : url
}

/** The query param of a campaign's page that names the campaign report for staff to review there. */
export const CAMPAIGN_REPORT_PARAM = 'report'

/**
 * Returns the URL of a campaign's page. Like a scenario's, its slug is decorative, and a
 * placeholder without the campaign's name. `reportId` names a campaign report for staff to resolve
 * there.
 */
export function urlForCampaign(id: SbCampaignId, name?: string, reportId?: string): string {
  const url = urlPath`/campaigns/${encodePrettyId(id)}/${scenarioSlug(name)}`
  return reportId ? url + urlPath`?${CAMPAIGN_REPORT_PARAM}=${reportId}` : url
}

/**
 * Returns a campaign's id from the id segment of its page's URL, a pretty (base64url) id or a raw
 * UUID. Returns undefined for anything else.
 */
export function campaignIdFromSegment(segment: string): SbCampaignId | undefined {
  const id = scenarioIdFromSegment(segment)
  return id ? makeSbCampaignId(id) : undefined
}

/**
 * Returns a scenario's id from the id segment of its page's URL, which is either a pretty
 * (base64url) id or a raw UUID. Returns undefined for anything else.
 */
export function scenarioIdFromSegment(segment: string): SbScenarioId | undefined {
  if (isPrettyId(segment)) {
    return makeSbScenarioId(decodePrettyId(segment))
  } else if (UUID_PATTERN.test(segment)) {
    return makeSbScenarioId(segment.toLowerCase())
  } else {
    return undefined
  }
}
