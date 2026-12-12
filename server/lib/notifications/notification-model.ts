import { SetRequired } from 'type-fest'
import { SbChannelId } from '../../../common/chat'
import { SbLobbyId } from '../../../common/lobbies/sb-lobby-id'
import { MatchmakingBanReason } from '../../../common/matchmaking'
import {
  LeagueBanNotification,
  LeagueStartNotification,
  LeagueUnbanNotification,
  MatchmakingResultNotification,
  NotificationType,
} from '../../../common/notifications'
import { RestrictionKind, RestrictionReason } from '../../../common/users/restrictions'
import { SbUserId } from '../../../common/users/sb-user-id'
import db from '../db/index'
import { sql, sqlConcat, sqlRaw } from '../db/sql'
import transact from '../db/transaction'
import { Dbify } from '../db/types'

export interface BaseNotificationData {
  readonly type: NotificationType
}

type MakeSearchable<T extends BaseNotificationData> = SetRequired<
  Partial<T>,
  keyof BaseNotificationData
>

export type NotificationData =
  | PartyInviteNotificationData
  | FriendRequestNotificationData
  | FriendStartNotificationData
  | UserRestrictedNotificationData
  | LeagueBanNotificationData
  | LeagueUnbanNotificationData
  | LeagueStartNotificationData
  | ChannelKickNotificationData
  | ChannelBanNotificationData
  | ChannelUnbanNotificationData
  | ChannelClosedNotificationData
  | ChannelDeletedNotificationData
  | GameReportActionedNotificationData
  | GamePointsRefundedNotificationData
  | MatchmakingBanNotificationData
  | LobbyInviteNotificationData
  | MatchmakingResultNotificationData

export interface FriendRequestNotificationData extends BaseNotificationData {
  type: NotificationType.FriendRequest
  from: SbUserId
}

type FriendRequestSearchNotificationData = MakeSearchable<FriendRequestNotificationData>

export interface FriendStartNotificationData extends BaseNotificationData {
  type: NotificationType.FriendStart
  with: SbUserId
}

type FriendStartSearchNotificationData = MakeSearchable<FriendStartNotificationData>

export interface PartyInviteNotificationData extends BaseNotificationData {
  type: NotificationType.PartyInvite
  from: SbUserId
  partyId: string
}

type PartyInviteSearchNotificationData = MakeSearchable<PartyInviteNotificationData>

export interface UserRestrictedNotificationData extends BaseNotificationData {
  type: NotificationType.UserRestricted
  kind: RestrictionKind
  endTime: number
  reason?: RestrictionReason
}

type UserRestrictedSearchNotificationData = MakeSearchable<UserRestrictedNotificationData>

export interface LeagueBanNotificationData extends BaseNotificationData {
  type: NotificationType.LeagueBan
  leagueName: string
  leagueNameTranslations?: LeagueBanNotification['leagueNameTranslations']
}

type LeagueBanSearchNotificationData = MakeSearchable<LeagueBanNotificationData>

export interface LeagueUnbanNotificationData extends BaseNotificationData {
  type: NotificationType.LeagueUnban
  leagueName: string
  leagueNameTranslations?: LeagueUnbanNotification['leagueNameTranslations']
}

type LeagueUnbanSearchNotificationData = MakeSearchable<LeagueUnbanNotificationData>

export interface LeagueStartNotificationData extends BaseNotificationData {
  type: NotificationType.LeagueStart
  leagueName: string
  leagueNameTranslations?: LeagueStartNotification['leagueNameTranslations']
}

type LeagueStartSearchNotificationData = MakeSearchable<LeagueStartNotificationData>

export interface ChannelKickNotificationData extends BaseNotificationData {
  type: NotificationType.ChannelKick
  channelId: SbChannelId
  channelName: string
}

type ChannelKickSearchNotificationData = MakeSearchable<ChannelKickNotificationData>

export interface ChannelBanNotificationData extends BaseNotificationData {
  type: NotificationType.ChannelBan
  channelId: SbChannelId
  channelName: string
}

type ChannelBanSearchNotificationData = MakeSearchable<ChannelBanNotificationData>

