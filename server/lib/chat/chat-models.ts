import { MergeExclusive } from 'type-fest'
import { assertUnreachable } from '../../../common/assert-unreachable'
import {
  BasicChannelInfo,
  ChannelBanEntry,
  ChannelPermissions,
  ChannelPreferences,
  DetailedChannelInfo,
  JoinedChannelInfo,
  MAXIMUM_JOINED_CHANNELS,
  MAXIMUM_OWNED_CHANNELS,
  SbChannelId,
  ServerChatMessageType,
  UserChannelEntry,
} from '../../../common/chat'
import { Patch } from '../../../common/patch'
import { RolledOutcome } from '../../../common/rolled-outcomes'
import { SbUser } from '../../../common/users/sb-user'
import { SbUserId } from '../../../common/users/sb-user-id'
import { ProfileChannel } from '../../../common/users/user-network'
import db, { DbClient } from '../db'
import { escapeSearchString } from '../db/escape-search-string'
import { sql, sqlConcat } from '../db/sql'
import transact from '../db/transaction'
import { Dbify } from '../db/types'
import { getUrl } from '../files'
import { findUsersByIdQuery } from '../users/user-model'
import { MutualKind } from '../users/user-relationship-models'

type DbUserChannelEntry = Dbify<UserChannelEntry & ChannelPreferences & ChannelPermissions>

function convertUserChannelEntryFromDb(props: DbUserChannelEntry): UserChannelEntry {
  return {
    userId: props.user_id,
    channelId: props.channel_id,
    joinDate: props.join_date,
    channelPreferences: {
      hideBanner: props.hide_banner,
      notificationLevel: props.notification_level,
      muted: props.muted,
      unreadOnJoinLeave: props.unread_on_join_leave,
      hideJoinLeave: props.hide_join_leave,
    },
    channelPermissions: {
      kick: props.kick,
      ban: props.ban,
      editPermissions: props.edit_permissions,
    },
  }
}

/**
 * A user channel entry, plus their read position in that channel. Only `getChannelsForUser`
 * returns this; other queries over `channel_users` return the plain `UserChannelEntry`.
 */
export type JoinedChannelEntry = UserChannelEntry & {
  /** The user's last recorded read position in the channel, if they have one. */
  lastReadTime?: Date
}

type DbJoinedChannelEntry = Dbify<JoinedChannelEntry & ChannelPreferences & ChannelPermissions>

function convertJoinedChannelEntryFromDb(props: DbJoinedChannelEntry): JoinedChannelEntry {
  return {
    ...convertUserChannelEntryFromDb(props),
    lastReadTime: props.last_read_time ?? undefined,
  }
}

/**
 * The order of a user's joined channels: the channels they've placed, by their chosen position,
 * then the rest by join date.
 */
const JOINED_CHANNEL_ORDER = sql`sort_order NULLS LAST, join_date`

/**
 * Gets a user channel entry for each channel that a particular user is in, in the user's chosen
 * order (see `JOINED_CHANNEL_ORDER`).
 */
export async function getChannelsForUser(userId: SbUserId): Promise<JoinedChannelEntry[]> {
  const { client, done } = await db()
  try {
    const result = await client.query<DbJoinedChannelEntry>(sql`
      SELECT *
      FROM channel_users
      WHERE user_id = ${userId}
      ORDER BY ${JOINED_CHANNEL_ORDER};
    `)
    return result.rows.map(row => convertJoinedChannelEntryFromDb(row))
  } finally {
    done()
  }
}

/**
 * Returns the deleted accounts that are still members of any channel. An account whose deletion is
 * still pending is not deleted.
 */
export async function findDeletedAccountsInChannels(withClient?: DbClient): Promise<SbUserId[]> {
  const { client, done } = await db(withClient)
  try {
    const result = await client.query<{ user_id: SbUserId }>(sql`
      SELECT ad.user_id
      FROM account_deletions ad
      WHERE ad.finalized_at IS NOT NULL
        AND EXISTS (SELECT 1 FROM channel_users cu WHERE cu.user_id = ad.user_id);
    `)
    return result.rows.map(row => row.user_id)
  } finally {
    done()
  }
}

/**
 * Places a user's joined channels in the given order. Channels the user is in but that aren't
 * listed lose their place and sort after the listed ones, in join order; listed channels the user
 * isn't in are ignored. Returns the user's joined channel IDs in their resulting order.
 */
export async function updateChannelOrder(
  userId: SbUserId,
  channelIds: ReadonlyArray<SbChannelId>,
  withClient?: DbClient,
): Promise<SbChannelId[]> {
  const { client, done } = await db(withClient)
  try {
    const result = await client.query<{ channel_id: SbChannelId }>(sql`
      WITH updated AS (
        UPDATE channel_users cu
        SET sort_order = (
          SELECT o.ord::integer
          FROM unnest(${channelIds}::integer[]) WITH ORDINALITY AS o(channel_id, ord)
          WHERE o.channel_id = cu.channel_id
        )
        WHERE cu.user_id = ${userId}
        RETURNING cu.channel_id, cu.sort_order, cu.join_date
      )
      SELECT channel_id
      FROM updated
      ORDER BY ${JOINED_CHANNEL_ORDER};
    `)
    return result.rows.map(row => row.channel_id)
  } finally {
    done()
  }
}

/**
 * Gets the IDs of the members holding a moderation permission (kick, ban or edit permissions) in
 * each of the given channels, keyed by channel ID. Channel owners are not listed by virtue of
 * owning the channel; they appear only if they also hold one of those permissions. A channel with
 * no such members is absent from the result rather than mapped to an empty array.
 */
export async function getModeratorIdsForChannels(
  channelIds: ReadonlyArray<SbChannelId>,
  withClient?: DbClient,
): Promise<Map<SbChannelId, SbUserId[]>> {
  const { client, done } = await db(withClient)
  try {
    const result = await client.query<Dbify<{ channelId: SbChannelId; userId: SbUserId }>>(sql`
      SELECT channel_id, user_id
      FROM channel_users
      WHERE channel_id = ANY(${channelIds}) AND (kick OR ban OR edit_permissions)
      ORDER BY channel_id, join_date, user_id;
    `)

    const moderatorIds = new Map<SbChannelId, SbUserId[]>()
    for (const row of result.rows) {
      const forChannel = moderatorIds.get(row.channel_id)
      if (forChannel) {
        forChannel.push(row.user_id)
      } else {
        moderatorIds.set(row.channel_id, [row.user_id])
      }
    }

    return moderatorIds
  } finally {
    done()
  }
}

/**
 * Gets a user info for each user in a particular channel. We don't order the users here since
 * they're re-sorted alphabetically on the client anyway.
 */
