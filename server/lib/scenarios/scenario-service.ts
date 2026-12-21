import { createHash, randomUUID } from 'crypto'
import { singleton } from 'tsyringe'
import { assertUnreachable } from '../../../common/assert-unreachable'
import { MapInfo, SbMapId } from '../../../common/maps'
import {
  cutText,
  isLowerBetter,
  LevelTier,
  MAX_SANDBOX_SCENARIO_NAME_LENGTH,
  readSandboxScenario,
  SandboxScenario,
  SandboxScenarioReadResult,
  scenarioChallengeHash,
} from '../../../common/sandbox/scenario'
import {
  makeSbScenarioId,
  MAX_SCENARIO_CONTENT_BYTES,
  SbScenarioId,
  SCENARIO_LIST_LIMIT,
  ScenarioErrorCode,
  ScenarioInfo,
  scenarioMatchup,
  ScenarioProgress,
  scenarioPublishBlock,
  ScenarioReport,
  ScenarioReportId,
  ScenarioReportKind,
  ScenarioReportStatus,
  scenarioUnitBounds,
  ScenarioVersionInfo,
  ScenarioVisibility,
} from '../../../common/sandbox/scenario-api'
import { RestrictionKind } from '../../../common/users/restrictions'
import { SbUser } from '../../../common/users/sb-user'
import { SbUserId } from '../../../common/users/sb-user-id'
import { AdminReportCountsService } from '../admin/admin-report-counts-service'
import { DbClient } from '../db'
import transact from '../db/transaction'
import { CodedError } from '../errors/coded-error'
import { findMapIdByHash, getMapInfos, resolveMapPageId } from '../maps/map-models'
import { RestrictionService } from '../users/restriction-service'
import { findUsersById } from '../users/user-model'
import {
  deleteScenarioContentIfUnused,
  readScenarioContent,
  ScenarioContent,
  storeScenarioContent,
  toScenarioContent,
} from './scenario-content'
import {
  addScenarioVersion,
  createScenario,
  createScenarioReport,
  deleteScenario,
  findScenarioGamePlayers,
  getScenario,
  getScenarioProgress,
  getScenariosWithViewerVersion,
  getScenarioVersion,
  getScenarioVersions,
  listScenarioReports,
  listScenarios,
  lockScenario,
  markScenarioPassedByAuthor,
  publishScenario,
  recordScenarioAttempt,
  replaceScenarioVersionContent,
  ScenarioListFilters,
  ScenarioRecord,
  ScenarioVersionContent,
  ScenarioVersionRecord,
  setScenarioDelisted,
  setScenarioOfficial,
  setScenarioReportStatus,
  setScenarioVersionChallengeHash,
  toScenarioInfo,
  unpublishScenario,
  viewerVersion,
} from './scenario-models'

export class ScenarioServiceError extends CodedError<ScenarioErrorCode> {}

/** Who is asking: a logged-in user (or nobody) and whether they are staff who manage maps. */
export interface ScenarioViewer {
  userId?: SbUserId
  isStaff: boolean
}

/** What an upload does to a scenario that exists already, given its newest version. */
export type ScenarioUploadDecision =
  /** The upload is the newest version's content exactly. */
  | 'unchanged'
  /** The upload was saved before the newest version was. */
  | 'outOfDate'
  /** The upload asks the same of an attempt, so it replaces the newest version's content. */
  | 'replace'
  /** The upload asks something else of an attempt, or has another reference run. */
  | 'newVersion'

export function decideScenarioUpload(
  current: Pick<
    ScenarioVersionContent,
    'challengeHash' | 'referenceHash' | 'contentHash' | 'contentUpdatedAt'
  >,
  upload: Pick<
    ScenarioVersionContent,
    'challengeHash' | 'referenceHash' | 'contentHash' | 'contentUpdatedAt'
  >,
): ScenarioUploadDecision {
  if (upload.contentHash === current.contentHash) {
    return 'unchanged'
  } else if (upload.contentUpdatedAt < current.contentUpdatedAt) {
    return 'outOfDate'
  } else if (
    upload.challengeHash === current.challengeHash &&
    upload.referenceHash === current.referenceHash
  ) {
    return 'replace'
  } else {
    return 'newVersion'
  }
}

