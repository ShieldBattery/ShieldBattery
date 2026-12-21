import { SbMapId } from '../../../common/maps'
import { AssignedRaceChar } from '../../../common/races'
import { HeadlineMetric, LevelTier } from '../../../common/sandbox/scenario'
import {
  playableScenarioVersion,
  SbScenarioId,
  SCENARIO_LIST_LIMIT,
  SCENARIO_REPORT_LIST_LIMIT,
  ScenarioInfo,
  ScenarioProgress,
  ScenarioReport,
  ScenarioReportId,
  ScenarioReportKind,
  ScenarioReportStatus,
  ScenarioUnitBounds,
  ScenarioVersionInfo,
  ScenarioVisibility,
} from '../../../common/sandbox/scenario-api'
import { SbUserId } from '../../../common/users/sb-user-id'
import db, { DbClient } from '../db'
import { escapeSearchString } from '../db/escape-search-string'
import { sql, sqlConcat, sqlRaw, SqlTemplate } from '../db/sql'
import { Dbify } from '../db/types'

/** A scenario's row, as the server works with it. */
export interface ScenarioRecord {
  id: SbScenarioId
  authorId: SbUserId
  name: string
  description: string
  createdAt: Date
  updatedAt: Date
  currentVersion: number
  publishedVersion?: number
  publishedAt?: Date
  officialAt?: Date
  delistedAt?: Date
  delistedNote?: string
  copiedFrom?: SbScenarioId
  fromGameId?: string
  deletedAt?: Date
  listed: boolean
}

type DbScenarioRecord = Dbify<ScenarioRecord>

const SCENARIO_COLUMNS = sql`
  s.id, s.author_id, s.name, s.description, s.created_at, s.updated_at,
  s.current_version, s.published_version, s.published_at, s.official_at, s.delisted_at,
  s.delisted_note, s.copied_from, s.from_game_id, s.deleted_at, s.listed
`

function toScenarioRecord(row: DbScenarioRecord): ScenarioRecord {
  return {
    id: row.id,
    authorId: row.author_id,
    name: row.name,
    description: row.description,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    currentVersion: row.current_version,
    publishedVersion: row.published_version ?? undefined,
    publishedAt: row.published_at ?? undefined,
    officialAt: row.official_at ?? undefined,
    delistedAt: row.delisted_at ?? undefined,
    delistedNote: row.delisted_note ?? undefined,
    copiedFrom: row.copied_from ?? undefined,
    fromGameId: row.from_game_id ?? undefined,
    deletedAt: row.deleted_at ?? undefined,
    listed: row.listed,
  }
}

/** One version of a scenario's row. */
export interface ScenarioVersionRecord {
  scenarioId: SbScenarioId
  version: number
  mapId: SbMapId
  challengeHash: string
  referenceHash?: string
  contentHash: string
  contentSize: number
  contentUpdatedAt: Date
  hasGoals: boolean
  hasReference: boolean
  headline?: HeadlineMetric
  race: AssignedRaceChar
  opponentRaces: AssignedRaceChar[]
  unitBounds?: ScenarioUnitBounds
  createdAt: Date
  updatedAt: Date
  authorPassedAt?: Date
}

type DbScenarioVersionRecord = Dbify<ScenarioVersionRecord>

function toScenarioVersionRecord(
  row: Omit<DbScenarioVersionRecord, 'created_at' | 'updated_at'>,
  createdAt: Date,
  updatedAt: Date,
): ScenarioVersionRecord {
  return {
    scenarioId: row.scenario_id,
    version: row.version,
    mapId: row.map_id,
    challengeHash: row.challenge_hash,
    referenceHash: row.reference_hash ?? undefined,
    contentHash: row.content_hash,
    contentSize: row.content_size,
    contentUpdatedAt: row.content_updated_at,
    hasGoals: row.has_goals,
    hasReference: row.has_reference,
    headline: row.headline ?? undefined,
    race: row.race,
    opponentRaces: row.opponent_races,
    unitBounds: row.unit_bounds ?? undefined,
    createdAt,
    updatedAt,
    authorPassedAt: row.author_passed_at ?? undefined,
  }
}

