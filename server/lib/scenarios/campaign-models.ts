import {
  CAMPAIGN_LIST_LIMIT,
  CAMPAIGN_REPORT_LIST_LIMIT,
  CampaignReport,
  CampaignReportId,
  SbCampaignId,
} from '../../../common/sandbox/campaign-api'
import {
  SbScenarioId,
  ScenarioReportKind,
  ScenarioReportStatus,
  ScenarioVisibility,
} from '../../../common/sandbox/scenario-api'
import { SbUserId } from '../../../common/users/sb-user-id'
import db, { DbClient } from '../db'
import { escapeSearchString } from '../db/escape-search-string'
import { sql, sqlConcat, SqlTemplate } from '../db/sql'
import { Dbify } from '../db/types'

/** A campaign's row, as the server works with it. */
export interface CampaignRecord {
  id: SbCampaignId
  authorId: SbUserId
  name: string
  description: string
  createdAt: Date
  updatedAt: Date
  publishedAt?: Date
  officialAt?: Date
  delistedAt?: Date
  delistedNote?: string
  copiedFrom?: SbCampaignId
  deletedAt?: Date
  listed: boolean
}

type DbCampaignRecord = Dbify<CampaignRecord>

const CAMPAIGN_COLUMNS = sql`
  c.id, c.author_id, c.name, c.description, c.created_at, c.updated_at, c.published_at,
  c.official_at, c.delisted_at, c.delisted_note, c.copied_from, c.deleted_at, c.listed
`

function toCampaignRecord(row: DbCampaignRecord): CampaignRecord {
  return {
    id: row.id,
    authorId: row.author_id,
    name: row.name,
    description: row.description,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    publishedAt: row.published_at ?? undefined,
    officialAt: row.official_at ?? undefined,
    delistedAt: row.delisted_at ?? undefined,
    delistedNote: row.delisted_note ?? undefined,
    copiedFrom: row.copied_from ?? undefined,
    deletedAt: row.deleted_at ?? undefined,
    listed: row.listed,
  }
}

/** The visibility a campaign's row amounts to. */
export function campaignVisibility(
  record: Pick<CampaignRecord, 'listed' | 'officialAt'>,
): ScenarioVisibility {
  if (!record.listed) {
    return ScenarioVisibility.Unlisted
  }
  return record.officialAt ? ScenarioVisibility.Official : ScenarioVisibility.Public
}

/** Returns the campaign `id`, deleted or not. */
export async function getCampaign(
  id: SbCampaignId,
  withClient?: DbClient,
): Promise<CampaignRecord | undefined> {
  const { client, done } = await db(withClient)
  try {
    const result = await client.query<DbCampaignRecord>(sql`
      SELECT ${CAMPAIGN_COLUMNS}
      FROM campaigns c
      WHERE c.id = ${id}
    `)
    return result.rows.length ? toCampaignRecord(result.rows[0]) : undefined
  } finally {
    done()
  }
}

/** Returns the campaigns `ids` names, deleted ones included, in no particular order. */
export async function getCampaigns(
  ids: ReadonlyArray<SbCampaignId>,
  withClient?: DbClient,
): Promise<CampaignRecord[]> {
  if (!ids.length) {
    return []
  }
  const { client, done } = await db(withClient)
  try {
    const result = await client.query<DbCampaignRecord>(sql`
      SELECT ${CAMPAIGN_COLUMNS}
      FROM campaigns c
      WHERE c.id = ANY(${ids})
    `)
    return result.rows.map(toCampaignRecord)
  } finally {
    done()
  }
}

/** Returns the campaign `id`, deleted or not, locking its row until the transaction ends. */
export async function lockCampaign(
  id: SbCampaignId,
  client: DbClient,
): Promise<CampaignRecord | undefined> {
  const result = await client.query<DbCampaignRecord>(sql`
    SELECT ${CAMPAIGN_COLUMNS}
    FROM campaigns c
    WHERE c.id = ${id}
    FOR UPDATE
  `)
  return result.rows.length ? toCampaignRecord(result.rows[0]) : undefined
}

