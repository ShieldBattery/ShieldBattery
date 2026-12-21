import { singleton } from 'tsyringe'
import { MapInfo, SbMapId } from '../../../common/maps'
import {
  CAMPAIGN_LIST_LIMIT,
  CAMPAIGN_PREVIEW_MAPS,
  CampaignEntry,
  campaignEntryChange,
  CampaignErrorCode,
  CampaignInfo,
  campaignProgress,
  campaignPublishBlock,
  CampaignReport,
  CampaignReportId,
  canAddScenarioToCampaign,
  MAX_CAMPAIGN_NAME_LENGTH,
  MAX_CAMPAIGN_SCENARIOS,
  SbCampaignId,
} from '../../../common/sandbox/campaign-api'
import { cutText } from '../../../common/sandbox/scenario'
import {
  playableScenarioVersion,
  SbScenarioId,
  ScenarioInfo,
  ScenarioProgress,
  ScenarioReportKind,
  ScenarioReportStatus,
  ScenarioVisibility,
} from '../../../common/sandbox/scenario-api'
import { RestrictionKind } from '../../../common/users/restrictions'
import { SbUser } from '../../../common/users/sb-user'
import { SbUserId } from '../../../common/users/sb-user-id'
import { AdminReportCountsService } from '../admin/admin-report-counts-service'
import transact from '../db/transaction'
import { CodedError } from '../errors/coded-error'
import { getMapInfos } from '../maps/map-models'
import { RestrictionService } from '../users/restriction-service'
import { findUsersById } from '../users/user-model'
import {
  CampaignEntryRecord,
  CampaignListFilters,
  CampaignRecord,
  campaignVisibility,
  createCampaign,
  createCampaignReport,
  deleteCampaign,
  getCampaign,
  getCampaignEntries,
  getCampaignLastPlayed,
  getCampaigns,
  listCampaignReports,
  listCampaigns,
  lockCampaign,
  publishCampaign,
  recordCampaignPlay,
  replaceCampaignEntries,
  setCampaignDelisted,
  setCampaignOfficial,
  setCampaignReportStatus,
  unpublishCampaign,
  updateCampaign,
} from './campaign-models'
import {
  getScenarioProgress,
  getScenariosWithViewerVersion,
  ScenarioRecord,
  ScenarioWithVersion,
  toScenarioInfo,
} from './scenario-models'
import { ScenarioViewer } from './scenario-service'

export class CampaignServiceError extends CodedError<CampaignErrorCode> {}

/** The version of a scenario that players other than its author play. */
export function publicScenarioVersion(
  record: Pick<ScenarioRecord, 'listed' | 'currentVersion' | 'publishedVersion'>,
): number {
  return playableScenarioVersion({
    isAuthor: false,
    listed: record.listed,
    currentVersion: record.currentVersion,
    publishedVersion: record.publishedVersion,
  })
}

/** The name a copy of the campaign named `name` gets. */
export function copiedCampaignName(name: string): string {
  return cutText(`Copy of ${name}`, MAX_CAMPAIGN_NAME_LENGTH).trimEnd()
}

/**
 * Works out the entries a campaign by `userId` holds once its list is `scenarioIds`: entries it
 * held already keep when they were added (and what was played then), even if they couldn't be
 * added now; new ones have to be addable. Throws for a list that can't be saved.
 */
export function planCampaignEntries({
  userId,
  scenarioIds,
  current,
  scenarios,
}: {
  userId: SbUserId
  scenarioIds: ReadonlyArray<SbScenarioId>
  current: ReadonlyArray<CampaignEntryRecord>
  scenarios: ReadonlyMap<SbScenarioId, ScenarioRecord>
}): Array<{
  scenarioId: SbScenarioId
  addedVersion: number
  addedListed: boolean
  addedAt?: Date
}> {
  if (scenarioIds.length > MAX_CAMPAIGN_SCENARIOS) {
    throw new CampaignServiceError(
      CampaignErrorCode.TooManyScenarios,
      `A campaign holds at most ${MAX_CAMPAIGN_SCENARIOS} scenarios`,
    )
  }
  if (new Set(scenarioIds).size !== scenarioIds.length) {
    throw new CampaignServiceError(
      CampaignErrorCode.DuplicateScenario,
      'A scenario can only be in a campaign once',
    )
  }
  return scenarioIds.map(scenarioId => {
    const kept = current.find(e => e.scenarioId === scenarioId)
    if (kept) {
      return {
        scenarioId,
        addedVersion: kept.addedVersion,
        addedListed: kept.addedListed,
        addedAt: kept.addedAt,
      }
    }
    const record = scenarios.get(scenarioId)
    if (
      !record ||
      !canAddScenarioToCampaign({
        userId,
        scenarioAuthorId: record.authorId,
        listed: record.listed,
        deleted: !!record.deletedAt,
      })
    ) {
      throw new CampaignServiceError(
        CampaignErrorCode.ScenarioNotAddable,
        'A scenario added to a campaign has to be yours, or public or official',
        { data: { scenarioId } },
      )
    }
    return {
      scenarioId,
      addedVersion: publicScenarioVersion(record),
      addedListed: record.listed,
    }
  })
}