/** What is stored of one version's content, and what it says about the version. */
export interface ScenarioVersionContent {
  mapId: SbMapId
  challengeHash: string
  referenceHash?: string
  contentHash: string
  contentSize: number
  contentUpdatedAt: Date
  hasGoals: boolean
  hasReference: boolean
  headline?: HeadlineMetric
  race: AssignedRaceChar
  opponentRaces: AssignedRaceChar[]
  unitBounds?: ScenarioUnitBounds
}

/** The visibility a scenario's row amounts to. */
export function scenarioVisibility(
  record: Pick<ScenarioRecord, 'listed' | 'officialAt'>,
): ScenarioVisibility {
  if (!record.listed) {
    return ScenarioVisibility.Unlisted
  }
  return record.officialAt ? ScenarioVisibility.Official : ScenarioVisibility.Public
}

/**
 * Converts a scenario and the version its viewer plays to what that viewer is sent. Its author and
 * staff are also sent the versions and why staff delisted it.
 */
export function toScenarioInfo(
  record: ScenarioRecord,
  version: ScenarioVersionRecord,
  viewer: { userId?: SbUserId; isStaff: boolean },
): ScenarioInfo {
  const privileged = viewer.userId === record.authorId || viewer.isStaff
  return {
    id: record.id,
    authorId: record.authorId,
    mapId: version.mapId,
    name: record.name,
    description: record.description,
    visibility: scenarioVisibility(record),
    version: version.version,
    currentVersion: privileged ? record.currentVersion : undefined,
    publishedVersion: privileged ? record.publishedVersion : undefined,
    hasGoals: version.hasGoals,
    hasReference: version.hasReference,
    headline: version.headline,
    race: version.race,
    opponentRaces: version.opponentRaces,
    unitBounds: version.unitBounds,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    publishedAt: record.listed ? record.publishedAt : undefined,
    officialAt: record.listed ? record.officialAt : undefined,
    delisted:
      privileged && record.delistedAt
        ? { at: record.delistedAt, note: record.delistedNote }
        : undefined,
    copiedFrom: record.copiedFrom,
    fromGameId: record.fromGameId,
  }
}

/** The version of a scenario its viewer plays, see `playableScenarioVersion`. */
export function viewerVersion(record: ScenarioRecord, userId: SbUserId | undefined): number {
  return playableScenarioVersion({
    isAuthor: record.authorId === userId,
    listed: record.listed,
    currentVersion: record.currentVersion,
    publishedVersion: record.publishedVersion,
  })
}

/** The SQL form of `viewerVersion`, for a query on `scenarios s`. */
function viewerVersionSql(userId: SbUserId | undefined): SqlTemplate {
  return sql`
    CASE
      WHEN s.author_id = ${userId ?? null}::integer OR NOT s.listed THEN s.current_version
      ELSE s.published_version
    END
  `
}

const VERSION_COLUMNS = sql`
  v.scenario_id, v.version, v.map_id, v.challenge_hash, v.reference_hash, v.content_hash, v.content_size,
  v.content_updated_at, v.has_goals, v.has_reference, v.headline, v.race, v.opponent_races,
  v.unit_bounds, v.created_at AS version_created_at, v.updated_at AS version_updated_at,
  v.author_passed_at
`

type DbScenarioWithVersion = DbScenarioRecord &
  Omit<DbScenarioVersionRecord, 'created_at' | 'updated_at'> & {
    version_created_at: Date
    version_updated_at: Date
  }

function splitScenarioWithVersion(row: DbScenarioWithVersion): {
  record: ScenarioRecord
  version: ScenarioVersionRecord
} {
  return {
    record: toScenarioRecord(row),
    version: toScenarioVersionRecord(row, row.version_created_at, row.version_updated_at),
  }
}

/** A scenario with the version one viewer plays. */
export interface ScenarioWithVersion {
  record: ScenarioRecord
  version: ScenarioVersionRecord
}

/**
 * Returns the scenarios `ids` names (deleted ones included) with the version `viewer` plays of
 * each, in no particular order.
 */
