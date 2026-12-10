import bcrypt from 'bcrypt'
import { assertUnreachable } from '../../../common/assert-unreachable'
import createDeferred from '../../../common/async/deferred'
import swallowNonBuiltins from '../../../common/async/swallow-non-builtins'
import { SbChannelId } from '../../../common/chat'
import {
  ACCEPTABLE_USE_VERSION,
  PRIVACY_POLICY_VERSION,
  RULES_VERSION,
  TERMS_OF_SERVICE_VERSION,
} from '../../../common/policies/versions'
import { isTitleId, TitleId } from '../../../common/titles'
import { SbPermissions } from '../../../common/users/permissions'
import { SbUser, SelfUser } from '../../../common/users/sb-user'
import { SbUserId } from '../../../common/users/sb-user-id'
import db, { DbClient } from '../db'
import { escapeSearchString } from '../db/escape-search-string'
import { UNIQUE_VIOLATION } from '../db/pg-error-codes'
import { sql, sqlConcat, sqlRaw, SqlTemplate } from '../db/sql'
import transact from '../db/transaction'
import { Dbify } from '../db/types'
import { getUrl } from '../files'
import { createPermissions, getPermissions } from '../models/permissions'
import { incrementSignupCodeUsage, validateAndLockSignupCode } from './signup-code-models'
import { createUserStats } from './user-stats-model'

/**
 * A user in the database. This is meant to be used internally by functions in this file, and
 * should *NEVER* be returned to callers directly (it contains too much information that we don't
 * want to leak to API callers).
 */
interface UserInternal {
  id: SbUserId
  name: string
  loginName: string
  email: string
  created: Date
  signupIpAddress?: string
  /** File-store path (not URL) of the user's uploaded avatar, if any. */
  avatarPath?: string
  /** Whether this account is marked as speaking for ShieldBattery. */
  staffBadge: boolean
  /** The title the user displays, if they've equipped one (otherwise they display the default). */
  title?: TitleId
  emailVerified: boolean
  acceptedUsePolicyVersion: number
  acceptedRulesVersion: number
  acceptedTermsVersion: number
  acceptedPrivacyVersion: number
  locale?: string
  lastLoginNameChange?: Date
  lastNameChange?: Date
  nameChangeTokens: number
}

type DbUser = Dbify<UserInternal>

/**
 * A row stored in the users_private table. This table is for data that needs some added security
 * around querying it (e.g. passwords).
 */
interface UserPrivate {
  userId: SbUserId
  password: string
}

type DbUserPrivate = Dbify<UserPrivate>

/** The bcrypt cost factor used for every stored password hash. */
const PASSWORD_SALT_ROUNDS = 11

/** Hashes a password for storage in `users_private`. */
export function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, PASSWORD_SALT_ROUNDS)
}

function convertUserFromDb(dbUser: DbUser): UserInternal {
  return {
    id: dbUser.id,
    name: dbUser.name,
    loginName: dbUser.login_name,
    email: dbUser.email,
    created: dbUser.created,
    signupIpAddress: dbUser.signup_ip_address ?? undefined,
    avatarPath: dbUser.avatar_path ?? undefined,
    staffBadge: dbUser.staff_badge,
    // A title that's no longer in the catalog is displayed as the default instead.
    title: isTitleId(dbUser.title) ? dbUser.title : undefined,
    emailVerified: dbUser.email_verified,
    acceptedPrivacyVersion: dbUser.accepted_privacy_version,
    acceptedTermsVersion: dbUser.accepted_terms_version,
    acceptedUsePolicyVersion: dbUser.accepted_use_policy_version,
    acceptedRulesVersion: dbUser.accepted_rules_version,
    locale: dbUser.locale ?? undefined,
    lastLoginNameChange: dbUser.last_login_name_change ?? undefined,
    lastNameChange: dbUser.last_name_change ?? undefined,
    nameChangeTokens: dbUser.name_change_tokens,
  }
}

function convertPrivateFromDb(dbUserPrivate: DbUserPrivate): UserPrivate {
  return {
    userId: dbUserPrivate.user_id,
    password: dbUserPrivate.password,
  }
}

/**
 * Converts a UserInternal into the relevant information for external APIs, provided that this user
 * is the one currently logged in for this request.
 */