export async function getUsersForChannel(channelId: SbChannelId): Promise<SbUser[]> {
  return await findUsersByIdQuery(sql`
    SELECT user_id
    FROM channel_users
    WHERE channel_id = ${channelId}
  `)
}

/**
 * Returns which of the given users are members of a channel, in no particular order.
 */
export async function getChannelMemberIds(
  channelId: SbChannelId,
  userIds: ReadonlyArray<SbUserId>,
): Promise<SbUserId[]> {
  const { client, done } = await db()
  try {
    const result = await client.query<{ user_id: SbUserId }>(sql`
      SELECT user_id
      FROM channel_users
      WHERE channel_id = ${channelId} AND user_id = ANY(${userIds});
    `)
    return result.rows.map(row => row.user_id)
  } finally {
    done()
  }
}

/**
 * Gets a user channel entry for a particular user in a particular channel.
 */
export async function getUserChannelEntryForUser(
  userId: SbUserId,
  channelId: SbChannelId,
  withClient?: DbClient,
): Promise<UserChannelEntry | null> {
  const { client, done } = await db(withClient)
  try {
    const result = await client.query<DbUserChannelEntry>(sql`
      SELECT *
      FROM channel_users
      WHERE channel_id = ${channelId} AND user_id = ${userId};
    `)
    return result.rows.length < 1 ? null : convertUserChannelEntryFromDb(result.rows[0])
  } finally {
    done()
  }
}

/**
 * Gets user channel entries for a particular user in all of the provided channels.
 */
export async function getUserChannelEntriesForUser(
  userId: SbUserId,
  channelIds: SbChannelId[],
  withClient?: DbClient,
): Promise<UserChannelEntry[]> {
  const { client, done } = await db(withClient)
  try {
    const result = await client.query<DbUserChannelEntry>(sql`
      SELECT *
      FROM channel_users
      WHERE user_id = ${userId} AND channel_id = ANY(${channelIds});
    `)
    return result.rows.map(row => convertUserChannelEntryFromDb(row))
  } finally {
    done()
  }
}

/**
 * Gets a list of user channel entries for a particular channel, optionally filtered by a search
 * string. The list is ordered in the following order:
 * - channel owner is at the top
 * - then by the number of permissions the user has, in descending order
 * - then by join date, in ascending order
 * - then by user ID, in ascending order (a stable tiebreaker so paginated results don't shift)
 */
export async function getUserChannelEntriesForChannel(
  {
    channelId,
    searchStr,
    limit,
    offset,
  }: {
    channelId: SbChannelId
    searchStr?: string
    limit: number
    offset: number
  },
  withClient?: DbClient,
): Promise<UserChannelEntry[]> {
  const { client, done } = await db(withClient)
  try {
    let query = sql`
      SELECT cu.*
      FROM channel_users cu
      INNER JOIN users u ON cu.user_id = u.id
      INNER JOIN channels c ON cu.channel_id = c.id
      WHERE cu.channel_id = ${channelId}
    `

    if (searchStr) {
      query = query.append(sql` AND u.name ILIKE ${`%${escapeSearchString(searchStr)}%`}`)
    }

    query = query.append(sql`
      ORDER BY
        (cu.user_id = c.owner_id) DESC,
        (cu.kick::int + cu.ban::int + cu.edit_permissions::int) DESC,
        cu.join_date ASC,
        cu.user_id ASC
      LIMIT ${limit}
      OFFSET ${offset}
    `)

    const result = await client.query<DbUserChannelEntry>(query)

    return result.rows.map(row => convertUserChannelEntryFromDb(row))
  } finally {
    done()
  }
}

/**
 * A type that contains a full and flattened list of channel fields.
 *
 * This is only meant to be used internally on the server side; if you need to send any channel
 * information to the client use the helper methods below.
 */
export type FullChannelInfo = BasicChannelInfo & DetailedChannelInfo & JoinedChannelInfo

/**
 * A type that contains channel fields which can be edited. Note that this doesn't mean the API
 * allows editing all of these fields yet, but at some point in the future it might.
 */
export type EditableChannelFields = Omit<FullChannelInfo, 'id' | 'userCount'>

/** Takes the full channel info and returns only the basic fields. */
export function toBasicChannelInfo(channel: FullChannelInfo): BasicChannelInfo {
  return {
    id: channel.id,
    name: channel.name,
    private: channel.private,
    official: channel.official,
    closed: channel.closed,
  }
}

/** Takes the full channel info and returns only the detailed fields. */
export function toDetailedChannelInfo(channel: FullChannelInfo): DetailedChannelInfo {
  return {
    id: channel.id,
    description: channel.description,
    bannerPath: channel.bannerPath,
    badgePath: channel.badgePath,
    userCount: channel.userCount,
  }
}

/** Takes the full channel info and returns only the joined fields. */
export function toJoinedChannelInfo(channel: FullChannelInfo): JoinedChannelInfo {
  return {
    id: channel.id,
    ownerId: channel.ownerId,
    topic: channel.topic,
    membersCanInvite: channel.membersCanInvite,
  }
}

type DbChannel = Dbify<FullChannelInfo>

function convertChannelFromDb(props: DbChannel): FullChannelInfo {
  return {
    id: props.id,
    name: props.name,
    private: props.private,
    official: props.official,
    closed: props.closed,
    userCount: props.user_count,
    ownerId: props.owner_id ?? undefined,
    topic: props.topic ?? undefined,
    membersCanInvite: props.members_can_invite,
    description: props.description ?? undefined,
    bannerPath: props.banner_path ? getUrl(props.banner_path) : undefined,
    badgePath: props.badge_path ? getUrl(props.badge_path) : undefined,
  }
}

/**
 * Attempts to create a new channel. Returns the channel info if it was successfully created, or
 * `undefined` if the user reached the limit of created channels.
 *
 * NOTE: This method doesn't add user to the new channel. Use `addUserToChannel` for that.
 */
export async function createChannel(
  {
    ownerId,
    name,
    description,
    topic,
    bannerPath,
    badgePath,
    private: isPrivate = false,
    membersCanInvite = false,
  }: {
    ownerId: SbUserId
    name: string
    description?: string
    topic?: string
    bannerPath?: string
    badgePath?: string
    private?: boolean
    membersCanInvite?: boolean
  },
  withClient?: DbClient,
): Promise<FullChannelInfo | undefined> {
  const { client, done } = await db(withClient)
  try {
    const result = await client.query<DbChannel>(sql`
      INSERT INTO channels (
        name, owner_id, description, topic, banner_path, badge_path, private, members_can_invite
      )
      SELECT
        ${name}, ${ownerId}, ${description ?? null}, ${topic ?? null}, ${bannerPath ?? null},
        ${badgePath ?? null}, ${isPrivate}, ${membersCanInvite}
      WHERE (
        SELECT COUNT(*)
        FROM channels
        WHERE owner_id = ${ownerId}
      ) < ${MAXIMUM_OWNED_CHANNELS}
      RETURNING *;
    `)

    return result.rows.length > 0 ? convertChannelFromDb(result.rows[0]) : undefined
  } finally {
    done()
  }
}

