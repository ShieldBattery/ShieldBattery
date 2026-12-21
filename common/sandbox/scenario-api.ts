import { Tagged } from 'type-fest'
import { Jsonify } from '../json'
import { SbMapId } from '../maps'
import { MapInfoJson } from '../maps'
import { AssignedRaceChar } from '../races'
import { SbUser } from '../users/sb-user'
import { SbUserId } from '../users/sb-user-id'
import { HeadlineMetric, LevelTier, SandboxScenario } from './scenario'

/** The id of a scenario saved to the server, which is also the `id` written in its file. */
export type SbScenarioId = Tagged<string, 'SbScenarioId'>

export function makeSbScenarioId(id: string): SbScenarioId {
  return id as SbScenarioId
}

/**
 * Who a scenario is listed for. `unlisted` ones are listed only for their author, though anyone
 * with a link can open them; `public` ones are listed for everyone by their author's choice;
 * `official` ones are listed first, by staff's.
 */
export enum ScenarioVisibility {
  Unlisted = 'unlisted',
  Public = 'public',
  Official = 'official',
}

export const ALL_SCENARIO_VISIBILITIES: ReadonlyArray<ScenarioVisibility> =
  Object.values(ScenarioVisibility)

/** The largest scenario file the server takes, in bytes of its JSON. */
export const MAX_SCENARIO_CONTENT_BYTES = 8 * 1024 * 1024

/** The longest description a scenario can have, as the scenario format allows. */
export const MAX_SCENARIO_DESCRIPTION_LENGTH = 4096

/** How many scenarios one page of a scenario list holds. */
export const SCENARIO_LIST_LIMIT = 40

/** How many reports one page of the staff's scenario report list holds. */
export const SCENARIO_REPORT_LIST_LIMIT = 40

/** The longest note a scenario report can carry. */
export const MAX_SCENARIO_REPORT_NOTE_LENGTH = 1000

/** The longest note staff can leave when delisting a scenario. */
export const MAX_SCENARIO_DELIST_NOTE_LENGTH = 1000

export enum ScenarioErrorCode {
  /** The file isn't a scenario this server can read. `data.reason` says why. */
  InvalidScenario = 'invalidScenario',
  /** The file was saved by a newer version of ShieldBattery than the server knows. */
  NewerFormat = 'newerFormat',
  /** The file is larger than `MAX_SCENARIO_CONTENT_BYTES`. */
  TooLarge = 'tooLarge',
  /** The scenario's map isn't on the server; it has to be uploaded first. */
  MapNotFound = 'mapNotFound',
  NotFound = 'notFound',
  /** The scenario was deleted. */
  Deleted = 'deleted',
  /** Only the scenario's author can do that. */
  NotAuthor = 'notAuthor',
  /**
   * The upload was saved before the newest version on the server. `data.version` is the server's
   * version.
   */
  OutOfDate = 'outOfDate',
  /** The scenario has goals and its author hasn't passed its newest version. */
  NotPassed = 'notPassed',
  /** The author can't publish while they have a publishing restriction. */
  PublishingRestricted = 'publishingRestricted',
  /** Staff took the scenario out of the listings, so only staff can list it again. */
  DelistedByStaff = 'delistedByStaff',
  /** The attempt's challenge hash isn't the one of the version it names. */
  ChallengeMismatch = 'challengeMismatch',
  /** No such version of the scenario. */
  VersionNotFound = 'versionNotFound',
  /** A player can't report their own scenario. */
  OwnScenario = 'ownScenario',
  /** The player has a reporting restriction. */
  ReportingRestricted = 'reportingRestricted',
  ReportNotFound = 'reportNotFound',
}

/** A scenario as the server lists it, seen by one viewer. */
export interface ScenarioInfo {
  id: SbScenarioId
  authorId: SbUserId
  mapId: SbMapId
  name: string
  /** Empty where there is none. */
  description: string
  visibility: ScenarioVisibility
  /**
   * The version the viewer plays: the newest for its author and while it is unlisted, else the one
   * published.
   */
  version: number
  /** The newest version. Only sent to its author and staff. */
  currentVersion?: number
  /** The version others play while it is listed. Only sent to its author and staff. */
  publishedVersion?: number
  /** Of the viewer's version, as are the fields after it up to `opponentRaces`. */
  hasGoals: boolean
  hasReference: boolean
  /** The headline metric of the viewer's version's levels, where it has them. */
  headline?: HeadlineMetric
  /** The race of the player who plays the scenario. */
  race: AssignedRaceChar
  /** The races of the computers they play against, each once. */
  opponentRaces: AssignedRaceChar[]
  /** Where the units stand when it starts. Left out where it has none, or isn't known. */
  unitBounds?: ScenarioUnitBounds
  createdAt: Date
  updatedAt: Date
  publishedAt?: Date
  officialAt?: Date
  /** When staff took it out of the listings, and why. Only sent to its author and staff. */
  delisted?: { at: Date; note?: string }
  /** The scenario it was copied from (which may have been deleted since). */
  copiedFrom?: SbScenarioId
  /** The game its position was taken from, credited wherever it is shown. */
  fromGameId?: string
}