function convertToExternalSelf(userInternal: UserInternal): SelfUser {
  return {
    id: userInternal.id,
    name: userInternal.name,
    created: Number(userInternal.created),
    avatarUrl: userInternal.avatarPath ? getUrl(userInternal.avatarPath) : undefined,
    staffBadge: userInternal.staffBadge ? true : undefined,
    title: userInternal.title,
    loginName: userInternal.loginName,
    email: userInternal.email,
    emailVerified: userInternal.emailVerified,
    acceptedPrivacyVersion: userInternal.acceptedPrivacyVersion,
    acceptedTermsVersion: userInternal.acceptedTermsVersion,
    acceptedUsePolicyVersion: userInternal.acceptedUsePolicyVersion,
    acceptedRulesVersion: userInternal.acceptedRulesVersion,
    locale: userInternal.locale,
    lastLoginNameChange: userInternal.lastLoginNameChange,
    lastNameChange: userInternal.lastNameChange,
    nameChangeTokens: userInternal.nameChangeTokens,
  }
}

/**
 * Converts a UserInternal into the relevant information for external APIs, when the specified user
 * is *not* the currently logged in user for this request.
 */
function convertToExternal(userInternal: UserInternal): SbUser {
  return {
    id: userInternal.id,
    name: userInternal.name,
    created: Number(userInternal.created),
    avatarUrl: userInternal.avatarPath ? getUrl(userInternal.avatarPath) : undefined,
    // Left off the wire entirely for the common case of accounts without the badge.
    staffBadge: userInternal.staffBadge ? true : undefined,
    title: userInternal.title,
  }
}

/** Creates a new user with default permissions, returning both the user and permissions. */
export async function createUser({
  name,
  email,
  hashedPassword,
  ipAddress,
  createdDate = new Date(),
  locale,
  signupCode,
  completeCreationFn,
  request,
}: {
  name: string
  email: string
  hashedPassword: string
  ipAddress: string
  createdDate?: Date
  locale?: string
  signupCode?: string
  request?: {
    lock: (client: DbClient) => Promise<SbUserId | undefined>
    complete: (client: DbClient, userId: SbUserId) => Promise<void>
  }
  completeCreationFn: (
    userId: SbUserId,
    client: DbClient,
    transactionCompleted: Promise<void>,
  ) => Promise<void>
}): Promise<{ user: SelfUser; permissions: SbPermissions; reused?: boolean }> {
  const transactionCompleted = createDeferred<void>()
  transactionCompleted.catch(swallowNonBuiltins)

  try {
    const transactionResult = await transact(async client => {
      const existingUserId = await request?.lock(client)
      if (existingUserId !== undefined) {
        const existingUser = await internalFindUserById(existingUserId, client)
        const permissions = await getPermissions(existingUserId, client)
        if (!existingUser || !permissions) throw new Error('Incomplete signup request')
        return { user: convertToExternalSelf(existingUser), permissions, reused: true }
      }
      // Validate and lock signup code if provided
      let signupCodeId: string | undefined
      if (signupCode) {
        signupCodeId = await validateAndLockSignupCode(signupCode, client)
      }

      const result = await client.query<DbUser>(sql`
      INSERT INTO users (name, login_name, email, created, signup_ip_address, email_verified,
        locale, accepted_privacy_version, accepted_terms_version, accepted_use_policy_version,
        accepted_rules_version,
        signup_code_used)
      VALUES (${name}, ${name}, ${email}, ${createdDate}, ${ipAddress}, false, ${locale},
        ${PRIVACY_POLICY_VERSION}, ${TERMS_OF_SERVICE_VERSION}, ${ACCEPTABLE_USE_VERSION},
        ${RULES_VERSION},
        ${signupCodeId})
      RETURNING *
    `)

      if (result.rows.length < 1) {
        throw new Error('No rows returned')
      }

      const userInternal = convertUserFromDb(result.rows[0])

      await client.query<never>(sql`
        INSERT INTO users_private (user_id, password)
        VALUES (${userInternal.id}, ${hashedPassword});
      `)

      const permissions = await createPermissions(client, userInternal.id)
      await createUserStats(client, userInternal.id)
      if (signupCodeId) {
        await incrementSignupCodeUsage(signupCodeId, client)
      }

      await completeCreationFn(userInternal.id, client, transactionCompleted)
      await request?.complete(client, userInternal.id)

      return { user: convertToExternalSelf(userInternal), permissions }
    })
    transactionCompleted.resolve()

    return transactionResult
  } catch (err) {
    transactionCompleted.reject(err)
    throw err
  }
}