/**
 * Updates the channel with the given list of updates. Throws an error if there are no updates, so
 * make sure to only call this method when you update one of the channel's fields.
 */
export async function updateChannel(
  channelId: SbChannelId,
  updates: Patch<EditableChannelFields>,
  withClient?: DbClient,
): Promise<FullChannelInfo> {
  const updateEntries = Object.entries(updates).filter(([_, value]) => value !== undefined)
  if (!updateEntries.length) {
    throw new Error('No columns updated')
  }

  const { client, done } = await db(withClient)
  try {
    const query = sql`
      UPDATE channels
      SET
      ${sqlConcat(
        ', ',
        updateEntries.map(([_key, value]) => {
          const key = _key as keyof typeof updates

          switch (key) {
            case 'name':
              return sql`name = ${value}`
            case 'private':
              return sql`private = ${value}`
            case 'official':
              return sql`official = ${value}`
            case 'closed':
              return sql`closed = ${value}`
            case 'description':
              return sql`description = ${value}`
            case 'bannerPath':
              return sql`banner_path = ${value}`
            case 'badgePath':
              return sql`badge_path = ${value}`
            case 'ownerId':
              return sql`owner_id = ${value}`
            case 'topic':
              return sql`topic = ${value}`
            case 'membersCanInvite':
              return sql`members_can_invite = ${value}`

            default:
              return assertUnreachable(key)
          }
        }),
      )}
      WHERE id = ${channelId}
      RETURNING *
    `

    const result = await client.query<DbChannel>(query)
    return convertChannelFromDb(result.rows[0])
  } finally {
    done()
  }
}

/**
 * Makes a user the owner of a channel, but only if they're currently a member of it. The
 * membership row stays locked while the ownership is written, so a concurrent leave/kick/ban can't
 * remove the new owner in between the check and the write. That matters because a channel owned by
 * a non-member is a stuck state: automatic ownership succession only runs when the current owner
 * leaves the channel, so it would never repair it.
 *
 * Returns `true` if the ownership was transferred, or `false` if the user is not a member of the
 * channel (in which case the ownership is left unchanged).
 */
export async function transferChannelOwnership(
  channelId: SbChannelId,
  targetId: SbUserId,
  withClient?: DbClient,
): Promise<boolean> {
  const { client, done } = await db(withClient)
  try {
    const result = await client.query(sql`
      WITH target_member AS (
        SELECT user_id
        FROM channel_users
        WHERE channel_id = ${channelId} AND user_id = ${targetId}
        FOR UPDATE
      )
      UPDATE channels
      SET owner_id = target_member.user_id
      FROM target_member
      WHERE id = ${channelId};
    `)
    return (result.rowCount ?? 0) > 0
  } finally {
    done()
  }
}

/**
 * Attempts to add a user to a channel. Returns user channel entry if it was successfully added, or
 * `undefined` if the user reached the limit of joined channels.
 *
 * `invitedBy` is the creator of the invite link the user joined through, if they joined through one.
 */
export async function addUserToChannel(
  userId: SbUserId,
  channelId: SbChannelId,
  withClient?: DbClient,
  invitedBy?: SbUserId,
): Promise<UserChannelEntry | undefined> {
  const { client, done } = await db(withClient)
  try {
    const result = await client.query<DbUserChannelEntry>(sql`
      INSERT INTO channel_users (user_id, channel_id, join_date, invited_by)
      SELECT ${userId}, ${channelId}, CURRENT_TIMESTAMP AT TIME ZONE 'UTC', ${invitedBy ?? null}
      WHERE (
        SELECT COUNT(*)
        FROM channel_users cu
        INNER JOIN channels c ON cu.channel_id = c.id
        WHERE cu.user_id = ${userId} AND c.official = false
      ) < ${MAXIMUM_JOINED_CHANNELS}
      RETURNING *;
    `)

    return result.rows.length > 0 ? convertUserChannelEntryFromDb(result.rows[0]) : undefined
  } finally {
    done()
  }
}

export interface BaseMessageData {
  readonly type: ServerChatMessageType
}

export interface TextMessageData extends BaseMessageData {
  type: typeof ServerChatMessageType.TextMessage
  /**
   * A processed contents of the text message, where all user and channel mentions are replaced
   * with a custom piece of markup.
   */
  text: string
  /**
   * An array of user IDs that were mentioned in the text message. Will be `undefined` if there were
   * no users mentioned in this message.
   */
  mentions?: SbUserId[]
  /**
   * An array of channel IDs that were mentioned in the text message. Will be `undefined` if there
   * were no channels mentioned in this message.
   */
  channelMentions?: SbChannelId[]
  /**
   * Present and `true` for an action line the user sent with `/me`, which renders as
   * `* Name action` instead of `Name: text`. Never stored as `false`.
   */
  emote?: boolean
  /**
   * Present on an action line announcing something the server settled for the user (a roll, a coin
   * flip, an 8-ball answer, a unit quote). Only the server puts it there; the message endpoints
   * refuse it.
   */
  outcome?: RolledOutcome
}

export interface JoinChannelData extends BaseMessageData {
  type: typeof ServerChatMessageType.JoinChannel
}

export type ChatMessageData = TextMessageData | JoinChannelData

export interface ChatMessage {
  msgId: string
  userId: SbUserId
  channelId: SbChannelId
  sent: Date
  data: ChatMessageData
}

type DbChatMessage = Dbify<ChatMessage>

export async function addMessageToChannel<T extends ChatMessageData>(
  userId: SbUserId,
  channelId: SbChannelId,
  messageData: T,
  client?: DbClient,
): Promise<ChatMessage & { data: T }> {
  const doIt = async (client: DbClient) => {
    const result = await client.query<DbChatMessage>(sql`
      INSERT INTO channel_messages (user_id, channel_id, sent, data)
      SELECT ${userId}, ${channelId},
        CURRENT_TIMESTAMP AT TIME ZONE 'UTC', ${messageData}
      WHERE EXISTS (
        SELECT 1 FROM channel_users WHERE user_id = ${userId} AND channel_id = ${channelId}
      )
      RETURNING id AS msg_id, user_id, channel_id, sent, data;
    `)
    if (result.rows.length < 1) {
      throw new Error('No rows returned')
    }

    const row = result.rows[0]
    return {
      msgId: row.msg_id,
      userId: row.user_id,
      channelId: row.channel_id,
      sent: row.sent,
      data: row.data as T,
    }
  }

  if (client) {
    return doIt(client)
  } else {
    const { client, done } = await db()
    try {
      return doIt(client)
    } finally {
      done()
    }
  }
}