export async function getScenariosWithViewerVersion(
  ids: ReadonlyArray<SbScenarioId>,
  viewer: SbUserId | undefined,
  withClient?: DbClient,
): Promise<ScenarioWithVersion[]> {
  if (!ids.length) {
    return []
  }
  const { client, done } = await db(withClient)
  try {
    const result = await client.query<DbScenarioWithVersion>(sql`
      SELECT ${SCENARIO_COLUMNS}, ${VERSION_COLUMNS}
      FROM scenarios s
      JOIN scenario_versions v
        ON v.scenario_id = s.id AND v.version = ${viewerVersionSql(viewer)}
      WHERE s.id = ANY(${ids})
    `)
    return result.rows.map(splitScenarioWithVersion)
  } finally {
    done()
  }
}

/** Returns the scenario `id`, deleted or not, locking its row until the transaction ends. */
export async function lockScenario(
  id: SbScenarioId,
  client: DbClient,
): Promise<ScenarioRecord | undefined> {
  const result = await client.query<DbScenarioRecord>(sql`
    SELECT ${SCENARIO_COLUMNS}
    FROM scenarios s
    WHERE s.id = ${id}
    FOR UPDATE
  `)
  return result.rows.length ? toScenarioRecord(result.rows[0]) : undefined
}

/** Returns the scenario `id`, deleted or not. */
export async function getScenario(
  id: SbScenarioId,
  withClient?: DbClient,
): Promise<ScenarioRecord | undefined> {
  const { client, done } = await db(withClient)
  try {
    const result = await client.query<DbScenarioRecord>(sql`
      SELECT ${SCENARIO_COLUMNS}
      FROM scenarios s
      WHERE s.id = ${id}
    `)
    return result.rows.length ? toScenarioRecord(result.rows[0]) : undefined
  } finally {
    done()
  }
}

export async function getScenarioVersion(
  id: SbScenarioId,
  version: number,
  withClient?: DbClient,
): Promise<ScenarioVersionRecord | undefined> {
  const { client, done } = await db(withClient)
  try {
    const result = await client.query<DbScenarioVersionRecord>(sql`
      SELECT *
      FROM scenario_versions
      WHERE scenario_id = ${id} AND version = ${version}
    `)
    const row = result.rows[0]
    return row ? toScenarioVersionRecord(row, row.created_at, row.updated_at) : undefined
  } finally {
    done()
  }
}

/** Returns every version of the scenario `id`, newest first. */
export async function getScenarioVersions(
  id: SbScenarioId,
  withClient?: DbClient,
): Promise<ScenarioVersionInfo[]> {
  const { client, done } = await db(withClient)
  try {
    const result = await client.query<DbScenarioVersionRecord>(sql`
      SELECT *
      FROM scenario_versions
      WHERE scenario_id = ${id}
      ORDER BY version DESC
    `)
    return result.rows.map(row => ({
      version: row.version,
      challengeHash: row.challenge_hash,
      contentSize: row.content_size,
      hasGoals: row.has_goals,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      authorPassedAt: row.author_passed_at ?? undefined,
    }))
  } finally {
    done()
  }
}

/**
 * Makes the scenario `id` at version 1. Returns `false` (making nothing) if a scenario with that id
 * exists already.
 */
export async function createScenario(
  {
    id,
    authorId,
    name,
    description,
    copiedFrom,
    fromGameId,
    content,
  }: {
    id: SbScenarioId
    authorId: SbUserId
    name: string
    description: string
    copiedFrom?: SbScenarioId
    fromGameId?: string
    content: ScenarioVersionContent
  },
  client: DbClient,
): Promise<boolean> {
  const result = await client.query(sql`
    INSERT INTO scenarios (id, author_id, name, description, copied_from, from_game_id)
    VALUES (
      ${id}, ${authorId}, ${name}, ${description}, ${copiedFrom ?? null},
      ${fromGameId ?? null}
    )
    ON CONFLICT (id) DO NOTHING
  `)
  if (!result.rowCount) {
    return false
  }
  await insertScenarioVersion(id, 1, content, client)
  return true
}