/** The entry `record` makes in the campaign by `campaignAuthorId`, with how it changed. */
export function toCampaignEntry(
  record: CampaignEntryRecord,
  campaignAuthorId: SbUserId,
  scenario: ScenarioRecord | undefined,
): CampaignEntry {
  return {
    scenarioId: record.scenarioId,
    addedAt: record.addedAt,
    change: scenario
      ? campaignEntryChange({
          campaignAuthorId,
          scenarioAuthorId: scenario.authorId,
          deleted: !!scenario.deletedAt,
          delistedByStaff: !!scenario.delistedAt,
          listed: scenario.listed,
          publicVersion: publicScenarioVersion(scenario),
          addedVersion: record.addedVersion,
          addedListed: record.addedListed,
        })
      : undefined,
  }
}

/**
 * Converts campaigns to what `viewer` is sent: each with its scenario count, the maps of its first
 * scenarios and, for a logged in viewer, their progress through it.
 */
export function toCampaignInfos({
  records,
  entries,
  scenarios,
  progress,
  lastPlayed,
  viewer,
}: {
  records: ReadonlyArray<CampaignRecord>
  entries: ReadonlyArray<CampaignEntryRecord>
  scenarios: ReadonlyMap<SbScenarioId, ScenarioWithVersion>
  progress: ReadonlyArray<ScenarioProgress>
  lastPlayed: ReadonlyMap<SbCampaignId, Date>
  viewer: ScenarioViewer
}): CampaignInfo[] {
  return records.map(record => {
    const own = entries.filter(e => e.campaignId === record.id)
    const playable = own.flatMap(e => {
      const found = scenarios.get(e.scenarioId)
      return found ? [found] : []
    })
    const previewMapIds: SbMapId[] = []
    for (const { record: scenario, version } of playable) {
      if (previewMapIds.length >= CAMPAIGN_PREVIEW_MAPS) {
        break
      }
      if (!scenario.deletedAt && !previewMapIds.includes(version.mapId)) {
        previewMapIds.push(version.mapId)
      }
    }
    const privileged = viewer.userId === record.authorId || viewer.isStaff
    return {
      id: record.id,
      authorId: record.authorId,
      name: record.name,
      description: record.description,
      visibility: campaignVisibility(record),
      scenarioCount: own.length,
      previewMapIds,
      progress: viewer.userId
        ? campaignProgress(
            playable.map(({ record: scenario, version }) => ({
              scenarioId: scenario.id,
              deleted: !!scenario.deletedAt,
              hasGoals: version.hasGoals,
              version: version.version,
            })),
            progress,
          )
        : undefined,
      lastPlayedAt: lastPlayed.get(record.id),
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
      publishedAt: record.listed ? record.publishedAt : undefined,
      officialAt: record.listed ? record.officialAt : undefined,
      delisted:
        privileged && record.delistedAt
          ? { at: record.delistedAt, note: record.delistedNote }
          : undefined,
      copiedFrom: record.copiedFrom,
    }
  })
}

function notFound(): CampaignServiceError {
  return new CampaignServiceError(CampaignErrorCode.NotFound, 'Campaign not found')
}

/** Throws unless `record` exists and isn't deleted. */
function ensureOpenable(record: CampaignRecord | undefined): asserts record is CampaignRecord {
  if (!record) {
    throw notFound()
  } else if (record.deletedAt) {
    throw new CampaignServiceError(CampaignErrorCode.Deleted, 'The campaign was deleted')
  }
}