/**
 * Where to start a page of message history from, and in which direction to read: `newest` gets
 * the most recent page with no time bound, `before`/`after` get a page strictly older/newer than
 * `date`, and `around` gets messages from both sides of `date`, weighted toward the newer side
 * (inclusive on the newer side).
 */
export type HistoryCursor = { kind: 'newest' } | { kind: 'before' | 'after' | 'around'; date: Date }

/**
 * A page of channel messages, along with whether messages exist beyond either edge of the
 * returned window (evaluated at query time via a `limit`+1 probe row per edge).
 */
export interface ChannelMessagePage {
  /** Messages in the page, ordered oldest to newest. */
  messages: ChatMessage[]
  /** Whether messages older than the returned window exist. */
  hasMoreBefore: boolean
  /** Whether messages newer than the returned window exist. */
  hasMoreAfter: boolean
}

function convertChatMessageRow(row: DbChatMessage): ChatMessage {
  return {
    msgId: row.msg_id,
    userId: row.user_id,
    channelId: row.channel_id,
    sent: row.sent,
    data: row.data,
  }
}

export async function getMessagesForChannel(
  channelId: SbChannelId,
  limit = 50,
  cursor: HistoryCursor = { kind: 'newest' },
): Promise<ChannelMessagePage> {
  const { client, done } = await db()

  try {
    switch (cursor.kind) {
      case 'newest':
      case 'before': {
        let query = sql`
          SELECT m.id AS msg_id, m.user_id, m.channel_id, m.sent, m.data
          FROM channel_messages m
          WHERE m.channel_id = ${channelId}
        `
        if (cursor.kind === 'before') {
          query = query.append(sql` AND m.sent < ${cursor.date}`)
        }
        query = query.append(sql`
          ORDER BY m.sent DESC
          LIMIT ${limit + 1};
        `)

        const result = await client.query<DbChatMessage>(query)
        // A `limit`+1'th row means messages older than the page exist; it's dropped below rather
        // than returned.
        const hasMoreBefore = result.rows.length > limit
        const rows = hasMoreBefore ? result.rows.slice(0, limit) : result.rows

        return {
          messages: rows.map(convertChatMessageRow).reverse(),
          hasMoreBefore,
          hasMoreAfter: cursor.kind === 'before',
        }
      }

      case 'after': {
        // The cursor names a message the caller already has, but arrives as epoch milliseconds
        // while `sent` keeps microseconds, so that message usually comes back at the head of the
        // page. The client drops it as a duplicate. Starting the page a millisecond later instead
        // would skip any message stored later within the cursor's millisecond, which is worse than
        // a duplicate.
        const result = await client.query<DbChatMessage>(sql`
          SELECT m.id AS msg_id, m.user_id, m.channel_id, m.sent, m.data
          FROM channel_messages m
          WHERE m.channel_id = ${channelId} AND m.sent > ${cursor.date}
          ORDER BY m.sent ASC
          LIMIT ${limit + 1};
        `)
        // Ascending scan, so the extra probe row (if present) is the newest of the batch.
        const hasMoreAfter = result.rows.length > limit
        const rows = hasMoreAfter ? result.rows.slice(0, limit) : result.rows

        return {
          messages: rows.map(convertChatMessageRow),
          hasMoreBefore: true,
          hasMoreAfter,
        }
      }

      case 'around': {
        // An around window is used to place the message at `date` near the top of a viewport, so
        // most of the window belongs to what renders below it: too little content below the
        // target leaves the viewport unable to scroll down to the position.
        const beforeLimit = Math.floor(limit / 3)
        const afterLimit = limit - beforeLimit
        // `is_before` lets the two halves be told apart in JS without comparing timestamps
        // against `cursor.date` there (the DB's microsecond-precision `sent` loses precision when
        // parsed into a JS `Date`, so that comparison has to stay server-side). Each half keeps
        // its own scan order in the output (`is_before DESC` groups before-half rows first, each
        // half internally ascending by `sent`), so the probe row for each half is always at a
        // fixed end: the before-half's oldest row, or the after-half's newest row.
        const result = await client.query<DbChatMessage & { is_before: boolean }>(sql`
          WITH before_half AS (
            SELECT m.id AS msg_id, m.user_id, m.channel_id, m.sent, m.data
            FROM channel_messages m
            WHERE m.channel_id = ${channelId} AND m.sent < ${cursor.date}
            ORDER BY m.sent DESC
            LIMIT ${beforeLimit + 1}
          ), after_half AS (
            SELECT m.id AS msg_id, m.user_id, m.channel_id, m.sent, m.data
            FROM channel_messages m
            WHERE m.channel_id = ${channelId} AND m.sent >= ${cursor.date}
            ORDER BY m.sent ASC
            LIMIT ${afterLimit + 1}
          )
          SELECT *, TRUE AS is_before FROM before_half
          UNION ALL
          SELECT *, FALSE AS is_before FROM after_half
          ORDER BY is_before DESC, sent ASC;
        `)

        const beforeRows = result.rows.filter(row => row.is_before)
        const afterRows = result.rows.filter(row => !row.is_before)
        const hasMoreBefore = beforeRows.length > beforeLimit
        const hasMoreAfter = afterRows.length > afterLimit
        // Both halves are already in ascending order (see the query comment above), so the probe
        // sits at a known end: the before-half's first (oldest) row, or the after-half's last
        // (newest) row.
        const trimmedBefore = hasMoreBefore ? beforeRows.slice(1) : beforeRows
        const trimmedAfter = hasMoreAfter ? afterRows.slice(0, -1) : afterRows

        return {
          messages: [...trimmedBefore, ...trimmedAfter].map(convertChatMessageRow),
          hasMoreBefore,
          hasMoreAfter,
        }
      }

      default:
        return assertUnreachable(cursor)
    }
  } finally {
    done()
  }
}

/** What a deleted channel message was. */
export interface DeletedChannelMessage {
  userId: SbUserId
  sent: Date
  data: ChatMessageData
}

/**
 * Deletes a message from a channel, returning what the message was, or `undefined` if it doesn't
 * exist in the channel.
 */
export async function deleteChannelMessage(
  messageId: string,
  channelId: SbChannelId,
  withClient?: DbClient,
): Promise<DeletedChannelMessage | undefined> {
  const { client, done } = await db(withClient)
  try {
    const result = await client.query<Dbify<DeletedChannelMessage>>(sql`
      DELETE FROM channel_messages
      WHERE id = ${messageId} AND channel_id = ${channelId}
      RETURNING user_id, sent, data;
    `)
    const row = result.rows[0]
    return row ? { userId: row.user_id, sent: row.sent, data: row.data } : undefined
  } finally {
    done()
  }
}