async function insertScenarioVersion(
  id: SbScenarioId,
  version: number,
  content: ScenarioVersionContent,
  client: DbClient,
) {
  await client.query(sql`
    INSERT INTO scenario_versions (
      scenario_id, version, map_id, challenge_hash, reference_hash, content_hash, content_size,
      content_updated_at, has_goals, has_reference, headline, race, opponent_races, unit_bounds
    ) VALUES (
      ${id}, ${version}, ${content.mapId}, ${content.challengeHash}, ${content.referenceHash ?? null},
      ${content.contentHash}, ${content.contentSize}, ${content.contentUpdatedAt},
      ${content.hasGoals}, ${content.hasReference}, ${content.headline ?? null}, ${content.race},
      ${content.opponentRaces}, ${content.unitBounds ? JSON.stringify(content.unitBounds) : null}
    )
  `)
}

/**
 * Adds a version after the newest of the scenario `id` and makes it the newest. If `publish` is
 * set, it also becomes the version others play while the scenario is listed.
 */
export async function addScenarioVersion(
  {
    id,
    version,
    name,
    description,
    content,
    publish,
  }: {
    id: SbScenarioId
    version: number
    name: string
    description: string
    content: ScenarioVersionContent
    publish: boolean
  },
  client: DbClient,
): Promise<void> {
  await insertScenarioVersion(id, version, content, client)
  await client.query(sql`
    UPDATE scenarios
    SET current_version = ${version},
      published_version = CASE WHEN ${publish} THEN ${version} ELSE published_version END,
      name = ${name},
      description = ${description},
      updated_at = now()
    WHERE id = ${id}
  `)
}

/**
 * Replaces the stored content of one version of the scenario `id` with content that asks the same
 * of an attempt. Updates the scenario's name and description too, if given.
 */
export async function replaceScenarioVersionContent(
  {
    id,
    version,
    name,
    description,
    contentHash,
    contentSize,
    contentUpdatedAt,
    unitBounds,
  }: {
    id: SbScenarioId
    version: number
    name?: string
    description?: string
    contentHash: string
    contentSize: number
    contentUpdatedAt: Date
    /**
     * Where the content's units stand. Content that asks the same of an attempt has its units in
     * the same places, so this only fills in a box the version didn't have stored.
     */
    unitBounds?: ScenarioUnitBounds
  },
  client: DbClient,
): Promise<void> {
  await client.query(sql`
    UPDATE scenario_versions
    SET content_hash = ${contentHash},
      content_size = ${contentSize},
      content_updated_at = ${contentUpdatedAt},
      unit_bounds = COALESCE(unit_bounds, ${unitBounds ? JSON.stringify(unitBounds) : null}::jsonb),
      updated_at = now()
    WHERE scenario_id = ${id} AND version = ${version}
  `)
  await client.query(sql`
    UPDATE scenarios
    SET name = COALESCE(${name ?? null}, name),
      description = COALESCE(${description ?? null}, description),
      updated_at = now()
    WHERE id = ${id}
  `)
}

/** Sets the challenge hash of `version` of the scenario `id`. */
export async function setScenarioVersionChallengeHash(
  id: SbScenarioId,
  version: number,
  challengeHash: string,
  withClient?: DbClient,
): Promise<void> {
  const { client, done } = await db(withClient)
  try {
    await client.query(sql`
      UPDATE scenario_versions
      SET challenge_hash = ${challengeHash}
      WHERE scenario_id = ${id} AND version = ${version}
    `)
  } finally {
    done()
  }
}

/** Whether any version of any scenario has its content stored as `contentHash`. */
export async function isScenarioContentReferenced(
  contentHash: string,
  withClient?: DbClient,
): Promise<boolean> {
  const { client, done } = await db(withClient)
  try {
    const result = await client.query<{ referenced: boolean }>(sql`
      SELECT EXISTS (
        SELECT 1 FROM scenario_versions WHERE content_hash = ${contentHash}
      ) AS referenced
    `)
    return result.rows[0].referenced
  } finally {
    done()
  }
}

/**
 * Lists the scenario `id` publicly as its author's choice, with `version` as the one others play.
 * Keeps when it was first listed if it is listed already.
 */