/** Makes an unlisted campaign with no scenarios. Returns its id. */
export async function createCampaign(
  {
    authorId,
    name,
    description,
    copiedFrom,
  }: { authorId: SbUserId; name: string; description: string; copiedFrom?: SbCampaignId },
  withClient?: DbClient,
): Promise<SbCampaignId> {
  const { client, done } = await db(withClient)
  try {
    const result = await client.query<{ id: SbCampaignId }>(sql`
      INSERT INTO campaigns (author_id, name, description, copied_from)
      VALUES (${authorId}, ${name}, ${description}, ${copiedFrom ?? null})
      RETURNING id
    `)
    return result.rows[0].id
  } finally {
    done()
  }
}

/** Renames the campaign `id` or changes its description. */
export async function updateCampaign(
  id: SbCampaignId,
  { name, description }: { name?: string; description?: string },
  withClient?: DbClient,
): Promise<void> {
  const { client, done } = await db(withClient)
  try {
    await client.query(sql`
      UPDATE campaigns
      SET name = COALESCE(${name ?? null}, name),
        description = COALESCE(${description ?? null}, description),
        updated_at = now()
      WHERE id = ${id}
    `)
  } finally {
    done()
  }
}

/** A scenario's place in a campaign, as its row holds it. */
export interface CampaignEntryRecord {
  campaignId: SbCampaignId
  position: number
  scenarioId: SbScenarioId
  addedVersion: number
  addedListed: boolean
  addedAt: Date
}

type DbCampaignEntryRecord = Dbify<CampaignEntryRecord>

/** Returns the scenarios of the campaigns `ids`, each campaign's in order. */
export async function getCampaignEntries(
  ids: ReadonlyArray<SbCampaignId>,
  withClient?: DbClient,
): Promise<CampaignEntryRecord[]> {
  if (!ids.length) {
    return []
  }
  const { client, done } = await db(withClient)
  try {
    const result = await client.query<DbCampaignEntryRecord>(sql`
      SELECT campaign_id, position, scenario_id, added_version, added_listed, added_at
      FROM campaign_scenarios
      WHERE campaign_id = ANY(${ids})
      ORDER BY campaign_id, position
    `)
    return result.rows.map(row => ({
      campaignId: row.campaign_id,
      position: row.position,
      scenarioId: row.scenario_id,
      addedVersion: row.added_version,
      addedListed: row.added_listed,
      addedAt: row.added_at,
    }))
  } finally {
    done()
  }
}

/**
 * Replaces the scenarios of the campaign `id` with `entries`, in that order. Entries without
 * `addedAt` were added now.
 */
export async function replaceCampaignEntries(
  id: SbCampaignId,
  entries: ReadonlyArray<{
    scenarioId: SbScenarioId
    addedVersion: number
    addedListed: boolean
    addedAt?: Date
  }>,
  client: DbClient,
): Promise<void> {
  await client.query(sql`DELETE FROM campaign_scenarios WHERE campaign_id = ${id}`)
  if (entries.length) {
    await client.query(sql`
      INSERT INTO campaign_scenarios (
        campaign_id, position, scenario_id, added_version, added_listed, added_at
      ) VALUES ${sqlConcat(
        ', ',
        entries.map(
          (e, i) => sql`(
            ${id}, ${i}, ${e.scenarioId}, ${e.addedVersion}, ${e.addedListed},
            ${e.addedAt ?? sql`now()`}
          )`,
        ),
      )}
    `)
  }
  await client.query(sql`UPDATE campaigns SET updated_at = now() WHERE id = ${id}`)
}

/** Lists the campaign `id` publicly as its author's choice. */
export async function publishCampaign(id: SbCampaignId, client: DbClient): Promise<void> {
  await client.query(sql`
    UPDATE campaigns
    SET published_at = COALESCE(published_at, now())
    WHERE id = ${id}
  `)
}