export type ScenarioInfoJson = Jsonify<ScenarioInfo>

export function toScenarioInfoJson(info: ScenarioInfo): ScenarioInfoJson {
  return {
    ...info,
    createdAt: Number(info.createdAt),
    updatedAt: Number(info.updatedAt),
    publishedAt: info.publishedAt ? Number(info.publishedAt) : undefined,
    officialAt: info.officialAt ? Number(info.officialAt) : undefined,
    delisted: info.delisted
      ? { at: Number(info.delisted.at), note: info.delisted.note }
      : undefined,
  }
}

/** One version of a scenario, as its author and staff see it. */
export interface ScenarioVersionInfo {
  version: number
  challengeHash: string
  contentSize: number
  hasGoals: boolean
  createdAt: Date
  updatedAt: Date
  authorPassedAt?: Date
}

export type ScenarioVersionInfoJson = Jsonify<ScenarioVersionInfo>

export function toScenarioVersionInfoJson(info: ScenarioVersionInfo): ScenarioVersionInfoJson {
  return {
    ...info,
    createdAt: Number(info.createdAt),
    updatedAt: Number(info.updatedAt),
    authorPassedAt: info.authorPassedAt ? Number(info.authorPassedAt) : undefined,
  }
}

/** The best passing attempt a player made at a version with levels. */
export interface ScenarioBest {
  value: number
  tier: LevelTier
  mmr: number
}

/** A player's progress at one version of a scenario. */
export interface ScenarioProgress {
  scenarioId: SbScenarioId
  version: number
  attempts: number
  passes: number
  best?: ScenarioBest
  lastPlayedAt: Date
  firstPassedAt?: Date
}

export type ScenarioProgressJson = Jsonify<ScenarioProgress>

export function toScenarioProgressJson(progress: ScenarioProgress): ScenarioProgressJson {
  return {
    ...progress,
    lastPlayedAt: Number(progress.lastPlayedAt),
    firstPassedAt: progress.firstPassedAt ? Number(progress.firstPassedAt) : undefined,
  }
}

export enum ScenarioReportKind {
  Inappropriate = 'inappropriate',
  Spam = 'spam',
  /** It doesn't work. */
  Broken = 'broken',
  Other = 'other',
}

export const ALL_SCENARIO_REPORT_KINDS: ReadonlyArray<ScenarioReportKind> =
  Object.values(ScenarioReportKind)

export enum ScenarioReportStatus {
  Open = 'open',
  Resolved = 'resolved',
  Dismissed = 'dismissed',
}

export const ALL_SCENARIO_REPORT_STATUSES: ReadonlyArray<ScenarioReportStatus> =
  Object.values(ScenarioReportStatus)

export type ScenarioReportId = Tagged<string, 'ScenarioReportId'>

export interface ScenarioReport {
  id: ScenarioReportId
  scenarioId: SbScenarioId
  /** The version the reporter was shown. */
  version: number
  kind: ScenarioReportKind
  note?: string
  reportedBy: SbUserId
  reportedAt: Date
  status: ScenarioReportStatus
  resolvedBy?: SbUserId
  resolvedAt?: Date
}

export type ScenarioReportJson = Jsonify<ScenarioReport>

export function toScenarioReportJson(report: ScenarioReport): ScenarioReportJson {
  return {
    ...report,
    reportedAt: Number(report.reportedAt),
    resolvedAt: report.resolvedAt ? Number(report.resolvedAt) : undefined,
  }
}

/**
 * The version of a scenario a viewer plays: its author always plays the newest, as does everyone
 * while it is unlisted; while it is listed everyone else plays the published one.
 */
export function playableScenarioVersion({
  isAuthor,
  listed,
  currentVersion,
  publishedVersion,
}: {
  isAuthor: boolean
  listed: boolean
  currentVersion: number
  publishedVersion?: number
}): number {
  if (isAuthor || !listed || publishedVersion === undefined) {
    return currentVersion
  }
  return publishedVersion
}

/**
 * Why a scenario's author can't make it public, if they can't: a scenario with goals has to be
 * passed by its author first, staff's delisting can only be undone by staff, and a publishing
 * restriction keeps its holder from publishing anything.
 */
export function scenarioPublishBlock({
  hasGoals,
  authorPassed,
  delistedByStaff,
  restricted,
}: {
  hasGoals: boolean
  authorPassed: boolean
  delistedByStaff: boolean
  restricted: boolean
}):
  | ScenarioErrorCode.PublishingRestricted
  | ScenarioErrorCode.DelistedByStaff
  | ScenarioErrorCode.NotPassed
  | undefined {
  if (restricted) {
    return ScenarioErrorCode.PublishingRestricted
  } else if (delistedByStaff) {
    return ScenarioErrorCode.DelistedByStaff
  } else if (hasGoals && !authorPassed) {
    return ScenarioErrorCode.NotPassed
  }
  return undefined
}