export async function publishScenario(
  id: SbScenarioId,
  version: number,
  client: DbClient,
): Promise<void> {
  await client.query(sql`
    UPDATE scenarios
    SET published_at = COALESCE(published_at, now()),
      published_version = ${version}
    WHERE id = ${id}
  `)
}

/** Takes the scenario `id` out of the listings by its author's choice (official or not). */
export async function unpublishScenario(id: SbScenarioId, client: DbClient): Promise<void> {
  await client.query(sql`
    UPDATE scenarios
    SET published_at = NULL, official_at = NULL, official_by = NULL
    WHERE id = ${id}
  `)
}

/**
 * Makes the scenario `id` official (which lists it, and undoes staff's delisting of it) or stops
 * it being official. A scenario that was never listed is published at its newest version.
 */
export async function setScenarioOfficial(
  id: SbScenarioId,
  official: { by: SbUserId } | undefined,
  client: DbClient,
): Promise<void> {
  if (official) {
    await client.query(sql`
      UPDATE scenarios
      SET official_at = COALESCE(official_at, now()),
        official_by = COALESCE(official_by, ${official.by}),
        published_version = COALESCE(published_version, current_version),
        delisted_at = NULL, delisted_by = NULL, delisted_note = NULL
      WHERE id = ${id}
    `)
  } else {
    await client.query(sql`
      UPDATE scenarios
      SET official_at = NULL, official_by = NULL
      WHERE id = ${id}
    `)
  }
}

/**
 * Takes the scenario `id` out of the listings by staff's choice (which also stops it being
 * official), or undoes that.
 */
export async function setScenarioDelisted(
  id: SbScenarioId,
  delisted: { by: SbUserId; note?: string } | undefined,
  client: DbClient,
): Promise<void> {
  if (delisted) {
    await client.query(sql`
      UPDATE scenarios
      SET delisted_at = now(), delisted_by = ${delisted.by}, delisted_note = ${delisted.note ?? null},
        official_at = NULL, official_by = NULL
      WHERE id = ${id}
    `)
  } else {
    await client.query(sql`
      UPDATE scenarios
      SET delisted_at = NULL, delisted_by = NULL, delisted_note = NULL
      WHERE id = ${id}
    `)
  }
}

export async function deleteScenario(id: SbScenarioId, withClient?: DbClient): Promise<void> {
  const { client, done } = await db(withClient)
  try {
    await client.query(sql`
      UPDATE scenarios
      SET deleted_at = COALESCE(deleted_at, now())
      WHERE id = ${id}
    `)
  } finally {
    done()
  }
}

/** Filters for `listScenarios`. Without `mine` or `played`, only listed scenarios are listed. */
export interface ScenarioListFilters {
  viewer?: SbUserId
  mine?: boolean
  played?: boolean
  mapFamilyId?: string
  visibility?: ScenarioVisibility
  searchText?: string
  race?: AssignedRaceChar
  vsRace?: AssignedRaceChar
  authorId?: SbUserId
  offset?: number
  limit?: number
}

/**
 * Lists scenarios with the version the viewer plays of each. Official ones come first, then public
 * ones by when they were listed; the viewer's own by when they last changed, and the ones they
 * played by when they last played them. Deleted scenarios are never listed.
 */