/** Throws unless `record` exists, isn't deleted and was made by `userId`. */
function ensureAuthor(
  record: CampaignRecord | undefined,
  userId: SbUserId,
): asserts record is CampaignRecord {
  ensureOpenable(record)
  if (record.authorId !== userId) {
    throw new CampaignServiceError(
      CampaignErrorCode.NotAuthor,
      "Only the campaign's author can do that",
    )
  }
}

@singleton()
export class CampaignService {
  constructor(
    private restrictionService: RestrictionService,
    private adminReportCountsService: AdminReportCountsService,
  ) {}

  /** Everything needed to describe `records` to `viewer`, loaded with a few set-based queries. */
  private async describe(
    records: ReadonlyArray<CampaignRecord>,
    viewer: ScenarioViewer,
  ): Promise<{
    infos: CampaignInfo[]
    entries: CampaignEntryRecord[]
    scenarios: Map<SbScenarioId, ScenarioWithVersion>
    progress: ScenarioProgress[]
  }> {
    const ids = records.map(r => r.id)
    const entries = await getCampaignEntries(ids)
    const scenarioIds = Array.from(new Set(entries.map(e => e.scenarioId)))
    const [found, progress, lastPlayed] = await Promise.all([
      getScenariosWithViewerVersion(scenarioIds, viewer.userId),
      viewer.userId ? getScenarioProgress(viewer.userId, scenarioIds) : Promise.resolve([]),
      viewer.userId
        ? getCampaignLastPlayed(viewer.userId, ids)
        : Promise.resolve(new Map<SbCampaignId, Date>()),
    ])
    const scenarios = new Map(found.map(f => [f.record.id, f]))
    return {
      infos: toCampaignInfos({ records, entries, scenarios, progress, lastPlayed, viewer }),
      entries,
      scenarios,
      progress,
    }
  }

  async getInfo(id: SbCampaignId, viewer: ScenarioViewer): Promise<CampaignInfo> {
    const record = await getCampaign(id)
    ensureOpenable(record)
    const { infos } = await this.describe([record], viewer)
    return infos[0]
  }

  /** Lists campaigns for `viewer`, with the maps and authors needed to show them. */
  async list(
    filters: Omit<CampaignListFilters, 'viewer'>,
    viewer: ScenarioViewer,
  ): Promise<{ campaigns: CampaignInfo[]; maps: MapInfo[]; users: SbUser[]; hasMore: boolean }> {
    const limit = filters.limit ?? CAMPAIGN_LIST_LIMIT
    const records = await listCampaigns({ ...filters, limit, viewer: viewer.userId })
    const { infos } = await this.describe(records, viewer)
    const [maps, users] = await Promise.all([
      getMapInfos(Array.from(new Set(infos.flatMap(i => i.previewMapIds)))),
      findUsersById(Array.from(new Set(records.map(r => r.authorId)))),
    ])
    return { campaigns: infos, maps, users, hasMore: records.length >= limit }
  }

  /** Returns everything a campaign's page shows of it to `viewer`. */
  async getDetails(
    id: SbCampaignId,
    viewer: ScenarioViewer,
  ): Promise<{
    campaign: CampaignInfo
    entries: CampaignEntry[]
    scenarios: ScenarioInfo[]
    progress: ScenarioProgress[]
    maps: MapInfo[]
    users: SbUser[]
    copiedFrom?: { id: SbCampaignId; name: string; authorId: SbUserId }
  }> {
    const record = await getCampaign(id)
    ensureOpenable(record)
    const [{ infos, entries, scenarios, progress }, source] = await Promise.all([
      this.describe([record], viewer),
      record.copiedFrom ? getCampaign(record.copiedFrom) : Promise.resolve(undefined),
    ])
    const copiedFrom =
      source && !source.deletedAt
        ? { id: source.id, name: source.name, authorId: source.authorId }
        : undefined
    const found = Array.from(scenarios.values())
    const [maps, users] = await Promise.all([
      getMapInfos(Array.from(new Set(found.map(f => f.version.mapId)))),
      findUsersById(
        Array.from(
          new Set([
            record.authorId,
            ...found.map(f => f.record.authorId),
            ...(copiedFrom ? [copiedFrom.authorId] : []),
          ]),
        ),
      ),
    ])

    return {
      campaign: infos[0],
      entries: entries.map(e =>
        toCampaignEntry(e, record.authorId, scenarios.get(e.scenarioId)?.record),
      ),
      scenarios: found.map(f => toScenarioInfo(f.record, f.version, viewer)),
      progress,
      maps,
      users,
      copiedFrom,
    }
  }

