import { MatchmakingBanReason } from './matchmaking'
import { BanReasonKind } from './users/ban-reasons'
import { RestrictionKind, RestrictionReason } from './users/restrictions'
import { SbUser } from './users/sb-user'
import { SbUserId } from './users/sb-user-id'
import { BanSource } from './users/user-network'

export enum ModerationActionKind {
  Ban = 'ban',
  Unban = 'unban',
  Restriction = 'restriction',
  RestrictionLift = 'restrictionLift',
  MatchmakingBan = 'matchmakingBan',
}

export const ALL_MODERATION_ACTION_KINDS: ReadonlyArray<ModerationActionKind> =
  Object.values(ModerationActionKind)

interface BaseModerationAction {
  /**
   * The ID of the record the action comes from. Bans and unbans share their ban's ID (as do
   * restrictions and their lifts), so this is only unique together with `kind`.
   */
  id: string
  /** When the action happened, in ms since the epoch. */
  time: number
  userId: SbUserId
}

export interface BanModerationAction extends BaseModerationAction {
  kind: ModerationActionKind.Ban
  endTime: number
  bannedBy?: SbUserId
  /** The text shown to the banned player as the reason, if any. */
  reason?: string
  /** The preset the ban was given for. Absent for bans given a free-text reason (or none). */
  reasonKind?: BanReasonKind
  /** Admin-only notes about the ban (never shown to the user). */
  adminNotes?: string
  source: BanSource
  /** The target of the ban that caused this one, when this account was banned as a linked one. */
  cascadedFrom?: SbUserId
  /** The game the moderator was looking at when taking this action, if any. */
  gameId?: string
  /** The game report the moderator was looking at when taking this action, if any. */
  gameReportId?: string
  unbannedAt?: number
}

export interface UnbanModerationAction extends BaseModerationAction {
  kind: ModerationActionKind.Unban
  unbannedBy?: SbUserId
  reason?: string
  /** The source of the ban that was lifted. */
  banSource: BanSource
  cascadedFrom?: SbUserId
}

export interface RestrictionModerationAction extends BaseModerationAction {
  kind: ModerationActionKind.Restriction
  restrictionKind: RestrictionKind
  endTime: number
  restrictedBy?: SbUserId
  reason?: RestrictionReason
  adminNotes?: string
  /** The account whose restriction caused this one, when this one was applied as a linked one. */
  cascadedFrom?: SbUserId
  /** The game the moderator was looking at when taking this action, if any. */
  gameId?: string
  /** The game report the moderator was looking at when taking this action, if any. */
  gameReportId?: string
  liftedAt?: number
}

export interface RestrictionLiftModerationAction extends BaseModerationAction {
  kind: ModerationActionKind.RestrictionLift
  restrictionKind: RestrictionKind
  liftedBy?: SbUserId
  reason?: string
  cascadedFrom?: SbUserId
}

export interface MatchmakingBanModerationAction extends BaseModerationAction {
  kind: ModerationActionKind.MatchmakingBan
  endTime: number
  banLevel: number
  /** Why the ban was issued. Absent for bans recorded without a reason. */
  reason?: MatchmakingBanReason
}

export type ModerationAction =
  | BanModerationAction
  | UnbanModerationAction
  | RestrictionModerationAction
  | RestrictionLiftModerationAction
  | MatchmakingBanModerationAction

export const MODERATION_ACTIONS_PAGE_SIZE = 50

export interface GetModerationActionsQuery {
  /** Comma-separated `ModerationActionKind`s to include. All kinds are included if omitted. */
  kinds?: string
  /** Only include bans and unbans whose ban has this source. Other kinds are unaffected. */
  banSource?: BanSource
  /** Only include restrictions and lifts of this kind. Other kinds are unaffected. */
  restrictionKind?: RestrictionKind
  /**
   * Only include actions taken on this user: bans, unbans, restrictions and lifts applied to the
   * account, or that spread from it to linked accounts, and matchmaking bans it triggered.
   */
  userId?: SbUserId
  /**
   * Only include actions taken by this user. Matchmaking bans have no actor, so none are included
   * when this is set.
   */
  moderatorId?: SbUserId
  /** An opaque cursor from a previous response's `nextCursor`. */
  cursor?: string
}

export interface GetModerationActionsResponse {
  actions: ModerationAction[]
  users: SbUser[]
  /** Pass as `cursor` to load the next (older) page. Undefined when there are no more actions. */
  nextCursor?: string
}