export async function listScenarios(
  filters: ScenarioListFilters,
  withClient?: DbClient,
): Promise<ScenarioWithVersion[]> {
  const { viewer, mine, played } = filters
  const conditions: SqlTemplate[] = [sql`s.deleted_at IS NULL`]
  let from = sql`scenarios s`
  let order: SqlTemplate

  if (mine) {
    conditions.push(sql`s.author_id = ${viewer}`)
    order = sql`s.updated_at DESC, s.id`
  } else if (played) {
    from = sql`
      scenarios s
      JOIN (
        SELECT scenario_id, max(last_played_at) AS last_played_at
        FROM scenario_progress
        WHERE user_id = ${viewer}
        GROUP BY scenario_id
      ) p ON p.scenario_id = s.id
    `
    order = sql`p.last_played_at DESC, s.id`
  } else {
    conditions.push(sql`s.listed`)
    order = sql`(s.official_at IS NOT NULL) DESC, COALESCE(s.official_at, s.published_at) DESC, s.id`
  }

  if (filters.mapFamilyId) {
    conditions.push(sql`v.map_id IN (SELECT id FROM maps WHERE family_id = ${filters.mapFamilyId})`)
  }
  switch (filters.visibility) {
    case ScenarioVisibility.Official:
      conditions.push(sql`s.listed AND s.official_at IS NOT NULL`)
      break
    case ScenarioVisibility.Public:
      conditions.push(sql`s.listed AND s.official_at IS NULL`)
      break
    case ScenarioVisibility.Unlisted:
      conditions.push(sql`NOT s.listed`)
      break
    case undefined:
      break
    default:
      filters.visibility satisfies never
  }
  if (filters.searchText) {
    const pattern = `%${escapeSearchString(filters.searchText)}%`
    conditions.push(sql`(s.name ILIKE ${pattern} OR s.description ILIKE ${pattern})`)
  }
  if (filters.race) {
    conditions.push(sql`v.race = ${filters.race}`)
  }
  if (filters.vsRace) {
    conditions.push(sql`${filters.vsRace} = ANY(v.opponent_races)`)
  }
  if (filters.authorId !== undefined) {
    conditions.push(sql`s.author_id = ${filters.authorId}`)
  }

  const { client, done } = await db(withClient)
  try {
    const result = await client.query<DbScenarioWithVersion>(sql`
      SELECT ${SCENARIO_COLUMNS}, ${VERSION_COLUMNS}
      FROM ${from}
      JOIN scenario_versions v
        ON v.scenario_id = s.id AND v.version = ${viewerVersionSql(viewer)}
      WHERE ${sqlConcat(' AND ', conditions)}
      ORDER BY ${order}
      LIMIT ${filters.limit ?? SCENARIO_LIST_LIMIT}
      OFFSET ${filters.offset ?? 0}
    `)
    return result.rows.map(splitScenarioWithVersion)
  } finally {
    done()
  }
}

type DbScenarioProgress = Dbify<{
  scenarioId: SbScenarioId
  version: number
  attempts: number
  passes: number
  bestValue?: number
  bestTier?: LevelTier
  bestMmr?: number
  lastPlayedAt: Date
  firstPassedAt?: Date
}>

function toScenarioProgress(row: DbScenarioProgress): ScenarioProgress {
  return {
    scenarioId: row.scenario_id,
    version: row.version,
    attempts: row.attempts,
    passes: row.passes,
    best:
      row.best_value != null && row.best_tier != null && row.best_mmr != null
        ? { value: row.best_value, tier: row.best_tier, mmr: row.best_mmr }
        : undefined,
    lastPlayedAt: row.last_played_at,
    firstPassedAt: row.first_passed_at ?? undefined,
  }
}

/** Returns `userId`'s progress at every version of the scenarios `ids`, newest version first. */
export async function getScenarioProgress(
  userId: SbUserId,
  ids: ReadonlyArray<SbScenarioId>,
  withClient?: DbClient,
): Promise<ScenarioProgress[]> {
  if (!ids.length) {
    return []
  }
  const { client, done } = await db(withClient)
  try {
    const result = await client.query<DbScenarioProgress>(sql`
      SELECT scenario_id, version, attempts, passes, best_value, best_tier, best_mmr,
        last_played_at, first_passed_at
      FROM scenario_progress
      WHERE user_id = ${userId} AND scenario_id = ANY(${ids})
      ORDER BY scenario_id, version DESC
    `)
    return result.rows.map(toScenarioProgress)
  } finally {
    done()
  }
}

/**
 * Counts one finished attempt at a version of a scenario toward `userId`'s progress there, keeping
 * the better of `best` and the best so far (the lower value if `lowerIsBetter`). An attempt played
 * at the same time as the last one counted is taken to be that one sent again, and isn't counted.
 */