/** Fields that can be updated for a user. */
export type UserUpdatables = Omit<
  UserInternal & UserPrivate,
  | 'id'
  | 'name'
  | 'created'
  | 'signupIpAddress'
  | 'userId'
  | 'loginName'
  | 'lastLoginNameChange'
  | 'lastNameChange'
  | 'nameChangeTokens'
  // Avatars are managed through `setUserAvatarPath` (which also reports the previous path so the
  // old file can be cleaned up), not the generic update path.
  | 'avatarPath'
  // The staff badge is managed through `setUserStaffBadge`, which works for any user (the generic
  // update path is only for the currently active one).
  | 'staffBadge'
  // A title can only be displayed while the user holds it, so it's managed through `setUserTitle`.
  | 'title'
>

/**
 * Updates an existing user. Returns the user's info or undefined if the user could not be found.
 * This should only be called for the currently active user.
 */
export async function updateUser(
  id: SbUserId,
  updates: Partial<UserUpdatables>,
): Promise<SelfUser | undefined> {
  let updatedPassword: string | undefined

  let query = sql`
    UPDATE users
    SET
  `

  const updatedEntries = Object.entries(updates).filter(([key, value]) => value !== undefined)
  if (!updatedEntries.length) {
    throw new Error('No updated fields specified')
  }

  query = query.append(
    sqlConcat(
      ', ',
      updatedEntries.map(([_key, value]) => {
        const key = _key as keyof UserUpdatables

        if (key === 'password') {
          updatedPassword = String(value)
          return sqlRaw('')
        }

        switch (key) {
          case 'email':
            return sql`email = ${value}`
          case 'emailVerified':
            return sql`email_verified = ${value}`
          case 'acceptedPrivacyVersion':
            return sql`accepted_privacy_version = ${value}`
          case 'acceptedTermsVersion':
            return sql`accepted_terms_version = ${value}`
          case 'acceptedUsePolicyVersion':
            return sql`accepted_use_policy_version = ${value}`
          case 'acceptedRulesVersion':
            return sql`accepted_rules_version = ${value}`
          case 'locale':
            return sql`locale = ${value}`
          default:
            return assertUnreachable(key)
        }
      }),
    ),
  )

  query = query.append(sql`
    WHERE id = ${id}
    RETURNING *;
  `)

  if (updatedPassword && updatedEntries.length === 1) {
    // Only updating user_private stuff, so we just need to query the current row
    query = sql`SELECT * FROM users WHERE id = ${id}`
  }

  const { client, done } = await db()
  try {
    if (updatedPassword) {
      await client.query(sql`
        UPDATE users_private
        SET password = ${updatedPassword}
        WHERE user_id = ${id};
      `)
    }

    const result = await client.query<DbUser>(query)
    return result.rows.length > 0
      ? convertToExternalSelf(convertUserFromDb(result.rows[0]))
      : undefined
  } finally {
    done()
  }
}

/**
 * Sets (or clears, when `avatarPath` is `undefined`) the avatar path for a user, returning the
 * path that was previously stored (if any) so the caller can delete the now-orphaned file. This
 * should only be called for the currently active user.
 */
export async function setUserAvatarPath(
  id: SbUserId,
  avatarPath: string | undefined,
  withClient?: DbClient,
): Promise<{ previousPath?: string }> {
  const { client, done } = await db(withClient)
  try {
    // The `old` subquery reads the pre-update value within the same statement, so we can return the
    // previous path in a single round-trip. It locks the row, so a concurrent change is waited for
    // and its result read, rather than two changes both reporting the same previous path.
    const result = await client.query<{ previous_path: string | null }>(sql`
      UPDATE users AS u
      SET avatar_path = ${avatarPath ?? null}
      FROM (SELECT avatar_path FROM users WHERE id = ${id} FOR UPDATE) AS old
      WHERE u.id = ${id}
      RETURNING old.avatar_path AS previous_path;
    `)
    return { previousPath: result.rows[0]?.previous_path ?? undefined }
  } finally {
    done()
  }
}

/**
 * Sets whether a user's account is marked as speaking for ShieldBattery, returning the updated user
 * and whether the badge was set before, or `undefined` if they couldn't be found. Works for any
 * user ID, not just the current one.
 */