/**
 * Returns when a channel message was sent, or `undefined` if it doesn't exist in the channel
 * (deleted, never existed, or belongs to a different channel).
 */
export async function getChannelMessageSentTime(
  channelId: SbChannelId,
  messageId: string,
  withClient?: DbClient,
): Promise<Date | undefined> {
  const { client, done } = await db(withClient)
  try {
    const result = await client.query<{ sent: Date }>(sql`
      SELECT sent
      FROM channel_messages
      WHERE id = ${messageId} AND channel_id = ${channelId};
    `)
    return result.rows[0]?.sent
  } finally {
    done()
  }
}

export interface ChannelMessageAuthor {
  userId: SbUserId
  messageType: ServerChatMessageType
}

/**
 * Returns the author of a message and the kind of message it is, or `undefined` if the message
 * doesn't exist in the given channel.
 */
export async function getChannelMessageAuthor(
  channelId: SbChannelId,
  messageId: string,
  withClient?: DbClient,
): Promise<ChannelMessageAuthor | undefined> {
  const { client, done } = await db(withClient)
  try {
    const result = await client.query<
      Dbify<{ userId: SbUserId; messageType: ServerChatMessageType }>
    >(sql`
      SELECT user_id, data->>'type' AS message_type
      FROM channel_messages
      WHERE id = ${messageId} AND channel_id = ${channelId};
    `)
    const row = result.rows[0]
    return row ? { userId: row.user_id, messageType: row.message_type } : undefined
  } finally {
    done()
  }
}

export interface LeaveChannelResult {
  /**
   * Whether the user's channel membership was actually removed. `false` when they were no longer
   * in the channel, e.g. because a concurrent request already removed them.
   */
  userWasRemoved: boolean
  /**
   * The ID of a user that was selected as a new owner of the channel, or `undefined` if the channel
   * ownership has been left unchanged.
   */
  newOwnerId?: SbUserId
}

/**
 * Removes a user from a channel. A non-official channel left with no members is deleted, and if the
 * user owned the channel, its ownership passes to one of the remaining members.
 *
 * Runs on `withClient` when given, which must be in a transaction. Otherwise it runs in a
 * transaction of its own.
 */
export async function removeUserFromChannel(
  userId: SbUserId,
  channelId: SbChannelId,
  withClient?: DbClient,
): Promise<LeaveChannelResult> {
  return withClient
    ? removeUserFromChannelWith(withClient, userId, channelId)
    : transact(client => removeUserFromChannelWith(client, userId, channelId))
}

async function removeUserFromChannelWith(
  client: DbClient,
  userId: SbUserId,
  channelId: SbChannelId,
): Promise<LeaveChannelResult> {
  const deleteUserResult = await client.query(sql`
    DELETE FROM channel_users
    WHERE user_id = ${userId} AND channel_id = ${channelId};
  `)
  if (!deleteUserResult.rowCount) {
    // The user's membership was already removed by a concurrent request; nothing left for us
    // to do here
    return { userWasRemoved: false }
  }

  // NOTE(2Pac): Only non-official channels are deleted when everyone leaves
  const deleteChannelResult = await client.query(sql`
    DELETE FROM channels
    WHERE id = ${channelId} AND official = false AND
      NOT EXISTS (SELECT 1 FROM channel_users WHERE channel_id = ${channelId});
  `)
  if (deleteChannelResult.rowCount) {
    // Channel was deleted; meaning there is no one left in it so there is no one to transfer the
    // ownership to
    return { userWasRemoved: true }
  }

  const channelResult = await client.query<DbChannel>(sql`
    SELECT *
    FROM channels
    WHERE id = ${channelId};
  `)
  if (channelResult.rows[0]?.owner_id !== userId) {
    // The leaving user was not the owner, so there's no reason to transfer ownership to anyone
    // (this also covers the channel row being missing, which shouldn't normally happen)
    return { userWasRemoved: true }
  } else if (channelResult.rows[0].official) {
    // Don't transfer ownership in "official" channels
    return { userWasRemoved: true }
  }

  // Transfer ownership to the user who has joined the channel earliest and has any of the
  // permissions in the following order:
  //   - `edit_permissions`
  //   - `ban`
  //   - `kick`
  // If there's no such user, then the user who has joined the channel earliest is chosen.
  const newOwnerResult = await client.query<{ owner_id: SbUserId }>(sql`
    WITH own AS (
      SELECT user_id
      FROM channel_users
      WHERE channel_id = ${channelId}
      ORDER BY
        edit_permissions DESC,
        ban DESC,
        kick DESC,
        join_date
      LIMIT 1
    )
    UPDATE channels
    SET owner_id = own.user_id
    FROM own
    WHERE id = ${channelId}
    RETURNING owner_id;
  `)
  if (newOwnerResult.rows.length < 1) {
    // This would mean that the channel has no users left at all which would be very odd indeed
    throw new Error('No rows returned')
  }

  return { userWasRemoved: true, newOwnerId: newOwnerResult.rows[0].owner_id }
}

/**
 * Removes every member from a channel, returning the IDs of the users that were removed. Unlike
 * `removeUserFromChannel`, this never deletes the channel or hands its ownership to anyone.
 */
export async function removeAllUsersFromChannel(
  channelId: SbChannelId,
  withClient?: DbClient,
): Promise<SbUserId[]> {
  const { client, done } = await db(withClient)
  try {
    const result = await client.query<{ user_id: SbUserId }>(sql`
      DELETE FROM channel_users
      WHERE channel_id = ${channelId}
      RETURNING user_id;
    `)
    return result.rows.map(row => row.user_id)
  } finally {
    done()
  }
}

/**
 * Deletes a channel along with its messages and bans. Its members must have been removed first.
 * Returns whether the channel existed.
 */
export async function deleteChannel(
  channelId: SbChannelId,
  withClient?: DbClient,
): Promise<boolean> {
  const { client, done } = await db(withClient)
  try {
    const result = await client.query(sql`
      DELETE FROM channels
      WHERE id = ${channelId};
    `)
    return !!result.rowCount
  } finally {
    done()
  }
}