/** Describes the version `scenario` (stored as `content`) would be. */
export function describeScenarioVersion(
  scenario: SandboxScenario,
  content: ScenarioContent,
  mapId: SbMapId,
): ScenarioVersionContent {
  return {
    mapId,
    challengeHash: scenarioChallengeHash(scenario),
    referenceHash: scenario.reference
      ? createHash('sha256').update(JSON.stringify(scenario.reference)).digest('hex').slice(0, 16)
      : undefined,
    contentHash: content.hash,
    contentSize: content.size,
    contentUpdatedAt: new Date(scenario.updatedAt),
    // An attempt can only pass a scenario with pass goals; fail goals alone just end attempts.
    hasGoals: (scenario.goals?.pass.length ?? 0) > 0,
    hasReference: scenario.reference !== undefined,
    headline: scenario.levels?.headline,
    ...scenarioMatchup(scenario),
    unitBounds: scenarioUnitBounds(scenario),
  }
}

/**
 * The challenge hash of the stored `version` as this build hashes its content (`json`, read from
 * the store if not given), which becomes the version's if it differs from the one stored. The hash
 * stored is the one computed as the version was stored, and a later build can hash the same content
 * otherwise, so a stored hash that doesn't match a newly computed one is checked against this.
 */
async function rehashedChallenge(
  version: ScenarioVersionRecord,
  { json, client }: { json?: string; client?: DbClient } = {},
): Promise<string> {
  let read: SandboxScenarioReadResult
  try {
    read = readSandboxScenario(JSON.parse(json ?? (await readScenarioContent(version.contentHash))))
  } catch {
    return version.challengeHash
  }
  if (!read.ok) {
    return version.challengeHash
  }
  const challengeHash = scenarioChallengeHash(read.scenario)
  if (challengeHash !== version.challengeHash) {
    await setScenarioVersionChallengeHash(
      version.scenarioId,
      version.version,
      challengeHash,
      client,
    )
  }
  return challengeHash
}

/**
 * Reads an uploaded scenario file: refuses one this server can't read or whose map it doesn't
 * have, and gives it the id `id`.
 */
export async function readUploadedScenario(
  text: string,
  id: SbScenarioId,
): Promise<{ scenario: SandboxScenario; mapId: SbMapId }> {
  if (Buffer.byteLength(text, 'utf8') > MAX_SCENARIO_CONTENT_BYTES) {
    throw new ScenarioServiceError(ScenarioErrorCode.TooLarge, 'The file is too large')
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new ScenarioServiceError(ScenarioErrorCode.InvalidScenario, 'The file is not JSON', {
      data: { reason: 'The file is not JSON.' },
    })
  }
  const read = readSandboxScenario(parsed)
  if (!read.ok) {
    if (read.newerVersion) {
      throw new ScenarioServiceError(ScenarioErrorCode.NewerFormat, read.reason)
    }
    throw new ScenarioServiceError(ScenarioErrorCode.InvalidScenario, read.reason, {
      data: { reason: read.reason },
    })
  }
  const scenario = { ...read.scenario, id }
  const mapId = await findMapIdByHash(scenario.map.hash)
  if (!mapId) {
    throw new ScenarioServiceError(
      ScenarioErrorCode.MapNotFound,
      "The scenario's map isn't on the server",
    )
  }
  return { scenario, mapId }
}

/** The name a copy of the scenario named `name` gets. */
export function copiedScenarioName(name: string): string {
  return cutText(`Copy of ${name}`, MAX_SANDBOX_SCENARIO_NAME_LENGTH).trimEnd()
}

