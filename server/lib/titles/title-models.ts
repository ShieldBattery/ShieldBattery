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
 * displaying it anymore (see `clearUserTitle`), in the same transaction, while holding
 * `lockUserForTitleChange` for the user.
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
 * What every user's progress and titles have been brought up to date with, and how far work of that
 * kind that is still going on has got.
 */
export interface TitleProgressState {
  /**
   * The version up to which every user's progress has been derived from history, which is 0 if
   * nothing has been.
   */
  historyVersion: number
  /** A derivation from history that hasn't finished, if there is one. */
  derivation:
    | {
        /** The version it is bringing every user up to. */
        version: number
        /** The highest user ID it has finished, or `undefined` if it hasn't finished any. */
        throughUserId: SbUserId | undefined
      }
    | undefined
  /**
   * Whether every user still has to be checked against the title catalog: progress has been
   * derived from history, or a server with a different catalog has been recording, since the last
   * check that finished.
   */
  catalogCheckPending: boolean
  /**
   * The hash of the title catalog every user's progress was last checked against in full, or
   * `undefined` if that has never been done.
   */
  catalogHash: string | undefined
}

/**
 * Stores that a server with these rules is the one recording progress, and returns the state that
 * leaves: it records the metrics up to `version` and none that are newer, and unlocks the titles of
 * the catalog with the hash `catalogHash`. A server must do this before anything it does (or fails
 * to do) about progress can be committed, and again whenever it reads the state to act on it. It
 * changes nothing if a server with the same rules was already the one recording.
 *
 * In one statement:
 *
 * - A stored version above `version` is lowered to it. Whatever happens while this server runs is
 *   missing from the metrics it doesn't record, so the stored version must stop covering them
 *   before anything can happen: a newer server then derives them from history again when it takes
 *   over, at the cost of whatever their history doesn't hold.
 * - An unfinished derivation toward another version is dropped along with what it finished, so a
 *   server only ever continues a derivation that no other server has recorded during.
 * - A catalog check becomes owed if every user was last checked against a different catalog.
 *   Recording only unlocks a title as its requirement is crossed, so a user who crosses one while
 *   this server runs holds only what this server's catalog gives for it: the check stays owed until
 *   one finishes, including for a server with the stored catalog that takes over again before then.
 */
export async function takeOverTitleProgress(
  client: DbClient,
  { version, catalogHash }: { version: number; catalogHash: string },
): Promise<TitleProgressState> {
  const result = await client.query<{
    history_version: number
    deriving_version: number | null
    derived_through_user_id: SbUserId | null
    catalog_check_pending: boolean
    catalog_hash: string | null
  }>(sql`
    UPDATE title_progress_state
    SET history_version = LEAST(history_version, ${version}),
      deriving_version = CASE
        WHEN deriving_version = ${version} AND history_version < ${version}
        THEN deriving_version
      END,
      derived_through_user_id = CASE
        WHEN deriving_version = ${version} AND history_version < ${version}
        THEN derived_through_user_id
      END,
      catalog_check_pending = catalog_check_pending OR catalog_hash IS DISTINCT FROM ${catalogHash}
    RETURNING
      history_version, deriving_version, derived_through_user_id, catalog_check_pending,
      catalog_hash
  `)
  const row = result.rows[0]
  return {
    historyVersion: row.history_version,
    derivation:
      row.deriving_version !== null
        ? {
            version: row.deriving_version,
            throughUserId: row.derived_through_user_id ?? undefined,
          }
        : undefined,
    catalogCheckPending: row.catalog_check_pending,
    catalogHash: row.catalog_hash ?? undefined,
  }
}

/**
 * Stores that a derivation of progress from history toward `version` is starting with the first
 * user. A catalog check becomes owed in the same statement, so the titles that derived progress
 * earns can't be missed whatever happens before the derivation ends.
 */
export async function beginHistoryDerivation(client: DbClient, version: number): Promise<void> {
  await client.query(sql`
    UPDATE title_progress_state
    SET deriving_version = ${version},
      derived_through_user_id = NULL,
      catalog_check_pending = true
  `)
}

/**
 * Stores that the derivation toward `version` has finished every user up to `throughUserId`. Call
 * this in the transaction that stores those users' derived progress, so the two can't disagree.
 * Throws if that derivation isn't the one going on.
 */
export async function advanceHistoryDerivation(
  client: DbClient,
  version: number,
  throughUserId: SbUserId,
): Promise<void> {
  const result = await client.query(sql`
    UPDATE title_progress_state
    SET derived_through_user_id = ${throughUserId}
    WHERE deriving_version = ${version}
  `)
  if (result.rowCount !== 1) {
    throw new Error(`no derivation of title progress toward version ${version} is going on`)
  }
}

/**
 * Stores that the derivation toward `version` has finished every user, which brings every user's
 * progress up to that version. Throws if that derivation isn't the one going on.
 */
export async function completeHistoryDerivation(client: DbClient, version: number): Promise<void> {
  const result = await client.query(sql`
    UPDATE title_progress_state
    SET history_version = ${version},
      deriving_version = NULL,
      derived_through_user_id = NULL
    WHERE deriving_version = ${version}
  `)
  if (result.rowCount !== 1) {
    throw new Error(`no derivation of title progress toward version ${version} is going on`)
  }
}

/**
 * Stores that every user's progress has been checked against the title catalog with the hash
 * `catalogHash`. Only call this once a check has completed that started after the last derivation
 * from history finished, and after the server making it took over.
 */
export async function setCatalogChecked(client: DbClient, catalogHash: string): Promise<void> {
  await client.query(sql`
    UPDATE title_progress_state
    SET catalog_hash = ${catalogHash},
      catalog_check_pending = false,
      catalog_checked_at = now()
  `)
}
