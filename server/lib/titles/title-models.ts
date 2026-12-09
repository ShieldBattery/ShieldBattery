import { isTitleId, TitleId } from '../../../common/titles'
import { SbUserId } from '../../../common/users/sb-user-id'
import { DbClient } from '../db'
import { sql, sqlConcat } from '../db/sql'

export type TitleSource = 'earned' | 'granted'

export interface UserTitle {
  id: TitleId
  unlockedAt: Date
  source: TitleSource
  /** When the title was revoked, if it has been. A revoked title isn't held. */
  revokedAt?: Date
}

/**
 * Returns every title a user has a record of, oldest first, including revoked ones. Titles that
 * are no longer in the catalog are left out.
 */
export async function getUserTitleRecords(
  client: DbClient,
  userId: SbUserId,
): Promise<UserTitle[]> {
  const result = await client.query<{
    title_id: string
    unlocked_at: Date
    source: TitleSource
    revoked_at: Date | null
  }>(sql`
    SELECT title_id, unlocked_at, source, revoked_at
    FROM user_titles
    WHERE user_id = ${userId}
    ORDER BY unlocked_at, title_id
  `)
  return result.rows.flatMap(r =>
    isTitleId(r.title_id)
      ? [
          {
            id: r.title_id,
            unlockedAt: r.unlocked_at,
            source: r.source,
            revokedAt: r.revoked_at ?? undefined,
          },
        ]
      : [],
  )
}

/**
 * Returns the ids of every title each of the given users has a record of, including revoked ones.
 * Users without any are left out.
 */
export async function getRecordedTitleIds(
  client: DbClient,
  userIds: ReadonlyArray<SbUserId>,
): Promise<Map<SbUserId, Set<string>>> {
  const result = await client.query<{ user_id: SbUserId; title_id: string }>(sql`
    SELECT user_id, title_id FROM user_titles WHERE user_id = ANY (${userIds})
  `)
  const byUser = new Map<SbUserId, Set<string>>()
  for (const row of result.rows) {
    let ids = byUser.get(row.user_id)
    if (!ids) {
      ids = new Set()
      byUser.set(row.user_id, ids)
    }
    ids.add(row.title_id)
  }
  return byUser
}

/**
 * Records earned titles, skipping any a user already has a record of (which includes titles that
 * were revoked from them).
 *
 * @returns the titles that were newly recorded for each user who had any
 */
export async function insertEarnedTitles(
  client: DbClient,
  titles: ReadonlyArray<{ userId: SbUserId; titleId: TitleId }>,
): Promise<Map<SbUserId, TitleId[]>> {
  const inserted = new Map<SbUserId, TitleId[]>()
  if (!titles.length) {
    return inserted
  }

  const values = titles.map(t => sql`(${t.userId}::integer, ${t.titleId}::text)`)
  const result = await client.query<{ user_id: SbUserId; title_id: TitleId }>(sql`
    INSERT INTO user_titles (user_id, title_id, source)
    SELECT v.user_id, v.title_id, 'earned'::title_source
    FROM (VALUES ${sqlConcat(', ', values)}) AS v (user_id, title_id)
    ON CONFLICT (user_id, title_id) DO NOTHING
    RETURNING user_id, title_id
  `)
  for (const row of result.rows) {
    inserted.set(row.user_id, [...(inserted.get(row.user_id) ?? []), row.title_id])
  }
  return inserted
}

/**
 * Gives a user a title by hand, or gives back one that was revoked from them.
 *
 * @returns whether the user newly holds the title (`false` if they already held it)
 */
export async function grantTitle(
  client: DbClient,
  userId: SbUserId,
  titleId: TitleId,
  grantedBy: SbUserId,
): Promise<boolean> {
  const result = await client.query(sql`
    INSERT INTO user_titles AS t (user_id, title_id, source, granted_by)
    VALUES (${userId}, ${titleId}, 'granted', ${grantedBy})
    ON CONFLICT (user_id, title_id) DO UPDATE
    SET revoked_at = NULL, revoked_by = NULL, unlocked_at = now(), granted_by = ${grantedBy}
    WHERE t.revoked_at IS NOT NULL
  `)
  return (result.rowCount ?? 0) > 0
}

/**
 * Marks a title a user holds as revoked. The caller is responsible for making sure the user isn't
 * displaying it anymore (see `clearUserTitle`), in the same transaction.
 *
 * @returns whether the title was revoked (`false` if the user didn't hold it)
 */
export async function revokeTitle(
  client: DbClient,
  userId: SbUserId,
  titleId: TitleId,
  revokedBy: SbUserId,
): Promise<boolean> {
  const result = await client.query(sql`
    UPDATE user_titles
    SET revoked_at = now(), revoked_by = ${revokedBy}
    WHERE user_id = ${userId} AND title_id = ${titleId} AND revoked_at IS NULL
  `)
  return (result.rowCount ?? 0) > 0
}

/** Whether a user has a record of a title that has been revoked. */
export async function isTitleRevoked(
  client: DbClient,
  userId: SbUserId,
  titleId: TitleId,
): Promise<boolean> {
  const result = await client.query(sql`
    SELECT 1 FROM user_titles
    WHERE user_id = ${userId} AND title_id = ${titleId} AND revoked_at IS NOT NULL
  `)
  return (result.rowCount ?? 0) > 0
}

/**
 * Returns the hash of the title catalog every user's progress was last checked against, or
 * `undefined` if that has never been done.
 */
export async function getSweptCatalogHash(client: DbClient): Promise<string | undefined> {
  const result = await client.query<{ catalog_hash: string }>(sql`
    SELECT catalog_hash FROM title_catalog_state
  `)
  return result.rows[0]?.catalog_hash
}

export async function setSweptCatalogHash(client: DbClient, catalogHash: string): Promise<void> {
  await client.query(sql`
    INSERT INTO title_catalog_state (singleton, catalog_hash, swept_at)
    VALUES (true, ${catalogHash}, now())
    ON CONFLICT (singleton) DO UPDATE
    SET catalog_hash = EXCLUDED.catalog_hash, swept_at = EXCLUDED.swept_at
  `)
}