function notFound(): ScenarioServiceError {
  return new ScenarioServiceError(ScenarioErrorCode.NotFound, 'Scenario not found')
}

/** Throws unless `record` exists and isn't deleted. */
function ensureOpenable(record: ScenarioRecord | undefined): asserts record is ScenarioRecord {
  if (!record) {
    throw notFound()
  } else if (record.deletedAt) {
    throw new ScenarioServiceError(ScenarioErrorCode.Deleted, 'The scenario was deleted')
  }
}

/** Throws unless `record` exists, isn't deleted and was made by `userId`. */
function ensureAuthor(
  record: ScenarioRecord | undefined,
  userId: SbUserId,
): asserts record is ScenarioRecord {
  ensureOpenable(record)
  if (record.authorId !== userId) {
    throw new ScenarioServiceError(
      ScenarioErrorCode.NotAuthor,
      "Only the scenario's author can do that",
    )
  }
}

/**
 * Stores `content`, then runs `save`, which records a reference to it. If `save` fails, the content
 * is deleted again unless something else refers to it.
 */
async function withStoredContent<T>(content: ScenarioContent, save: () => Promise<T>): Promise<T> {
  await storeScenarioContent(content)
  try {
    return await save()
  } catch (err) {
    await deleteScenarioContentIfUnused(content.hash)
    throw err
  }
}

@singleton()
export class ScenarioService {
  constructor(
    private restrictionService: RestrictionService,
    private adminReportCountsService: AdminReportCountsService,
  ) {}

  /**
   * Saves an uploaded scenario file as the scenario `id`: makes it (authored by `userId`) if there
   * is none, else replaces its newest version's content or adds a version, as
   * `decideScenarioUpload` says.
   */
  async upload({
    id,
    userId,
    text,
    fromGameId,
  }: {
    id: SbScenarioId
    userId: SbUserId
    text: string
    fromGameId?: string
  }): Promise<{ scenario: ScenarioInfo; created: boolean; newVersion: boolean }> {
    const { scenario, mapId } = await readUploadedScenario(text, id)
    const content = toScenarioContent(scenario)
    const versionContent = describeScenarioVersion(scenario, content, mapId)
    const creditedGameId =
      fromGameId && scenario.fromReplay && (await findScenarioGamePlayers(fromGameId))
        ? fromGameId
        : undefined
    const { created, newVersion, replacedHash } = await withStoredContent(content, () =>
      transact(async client => {
        let record = await lockScenario(id, client)
        if (!record) {
          const made = await createScenario(
            {
              id,
              authorId: userId,
              name: scenario.name,
              description: scenario.description ?? '',
              fromGameId: creditedGameId,
              content: versionContent,
            },
            client,
          )
          if (made) {
            return { created: true, newVersion: false, replacedHash: undefined }
          }
          // Made by a request that finished in the meantime.
          record = await lockScenario(id, client)
        }
        ensureAuthor(record, userId)

        let current = (await getScenarioVersion(id, record.currentVersion, client))!
        if (
          current.contentHash !== versionContent.contentHash &&
          current.challengeHash !== versionContent.challengeHash
        ) {
          current = { ...current, challengeHash: await rehashedChallenge(current, { client }) }
        }
        const decision = decideScenarioUpload(current, versionContent)
        switch (decision) {
          case 'unchanged':
            return { created: false, newVersion: false, replacedHash: undefined }
          case 'outOfDate':
            throw new ScenarioServiceError(
              ScenarioErrorCode.OutOfDate,
              'The scenario was saved before its newest version',
              { data: { version: record.currentVersion } },
            )
          case 'replace':
            await replaceScenarioVersionContent(
              {
                id,
                version: current.version,
                name: scenario.name,
                description: scenario.description ?? '',
                contentHash: content.hash,
                contentSize: content.size,
                contentUpdatedAt: versionContent.contentUpdatedAt,
                unitBounds: versionContent.unitBounds,
              },
              client,
            )
            return { created: false, newVersion: false, replacedHash: current.contentHash }
          case 'newVersion':
            await addScenarioVersion(
              {
                id,
                version: current.version + 1,
                name: scenario.name,
                description: scenario.description ?? '',
                content: versionContent,
                // There's nothing to pass at a version without goals, so it's published at once.
                publish: record.listed && !versionContent.hasGoals,
              },
              client,
            )
            return { created: false, newVersion: true, replacedHash: undefined }
          default:
            return assertUnreachable(decision)
        }
      }),
    )

    if (replacedHash) {
      await deleteScenarioContentIfUnused(replacedHash)
    }
    return { scenario: await this.getInfo(id, { userId, isStaff: false }), created, newVersion }
  }