export async function updateUserPreferences(
  channelId: SbChannelId,
  userId: SbUserId,
  updates: Patch<ChannelPreferences>,
  withClient?: DbClient,
) {
  const updateEntries = Object.entries(updates).filter(([_, value]) => value !== undefined)
  if (!updateEntries.length) {
    throw new Error('No columns updated')
  }

  const { client, done } = await db(withClient)
  try {
    const query = sql`
      UPDATE channel_users
      SET
      ${sqlConcat(
        ', ',
        updateEntries.map(([_key, value]) => {
          const key = _key as keyof typeof updates

          switch (key) {
            case 'hideBanner':
              return sql`hide_banner = ${value}`

            case 'notificationLevel':
              return sql`notification_level = ${value}`

            case 'muted':
              return sql`muted = ${value}`

            case 'unreadOnJoinLeave':
              return sql`unread_on_join_leave = ${value}`

            case 'hideJoinLeave':
              return sql`hide_join_leave = ${value}`

            default:
              return assertUnreachable(key)
          }
        }),
      )}
      WHERE channel_id = ${channelId} AND user_id = ${userId}
      RETURNING *
    `

    const result = await client.query<DbUserChannelEntry>(query)
    return convertUserChannelEntryFromDb(result.rows[0])
  } finally {
    done()
  }
}

export async function updateUserPermissions(
  channelId: SbChannelId,
  userId: SbUserId,
  perms: ChannelPermissions,
  withClient?: DbClient,
) {
  const { client, done } = await db(withClient)
  try {
    await client.query(sql`
      UPDATE channel_users
      SET
        kick = ${perms.kick},
        ban = ${perms.ban},
        edit_permissions = ${perms.editPermissions}
      WHERE channel_id = ${channelId} AND user_id = ${userId};
    `)
  } finally {
    done()
  }
}

/**
 * Advances a user's read position in a channel to `lastReadTime`. The update is monotonic (never
 * moves the stored position backward) so a stale report from one device can't clobber a newer
 * position recorded by another, clamped above by `now()` so a client can't push the position into
 * the future, and floored at the member's `join_date` so a first report from a client that has
 * scrolled far back can't park the position before the member existed in the channel (which would
 * make the unread and mention subqueries scan history the member never had). `join_date` stores
 * naive UTC wall time, so it's converted before being compared against the `timestamptz` read
 * position. A silent no-op if the user isn't (or is no longer) a member of the channel.
 *
 * Returns the resulting stored read position, or `undefined` if the user isn't a member of the
 * channel (nothing to update).
 */
export async function updateLastReadTime(
  userId: SbUserId,
  channelId: SbChannelId,
  lastReadTime: Date,
  withClient?: DbClient,
): Promise<Date | undefined> {
  const { client, done } = await db(withClient)
  try {
    const result = await client.query<{ last_read_time: Date }>(sql`
      UPDATE channel_users
      SET last_read_time = GREATEST(
        COALESCE(last_read_time, '-infinity'::timestamptz),
        join_date AT TIME ZONE 'UTC',
        LEAST(${lastReadTime}, now())
      )
      WHERE user_id = ${userId} AND channel_id = ${channelId}
      RETURNING last_read_time;
    `)
    return result.rows[0]?.last_read_time
  } finally {
    done()
  }
}

/**
 * A joined channel's unread state for a user, as returned by `getUnreadChannelInfo`.
 */
export interface UnreadChannelInfo {
  channelId: SbChannelId
  /**
   * The time of the newest message counting toward the channel's unreadness. Always set: a channel
   * with no such message isn't returned at all.
   */
  latestUnreadTime: Date
  /**
   * The time of the newest unread message that mentions the user and wasn't sent by someone
   * they've blocked, or `undefined` if none of the channel's unread messages mention them.
   */
  latestMentionTime: Date | undefined
}

/**
 * Returns unread state for each of a user's joined channels that has a text message sent by
 * someone else after their last recorded read position in that channel. When no read position has
 * been recorded yet, messages sent by others at or after the member's `join_date` count as unread
 * instead, mirroring the whisper query's `start_date` fallback. Only text messages count,
 * mirroring the client's own `makeUnread` flag: join/leave/moderation events never mark a channel
 * unread. A single set-based query over all of the user's channels, rather than one query per
 * channel. `sent` columns store naive UTC wall time (see the
 * timestamp parser setup in `server/lib/db`), so the read position is converted to naive UTC for
 * the comparison instead of being left to the connection's session time zone. The comparison works
 * at millisecond granularity (`sent >= read + 1ms` rather than `sent > read`): read positions
 * arrive as epoch milliseconds while `sent` keeps microseconds, so a full-precision strict
 * comparison would leave the newest message permanently unread.
 *
 * What's returned per channel is how far the unread run reaches rather than the bare fact that it
 * exists, because a client that has loaded no messages has nothing else to measure a read position
 * against: it's the difference between a read position that covers the whole backlog and one that
 * covers part of it.
 *
 * Alongside the unread extent itself, this also computes the time of the newest unread message
 * that mentions the user, ignoring mentions from users they've blocked (the live client applies the
 * same block check before treating an incoming mention as urgent, so the seeded state has to agree
 * with it). That subquery is served by the partial `channel_messages_mentions_idx` index, which
 * only covers rows whose `data` has a `mentions` key; the `m.data ? 'mentions'` predicate below has
 * to stay in sync with that index's `WHERE` clause for the index to actually get used.
 */
export async function getUnreadChannelInfo(userId: SbUserId): Promise<UnreadChannelInfo[]> {
  const { client, done } = await db()
  try {
    const result = await client.query<{
      channel_id: SbChannelId
      latest_unread_time: Date
      latest_mention_time: Date | null
    }>(sql`
      SELECT cu.channel_id, unread.latest_unread_time, (
        SELECT MAX(m.sent)
        FROM channel_messages m
        WHERE m.channel_id = cu.channel_id
          AND m.user_id != cu.user_id
          AND m.sent >= COALESCE(
            (cu.last_read_time AT TIME ZONE 'UTC') + interval '1 millisecond',
            cu.join_date
          )
          AND m.data ? 'mentions'
          AND m.data->'mentions' @> to_jsonb(cu.user_id)
          AND NOT EXISTS (
            SELECT 1 FROM user_relationships r
            WHERE r.user_low = LEAST(cu.user_id, m.user_id)
              AND r.user_high = GREATEST(cu.user_id, m.user_id)
              AND (r.kind = ${MutualKind.BlockBoth}
                OR (cu.user_id < m.user_id AND r.kind = ${MutualKind.BlockLowToHigh})
                OR (cu.user_id > m.user_id AND r.kind = ${MutualKind.BlockHighToLow}))
          )
      ) AS latest_mention_time
      FROM channel_users cu
      CROSS JOIN LATERAL (
        SELECT MAX(m.sent) AS latest_unread_time
        FROM channel_messages m
        WHERE m.channel_id = cu.channel_id
          AND m.user_id != cu.user_id
          AND m.sent >= COALESCE(
            (cu.last_read_time AT TIME ZONE 'UTC') + interval '1 millisecond',
            cu.join_date
          )
          AND m.data ->> 'type' = ${ServerChatMessageType.TextMessage}
      ) unread
      WHERE cu.user_id = ${userId}
        AND unread.latest_unread_time IS NOT NULL
    `)
    return result.rows.map(row => ({
      channelId: row.channel_id,
      latestUnreadTime: row.latest_unread_time,
      latestMentionTime: row.latest_mention_time ?? undefined,
    }))
  } finally {
    done()
  }
}

