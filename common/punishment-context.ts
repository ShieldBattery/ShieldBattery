import { RestrictionKind } from './users/restrictions'
import { SbUser } from './users/sb-user'
import { SbUserId } from './users/sb-user-id'

/** The kinds of punishment whose context can be requested. */
export type PunishmentContextKind = 'ban' | 'restriction'

export const ALL_PUNISHMENT_CONTEXT_KINDS: ReadonlyArray<PunishmentContextKind> = [
  'ban',
  'restriction',
]

/** A game report's reason, as stored in `game_reports.reason`. */
export type StoredGameReportReason =
  | 'cheating'
  | 'abandoning'
  | 'griefing'
  | 'abusive_chat'
  | 'other'

/** A game report's resolution, as stored in `game_reports.resolution`. */
export type StoredGameReportResolution = 'actioned' | 'dismissed' | 'abusive' | 'duplicate'

/** The most report rows a context lists per report section. */
export const PUNISHMENT_CONTEXT_REPORT_LIMIT = 20
/** The most points refunds, and the most manual game resolutions, a context lists. */
export const PUNISHMENT_CONTEXT_EVENT_LIMIT = 10
/** The most dates of earlier punishments a context lists. */
export const PUNISHMENT_CONTEXT_EARLIER_LIMIT = 10

export interface PunishmentContextReport {
  id: string
  reason: StoredGameReportReason
  /** When the report was filed, in ms since the epoch. */
  createdAt: number
  /**
   * The other party of the report: its reporter for a report against the context's subject, or the
   * reported player for a report the subject filed.
   */
  otherUserId: SbUserId
  /** Absent while the report is pending. */
  resolution?: StoredGameReportResolution
  resolverId?: SbUserId
  resolutionNotes?: string
}

export interface PunishmentContextReports {
  /** How many reports fall in the period, including ones past the row limit. */
  total: number
  /** The period's reports counted per reason, most frequent first. */
  byReason: Array<{ reason: StoredGameReportReason; count: number }>
  /**
   * The period's reports counted per resolution, most frequent first. Pending reports are counted
   * under an `undefined` resolution.
   */
  byResolution: Array<{ resolution: StoredGameReportResolution | undefined; count: number }>
  /**
   * The newest reports in the period, newest first, at most `PUNISHMENT_CONTEXT_REPORT_LIMIT`.
   * Absent when the viewer isn't allowed to read game reports.
   */
  rows?: PunishmentContextReport[]
}

export interface PunishmentContextFiledReports {
  total: number
  /**
   * The newest of the reports, newest first, at most `PUNISHMENT_CONTEXT_REPORT_LIMIT`. Absent when
   * the viewer isn't allowed to read game reports.
   */
  rows?: PunishmentContextReport[]
}

export interface PunishmentContextRefund {
  gameId: string
  refundedBy?: SbUserId
  /** In ms since the epoch. */
  refundedAt: number
  /** How many players had points restored by the refund. */
  playersRefunded: number
}

export interface PunishmentContextManualResolution {
  gameId: string
  resolvedBy?: SbUserId
  /** In ms since the epoch. */
  resolvedAt: number
}

/**
 * What is recorded about the stretch of a player's history that led up to one ban or restriction.
 * Everything is derived from existing records when it's requested.
 */
export interface PunishmentContext {
  kind: PunishmentContextKind
  /** The ID of the ban or restriction. */
  id: string
  /** Only set for restrictions. */
  restrictionKind?: RestrictionKind
  /** The account the punishment is on. */
  userId: SbUserId
  /**
   * The account whose history the period, reports, refunds and manual resolutions describe. This is
   * `userId`, except for a punishment that was applied because of a linked account: then it's the
   * account the punishment came from, since that account's behavior is what caused it.
   */
  subjectId: SbUserId
  /** When the punishment started, in ms since the epoch. */
  startTime: number
  /**
   * When the period ends, in ms since the epoch. This is `startTime`, except for a punishment
   * carried onto a linked account after the origin's punishment had already started, where it is
   * the start of the origin's punishment.
   */
  periodEnd: number
  /**
   * The start of the subject's previous punishment of any kind that was applied to the subject
   * itself rather than through a linked account, in ms since the epoch. Absent when the subject had
   * none, in which case the period reaches back to the start of their history. The period ends at
   * `periodEnd`.
   */
  periodStart?: number
  /**
   * The start of the subject's next punishment of any kind after `periodEnd` that was applied to the
   * subject itself rather than through a linked account, in ms since the epoch, if there is one.
   * Refunds are listed up to this time (or up to now when it's absent), since a refund is made
   * after the punishment it belongs to.
   */
  nextPunishmentStart?: number
  /** The report the punishment was started from, if one was recorded. */
  gameReportId?: string
  /**
   * Earlier punishments of the same kind on `userId` (earlier bans for a ban, earlier restrictions of
   * the same restriction kind for a restriction): how many, and the start times of the latest
   * `PUNISHMENT_CONTEXT_EARLIER_LIMIT`, newest first.
   */
  earlier: { total: number; latest: number[] }
  /** The other accounts that were punished by the same action, as linked accounts of each other. */
  linkedAccounts: SbUserId[]
  /** Reports filed against the subject during the period. */
  reports: PunishmentContextReports
  /**
   * Reports the subject filed during the period that were resolved as abusive. Only present for
   * reporting restrictions, where they are the likely cause.
   */
  filedAbusiveReports?: PunishmentContextFiledReports
  /**
   * Points refunds in games the subject played, made from `periodStart` up to
   * `nextPunishmentStart`: how many, and the newest `PUNISHMENT_CONTEXT_EVENT_LIMIT`, newest first.
   * A refund doesn't record which player it was made because of, so these are tied to the subject
   * only by their having played the game.
   */
  refunds: { total: number; rows: PunishmentContextRefund[] }
  /**
   * Games the subject played whose result a staff member set by hand during the period: how many,
   * and the newest `PUNISHMENT_CONTEXT_EVENT_LIMIT`, newest first.
   */
  manualResolutions: { total: number; rows: PunishmentContextManualResolution[] }
}

export interface GetPunishmentContextResponse {
  context: PunishmentContext
  /** Every user the context references. */
  users: SbUser[]
}