  /** Returns the scenario `id` as `viewer` sees it. */
  async getInfo(id: SbScenarioId, viewer: ScenarioViewer): Promise<ScenarioInfo> {
    const [found] = await getScenariosWithViewerVersion([id], viewer.userId)
    ensureOpenable(found?.record)
    return toScenarioInfo(found.record, found.version, viewer)
  }

  /** Returns everything a scenario's page shows of it to `viewer`. */
  async getDetails(
    id: SbScenarioId,
    viewer: ScenarioViewer,
  ): Promise<{
    scenario: ScenarioInfo
    versions?: ScenarioVersionInfo[]
    progress: ScenarioProgress[]
    map?: MapInfo
    creditedPlayers: SbUserId[]
    copiedFrom?: { id: SbScenarioId; name: string; authorId: SbUserId }
    users: SbUser[]
  }> {
    const [found] = await getScenariosWithViewerVersion([id], viewer.userId)
    ensureOpenable(found?.record)
    const { record, version } = found
    const privileged = viewer.isStaff || viewer.userId === record.authorId

    const [versions, progress, maps, creditedPlayers, source] = await Promise.all([
      privileged ? getScenarioVersions(id) : Promise.resolve(undefined),
      viewer.userId ? getScenarioProgress(viewer.userId, [id]) : Promise.resolve([]),
      getMapInfos([version.mapId]),
      record.fromGameId ? findScenarioGamePlayers(record.fromGameId) : Promise.resolve([]),
      record.copiedFrom ? getScenario(record.copiedFrom) : Promise.resolve(undefined),
    ])
    const copiedFrom =
      source && !source.deletedAt
        ? { id: source.id, name: source.name, authorId: source.authorId }
        : undefined
    const users = await findUsersById(
      Array.from(
        new Set([
          record.authorId,
          ...(creditedPlayers ?? []),
          ...(copiedFrom ? [copiedFrom.authorId] : []),
        ]),
      ),
    )

    return {
      scenario: toScenarioInfo(record, version, viewer),
      versions,
      progress,
      map: maps[0],
      creditedPlayers: creditedPlayers ?? [],
      copiedFrom,
      users,
    }
  }

  /**
   * Returns the content of the version of the scenario `id` that `viewer` plays, as JSON. Its
   * author and staff can ask for any version.
   */
  async getContent(
    id: SbScenarioId,
    viewer: ScenarioViewer,
    requestedVersion?: number,
  ): Promise<{ version: number; challengeHash: string; json: string }> {
    const record = await getScenario(id)
    ensureOpenable(record)
    const playable = viewerVersion(record, viewer.userId)
    const privileged = viewer.isStaff || viewer.userId === record.authorId
    const version = requestedVersion ?? playable
    if (version !== playable && !privileged) {
      throw new ScenarioServiceError(
        ScenarioErrorCode.VersionNotFound,
        'That version of the scenario is not available',
      )
    }
    const versionRecord = await getScenarioVersion(id, version)
    if (!versionRecord) {
      throw new ScenarioServiceError(ScenarioErrorCode.VersionNotFound, 'No such version')
    }
    const json = await readScenarioContent(versionRecord.contentHash)
    return { version, challengeHash: await rehashedChallenge(versionRecord, { json }), json }
  }