  /** Makes an unlisted campaign with no scenarios for `userId`. */
  async create(
    userId: SbUserId,
    { name, description }: { name: string; description?: string },
  ): Promise<CampaignInfo> {
    const id = await createCampaign({ authorId: userId, name, description: description ?? '' })
    return await this.getInfo(id, { userId, isStaff: false })
  }

  async update(
    id: SbCampaignId,
    userId: SbUserId,
    changes: { name?: string; description?: string },
  ): Promise<CampaignInfo> {
    await transact(async client => {
      ensureAuthor(await lockCampaign(id, client), userId)
      await updateCampaign(id, changes, client)
    })
    return await this.getInfo(id, { userId, isStaff: false })
  }

  /** Sets the scenarios of the campaign `id`, in order, as its author asks. */
  async setScenarios(
    id: SbCampaignId,
    userId: SbUserId,
    scenarioIds: ReadonlyArray<SbScenarioId>,
  ): Promise<CampaignInfo> {
    await transact(async client => {
      ensureAuthor(await lockCampaign(id, client), userId)
      const [current, found] = await Promise.all([
        getCampaignEntries([id], client),
        getScenariosWithViewerVersion(scenarioIds, userId, client),
      ])
      const planned = planCampaignEntries({
        userId,
        scenarioIds,
        current,
        scenarios: new Map(found.map(f => [f.record.id, f.record])),
      })
      await replaceCampaignEntries(id, planned, client)
    })
    return await this.getInfo(id, { userId, isStaff: false })
  }

  /** Lists the campaign `id` publicly, or takes it out of the listings, as its author asks. */
  async setVisibility(
    id: SbCampaignId,
    userId: SbUserId,
    visibility: ScenarioVisibility.Unlisted | ScenarioVisibility.Public,
  ): Promise<CampaignInfo> {
    const restricted =
      visibility === ScenarioVisibility.Public &&
      (await this.restrictionService.isRestricted(userId, RestrictionKind.MapPublishing))

    await transact(async client => {
      const record = await lockCampaign(id, client)
      ensureAuthor(record, userId)
      if (visibility === ScenarioVisibility.Unlisted) {
        await unpublishCampaign(id, client)
        return
      }
      const entries = await getCampaignEntries([id], client)
      const block = campaignPublishBlock({
        restricted,
        delistedByStaff: record.delistedAt !== undefined,
        scenarioCount: entries.length,
      })
      if (block) {
        throw new CampaignServiceError(block, publishBlockMessage(block))
      }
      await publishCampaign(id, client)
    })
    return await this.getInfo(id, { userId, isStaff: false })
  }

  /**
   * Makes `userId` an unlisted copy of the campaign `id` with the same scenarios (less deleted
   * ones), each counted as added now.
   */
  async copy(id: SbCampaignId, userId: SbUserId): Promise<CampaignInfo> {
    const record = await getCampaign(id)
    ensureOpenable(record)
    const copyId = await transact(async client => {
      const entries = await getCampaignEntries([id], client)
      const found = await getScenariosWithViewerVersion(
        entries.map(e => e.scenarioId),
        userId,
        client,
      )
      const byId = new Map(found.map(f => [f.record.id, f.record]))
      const newId = await createCampaign(
        {
          authorId: userId,
          name: copiedCampaignName(record.name),
          description: record.description,
          copiedFrom: id,
        },
        client,
      )
      await replaceCampaignEntries(
        newId,
        entries.flatMap(e => {
          const scenario = byId.get(e.scenarioId)
          return scenario && !scenario.deletedAt
            ? [
                {
                  scenarioId: e.scenarioId,
                  addedVersion: publicScenarioVersion(scenario),
                  addedListed: scenario.listed,
                },
              ]
            : []
        }),
        client,
      )
      return newId
    })
    return await this.getInfo(copyId, { userId, isStaff: false })
  }