export async function countBannedIdentifiersForChannel(
  {
    channelId,
    targetId,
  }: {
    channelId: SbChannelId
    targetId: SbUserId
  },
  withClient?: DbClient,
): Promise<number> {
  const { client, done } = await db(withClient)

  try {
    const result = await client.query<{ matches: string }>(sql`
      SELECT COUNT(DISTINCT identifier_type) as "matches"
      FROM channel_identifier_bans cib
      WHERE cib.channel_id = ${channelId}
      AND (cib.identifier_type, cib.identifier_hash) IN (
        SELECT identifier_type, identifier_hash
        FROM user_identifiers ui
        WHERE ui.user_id = ${targetId}
      )
      AND cib.identifier_type != 0
    `)

    return result.rows.length > 0 ? Number(result.rows[0].matches) : 0
  } finally {
    done()
  }
}

export async function banUserFromChannel(
  {
    channelId,
    moderatorId,
    targetId,
    reason,
    automated = false,
    connectedUsers = [],
  }: MergeExclusive<
    {
      channelId: SbChannelId
      moderatorId?: SbUserId
      targetId: SbUserId
      reason?: string
    },
    {
      channelId: SbChannelId
      moderatorId?: SbUserId
      targetId: SbUserId
      automated: boolean
      connectedUsers: SbUserId[]
    }
  >,
  withClient?: DbClient,
): Promise<void> {
  const { client, done } = await db(withClient)
  try {
    if (automated && connectedUsers.length > 0) {
      await client.query(sql`
        WITH rc AS (
          SELECT reason, MIN(ban_time) AS date, COUNT(*) AS reason_count
          FROM channel_bans
          WHERE channel_id = ${channelId} AND user_id = ANY(${connectedUsers})
          GROUP BY reason
          ORDER BY reason_count DESC, date DESC
          LIMIT 1
        )
        INSERT INTO channel_bans (user_id, channel_id, ban_time, banned_by, reason, automated)
        SELECT ${targetId}, ${channelId}, ${new Date()}, ${moderatorId}, rc.reason, ${automated}
        FROM rc;
      `)
    } else {
      await client.query(sql`
        INSERT INTO channel_bans (user_id, channel_id, ban_time, banned_by, reason, automated)
        VALUES (${targetId}, ${channelId}, ${new Date()}, ${moderatorId}, ${reason}, ${automated});
      `)
    }
  } finally {
    done()
  }
}

export async function banAllIdentifiersFromChannel(
  {
    channelId,
    targetId,
    timeBanned = new Date(),
  }: {
    channelId: SbChannelId
    targetId: SbUserId
    timeBanned?: Date
  },
  withClient?: DbClient,
): Promise<void> {
  const { client, done } = await db(withClient)

  try {
    await client.query(sql`
      INSERT INTO channel_identifier_bans (
        channel_id, identifier_type, identifier_hash, time_banned, first_user_id
      )
      SELECT
        ${channelId} AS "channel_id",
        identifier_type,
        identifier_hash,
        ${timeBanned} AS "time_banned",
        user_id
      FROM user_identifiers
      WHERE user_id = ${targetId}
        AND identifier_type != 0
      ON CONFLICT (channel_id, identifier_type, identifier_hash)
      DO NOTHING
    `)
  } finally {
    done()
  }
}

export async function isUserBannedFromChannel(
  channelId: SbChannelId,
  userId: SbUserId,
  withClient?: DbClient,
): Promise<boolean> {
  const { client, done } = await db(withClient)
  try {
    const result = await client.query(sql`
      SELECT 1 FROM channel_bans
      WHERE user_id = ${userId} AND channel_id = ${channelId};
    `)
    return !!result.rows.length
  } finally {
    done()
  }
}

type DbChannelBanEntry = Dbify<ChannelBanEntry>

function convertChannelBanEntryFromDb(props: DbChannelBanEntry): ChannelBanEntry {
  return {
    userId: props.user_id,
    channelId: props.channel_id,
    banTime: props.ban_time,
    bannedBy: props.banned_by ?? undefined,
    reason: props.reason ?? undefined,
    automated: props.automated,
  }
}

/**
 * Gets a list of active bans for a particular channel, optionally filtered by a search string
 * matched against the banned user's name. The list is ordered by ban time, most recent first, with
 * user ID as a stable tiebreaker so paginated results don't shift.
 */
export async function getChannelBans(
  {
    channelId,
    searchStr,
    limit,
    offset,
  }: {
    channelId: SbChannelId
    searchStr?: string
    limit: number
    offset: number
  },
  withClient?: DbClient,
): Promise<ChannelBanEntry[]> {
  const { client, done } = await db(withClient)
  try {
    let query = sql`
      SELECT cb.*
      FROM channel_bans cb
      INNER JOIN users u ON cb.user_id = u.id
      WHERE cb.channel_id = ${channelId}
    `

    if (searchStr) {
      query = query.append(sql` AND u.name ILIKE ${`%${escapeSearchString(searchStr)}%`}`)
    }

    query = query.append(sql`
      ORDER BY cb.ban_time DESC, cb.user_id ASC
      LIMIT ${limit}
      OFFSET ${offset}
    `)

    const result = await client.query<DbChannelBanEntry>(query)

    return result.rows.map(row => convertChannelBanEntryFromDb(row))
  } finally {
    done()
  }
}

/** What a removed channel ban was. */
export interface RemovedChannelBan {
  /** Who made the ban. Absent for an automated ban, or once their account has been deleted. */
  bannedBy?: SbUserId
  reason?: string
  banTime: Date
}

/**
 * Removes an active ban for a user in a particular channel, if one exists. Returns what the removed
 * ban was, or `undefined` if the user wasn't banned.
 */
export async function unbanUserFromChannel(
  {
    channelId,
    targetId,
  }: {
    channelId: SbChannelId
    targetId: SbUserId
  },
  withClient?: DbClient,
): Promise<RemovedChannelBan | undefined> {
  const { client, done } = await db(withClient)
  try {
    const result = await client.query<Dbify<RemovedChannelBan>>(sql`
      DELETE FROM channel_bans
      WHERE channel_id = ${channelId} AND user_id = ${targetId}
      RETURNING banned_by, reason, ban_time;
    `)
    const row = result.rows[0]
    return row
      ? {
          bannedBy: row.banned_by ?? undefined,
          reason: row.reason ?? undefined,
          banTime: row.ban_time,
        }
      : undefined
  } finally {
    done()
  }
}