  /** Lists scenarios for `viewer`, with what they need to show them. */
  async list(
    filters: Omit<ScenarioListFilters, 'viewer' | 'mapFamilyId'> & { mapId?: string },
    viewer: ScenarioViewer,
  ): Promise<{
    scenarios: ScenarioInfo[]
    progress: ScenarioProgress[]
    maps: MapInfo[]
    users: SbUser[]
    hasMore: boolean
  }> {
    const { mapId, ...rest } = filters
    let mapFamilyId: string | undefined
    if (mapId) {
      const resolved = await resolveMapPageId(mapId)
      if (!resolved) {
        return { scenarios: [], progress: [], maps: [], users: [], hasMore: false }
      }
      mapFamilyId = resolved.familyId
    }

    const limit = rest.limit ?? SCENARIO_LIST_LIMIT
    const found = await listScenarios({ ...rest, limit, viewer: viewer.userId, mapFamilyId })
    const ids = found.map(f => f.record.id)
    const [progress, maps, users] = await Promise.all([
      viewer.userId ? getScenarioProgress(viewer.userId, ids) : Promise.resolve([]),
      getMapInfos(Array.from(new Set(found.map(f => f.version.mapId)))),
      findUsersById(Array.from(new Set(found.map(f => f.record.authorId)))),
    ])
    return {
      scenarios: found.map(f => toScenarioInfo(f.record, f.version, viewer)),
      progress,
      maps,
      users,
      hasMore: found.length >= limit,
    }
  }

  /** Lists the scenario `id` publicly, or takes it out of the listings, as its author asks. */
  async setVisibility(
    id: SbScenarioId,
    userId: SbUserId,
    visibility: ScenarioVisibility.Unlisted | ScenarioVisibility.Public,
  ): Promise<ScenarioInfo> {
    const restricted =
      visibility === ScenarioVisibility.Public &&
      (await this.restrictionService.isRestricted(userId, RestrictionKind.MapPublishing))

    await transact(async client => {
      const record = await lockScenario(id, client)
      ensureAuthor(record, userId)
      if (visibility === ScenarioVisibility.Unlisted) {
        await unpublishScenario(id, client)
        return
      }

      const current = (await getScenarioVersion(id, record.currentVersion, client))!
      const block = scenarioPublishBlock({
        hasGoals: current.hasGoals,
        authorPassed: current.authorPassedAt !== undefined,
        delistedByStaff: record.delistedAt !== undefined,
        restricted,
      })
      if (block) {
        throw new ScenarioServiceError(block, publishBlockMessage(block))
      }
      await publishScenario(id, current.version, client)
    })

    return await this.getInfo(id, { userId, isStaff: false })
  }

  /**
   * Makes `userId` an unlisted copy of the version of the scenario `id` they play, which names
   * where it came from and keeps its credit.
   */
  async copy(id: SbScenarioId, viewer: ScenarioViewer & { userId: SbUserId }) {
    const record = await getScenario(id)
    ensureOpenable(record)
    const version = (await getScenarioVersion(id, viewerVersion(record, viewer.userId)))!
    const original = JSON.parse(await readScenarioContent(version.contentHash))
    const now = new Date().toISOString()
    const name = copiedScenarioName(record.name)
    const copyId = makeSbScenarioId(randomUUID())
    const read = readSandboxScenario({
      ...original,
      id: copyId,
      name,
      createdAt: now,
      updatedAt: now,
    })
    if (!read.ok) {
      throw new Error(`a stored scenario can't be read any more: ${read.reason}`)
    }
    const content = toScenarioContent(read.scenario)
    await withStoredContent(content, () =>
      transact(async client => {
        await createScenario(
          {
            id: copyId,
            authorId: viewer.userId,
            name,
            description: record.description,
            copiedFrom: id,
            fromGameId: record.fromGameId,
            content: describeScenarioVersion(read.scenario, content, version.mapId),
          },
          client,
        )
      }),
    )
    return await this.getInfo(copyId, { userId: viewer.userId, isStaff: false })
  }