export interface ChannelUnbanNotificationData extends BaseNotificationData {
  type: NotificationType.ChannelUnban
  channelId: SbChannelId
  channelName: string
}

type ChannelUnbanSearchNotificationData = MakeSearchable<ChannelUnbanNotificationData>

export interface ChannelClosedNotificationData extends BaseNotificationData {
  type: NotificationType.ChannelClosed
  channelId: SbChannelId
  channelName: string
}

type ChannelClosedSearchNotificationData = MakeSearchable<ChannelClosedNotificationData>

export interface ChannelDeletedNotificationData extends BaseNotificationData {
  type: NotificationType.ChannelDeleted
  channelId: SbChannelId
  channelName: string
}

type ChannelDeletedSearchNotificationData = MakeSearchable<ChannelDeletedNotificationData>

export interface GameReportActionedNotificationData extends BaseNotificationData {
  type: NotificationType.GameReportActioned
}

type GameReportActionedSearchNotificationData = MakeSearchable<GameReportActionedNotificationData>

export interface GamePointsRefundedNotificationData extends BaseNotificationData {
  type: NotificationType.GamePointsRefunded
  gameCount?: number
  culpritId?: SbUserId
}

type GamePointsRefundedSearchNotificationData = MakeSearchable<GamePointsRefundedNotificationData>

export interface MatchmakingBanNotificationData extends BaseNotificationData {
  type: NotificationType.MatchmakingBan
  bannedUntil?: number
  /** Why the ban or warning was issued. Absent for bans recorded without a reason. */
  reason?: MatchmakingBanReason
}

type MatchmakingBanSearchNotificationData = MakeSearchable<MatchmakingBanNotificationData>

export interface LobbyInviteNotificationData extends BaseNotificationData {
  type: NotificationType.LobbyInvite
  from: SbUserId
  lobbyId: SbLobbyId
}

type LobbyInviteSearchNotificationData = MakeSearchable<LobbyInviteNotificationData>

export interface MatchmakingResultNotificationData extends BaseNotificationData {
  type: NotificationType.MatchmakingResult
  gameId: MatchmakingResultNotification['gameId']
  matchmakingType: MatchmakingResultNotification['matchmakingType']
  mapName: MatchmakingResultNotification['mapName']
  outcome: MatchmakingResultNotification['outcome']
  pointsChange?: MatchmakingResultNotification['pointsChange']
}

type MatchmakingResultSearchNotificationData = MakeSearchable<MatchmakingResultNotificationData>

/**
 * Notification data type that can be used to retrieve notifications by.
 */
export type SearchNotificationData =
  | FriendRequestSearchNotificationData
  | FriendStartSearchNotificationData
  | PartyInviteSearchNotificationData
  | UserRestrictedSearchNotificationData
  | LeagueBanSearchNotificationData
  | LeagueUnbanSearchNotificationData
  | LeagueStartSearchNotificationData
  | ChannelKickSearchNotificationData
  | ChannelBanSearchNotificationData
  | ChannelUnbanSearchNotificationData
  | ChannelClosedSearchNotificationData
  | ChannelDeletedSearchNotificationData
  | GameReportActionedSearchNotificationData
  | GamePointsRefundedSearchNotificationData
  | MatchmakingBanSearchNotificationData
  | LobbyInviteSearchNotificationData
  | MatchmakingResultSearchNotificationData
  | Record<string, never>

export interface Notification {
  id: string
  userId: SbUserId
  read: boolean
  visible: boolean
  createdAt: Date
  data: NotificationData
}

type DbNotification = Dbify<Notification>

function fromDbNotification(result: Readonly<DbNotification>): Notification {
  return {
    id: result.id,
    userId: result.user_id,
    read: result.read,
    visible: result.visible,
    createdAt: result.created_at,
    data: result.data,
  }
}

/**
 * Retrieves the list of 100 visible notifications for a particular user by default, ordered by the
 * time they were created. Additionally, the notifications can be filtered by any of their data
 * properties.
 */