export async function recordScenarioAttempt(
  {
    userId,
    scenarioId,
    version,
    passed,
    best,
    lowerIsBetter,
    playedAt,
  }: {
    userId: SbUserId
    scenarioId: SbScenarioId
    version: number
    passed: boolean
    best?: { value: number; tier: LevelTier; mmr: number }
    lowerIsBetter: boolean
    playedAt: Date
  },
  client: DbClient,
): Promise<ScenarioProgress> {
  const passes = passed ? 1 : 0
  const firstPassedAt = passed ? playedAt : null
  const replaceBest = sql`
    (excluded.best_value IS NOT NULL AND (
      p.best_value IS NULL OR excluded.best_value ${sqlRaw(lowerIsBetter ? '<' : '>')} p.best_value
    ))
  `
  const result = await client.query<DbScenarioProgress>(sql`
    INSERT INTO scenario_progress AS p (
      user_id, scenario_id, version, attempts, passes, best_value, best_tier, best_mmr,
      last_played_at, first_passed_at
    ) VALUES (
      ${userId}, ${scenarioId}, ${version}, 1, ${passes}, ${best?.value ?? null},
      ${best?.tier ?? null}, ${best?.mmr ?? null}, ${playedAt}, ${firstPassedAt}
    )
    ON CONFLICT (user_id, scenario_id, version) DO UPDATE SET
      attempts = p.attempts + 1,
      passes = p.passes + excluded.passes,
      best_value = CASE WHEN ${replaceBest} THEN excluded.best_value ELSE p.best_value END,
      best_tier = CASE WHEN ${replaceBest} THEN excluded.best_tier ELSE p.best_tier END,
      best_mmr = CASE WHEN ${replaceBest} THEN excluded.best_mmr ELSE p.best_mmr END,
      last_played_at = GREATEST(p.last_played_at, excluded.last_played_at),
      first_passed_at = LEAST(p.first_passed_at, excluded.first_passed_at)
    WHERE p.last_played_at <> excluded.last_played_at
    RETURNING scenario_id, version, attempts, passes, best_value, best_tier, best_mmr,
      last_played_at, first_passed_at
  `)
  if (result.rows.length) {
    return toScenarioProgress(result.rows[0])
  }
  const existing = await client.query<DbScenarioProgress>(sql`
    SELECT scenario_id, version, attempts, passes, best_value, best_tier, best_mmr, last_played_at,
      first_passed_at
    FROM scenario_progress
    WHERE user_id = ${userId} AND scenario_id = ${scenarioId} AND version = ${version}
  `)
  return toScenarioProgress(existing.rows[0])
}

/**
 * Marks `version` of the scenario `id` as passed by its author, and, if the scenario is listed and
 * that version is newer than the one published, publishes it. Returns whether the published version
 * moved.
 */
export async function markScenarioPassedByAuthor(
  id: SbScenarioId,
  version: number,
  passedAt: Date,
  client: DbClient,
): Promise<boolean> {
  await client.query(sql`
    UPDATE scenario_versions
    SET author_passed_at = LEAST(COALESCE(author_passed_at, ${passedAt}), ${passedAt})
    WHERE scenario_id = ${id} AND version = ${version}
  `)
  const result = await client.query(sql`
    UPDATE scenarios
    SET published_version = ${version}
    WHERE id = ${id} AND listed AND published_version < ${version}
  `)
  return (result.rowCount ?? 0) > 0
}

/** Returns the players of the game `gameId` who had accounts, or nothing if there's no such game. */
export async function findScenarioGamePlayers(
  gameId: string,
  withClient?: DbClient,
): Promise<SbUserId[] | undefined> {
  const { client, done } = await db(withClient)
  try {
    const result = await client.query<{ exists: boolean; user_ids: SbUserId[] | null }>(sql`
      SELECT EXISTS (SELECT 1 FROM games WHERE id = ${gameId}) AS exists,
        (SELECT array_agg(user_id ORDER BY user_id) FROM games_users WHERE game_id = ${gameId})
          AS user_ids
    `)
    const row = result.rows[0]
    return row.exists ? (row.user_ids ?? []) : undefined
  } finally {
    done()
  }
}

type DbScenarioReport = Dbify<ScenarioReport>