  /**
   * Renames the scenario `id` or changes its description. Neither makes a version: the content of
   * the newest version and of the published one is rewritten with them.
   */
  async update(
    id: SbScenarioId,
    userId: SbUserId,
    changes: { name?: string; description?: string },
  ): Promise<ScenarioInfo> {
    const stored: string[] = []
    const replaced = await transact(async client => {
      const record = await lockScenario(id, client)
      ensureAuthor(record, userId)
      const versions = Array.from(
        new Set([record.currentVersion, record.publishedVersion ?? record.currentVersion]),
      )
      const now = new Date()
      const oldHashes: string[] = []
      for (const v of versions) {
        const versionRecord = (await getScenarioVersion(id, v, client))!
        const scenario: SandboxScenario = JSON.parse(
          await readScenarioContent(versionRecord.contentHash),
        )
        if (changes.name !== undefined) {
          scenario.name = changes.name
        }
        if (changes.description !== undefined) {
          if (changes.description) {
            scenario.description = changes.description
          } else {
            delete scenario.description
          }
        }
        scenario.updatedAt = now.toISOString()
        const content = toScenarioContent(scenario)
        await storeScenarioContent(content)
        stored.push(content.hash)
        await replaceScenarioVersionContent(
          {
            id,
            version: v,
            name: changes.name,
            description: changes.description,
            contentHash: content.hash,
            contentSize: content.size,
            contentUpdatedAt: now,
          },
          client,
        )
        oldHashes.push(versionRecord.contentHash)
      }
      return oldHashes
    }).catch(async err => {
      for (const hash of stored) {
        await deleteScenarioContentIfUnused(hash)
      }
      throw err
    })

    for (const hash of replaced) {
      await deleteScenarioContentIfUnused(hash)
    }
    return await this.getInfo(id, { userId, isStaff: false })
  }

  /** Deletes the scenario `id`, as its author asks. Deleting it again changes nothing. */
  async delete(id: SbScenarioId, userId: SbUserId): Promise<void> {
    const record = await getScenario(id)
    if (record?.deletedAt && record.authorId === userId) {
      return
    }
    ensureAuthor(record, userId)
    await deleteScenario(id)
  }

  /**
   * Counts one finished attempt by `userId` at `version` of the scenario `id`. A pass by its author
   * marks that version passed, and publishes it if the scenario is listed.
   */
  async recordAttempt(
    id: SbScenarioId,
    userId: SbUserId,
    attempt: {
      version: number
      challengeHash: string
      passed: boolean
      level?: { value: number; tier: LevelTier; mmr: number }
      playedAt: Date
    },
  ): Promise<{ progress: ScenarioProgress; scenario: ScenarioInfo }> {
    const record = await getScenario(id)
    ensureOpenable(record)
    const version = await getScenarioVersion(id, attempt.version)
    if (!version) {
      throw new ScenarioServiceError(ScenarioErrorCode.VersionNotFound, 'No such version')
    }
    if (
      version.challengeHash !== attempt.challengeHash &&
      (await rehashedChallenge(version)) !== attempt.challengeHash
    ) {
      throw new ScenarioServiceError(
        ScenarioErrorCode.ChallengeMismatch,
        "The attempt wasn't made at that version of the scenario",
      )
    }

    const playedAt = new Date(Math.min(attempt.playedAt.getTime(), Date.now()))
    const best = attempt.passed && version.headline ? attempt.level : undefined
    const progress = await transact(async client => {
      const result = await recordScenarioAttempt(
        {
          userId,
          scenarioId: id,
          version: version.version,
          passed: attempt.passed,
          best,
          lowerIsBetter: version.headline ? isLowerBetter(version.headline) : false,
          playedAt,
        },
        client,
      )
      if (attempt.passed && userId === record.authorId) {
        await markScenarioPassedByAuthor(id, version.version, playedAt, client)
      }
      return result
    })

    return { progress, scenario: await this.getInfo(id, { userId, isStaff: false }) }
  }