/**
 * The race of the player who plays `scenario`, and the races of the computers they play against
 * (those on another team, or all of them in a game type without teams), each once, sorted.
 */
export function scenarioMatchup(scenario: SandboxScenario): {
  race: AssignedRaceChar
  opponentRaces: AssignedRaceChar[]
} {
  const [you, ...others] = scenario.players
  const opponents = others.filter(p => you.team === 0 || p.team !== you.team)
  return {
    race: you.race,
    opponentRaces: Array.from(new Set(opponents.map(p => p.race))).sort(),
  }
}

/** The smallest box, in map pixels, that the positions of a scenario's units are all in. */
export interface ScenarioUnitBounds {
  left: number
  top: number
  right: number
  bottom: number
}

/** The box the units of `scenario` stand in, or `undefined` if it has no units. */
export function scenarioUnitBounds(scenario: SandboxScenario): ScenarioUnitBounds | undefined {
  if (!scenario.units.length) {
    return undefined
  }
  const bounds = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity }
  for (const { x, y } of scenario.units) {
    bounds.left = Math.min(bounds.left, x)
    bounds.top = Math.min(bounds.top, y)
    bounds.right = Math.max(bounds.right, x)
    bounds.bottom = Math.max(bounds.bottom, y)
  }
  return bounds
}

/** Sent with a scenario upload, beside the file (`scenario`). */
export interface UploadScenarioRequest {
  /**
   * The ShieldBattery game the scenario's position was taken from, credited from then on. Only
   * read when the scenario is first saved, and only for a scenario taken from a replay.
   */
  fromGameId?: string
}

export interface UploadScenarioResponse {
  scenario: ScenarioInfoJson
  /** Whether the upload made the scenario. */
  created: boolean
  /** Whether the upload made a new version, rather than changing the newest one. */
  newVersion: boolean
}

export interface GetScenarioResponse {
  scenario: ScenarioInfoJson
  /** Every version, newest first. Only sent to its author and staff. */
  versions?: ScenarioVersionInfoJson[]
  /** The viewer's progress at each version they played, newest version first. */
  progress: ScenarioProgressJson[]
  map?: MapInfoJson
  /** The players of the game the scenario was taken from. */
  creditedPlayers: SbUserId[]
  /** The scenario it was copied from, where it still exists and isn't deleted. */
  copiedFrom?: { id: SbScenarioId; name: string; authorId: SbUserId }
  /** The author, the credited players and the author of the scenario it was copied from. */
  users: SbUser[]
}

export interface GetScenarioContentResponse {
  version: number
  challengeHash: string
  scenario: SandboxScenario
}

export interface GetScenariosQueryParams {
  /** Only the viewer's own scenarios, of any visibility. */
  mine?: boolean
  /** Only scenarios the viewer played, most recently played first. */
  played?: boolean
  /** Only scenarios on a file of this map (a map family or file id, as in map page URLs). */
  mapId?: string
  visibility?: ScenarioVisibility
  /** Text to find in names and descriptions. */
  q?: string
  /** The race of the player who plays it. */
  race?: AssignedRaceChar
  /** A race among those they play against. */
  vsRace?: AssignedRaceChar
  authorId?: SbUserId
  offset?: number
}

export interface GetScenariosResponse {
  scenarios: ScenarioInfoJson[]
  /** The viewer's progress at the listed scenarios, at every version they played. */
  progress: ScenarioProgressJson[]
  maps: MapInfoJson[]
  users: SbUser[]
  hasMore: boolean
}

export interface SetScenarioVisibilityRequest {
  visibility: ScenarioVisibility.Unlisted | ScenarioVisibility.Public
}

export interface ScenarioResponse {
  scenario: ScenarioInfoJson
}

export interface UpdateScenarioRequest {
  name?: string
  /** An empty string removes the description. */
  description?: string
}

export interface PostScenarioAttemptRequest {
  version: number
  challengeHash: string
  passed: boolean
  /**
   * The level a passing attempt reached, at a version with levels: its headline value, tier and
   * MMR. Read only when all three are given.
   */
  headlineValue?: number
  tier?: LevelTier
  mmr?: number
  /** When the attempt was played, in milliseconds. */
  playedAt: number
}

export interface PostScenarioAttemptResponse {
  progress: ScenarioProgressJson
  scenario: ScenarioInfoJson
}

export interface SetScenarioOfficialRequest {
  official: boolean
}

export interface SetScenarioDelistedRequest {
  delisted: boolean
  note?: string
}

export interface ReportScenarioRequest {
  kind: ScenarioReportKind
  note?: string
}

export interface GetScenarioReportsQueryParams {
  status?: ScenarioReportStatus
  offset?: number
}

export interface GetScenarioReportsResponse {
  reports: ScenarioReportJson[]
  scenarios: ScenarioInfoJson[]
  users: SbUser[]
  hasMore: boolean
}

export interface SetScenarioReportStatusRequest {
  status: ScenarioReportStatus
}
