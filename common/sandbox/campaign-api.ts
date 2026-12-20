import { Tagged } from 'type-fest'
import { Jsonify } from '../json'
import { MapInfoJson, SbMapId } from '../maps'
import { SbUser } from '../users/sb-user'
import { SbUserId } from '../users/sb-user-id'
import {
  SbScenarioId,
  ScenarioInfoJson,
  ScenarioProgressJson,
  ScenarioReportKind,
  ScenarioReportStatus,
  ScenarioVisibility,
} from './scenario-api'

/** The id of a campaign: an ordered list of scenarios by one author. */
export type SbCampaignId = Tagged<string, 'SbCampaignId'>

export function makeSbCampaignId(id: string): SbCampaignId {
  return id as SbCampaignId
}

/** The longest name a campaign can have. */
export const MAX_CAMPAIGN_NAME_LENGTH = 100

/** The longest description a campaign can have. */
export const MAX_CAMPAIGN_DESCRIPTION_LENGTH = 4096

/** The most scenarios one campaign can hold. */
export const MAX_CAMPAIGN_SCENARIOS = 100

/** How many campaigns one page of a campaign list holds. */
export const CAMPAIGN_LIST_LIMIT = 40

/** How many reports one page of the staff's campaign report list holds. */
export const CAMPAIGN_REPORT_LIST_LIMIT = 40

/** The most map images a campaign's tile shows, from its first scenarios. */
export const CAMPAIGN_PREVIEW_MAPS = 4

export enum CampaignErrorCode {
  NotFound = 'notFound',
  /** The campaign was deleted. */
  Deleted = 'deleted',
  /** Only the campaign's author can do that. */
  NotAuthor = 'notAuthor',
  /**
   * A scenario added to a campaign has to be its author's own, or listed (public or official).
   * `data.scenarioId` names the one that isn't.
   */
  ScenarioNotAddable = 'scenarioNotAddable',
  /** A scenario was named twice in a campaign's list. */
  DuplicateScenario = 'duplicateScenario',
  /** The list holds more than `MAX_CAMPAIGN_SCENARIOS` scenarios. */
  TooManyScenarios = 'tooManyScenarios',
  /** A campaign with no scenarios can't be made public. */
  Empty = 'empty',
  /** The author can't publish while they have a publishing restriction. */
  PublishingRestricted = 'publishingRestricted',
  /** Staff took the campaign out of the listings, so only staff can list it again. */
  DelistedByStaff = 'delistedByStaff',
  /** A player can't report their own campaign. */
  OwnCampaign = 'ownCampaign',
  /** The player has a reporting restriction. */
  ReportingRestricted = 'reportingRestricted',
  ReportNotFound = 'reportNotFound',
}

/**
 * How a scenario of a campaign changed since it was added, where that matters to the campaign's
 * players. Only `deleted` and `delisted` are shown for the campaign author's own scenarios, whose
 * changes are theirs to make.
 */
export enum CampaignEntryChange {
  /** Its author deleted it, so it can't be played. */
  Deleted = 'deleted',
  /** Staff took it out of the listings. */
  Delisted = 'delisted',
  /** Its author made it unlisted after it was added while listed. */
  Unlisted = 'unlisted',
  /** Players play a newer version of it than when it was added. */
  NewVersion = 'newVersion',
}

/** A viewer's progress through a campaign. */
export interface CampaignProgress {
  /** How many of its playable scenarios the viewer is done with. */
  done: number
  /** How many of its scenarios can be played (those not deleted). */
  total: number
  /** The first playable scenario the viewer isn't done with, if any. */
  nextScenarioId?: SbScenarioId
}

/** A campaign as the server lists it, seen by one viewer. */
export interface CampaignInfo {
  id: SbCampaignId
  authorId: SbUserId
  name: string
  /** Empty where there is none. */
  description: string
  visibility: ScenarioVisibility
  /** How many scenarios it holds, deleted ones included. */
  scenarioCount: number
  /** The maps of its first few playable scenarios, each once, in order. */
  previewMapIds: SbMapId[]
  /** The viewer's progress through it. Only sent to a logged in viewer. */
  progress?: CampaignProgress
  /** When the viewer last played a scenario from its page. */
  lastPlayedAt?: Date
  createdAt: Date
  updatedAt: Date
  publishedAt?: Date
  officialAt?: Date
  /** When staff took it out of the listings, and why. Only sent to its author and staff. */
  delisted?: { at: Date; note?: string }
  copiedFrom?: SbCampaignId
}

