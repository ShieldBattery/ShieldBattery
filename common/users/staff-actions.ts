import { SbChannelId } from '../chat'
import { MatchmakingType, SeasonId } from '../matchmaking'
import { SbPermissions } from './permissions'
import { SbUser } from './sb-user'
import { SbUserId } from './sb-user-id'

/**
 * The kinds of staff action that are recorded in the staff action log. Only actions that leave no
 * other record of who took them are logged here: bans, restrictions, report resolutions, points
 * refunds and name changes each have their own record instead.
 */
export enum StaffActionKind {
  AvatarRemoval = 'avatarRemoval',
  PermissionEdit = 'permissionEdit',
  StaffBadgeChange = 'staffBadgeChange',
  ChannelKick = 'channelKick',
  ChannelBan = 'channelBan',
  ChannelUnban = 'channelUnban',
  ChatMessageDelete = 'chatMessageDelete',
  ReviewRequestDismissal = 'reviewRequestDismissal',
  ChannelRename = 'channelRename',
  ChannelClose = 'channelClose',
  ChannelReopen = 'channelReopen',
  ChannelDelete = 'channelDelete',
  ChannelOwnershipTransfer = 'channelOwnershipTransfer',
  LadderHide = 'ladderHide',
  LadderUnhide = 'ladderUnhide',
}

const STAFF_ACTION_KINDS: ReadonlySet<string> = new Set(Object.values(StaffActionKind))

/** Returns whether `kind` is a staff action kind this code knows about. */
export function isStaffActionKind(kind: string): kind is StaffActionKind {
  return STAFF_ACTION_KINDS.has(kind)
}

/** The most staff actions returned for a user at once. */
export const STAFF_ACTIONS_LIST_LIMIT = 100

/**
 * How long the copy of a deleted chat message is kept on the staff action that deleted it. After
 * this a periodic job clears the copy, while the action itself is kept.
 */
export const DELETED_MESSAGE_COPY_RETENTION_DAYS = 90

/**
 * The stored data of a deleted chat message. `type` is one of the `ServerChatMessageType` values
 * for messages written by current code, and `text` is present on text messages (with mentions
 * replaced by markup, as it is stored). Other fields a message was stored with are kept as they
 * were.
 */
export interface DeletedChatMessageCopy {
  type: string
  text?: string
  [key: string]: unknown
}

interface StaffActionBase {
  id: string
  /** The user who took the action. Absent once their account has been deleted. */
  actorId?: SbUserId
  /**
   * The user the action was taken on, for kinds that have one. Absent once their account has been
   * deleted.
   */
  targetUserId?: SbUserId
  /** The channel the action was about, for kinds that have one. */
  channelId?: SbChannelId
  /** The game the action was about, for kinds that have one. */
  gameId?: string
  /** The chat message the action was about, for kinds that have one. */
  messageId?: string
  /** The reason the acting user gave, for actions that collect one and when they gave one. */
  reason?: string
  /** When the action was taken, in milliseconds since the epoch. */
  createdAt: number
}

/** The kind-specific facts of an action that has none. */
export type NoStaffActionDetails = Record<string, never>

export interface AvatarRemovalStaffAction extends StaffActionBase {
  kind: StaffActionKind.AvatarRemoval
  details: NoStaffActionDetails
}

export interface PermissionEditStaffAction extends StaffActionBase {
  kind: StaffActionKind.PermissionEdit
  details: { previous: SbPermissions; updated: SbPermissions }
}

export interface StaffBadgeChangeStaffAction extends StaffActionBase {
  kind: StaffActionKind.StaffBadgeChange
  /** `staffBadge` is the value the badge was set to. */
  details: { staffBadge: boolean }
}

export interface ChannelKickStaffAction extends StaffActionBase {
  kind: StaffActionKind.ChannelKick
  channelId: SbChannelId
  /** `channelName` is the channel's name when the action was taken. */
  details: { channelName: string }
}

export interface ChannelBanStaffAction extends StaffActionBase {
  kind: StaffActionKind.ChannelBan
  channelId: SbChannelId
  /** `channelName` is the channel's name when the action was taken. */
  details: { channelName: string }
}