export async function setUserStaffBadge(
  userId: SbUserId,
  staffBadge: boolean,
  withClient?: DbClient,
): Promise<{ user: SbUser; previousStaffBadge: boolean } | undefined> {
  const { client, done } = await db(withClient)
  try {
    // The `old` subquery locks the row and reads the pre-update value within the same statement,
    // so a concurrent change is waited for and its result read.
    const result = await client.query<DbUser & { previous_staff_badge: boolean }>(sql`
      UPDATE users AS u
      SET staff_badge = ${staffBadge}
      FROM (SELECT staff_badge FROM users WHERE id = ${userId} FOR UPDATE) AS old
      WHERE u.id = ${userId}
      RETURNING u.*, old.staff_badge AS previous_staff_badge;
    `)

    const row = result.rows[0]
    return row
      ? {
          user: convertToExternal(convertUserFromDb(row)),
          previousStaffBadge: row.previous_staff_badge,
        }
      : undefined
  } finally {
    done()
  }
}

/**
 * Returns the IDs of up to `limit` users after `afterUserId`, in ID order. This is for walking every
 * user in batches.
 */
export async function getUserIdsAfter(
  client: DbClient,
  afterUserId: SbUserId | undefined,
  limit: number,
): Promise<SbUserId[]> {
  const result = await client.query<{ id: SbUserId }>(sql`
    SELECT id FROM users WHERE id > ${afterUserId ?? 0} ORDER BY id LIMIT ${limit}
  `)
  return result.rows.map(r => r.id)
}

/**
 * Locks a user's row until the transaction ends. Everything that checks which titles a user holds
 * and changes the title they display takes this lock before doing either, so for one user those
 * run one after the other: a statement that reads `user_titles` and writes `users` at once would
 * otherwise judge the titles by a snapshot taken before it waited for the row.
 *
 * @returns whether the user exists
 */
export async function lockUserForTitleChange(client: DbClient, userId: SbUserId): Promise<boolean> {
  const result = await client.query(sql`
    SELECT 1 FROM users WHERE id = ${userId} FOR NO KEY UPDATE
  `)
  return (result.rowCount ?? 0) > 0
}

/**
 * Sets the title a user displays, or clears it (displaying the default one) if `titleId` is
 * `undefined`. Must be called in a transaction that holds `lockUserForTitleChange` for the user.
 *
 * @returns whether the title was set (`false` if the user doesn't hold it)
 */
export async function setUserTitle(
  client: DbClient,
  userId: SbUserId,
  titleId: TitleId | undefined,
): Promise<boolean> {
  const result = await client.query(sql`
    UPDATE users
    SET title = ${titleId ?? null}
    WHERE id = ${userId}
      AND (
        ${titleId ?? null}::text IS NULL
        OR EXISTS (
          SELECT 1 FROM user_titles
          WHERE user_id = ${userId} AND title_id = ${titleId ?? null} AND revoked_at IS NULL
        )
      )
  `)
  return (result.rowCount ?? 0) > 0
}

/**
 * Stops a user from displaying a particular title, if it's the one they display. Must be called in
 * a transaction that holds `lockUserForTitleChange` for the user.
 *
 * @returns whether the user was displaying it
 */
export async function clearUserTitle(
  client: DbClient,
  userId: SbUserId,
  titleId: TitleId,
): Promise<boolean> {
  const result = await client.query(sql`
    UPDATE users SET title = NULL WHERE id = ${userId} AND title = ${titleId}
  `)
  return (result.rowCount ?? 0) > 0
}

/**
 * Stops every deleted account from displaying a title, returning how many were displaying one. A
 * deleted account keeps its user row, which is still shown wherever its games and messages are.
 */
export async function clearTitlesOfDeletedAccounts(withClient?: DbClient): Promise<number> {
  const { client, done } = await db(withClient)
  try {
    const result = await client.query(sql`
      UPDATE users u
      SET title = NULL
      FROM account_deletions ad
      WHERE ad.user_id = u.id AND ad.finalized_at IS NOT NULL AND u.title IS NOT NULL
    `)
    return result.rowCount ?? 0
  } finally {
    done()
  }
}

/**
 * Attempts a login using the specified user information, returning the user information if it
 * succeeds.
 */
export async function attemptLogin(
  username: string,
  password: string,
): Promise<SelfUser | undefined> {
  const user = await internalFindUserByLoginName(username)
  if (!user) {
    return undefined
  }
  const userPrivate = await internalGetUserPrivateById(user.id)
  if (!userPrivate) {
    throw new Error("Didn't find a user_private entry for this user")
  }

  const passwordMatches = await bcrypt.compare(password, userPrivate.password)
  return passwordMatches ? convertToExternalSelf(user) : undefined
}