/** Takes the campaign `id` out of the listings by its author's choice (official or not). */
export async function unpublishCampaign(id: SbCampaignId, client: DbClient): Promise<void> {
  await client.query(sql`
    UPDATE campaigns
    SET published_at = NULL, official_at = NULL, official_by = NULL
    WHERE id = ${id}
  `)
}

/**
 * Makes the campaign `id` official (which lists it, and undoes staff's delisting of it) or stops
 * it being official.
 */
export async function setCampaignOfficial(
  id: SbCampaignId,
  official: { by: SbUserId } | undefined,
  client: DbClient,
): Promise<void> {
  if (official) {
    await client.query(sql`
      UPDATE campaigns
      SET official_at = COALESCE(official_at, now()),
        official_by = COALESCE(official_by, ${official.by}),
        delisted_at = NULL, delisted_by = NULL, delisted_note = NULL
      WHERE id = ${id}
    `)
  } else {
    await client.query(sql`
      UPDATE campaigns
      SET official_at = NULL, official_by = NULL
      WHERE id = ${id}
    `)
  }
}

/**
 * Takes the campaign `id` out of the listings by staff's choice (which also stops it being
 * official), or undoes that.
 */
export async function setCampaignDelisted(
  id: SbCampaignId,
  delisted: { by: SbUserId; note?: string } | undefined,
  client: DbClient,
): Promise<void> {
  if (delisted) {
    await client.query(sql`
      UPDATE campaigns
      SET delisted_at = now(), delisted_by = ${delisted.by}, delisted_note = ${delisted.note ?? null},
        official_at = NULL, official_by = NULL
      WHERE id = ${id}
    `)
  } else {
    await client.query(sql`
      UPDATE campaigns
      SET delisted_at = NULL, delisted_by = NULL, delisted_note = NULL
      WHERE id = ${id}
    `)
  }
}

export async function deleteCampaign(id: SbCampaignId, withClient?: DbClient): Promise<void> {
  const { client, done } = await db(withClient)
  try {
    await client.query(sql`
      UPDATE campaigns
      SET deleted_at = COALESCE(deleted_at, now())
      WHERE id = ${id}
    `)
  } finally {
    done()
  }
}

/** Filters for `listCampaigns`. Without `mine` or `played`, only listed campaigns are listed. */
export interface CampaignListFilters {
  viewer?: SbUserId
  mine?: boolean
  played?: boolean
  visibility?: ScenarioVisibility
  scenarioId?: SbScenarioId
  searchText?: string
  authorId?: SbUserId
  offset?: number
  limit?: number
}

/**
 * Lists campaigns. Official ones come first, then public ones by when they were listed; the
 * viewer's own by when they last changed, and the ones they played from by when they last did.
 * Deleted campaigns are never listed.
 */