export interface ChannelUnbanStaffAction extends StaffActionBase {
  kind: StaffActionKind.ChannelUnban
  channelId: SbChannelId
  /**
   * `channelName` is the channel's name when the action was taken. The rest are the facts of the
   * ban that was lifted: who made it (absent for an automated ban or a deleted account), the reason
   * it was given, and when it was made (in milliseconds since the epoch).
   */
  details: {
    channelName: string
    bannedBy?: SbUserId
    banReason?: string
    banTime?: number
  }
}

export interface ChatMessageDeleteStaffAction extends StaffActionBase {
  kind: StaffActionKind.ChatMessageDelete
  channelId: SbChannelId
  messageId: string
  /**
   * `channelName` is the channel's name when the action was taken, and `sentAt` when the message
   * was sent (in milliseconds since the epoch). `message` is a copy of the deleted message, absent
   * once a periodic job has cleared it after `DELETED_MESSAGE_COPY_RETENTION_DAYS`.
   */
  details: { channelName: string; sentAt: number; message?: DeletedChatMessageCopy }
}

export interface ReviewRequestDismissalStaffAction extends StaffActionBase {
  kind: StaffActionKind.ReviewRequestDismissal
  gameId: string
  details: NoStaffActionDetails
}

export interface ChannelRenameStaffAction extends StaffActionBase {
  kind: StaffActionKind.ChannelRename
  channelId: SbChannelId
  details: { previousName: string; newName: string }
}

export interface ChannelCloseStaffAction extends StaffActionBase {
  kind: StaffActionKind.ChannelClose
  channelId: SbChannelId
  /**
   * `channelName` is the channel's name when the action was taken, and `previousOwnerId` the owner
   * it lost by being closed, if it had one.
   */
  details: { channelName: string; previousOwnerId?: SbUserId }
}

export interface ChannelReopenStaffAction extends StaffActionBase {
  kind: StaffActionKind.ChannelReopen
  channelId: SbChannelId
  /** `channelName` is the channel's name when the action was taken. */
  details: { channelName: string }
}

export interface ChannelDeleteStaffAction extends StaffActionBase {
  kind: StaffActionKind.ChannelDelete
  channelId: SbChannelId
  /** `channelName` is the channel's name when the action was taken. */
  details: { channelName: string }
}

/** The target of an ownership transfer is the new owner. */
export interface ChannelOwnershipTransferStaffAction extends StaffActionBase {
  kind: StaffActionKind.ChannelOwnershipTransfer
  channelId: SbChannelId
  /**
   * `channelName` is the channel's name when the action was taken, and `previousOwnerId` who owned
   * it before, if anyone did.
   */
  details: { channelName: string; previousOwnerId?: SbUserId }
}

/** The ladder a ladder action was about. `seasonName` is the season's name when it was taken. */
export interface LadderStaffActionDetails {
  matchmakingType: MatchmakingType
  seasonId: SeasonId
  seasonName: string
}

export interface LadderHideStaffAction extends StaffActionBase {
  kind: StaffActionKind.LadderHide
  details: LadderStaffActionDetails
}

export interface LadderUnhideStaffAction extends StaffActionBase {
  kind: StaffActionKind.LadderUnhide
  details: LadderStaffActionDetails
}

/**
 * A staff action taken on a user, channel, game or message. These are plain JSON as they are, so
 * the same type is used on the server and the client.
 */
export type StaffAction =
  | AvatarRemovalStaffAction
  | PermissionEditStaffAction
  | StaffBadgeChangeStaffAction
  | ChannelKickStaffAction
  | ChannelBanStaffAction
  | ChannelUnbanStaffAction
  | ChatMessageDeleteStaffAction
  | ReviewRequestDismissalStaffAction
  | ChannelRenameStaffAction
  | ChannelCloseStaffAction
  | ChannelReopenStaffAction
  | ChannelDeleteStaffAction
  | ChannelOwnershipTransferStaffAction
  | LadderHideStaffAction
  | LadderUnhideStaffAction

export interface GetUserStaffActionsResponse {
  /**
   * The newest `STAFF_ACTIONS_LIST_LIMIT` actions taken on the user (those whose target is the
   * user), newest first.
   */
  actions: StaffAction[]
  /** How many actions have been taken on the user in all. */
  total: number
  /**
   * Every user the actions refer to: the user themselves, the actors, and the users named in the
   * actions' details.
   */
  users: SbUser[]
}