/** Returns whether `password` is the current password of the user with the specified ID. */
export async function checkUserPassword(userId: SbUserId, password: string): Promise<boolean> {
  const userPrivate = await internalGetUserPrivateById(userId)
  return userPrivate ? await bcrypt.compare(password, userPrivate.password) : false
}

/** How many placeholder names `anonymizeDeletedUser` tries before giving up. */
const MAX_PLACEHOLDER_NAME_ATTEMPTS = 5

/**
 * Replaces the identifying data of a deleted account: its display name becomes a placeholder from
 * `generateName`, its email `email` (unverified), its avatar is removed and its password is replaced
 * by `passwordHash`. The login name is left alone, so it stays unavailable to new accounts. The
 * display name change is recorded in the name change history with "Account deleted" as its reason.
 *
 * Must be called within a transaction. Returns the account's previous avatar path (if any) so the
 * caller can delete the file once the transaction commits, or `undefined` if the user doesn't exist.
 */
export async function anonymizeDeletedUser(
  {
    userId,
    generateName,
    email,
    passwordHash,
  }: {
    userId: SbUserId
    /** Returns a new placeholder display name each time it is called. */
    generateName: () => string
    email: string
    passwordHash: string
  },
  client: DbClient,
): Promise<{ previousAvatarPath?: string } | undefined> {
  // Read by the triggers that record name changes, for the rest of this transaction
  await client.query(sql`SELECT set_config('app.change_reason', ${'Account deleted'}, true)`)

  let row: { previous_avatar_path: string | null } | undefined
  for (let attempt = 1; ; attempt++) {
    // A failed statement aborts the whole transaction, so a name collision is rolled back to here
    // before the next placeholder is tried.
    await client.query(sql`SAVEPOINT anonymize_deleted_user`)
    try {
      // The `old` subquery locks the row and reads the pre-update avatar path in one statement.
      const result = await client.query<{ previous_avatar_path: string | null }>(sql`
        UPDATE users AS u
        SET name = ${generateName()}, email = ${email}, email_verified = false, avatar_path = NULL
        FROM (SELECT avatar_path FROM users WHERE id = ${userId} FOR UPDATE) AS old
        WHERE u.id = ${userId}
        RETURNING old.avatar_path AS previous_avatar_path
      `)
      await client.query(sql`RELEASE SAVEPOINT anonymize_deleted_user`)
      row = result.rows[0]
      break
    } catch (err: any) {
      if (
        err?.code !== UNIQUE_VIOLATION ||
        err?.constraint !== 'users_name_key' ||
        attempt >= MAX_PLACEHOLDER_NAME_ATTEMPTS
      ) {
        throw err
      }
      await client.query(sql`ROLLBACK TO SAVEPOINT anonymize_deleted_user`)
    }
  }

  if (!row) {
    return undefined
  }

  await client.query(sql`
    UPDATE users_private
    SET password = ${passwordHash}
    WHERE user_id = ${userId}
  `)

  return { previousAvatarPath: row.previous_avatar_path ?? undefined }
}

/** Removes the IP address recorded at signup for each of the specified users. */
export async function clearSignupIps(
  userIds: ReadonlyArray<SbUserId>,
  withClient?: DbClient,
): Promise<void> {
  const { client, done } = await db(withClient)
  try {
    await client.query(sql`
      UPDATE users
      SET signup_ip_address = NULL
      WHERE id = ANY(${userIds})
    `)
  } finally {
    done()
  }
}

/**
 * Deletes the display name and login name change history (written by the triggers on `users`) of
 * each of the specified users.
 */
export async function deleteNameChangeHistory(
  userIds: ReadonlyArray<SbUserId>,
  withClient?: DbClient,
): Promise<void> {
  const { client, done } = await db(withClient)
  try {
    await client.query(sql`
      DELETE FROM user_display_name_audit
      WHERE user_id = ANY(${userIds})
    `)
    await client.query(sql`
      DELETE FROM user_login_name_audit
      WHERE user_id = ANY(${userIds})
    `)
  } finally {
    done()
  }
}

async function internalFindUserById(
  id: number,
  withClient?: DbClient,
): Promise<UserInternal | undefined> {
  const { client, done } = await db(withClient)
  try {
    const result = await client.query<DbUser>(sql`
      SELECT * FROM users
      WHERE id = ${id}
    `)

    return result.rows.length > 0 ? convertUserFromDb(result.rows[0]) : undefined
  } finally {
    done()
  }
}