export type CampaignInfoJson = Jsonify<CampaignInfo>

export function toCampaignInfoJson(info: CampaignInfo): CampaignInfoJson {
  return {
    ...info,
    lastPlayedAt: info.lastPlayedAt ? Number(info.lastPlayedAt) : undefined,
    createdAt: Number(info.createdAt),
    updatedAt: Number(info.updatedAt),
    publishedAt: info.publishedAt ? Number(info.publishedAt) : undefined,
    officialAt: info.officialAt ? Number(info.officialAt) : undefined,
    delisted: info.delisted
      ? { at: Number(info.delisted.at), note: info.delisted.note }
      : undefined,
  }
}

/** One scenario of a campaign, in its place. */
export interface CampaignEntry {
  scenarioId: SbScenarioId
  addedAt: Date
  /** How it changed since it was added, if that is worth telling the campaign's players. */
  change?: CampaignEntryChange
}

export type CampaignEntryJson = Jsonify<CampaignEntry>

export function toCampaignEntryJson(entry: CampaignEntry): CampaignEntryJson {
  return { ...entry, addedAt: Number(entry.addedAt) }
}

/**
 * How a scenario of a campaign changed since it was added, if that is worth showing (see
 * `CampaignEntryChange`). `publicVersion` is the version players other than its author play now.
 */
export function campaignEntryChange({
  campaignAuthorId,
  scenarioAuthorId,
  deleted,
  delistedByStaff,
  listed,
  publicVersion,
  addedVersion,
  addedListed,
}: {
  campaignAuthorId: SbUserId
  scenarioAuthorId: SbUserId
  deleted: boolean
  delistedByStaff: boolean
  listed: boolean
  publicVersion: number
  addedVersion: number
  addedListed: boolean
}): CampaignEntryChange | undefined {
  if (deleted) {
    return CampaignEntryChange.Deleted
  } else if (delistedByStaff) {
    return CampaignEntryChange.Delisted
  } else if (scenarioAuthorId === campaignAuthorId) {
    return undefined
  } else if (addedListed && !listed) {
    return CampaignEntryChange.Unlisted
  } else if (publicVersion > addedVersion) {
    return CampaignEntryChange.NewVersion
  }
  return undefined
}

/** What decides whether a viewer is done with one scenario of a campaign. */
export interface CampaignProgressEntry {
  scenarioId: SbScenarioId
  deleted: boolean
  /** Whether the version the viewer plays has goals to pass. */
  hasGoals: boolean
  /** The version the viewer plays. */
  version: number
}

/**
 * Whether a viewer is done with a scenario: they passed the version they play, or, where that
 * version has no goals to pass, played it.
 */
export function isCampaignEntryDone(
  entry: Omit<CampaignProgressEntry, 'scenarioId' | 'deleted'>,
  row: Pick<ScenarioProgressJson, 'attempts' | 'passes'> | undefined,
): boolean {
  if (!row) {
    return false
  }
  return entry.hasGoals ? row.passes > 0 : row.attempts > 0
}

/**
 * A viewer's progress through a campaign's scenarios (in order), given their progress rows at
 * those scenarios (at any versions). Only rows at the version the viewer plays count, and deleted
 * scenarios count for nothing.
 */
export function campaignProgress(
  entries: ReadonlyArray<CampaignProgressEntry>,
  rows: ReadonlyArray<Pick<ScenarioProgressJson, 'scenarioId' | 'version' | 'attempts' | 'passes'>>,
): CampaignProgress {
  let done = 0
  let total = 0
  let nextScenarioId: SbScenarioId | undefined
  for (const entry of entries) {
    if (entry.deleted) {
      continue
    }
    total += 1
    const row = rows.find(r => r.scenarioId === entry.scenarioId && r.version === entry.version)
    if (isCampaignEntryDone(entry, row)) {
      done += 1
    } else if (!nextScenarioId) {
      nextScenarioId = entry.scenarioId
    }
  }
  return { done, total, nextScenarioId }
}

/**
 * Whether `userId` can add the scenario to a campaign: it has to be theirs, or listed, and not
 * deleted.
 */