/**
 * Removes any identifier bans recorded in a channel that match the target user's current
 * identifiers, either because the user themselves was the one originally banned by identifier, or
 * because one of their current identifiers matches a hash that was banned for someone else.
 *
 * Ban evasion detection re-bans a joining user whenever their current identifiers match ones
 * previously banned in the channel (see `banUserFromChannelIfNeeded`/
 * `countBannedIdentifiersForChannel`). Without clearing the matching identifier bans here, an
 * unbanned user would be immediately re-banned by that check the next time they try to join.
 *
 * Deleting a hash shared with a different banned user (e.g. accounts behind the same IP) means
 * that user's future alts match fewer banned identifiers, but that's the accepted tradeoff: any
 * hash the unbanned user currently carries has to be cleared for the unban to take effect at all,
 * and two users sharing enough identifiers to matter are effectively the same machine, which is
 * exactly what the moderator chose to let back in.
 */
export async function removeBannedIdentifiersFromChannel(
  {
    channelId,
    targetId,
  }: {
    channelId: SbChannelId
    targetId: SbUserId
  },
  withClient?: DbClient,
): Promise<void> {
  const { client, done } = await db(withClient)
  try {
    await client.query(sql`
      DELETE FROM channel_identifier_bans
      WHERE channel_id = ${channelId}
      AND (
        first_user_id = ${targetId}
        OR (identifier_type, identifier_hash) IN (
          SELECT identifier_type, identifier_hash
          FROM user_identifiers
          WHERE user_id = ${targetId}
        )
      );
    `)
  } finally {
    done()
  }
}

/**
 * Returns a chat channel with the matching ID if it exists. With `forUpdate`, the channel's row
 * stays locked until the surrounding transaction ends, which keeps it from being closed or deleted
 * in the meantime.
 */
export async function getChannelInfo(
  channelId: SbChannelId,
  withClient?: DbClient,
  { forUpdate = false }: { forUpdate?: boolean } = {},
): Promise<FullChannelInfo | undefined> {
  const { client, done } = await db(withClient)
  try {
    const result = await client.query<DbChannel>(
      forUpdate
        ? sql`
            SELECT *
            FROM channels
            WHERE id = ${channelId}
            FOR NO KEY UPDATE;
          `
        : sql`
            SELECT *
            FROM channels
            WHERE id = ${channelId};
          `,
    )

    return result.rows.length ? convertChannelFromDb(result.rows[0]) : undefined
  } finally {
    done()
  }
}

/**
 * Returns the data for all channels with the specified IDs. If a channel cannot be found it will
 * not be included in the result. The order of the result is not guaranteed.
 */
export async function getChannelInfos(
  channelIds: SbChannelId[],
  withClient?: DbClient,
): Promise<FullChannelInfo[]> {
  const { client, done } = await db(withClient)
  try {
    const result = await client.query<DbChannel>(sql`
      SELECT *
      FROM channels
      WHERE id = ANY(${channelIds});
    `)

    return result.rows.map(row => convertChannelFromDb(row))
  } finally {
    done()
  }
}

/** Returns a chat channel with the matching name if it exists. */
export async function findChannelByName(
  channelName: string,
  withClient?: DbClient,
): Promise<FullChannelInfo | undefined> {
  const { client, done } = await db(withClient)
  try {
    const result = await client.query<DbChannel>(sql`
      SELECT *
      FROM channels
      WHERE name = ${channelName};
    `)

    return result.rows.length > 0 ? convertChannelFromDb(result.rows[0]) : undefined
  } finally {
    done()
  }
}

/**
 * Returns the data for all channels with the specified names. If a channel cannot be found it will
 * not be included in the result. The order of the result is not guaranteed.
 */
export async function findChannelsByName(
  names: string[],
  withClient?: DbClient,
): Promise<FullChannelInfo[]> {
  const { client, done } = await db(withClient)
  try {
    const result = await client.query<DbChannel>(sql`
      SELECT *
      FROM channels
      WHERE name = ANY (${names});
    `)

    return result.rows.map(row => convertChannelFromDb(row))
  } finally {
    done()
  }
}

/**
 * Returns a list of chat channels, optionally filtered by a `searchStr`. Private channels are only
 * included for their members (`userId`), and closed channels for nobody, unless `includePrivate`
 * is set. This is done
 * before paging so that `offset` and `limit` count only the channels the requester may see.
 */
export async function searchChannels(
  {
    userId,
    includePrivate,
    limit,
    offset,
    searchStr,
  }: {
    userId: SbUserId
    includePrivate: boolean
    limit: number
    offset: number
    searchStr?: string
  },
  withClient?: DbClient,
): Promise<FullChannelInfo[]> {
  const { client, done } = await db(withClient)
  try {
    let query = sql`
      SELECT c.*
      FROM channels c
      WHERE TRUE
    `

    if (searchStr) {
      query = query.append(sql` AND c.name ILIKE ${`%${escapeSearchString(searchStr)}%`}`)
    }
    if (!includePrivate) {
      query = query.append(sql`
        AND NOT c.closed
        AND (
          NOT c.private OR EXISTS (
            SELECT 1 FROM channel_users cu WHERE cu.channel_id = c.id AND cu.user_id = ${userId}
          )
        )
      `)
    }

    query = query.append(sql`
      ORDER BY user_count DESC, name
      LIMIT ${limit}
      OFFSET ${offset}
    `)

    const result = await client.query<DbChannel & { joined: boolean }>(query)

    return result.rows.map(row => convertChannelFromDb(row))
  } finally {
    done()
  }
}

/**
 * Returns the channels `ownerId` owns that anyone may see: not private, not closed and not official
 * (an official channel has no owner, but the check keeps one out even if a row says otherwise).
 * Ordered by member count, then name.
 */
export async function getChannelsOwnedBy(
  ownerId: SbUserId,
  withClient?: DbClient,
): Promise<ProfileChannel[]> {
  const { client, done } = await db(withClient)
  try {
    const result = await client.query<
      Pick<DbChannel, 'id' | 'name' | 'description' | 'banner_path' | 'badge_path' | 'user_count'>
    >(sql`
      SELECT id, name, description, banner_path, badge_path, user_count
      FROM channels
      WHERE owner_id = ${ownerId}
        AND NOT private
        AND NOT closed
        AND NOT official
      ORDER BY user_count DESC, name
      LIMIT ${MAXIMUM_JOINED_CHANNELS}
    `)

    return result.rows.map(row => ({
      id: row.id,
      name: row.name,
      description: row.description ?? undefined,
      bannerPath: row.banner_path ? getUrl(row.banner_path) : undefined,
      badgePath: row.badge_path ? getUrl(row.badge_path) : undefined,
      userCount: row.user_count,
    }))
  } finally {
    done()
  }
}