/** Returns the `User` with the specified `id`, or `undefined` if they don't exist. */
export async function findUserById(id: number, client?: DbClient): Promise<SbUser | undefined> {
  const result = await internalFindUserById(id, client)
  return result ? convertToExternal(result) : undefined
}

/**
 * Returns the `SelfUser` with the specified `id`, or `undefined` if they don't exist. This should
 * only be called with the current user's `id`.
 */
export async function findSelfById(id: number): Promise<SelfUser | undefined> {
  const result = await internalFindUserById(id)
  return result ? convertToExternalSelf(result) : undefined
}

async function internalFindUserByName(name: string): Promise<UserInternal | undefined> {
  const { client, done } = await db()
  try {
    const result = await client.query<DbUser>(sql`
      SELECT * FROM users
      WHERE name = ${name}
    `)

    return result.rows.length > 0 ? convertUserFromDb(result.rows[0]) : undefined
  } finally {
    done()
  }
}

async function internalFindUserByLoginName(name: string): Promise<UserInternal | undefined> {
  const { client, done } = await db()
  try {
    const result = await client.query<DbUser>(sql`
      SELECT * FROM users
      WHERE login_name = ${name}
    `)

    return result.rows.length > 0 ? convertUserFromDb(result.rows[0]) : undefined
  } finally {
    done()
  }
}

async function internalGetUserPrivateById(id: number): Promise<UserPrivate | undefined> {
  const { client, done } = await db()
  try {
    const result = await client.query<DbUserPrivate>(sql`
      SELECT * FROM users_private
      WHERE user_id = ${id}
    `)

    return result.rows.length > 0 ? convertPrivateFromDb(result.rows[0]) : undefined
  } finally {
    done()
  }
}

/** Returns the `User` with the specified `name`, or `undefined` if they don't exist. */
export async function findUserByName(name: string): Promise<SbUser | undefined> {
  const user = await internalFindUserByName(name)
  return user ? convertToExternal(user) : undefined
}

/**
 * Returns up to `limit` users whose name starts with `prefix` (ignoring case), shortest names
 * first so an exact or near-exact match leads. Deleted accounts are left out (an account whose
 * deletion is still pending is not deleted). With `channelId`, only members of that channel are
 * considered.
 */
export async function findUsersByNamePrefix(
  prefix: string,
  limit: number,
  channelId?: SbChannelId,
): Promise<SbUser[]> {
  const { client, done } = await db()
  try {
    // The match is written on `lower(name::text)` rather than the citext `name` so it can use
    // `users_lower_name_prefix_index`; matching `name` directly scans every user.
    let query = sql`
      SELECT * FROM users
      WHERE lower(name::text) LIKE lower(${escapeSearchString(prefix) + '%'})
        AND NOT EXISTS (
          SELECT 1 FROM account_deletions ad
          WHERE ad.user_id = users.id AND ad.finalized_at IS NOT NULL
        )
    `
    if (channelId !== undefined) {
      query = query.append(sql`
        AND EXISTS (
          SELECT 1 FROM channel_users cu
          WHERE cu.channel_id = ${channelId} AND cu.user_id = users.id
        )
      `)
    }
    query = query.append(sql`
      ORDER BY char_length(name), name
      LIMIT ${limit}
    `)

    const result = await client.query<DbUser>(query)
    return result.rows.map(r => convertToExternal(convertUserFromDb(r)))
  } finally {
    done()
  }
}

/**
 * Returns the data for all users with the specified names. If a user cannot be found it will not
 * be included in the result. The order of the result is not guaranteed.
 */
export async function findUsersByName(names: ReadonlyArray<string>): Promise<SbUser[]> {
  if (!names.length) {
    return []
  }

  const { client, done } = await db()
  try {
    const result = await client.query<DbUser>(sql`SELECT * FROM users WHERE name = ANY (${names})`)
    return result.rows.map(r => convertToExternal(convertUserFromDb(r)))
  } finally {
    done()
  }
}

/**
 * Returns a `Map` of name -> `SbUser` for a given list of names. Any names that can't be found
 * won't be present in the resulting `Map`. If you don't need a `Map`, see `findUsersByName`
 * instead.
 */