export async function retrieveNotifications({
  userId,
  data = {},
  visible = true,
  limit = 100,
}: {
  userId: SbUserId
  data?: SearchNotificationData
  visible?: boolean
  limit?: number
}): Promise<Notification[]> {
  const { client, done } = await db()
  try {
    const query = sql`
      SELECT id, user_id, read, visible, created_at, data
      FROM notifications
      WHERE user_id = ${userId} AND visible = ${visible}
      ${sqlRaw(Object.keys(data).length > 0 ? ' AND ' : '')}
      ${sqlConcat(
        ' AND ',
        Object.entries(data).map(([k, v]) => sql`data->>${k} = ${v}`),
      )}
      ORDER BY created_at DESC
      LIMIT ${limit};
    `

    const result = await client.query<DbNotification>(query)
    return result.rows.map(n => fromDbNotification(n))
  } finally {
    done()
  }
}

/**
 * Creates a new notification with the given data and persists it to the DB. Notifications are
 * created as unread, but visible by default.
 */
export async function addNotification({
  userId,
  data,
  createdAt = new Date(),
}: {
  userId: SbUserId
  data: NotificationData
  createdAt?: Date
}): Promise<Notification> {
  const { client, done } = await db()
  try {
    const result = await client.query<DbNotification>(sql`
      INSERT INTO notifications (user_id, created_at, data)
      VALUES (${userId}, ${createdAt}, ${data})
      RETURNING *;
    `)

    return fromDbNotification(result.rows[0])
  } finally {
    done()
  }
}

/**
 * Creates the same notification for each of `userIds` in a single statement and persists them to
 * the DB. Notifications are created as unread, but visible by default.
 */
export async function addNotificationForUsers({
  userIds,
  data,
  createdAt = new Date(),
}: {
  userIds: ReadonlyArray<SbUserId>
  data: NotificationData
  createdAt?: Date
}): Promise<Notification[]> {
  if (!userIds.length) {
    return []
  }

  const { client, done } = await db()
  try {
    const result = await client.query<DbNotification>(sql`
      INSERT INTO notifications (user_id, created_at, data)
      VALUES ${sqlConcat(
        ', ',
        userIds.map(userId => sql`(${userId}, ${createdAt}, ${data})`),
      )}
      RETURNING *;
    `)

    return result.rows.map(n => fromDbNotification(n))
  } finally {
    done()
  }
}

/**
 * Marks the given notification(s) for a particular user as read.
 */
export async function markRead(
  userId: SbUserId,
  notificationIds: ReadonlyArray<string>,
): Promise<void> {
  const { client, done } = await db()
  try {
    await client.query(sql`
      UPDATE notifications
      SET read = true
      WHERE user_id = ${userId} AND id = ANY(${notificationIds});
    `)
  } finally {
    done()
  }
}

/**
 * Marks all notifications before a given date for a particular user as not visible, i.e. cleared.
 */
export async function clearBefore(userId: SbUserId, date: Date): Promise<void> {
  const { client, done } = await db()
  try {
    await client.query(sql`
      UPDATE notifications
      SET visible = false
      WHERE user_id = ${userId} AND created_at <= ${date};
    `)
  } finally {
    done()
  }
}

/**
 * Marks the given notification for a particular user as not visible, i.e. cleared.
 */
export async function clearById(userId: SbUserId, notificationId: string): Promise<void> {
  const { client, done } = await db()
  try {
    await client.query(sql`
      UPDATE notifications
      SET visible = false
      WHERE user_id = ${userId} AND id = ${notificationId};
    `)
  } finally {
    done()
  }
}

/**
 * Marks every visible notification matching the given data as not visible, for every user, and
 * returns which ones were cleared so their owners' clients can be updated.
 */
export async function clearMatching(
  data: SearchNotificationData,
): Promise<Array<{ id: string; userId: SbUserId }>> {
  const criteria = Object.entries(data).map(([k, v]) => sql`data->>${k} = ${v}`)
  if (!criteria.length) {
    throw new Error('clearMatching requires at least one data property to match on')
  }

  const { client, done } = await db()
  try {
    const result = await client.query<{ id: string; user_id: SbUserId }>(sql`
      UPDATE notifications
      SET visible = false
      WHERE visible = true AND ${sqlConcat(' AND ', criteria)}
      RETURNING id, user_id;
    `)
    return result.rows.map(row => ({ id: row.id, userId: row.user_id }))
  } finally {
    done()
  }
}