export async function listCampaigns(
  filters: CampaignListFilters,
  withClient?: DbClient,
): Promise<CampaignRecord[]> {
  const { viewer, mine, played } = filters
  const conditions: SqlTemplate[] = [sql`c.deleted_at IS NULL`]
  let from = sql`campaigns c`
  let order: SqlTemplate

  if (mine) {
    conditions.push(sql`c.author_id = ${viewer}`)
    order = sql`c.updated_at DESC, c.id`
  } else if (played) {
    from = sql`campaigns c JOIN campaign_players p ON p.campaign_id = c.id AND p.user_id = ${viewer}`
    order = sql`p.last_played_at DESC, c.id`
  } else {
    conditions.push(sql`c.listed`)
    order = sql`(c.official_at IS NOT NULL) DESC, COALESCE(c.official_at, c.published_at) DESC, c.id`
  }

  switch (filters.visibility) {
    case ScenarioVisibility.Official:
      conditions.push(sql`c.listed AND c.official_at IS NOT NULL`)
      break
    case ScenarioVisibility.Public:
      conditions.push(sql`c.listed AND c.official_at IS NULL`)
      break
    case ScenarioVisibility.Unlisted:
      conditions.push(sql`NOT c.listed`)
      break
    case undefined:
      break
    default:
      filters.visibility satisfies never
  }
  if (filters.scenarioId) {
    conditions.push(sql`
      EXISTS (
        SELECT 1 FROM campaign_scenarios cs
        WHERE cs.campaign_id = c.id AND cs.scenario_id = ${filters.scenarioId}
      )
    `)
  }
  if (filters.searchText) {
    const pattern = `%${escapeSearchString(filters.searchText)}%`
    conditions.push(sql`(c.name ILIKE ${pattern} OR c.description ILIKE ${pattern})`)
  }
  if (filters.authorId !== undefined) {
    conditions.push(sql`c.author_id = ${filters.authorId}`)
  }

  const { client, done } = await db(withClient)
  try {
    const result = await client.query<DbCampaignRecord>(sql`
      SELECT ${CAMPAIGN_COLUMNS}
      FROM ${from}
      WHERE ${sqlConcat(' AND ', conditions)}
      ORDER BY ${order}
      LIMIT ${filters.limit ?? CAMPAIGN_LIST_LIMIT}
      OFFSET ${filters.offset ?? 0}
    `)
    return result.rows.map(toCampaignRecord)
  } finally {
    done()
  }
}

/** Records that `userId` played a scenario from the campaign `id`'s page at `playedAt`. */
export async function recordCampaignPlay(
  id: SbCampaignId,
  userId: SbUserId,
  playedAt: Date,
  withClient?: DbClient,
): Promise<void> {
  const { client, done } = await db(withClient)
  try {
    await client.query(sql`
      INSERT INTO campaign_players AS p (campaign_id, user_id, last_played_at)
      VALUES (${id}, ${userId}, ${playedAt})
      ON CONFLICT (user_id, campaign_id) DO UPDATE
      SET last_played_at = GREATEST(p.last_played_at, excluded.last_played_at)
    `)
  } finally {
    done()
  }
}

/** Returns when `userId` last played from each of the campaigns `ids` they played from. */
export async function getCampaignLastPlayed(
  userId: SbUserId,
  ids: ReadonlyArray<SbCampaignId>,
  withClient?: DbClient,
): Promise<Map<SbCampaignId, Date>> {
  if (!ids.length) {
    return new Map()
  }
  const { client, done } = await db(withClient)
  try {
    const result = await client.query<{ campaign_id: SbCampaignId; last_played_at: Date }>(sql`
      SELECT campaign_id, last_played_at
      FROM campaign_players
      WHERE user_id = ${userId} AND campaign_id = ANY(${ids})
    `)
    return new Map(result.rows.map(row => [row.campaign_id, row.last_played_at]))
  } finally {
    done()
  }
}

type DbCampaignReport = Dbify<CampaignReport>

function toCampaignReport(row: DbCampaignReport): CampaignReport {
  return {
    id: row.id,
    campaignId: row.campaign_id,
    kind: row.kind,
    note: row.note ?? undefined,
    reportedBy: row.reported_by,
    reportedAt: row.reported_at,
    status: row.status,
    resolvedBy: row.resolved_by ?? undefined,
    resolvedAt: row.resolved_at ?? undefined,
  }
}

/**
 * Files a report of the campaign `campaignId`. Returns `false` (filing nothing) if the reporter has
 * an open report of it already.
 */
export async function createCampaignReport(
  {
    campaignId,
    kind,
    note,
    reportedBy,
  }: {
    campaignId: SbCampaignId
    kind: ScenarioReportKind
    note?: string
    reportedBy: SbUserId
  },
  withClient?: DbClient,
): Promise<boolean> {
  const { client, done } = await db(withClient)
  try {
    const result = await client.query(sql`
      INSERT INTO campaign_reports (campaign_id, kind, note, reported_by)
      VALUES (${campaignId}, ${kind}, ${note ?? null}, ${reportedBy})
      ON CONFLICT (reported_by, campaign_id) WHERE status = 'open' DO NOTHING
    `)
    return (result.rowCount ?? 0) > 0
  } finally {
    done()
  }
}