export async function findUsersByNameAsMap(
  names: ReadonlyArray<string>,
): Promise<Map<string, SbUser>> {
  const result = await findUsersByName(names)
  return new Map<string, SbUser>(result.map(u => [u.name, u]))
}

/**
 * Returns the data for all users with the specified IDs. If a user cannot be found it will not
 * be included in the result. The order of the result is not guaranteed.
 */
export async function findUsersById(ids: ReadonlyArray<SbUserId>): Promise<SbUser[]> {
  if (!ids.length) {
    return []
  }

  const { client, done } = await db()
  try {
    const result = await client.query<DbUser>(sql`SELECT * FROM users WHERE id = ANY (${ids})`)
    return result.rows.map(r => convertToExternal(convertUserFromDb(r)))
  } finally {
    done()
  }
}

/**
 * Returns the data for all users with IDs that match the result of the specified query. The query
 * must return a column of IDs with the name it specifies (`user_id` by default). `idColumn` should
 * be a static string, never user-controlled.
 */
export async function findUsersByIdQuery(
  idQuery: SqlTemplate,
  idColumn = 'user_id',
  withClient?: DbClient,
): Promise<SbUser[]> {
  const { client, done } = await db(withClient)
  try {
    const result = await client.query<DbUser>(sql`
      WITH ids AS (
        ${idQuery}
      )
      SELECT *
      FROM users
      INNER JOIN ids ON users.id = ids."${sqlRaw(idColumn)}"
    `)
    return result.rows.map(r => convertToExternal(convertUserFromDb(r)))
  } finally {
    done()
  }
}

/**
 * Returns a `Map` of id -> `SbUser` for a given list of IDs. Any IDs that can't be found won't
 * be present in the resulting `Map`. If you don't need a `Map`, see `findUsersById` instead.
 */
export async function findUsersByIdAsMap(ids: SbUserId[]): Promise<Map<SbUserId, SbUser>> {
  const result = await findUsersById(ids)
  return new Map<SbUserId, SbUser>(result.map(u => [u.id, u]))
}

/**
 * Adds a (guesstimated) signup IP address for the specified user if they were created before we
 * started storing that data.
 */
export async function maybeMigrateSignupIp(userId: SbUserId, ipAddress: string): Promise<void> {
  const { client, done } = await db()
  try {
    await client.query(sql`
      UPDATE users
      SET signup_ip_address = ${ipAddress}
      WHERE id = ${userId} AND signup_ip_address IS NULL`)
  } finally {
    done()
  }
}

/**
 * Returns all the users that have a matching email address. This includes private account info, so
 * it must only be handed to the owner of that email address.
 */
export async function findAllUsersWithEmail(email: string): Promise<SelfUser[]> {
  const { client, done } = await db()
  try {
    const result = await client.query<DbUser>(sql`
      SELECT * FROM users
      WHERE email = ${email}
      ORDER BY login_name
    `)
    return result.rows.map(row => convertToExternalSelf(convertUserFromDb(row)))
  } finally {
    done()
  }
}

/**
 * Returns the user registered to `email` whose login name or display name is `name`, or
 * `undefined` if there isn't one. A display name can match a different account's login name, so if
 * each kind of name matches an account with this email, the login name match is returned.
 */
export async function findUserByEitherNameAndEmail(
  name: string,
  email: string,
): Promise<SelfUser | undefined> {
  const { client, done } = await db()
  try {
    const result = await client.query<DbUser>(sql`
      SELECT * FROM users
      WHERE (login_name = ${name} OR name = ${name}) AND email = ${email}
      ORDER BY (login_name = ${name}) DESC
      LIMIT 1
    `)
    return result.rows.length > 0
      ? convertToExternalSelf(convertUserFromDb(result.rows[0]))
      : undefined
  } finally {
    done()
  }
}

export async function isUsernameAvailable(
  username: string,
  type?: 'login' | 'display',
): Promise<boolean> {
  const { client, done } = await db()
  try {
    let query: SqlTemplate
    if (type === 'login') {
      query = sql`
        SELECT 1
        FROM users
        WHERE login_name = ${username}
      `
    } else if (type === 'display') {
      query = sql`
        SELECT 1
        FROM users
        WHERE name = ${username}
      `
    } else {
      query = sql`
        SELECT 1
        FROM users
        WHERE name = ${username}
        OR login_name = ${username}
      `
    }

    const result = await client.query(query)
    return result.rows.length === 0
  } finally {
    done()
  }
}