export function canAddScenarioToCampaign({
  userId,
  scenarioAuthorId,
  listed,
  deleted,
}: {
  userId: SbUserId
  scenarioAuthorId: SbUserId
  listed: boolean
  deleted: boolean
}): boolean {
  return !deleted && (scenarioAuthorId === userId || listed)
}

/**
 * Why a campaign's author can't make it public, if they can't: a publishing restriction keeps its
 * holder from publishing anything, staff's delisting can only be undone by staff, and an empty
 * campaign has nothing to play.
 */
export function campaignPublishBlock({
  restricted,
  delistedByStaff,
  scenarioCount,
}: {
  restricted: boolean
  delistedByStaff: boolean
  scenarioCount: number
}):
  | CampaignErrorCode.PublishingRestricted
  | CampaignErrorCode.DelistedByStaff
  | CampaignErrorCode.Empty
  | undefined {
  if (restricted) {
    return CampaignErrorCode.PublishingRestricted
  } else if (delistedByStaff) {
    return CampaignErrorCode.DelistedByStaff
  } else if (scenarioCount === 0) {
    return CampaignErrorCode.Empty
  }
  return undefined
}

export interface GetCampaignsQueryParams {
  /** Only the viewer's own campaigns, of any visibility. */
  mine?: boolean
  /** Only campaigns the viewer played from, most recently played first. */
  played?: boolean
  visibility?: ScenarioVisibility
  /** Only listed campaigns that hold this scenario. */
  scenarioId?: SbScenarioId
  /** Text to find in names and descriptions. */
  q?: string
  authorId?: SbUserId
  offset?: number
}

export interface GetCampaignsResponse {
  campaigns: CampaignInfoJson[]
  /** The maps the campaigns' previews show. */
  maps: MapInfoJson[]
  /** The campaigns' authors. */
  users: SbUser[]
  hasMore: boolean
}

export interface GetCampaignResponse {
  campaign: CampaignInfoJson
  entries: CampaignEntryJson[]
  /**
   * The campaign's scenarios (deleted ones too), each in the version the viewer plays, in no
   * particular order.
   */
  scenarios: ScenarioInfoJson[]
  /** The viewer's progress at the campaign's scenarios, at every version they played. */
  progress: ScenarioProgressJson[]
  maps: MapInfoJson[]
  /** The campaign's author, the authors of its scenarios and of the campaign it was copied from. */
  users: SbUser[]
  /** The campaign it was copied from, where it still exists and isn't deleted. */
  copiedFrom?: { id: SbCampaignId; name: string; authorId: SbUserId }
}

export interface CreateCampaignRequest {
  name: string
  description?: string
}

export interface UpdateCampaignRequest {
  name?: string
  /** An empty string removes the description. */
  description?: string
}

export interface SetCampaignScenariosRequest {
  /** Every scenario of the campaign, in order. */
  scenarioIds: SbScenarioId[]
}

export interface CampaignResponse {
  campaign: CampaignInfoJson
}

export interface SetCampaignVisibilityRequest {
  visibility: ScenarioVisibility.Unlisted | ScenarioVisibility.Public
}

export interface SetCampaignOfficialRequest {
  official: boolean
}

export interface SetCampaignDelistedRequest {
  delisted: boolean
  note?: string
}

export interface ReportCampaignRequest {
  kind: ScenarioReportKind
  note?: string
}

export type CampaignReportId = Tagged<string, 'CampaignReportId'>

export interface CampaignReport {
  id: CampaignReportId
  campaignId: SbCampaignId
  kind: ScenarioReportKind
  note?: string
  reportedBy: SbUserId
  reportedAt: Date
  status: ScenarioReportStatus
  resolvedBy?: SbUserId
  resolvedAt?: Date
}

export type CampaignReportJson = Jsonify<CampaignReport>

export function toCampaignReportJson(report: CampaignReport): CampaignReportJson {
  return {
    ...report,
    reportedAt: Number(report.reportedAt),
    resolvedAt: report.resolvedAt ? Number(report.resolvedAt) : undefined,
  }
}

export interface GetCampaignReportsQueryParams {
  status?: ScenarioReportStatus
  offset?: number
}

export interface GetCampaignReportsResponse {
  reports: CampaignReportJson[]
  campaigns: CampaignInfoJson[]
  users: SbUser[]
  hasMore: boolean
}

export interface SetCampaignReportStatusRequest {
  status: ScenarioReportStatus
}