/**
 * Marks every visible friend request notification sent by a deleted account as not visible, for
 * every user, and returns which ones were cleared so their owners' clients can be updated. The
 * sender is compared as text because the `from` property of other kinds of notification may hold
 * values that aren't user IDs.
 */
export async function clearFriendRequestsFromDeletedAccounts(): Promise<
  Array<{ id: string; userId: SbUserId }>
> {
  const { client, done } = await db()
  try {
    const result = await client.query<{ id: string; user_id: SbUserId }>(sql`
      UPDATE notifications n
      SET visible = false
      FROM account_deletions ad
      WHERE n.visible = true
        AND n.data->>'type' = ${NotificationType.FriendRequest}
        AND n.data->>'from' = ad.user_id::text
        AND ad.finalized_at IS NOT NULL
      RETURNING n.id, n.user_id;
    `)
    return result.rows.map(row => ({ id: row.id, userId: row.user_id }))
  } finally {
    done()
  }
}

/** Advisory lock namespace that serializes result notification writes for one game. */
const GAME_RESULT_NOTIFICATIONS_LOCK = 17328516

/**
 * Brings the stored result notifications for one game in line with `entries`, a notification's data
 * for each of the game's players. A player who already has a notification with the same data (seen
 * or not) is left alone, so publishing a game's result again adds nothing. A player whose result
 * changed (a dispute that was resolved) has their visible notifications for the game cleared and a
 * new one added. Returns what was added and cleared so the players' clients can be told.
 *
 * Concurrent calls for one game are serialized, so they can't both decide a player has none.
 * The lookup's literal type string must match the predicate of the partial index that serves it.
 */
export async function recordGameResultNotifications(
  gameId: string,
  entries: ReadonlyArray<{ userId: SbUserId; data: MatchmakingResultNotificationData }>,
): Promise<{ added: Notification[]; cleared: Array<{ id: string; userId: SbUserId }> }> {
  if (!entries.length) {
    return { added: [], cleared: [] }
  }

  return transact(async client => {
    await client.query(
      sql`SELECT pg_advisory_xact_lock(${GAME_RESULT_NOTIFICATIONS_LOCK}, hashtext(${gameId}));`,
    )

    const existing = await client.query<DbNotification>(sql`
      SELECT id, user_id, read, visible, created_at, data
      FROM notifications
      WHERE user_id = ANY(${entries.map(e => e.userId)})
        AND data->>'type' = 'matchmakingResult'
        AND data->>'gameId' = ${gameId};
    `)
    const existingByUser = Map.groupBy(existing.rows, row => row.user_id)

    const toAdd: Array<(typeof entries)[number]> = []
    const toClear: string[] = []
    const cleared: Array<{ id: string; userId: SbUserId }> = []
    for (const entry of entries) {
      const rows = existingByUser.get(entry.userId) ?? []
      if (
        rows.some(row => isSameResult(row.data as MatchmakingResultNotificationData, entry.data))
      ) {
        continue
      }

      toAdd.push(entry)
      for (const row of rows) {
        if (row.visible) {
          toClear.push(row.id)
          cleared.push({ id: row.id, userId: row.user_id })
        }
      }
    }

    if (toClear.length) {
      await client.query(sql`
        UPDATE notifications
        SET visible = false
        WHERE id = ANY(${toClear});
      `)
    }

    let added: Notification[] = []
    if (toAdd.length) {
      const createdAt = new Date()
      const result = await client.query<DbNotification>(sql`
        INSERT INTO notifications (user_id, created_at, data)
        VALUES ${sqlConcat(
          ', ',
          toAdd.map(e => sql`(${e.userId}, ${createdAt}, ${e.data})`),
        )}
        RETURNING *;
      `)
      added = result.rows.map(n => fromDbNotification(n))
    }

    return { added, cleared }
  })
}

function isSameResult(a: MatchmakingResultNotificationData, b: MatchmakingResultNotificationData) {
  return (
    a.matchmakingType === b.matchmakingType &&
    a.mapName === b.mapName &&
    a.outcome === b.outcome &&
    a.pointsChange === b.pointsChange
  )
}