/** Lists campaign reports of one status, oldest first for open ones and newest first otherwise. */
export async function listCampaignReports(
  { status, offset }: { status: ScenarioReportStatus; offset?: number },
  withClient?: DbClient,
): Promise<CampaignReport[]> {
  const order =
    status === ScenarioReportStatus.Open
      ? sql`reported_at ASC, id`
      : sql`COALESCE(resolved_at, reported_at) DESC, id`
  const { client, done } = await db(withClient)
  try {
    const result = await client.query<DbCampaignReport>(sql`
      SELECT *
      FROM campaign_reports
      WHERE status = ${status}
      ORDER BY ${order}
      LIMIT ${CAMPAIGN_REPORT_LIST_LIMIT}
      OFFSET ${offset ?? 0}
    `)
    return result.rows.map(toCampaignReport)
  } finally {
    done()
  }
}

/**
 * Sets the status of the report `id`, recording who set it (unless it is reopened). Returns the
 * report, or nothing if there's no such report.
 */
export async function setCampaignReportStatus(
  id: CampaignReportId,
  status: ScenarioReportStatus,
  by: SbUserId,
  withClient?: DbClient,
): Promise<CampaignReport | undefined> {
  const reopened = status === ScenarioReportStatus.Open
  const { client, done } = await db(withClient)
  try {
    const result = await client.query<DbCampaignReport>(sql`
      UPDATE campaign_reports
      SET status = ${status},
        resolved_by = ${reopened ? null : by},
        resolved_at = ${reopened ? null : sql`now()`}
      WHERE id = ${id}
      RETURNING *
    `)
    return result.rows.length ? toCampaignReport(result.rows[0]) : undefined
  } finally {
    done()
  }
}

/**
 * Returns when each open campaign report filed since `since` was filed, newest first, at most
 * `limit` of them.
 */
export async function listRecentOpenCampaignReportTimes(
  { since, limit }: { since: Date; limit: number },
  withClient?: DbClient,
): Promise<Date[]> {
  const { client, done } = await db(withClient)
  try {
    const result = await client.query<{ reported_at: Date }>(sql`
      SELECT reported_at
      FROM campaign_reports
      WHERE status = 'open' AND reported_at >= ${since}
      ORDER BY reported_at DESC
      LIMIT ${limit}
    `)
    return result.rows.map(row => row.reported_at)
  } finally {
    done()
  }
}

/**
 * Takes the campaigns of deleted accounts out of the listings their authors put them in. Official
 * ones stay, as staff chose them. Returns how many were taken out.
 */
export async function unpublishCampaignsOfDeletedAccounts(withClient?: DbClient): Promise<number> {
  const { client, done } = await db(withClient)
  try {
    const result = await client.query(sql`
      UPDATE campaigns c
      SET published_at = NULL
      FROM account_deletions ad
      WHERE ad.user_id = c.author_id AND ad.finalized_at IS NOT NULL
        AND c.published_at IS NOT NULL AND c.official_at IS NULL
    `)
    return result.rowCount ?? 0
  } finally {
    done()
  }
}

/**
 * Deletes the records of which campaigns deleted accounts played from. Returns how many rows were
 * deleted.
 */
export async function deleteCampaignPlaysOfDeletedAccounts(withClient?: DbClient): Promise<number> {
  const { client, done } = await db(withClient)
  try {
    const result = await client.query(sql`
      DELETE FROM campaign_players p
      USING account_deletions ad
      WHERE ad.user_id = p.user_id AND ad.finalized_at IS NOT NULL
    `)
    return result.rowCount ?? 0
  } finally {
    done()
  }
}