function toScenarioReport(row: DbScenarioReport): ScenarioReport {
  return {
    id: row.id,
    scenarioId: row.scenario_id,
    version: row.version,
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
 * Files a report of the scenario `scenarioId`. Returns `false` (filing nothing) if the reporter has
 * an open report of it already.
 */
export async function createScenarioReport(
  {
    scenarioId,
    version,
    kind,
    note,
    reportedBy,
  }: {
    scenarioId: SbScenarioId
    version: number
    kind: ScenarioReportKind
    note?: string
    reportedBy: SbUserId
  },
  withClient?: DbClient,
): Promise<boolean> {
  const { client, done } = await db(withClient)
  try {
    const result = await client.query(sql`
      INSERT INTO scenario_reports (scenario_id, version, kind, note, reported_by)
      VALUES (${scenarioId}, ${version}, ${kind}, ${note ?? null}, ${reportedBy})
      ON CONFLICT (reported_by, scenario_id) WHERE status = 'open' DO NOTHING
    `)
    return (result.rowCount ?? 0) > 0
  } finally {
    done()
  }
}

/** Lists scenario reports of one status, oldest first for open ones and newest first otherwise. */
export async function listScenarioReports(
  { status, offset }: { status: ScenarioReportStatus; offset?: number },
  withClient?: DbClient,
): Promise<ScenarioReport[]> {
  const order =
    status === ScenarioReportStatus.Open
      ? sql`reported_at ASC, id`
      : sql`COALESCE(resolved_at, reported_at) DESC, id`
  const { client, done } = await db(withClient)
  try {
    const result = await client.query<DbScenarioReport>(sql`
      SELECT *
      FROM scenario_reports
      WHERE status = ${status}
      ORDER BY ${order}
      LIMIT ${SCENARIO_REPORT_LIST_LIMIT}
      OFFSET ${offset ?? 0}
    `)
    return result.rows.map(toScenarioReport)
  } finally {
    done()
  }
}

/**
 * Sets the status of the report `id`, recording who set it (unless it is reopened). Returns the
 * report, or nothing if there's no such report.
 */
export async function setScenarioReportStatus(
  id: ScenarioReportId,
  status: ScenarioReportStatus,
  by: SbUserId,
  withClient?: DbClient,
): Promise<ScenarioReport | undefined> {
  const reopened = status === ScenarioReportStatus.Open
  const { client, done } = await db(withClient)
  try {
    const result = await client.query<DbScenarioReport>(sql`
      UPDATE scenario_reports
      SET status = ${status},
        resolved_by = ${reopened ? null : by},
        resolved_at = ${reopened ? null : sql`now()`}
      WHERE id = ${id}
      RETURNING *
    `)
    return result.rows.length ? toScenarioReport(result.rows[0]) : undefined
  } finally {
    done()
  }
}

/**
 * Returns when each open scenario report filed since `since` was filed, newest first, at most
 * `limit` of them.
 */
export async function listRecentOpenScenarioReportTimes(
  { since, limit }: { since: Date; limit: number },
  withClient?: DbClient,
): Promise<Date[]> {
  const { client, done } = await db(withClient)
  try {
    const result = await client.query<{ reported_at: Date }>(sql`
      SELECT reported_at
      FROM scenario_reports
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
 * Takes the scenarios of deleted accounts out of the listings their authors put them in. Official
 * ones stay, as staff chose them. Returns how many were taken out.
 */
export async function unpublishScenariosOfDeletedAccounts(withClient?: DbClient): Promise<number> {
  const { client, done } = await db(withClient)
  try {
    const result = await client.query(sql`
      UPDATE scenarios s
      SET published_at = NULL
      FROM account_deletions ad
      WHERE ad.user_id = s.author_id AND ad.finalized_at IS NOT NULL
        AND s.published_at IS NOT NULL AND s.official_at IS NULL
    `)
    return result.rowCount ?? 0
  } finally {
    done()
  }
}

/** Deletes the scenario progress of deleted accounts. Returns how many rows were deleted. */
export async function deleteScenarioProgressOfDeletedAccounts(
  withClient?: DbClient,
): Promise<number> {
  const { client, done } = await db(withClient)
  try {
    const result = await client.query(sql`
      DELETE FROM scenario_progress p
      USING account_deletions ad
      WHERE ad.user_id = p.user_id AND ad.finalized_at IS NOT NULL
    `)
    return result.rowCount ?? 0
  } finally {
    done()
  }
}