  /** Deletes the campaign `id`, as its author asks. Deleting it again changes nothing. */
  async delete(id: SbCampaignId, userId: SbUserId): Promise<void> {
    const record = await getCampaign(id)
    if (record?.deletedAt && record.authorId === userId) {
      return
    }
    ensureAuthor(record, userId)
    await deleteCampaign(id)
  }

  /** Records that `userId` played a scenario from the campaign `id`'s page. */
  async recordPlay(id: SbCampaignId, userId: SbUserId): Promise<void> {
    ensureOpenable(await getCampaign(id))
    await recordCampaignPlay(id, userId, new Date())
  }

  /** Makes the campaign `id` official, or stops it being official, as staff ask. */
  async setOfficial(id: SbCampaignId, staffId: SbUserId, official: boolean) {
    await transact(async client => {
      ensureOpenable(await lockCampaign(id, client))
      await setCampaignOfficial(id, official ? { by: staffId } : undefined, client)
    })
    return await this.getInfo(id, { userId: staffId, isStaff: true })
  }

  /** Takes the campaign `id` out of the listings, or lists it again, as staff ask. */
  async setDelisted(id: SbCampaignId, staffId: SbUserId, delisted: boolean, note?: string) {
    await transact(async client => {
      ensureOpenable(await lockCampaign(id, client))
      await setCampaignDelisted(id, delisted ? { by: staffId, note } : undefined, client)
    })
    return await this.getInfo(id, { userId: staffId, isStaff: true })
  }

  /** Files `userId`'s report of the campaign `id`. Reporting it again while open changes nothing. */
  async report(
    id: SbCampaignId,
    userId: SbUserId,
    report: { kind: ScenarioReportKind; note?: string },
  ): Promise<void> {
    const record = await getCampaign(id)
    ensureOpenable(record)
    if (record.authorId === userId) {
      throw new CampaignServiceError(
        CampaignErrorCode.OwnCampaign,
        "A campaign can't be reported by its author",
      )
    }
    if (await this.restrictionService.isRestricted(userId, RestrictionKind.Reporting)) {
      throw new CampaignServiceError(
        CampaignErrorCode.ReportingRestricted,
        'Reporting is restricted for this account',
      )
    }
    const created = await createCampaignReport({
      campaignId: id,
      kind: report.kind,
      note: report.note,
      reportedBy: userId,
    })
    if (created) {
      this.adminReportCountsService.refresh('mapReports')
    }
  }

  /** Lists campaign reports of one status for staff, with the campaigns and users they name. */
  async listReports(
    { status, offset }: { status: ScenarioReportStatus; offset?: number },
    staffId: SbUserId,
  ): Promise<{ reports: CampaignReport[]; campaigns: CampaignInfo[]; users: SbUser[] }> {
    const reports = await listCampaignReports({ status, offset })
    const records = await getCampaigns(Array.from(new Set(reports.map(r => r.campaignId))))
    const viewer = { userId: staffId, isStaff: true }
    const { infos } = await this.describe(records, viewer)
    const users = await findUsersById(
      Array.from(
        new Set([
          ...reports.flatMap(r => (r.resolvedBy ? [r.reportedBy, r.resolvedBy] : [r.reportedBy])),
          ...records.map(r => r.authorId),
        ]),
      ),
    )
    return { reports, campaigns: infos, users }
  }

  async setReportStatus(
    reportId: CampaignReportId,
    status: ScenarioReportStatus,
    staffId: SbUserId,
  ): Promise<CampaignReport> {
    const report = await setCampaignReportStatus(reportId, status, staffId)
    if (!report) {
      throw new CampaignServiceError(CampaignErrorCode.ReportNotFound, 'Report not found')
    }
    this.adminReportCountsService.refresh('mapReports')
    return report
  }
}

function publishBlockMessage(block: NonNullable<ReturnType<typeof campaignPublishBlock>>): string {
  switch (block) {
    case CampaignErrorCode.PublishingRestricted:
      return 'Publishing is restricted for this account'
    case CampaignErrorCode.DelistedByStaff:
      return 'Staff took this campaign out of the listings'
    case CampaignErrorCode.Empty:
      return 'A campaign needs a scenario before it can be made public'
    default:
      return block satisfies never
  }
}