  /** Makes the scenario `id` official, or stops it being official, as staff ask. */
  async setOfficial(id: SbScenarioId, staffId: SbUserId, official: boolean) {
    await transact(async client => {
      ensureOpenable(await lockScenario(id, client))
      await setScenarioOfficial(id, official ? { by: staffId } : undefined, client)
    })
    return await this.getInfo(id, { userId: staffId, isStaff: true })
  }

  /** Takes the scenario `id` out of the listings, or lists it again, as staff ask. */
  async setDelisted(id: SbScenarioId, staffId: SbUserId, delisted: boolean, note?: string) {
    await transact(async client => {
      ensureOpenable(await lockScenario(id, client))
      await setScenarioDelisted(id, delisted ? { by: staffId, note } : undefined, client)
    })
    return await this.getInfo(id, { userId: staffId, isStaff: true })
  }

  /** Files `userId`'s report of the scenario `id`. Reporting it again while open changes nothing. */
  async report(
    id: SbScenarioId,
    userId: SbUserId,
    report: { kind: ScenarioReportKind; note?: string },
  ): Promise<void> {
    const record = await getScenario(id)
    ensureOpenable(record)
    if (record.authorId === userId) {
      throw new ScenarioServiceError(
        ScenarioErrorCode.OwnScenario,
        "A scenario can't be reported by its author",
      )
    }
    if (await this.restrictionService.isRestricted(userId, RestrictionKind.Reporting)) {
      throw new ScenarioServiceError(
        ScenarioErrorCode.ReportingRestricted,
        'Reporting is restricted for this account',
      )
    }
    const created = await createScenarioReport({
      scenarioId: id,
      version: viewerVersion(record, userId),
      kind: report.kind,
      note: report.note,
      reportedBy: userId,
    })
    if (created) {
      this.adminReportCountsService.refresh('mapReports')
    }
  }

  /** Lists scenario reports of one status for staff, with the scenarios and users they name. */
  async listReports(
    { status, offset }: { status: ScenarioReportStatus; offset?: number },
    staffId: SbUserId,
  ): Promise<{ reports: ScenarioReport[]; scenarios: ScenarioInfo[]; users: SbUser[] }> {
    const reports = await listScenarioReports({ status, offset })
    const found = await getScenariosWithViewerVersion(
      Array.from(new Set(reports.map(r => r.scenarioId))),
      staffId,
    )
    const users = await findUsersById(
      Array.from(
        new Set([
          ...reports.flatMap(r => (r.resolvedBy ? [r.reportedBy, r.resolvedBy] : [r.reportedBy])),
          ...found.map(f => f.record.authorId),
        ]),
      ),
    )
    return {
      reports,
      scenarios: found.map(f =>
        toScenarioInfo(f.record, f.version, { userId: staffId, isStaff: true }),
      ),
      users,
    }
  }

  async setReportStatus(
    reportId: ScenarioReportId,
    status: ScenarioReportStatus,
    staffId: SbUserId,
  ): Promise<ScenarioReport> {
    const report = await setScenarioReportStatus(reportId, status, staffId)
    if (!report) {
      throw new ScenarioServiceError(ScenarioErrorCode.ReportNotFound, 'Report not found')
    }
    this.adminReportCountsService.refresh('mapReports')
    return report
  }
}

function publishBlockMessage(block: NonNullable<ReturnType<typeof scenarioPublishBlock>>): string {
  switch (block) {
    case ScenarioErrorCode.PublishingRestricted:
      return 'Publishing is restricted for this account'
    case ScenarioErrorCode.DelistedByStaff:
      return 'Staff took this scenario out of the listings'
    case ScenarioErrorCode.NotPassed:
      return 'The newest version has to be passed by its author first'
    default:
      return block satisfies never
  }
}
