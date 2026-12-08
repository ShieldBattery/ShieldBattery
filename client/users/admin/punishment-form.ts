import { ReadonlyDeep } from 'type-fest'
import { UserGamesRefundSummary } from '../../../common/games/games'
import { BanReasonKind } from '../../../common/users/ban-reasons'
import {
  RESTRICTION_REASONS_BY_KIND,
  RestrictionKind,
  RestrictionReason,
} from '../../../common/users/restrictions'
import {
  AdminApplyRestrictionRequest,
  AdminBanUserRequest,
} from '../../../common/users/user-network'
import { presetEndTime, PunishmentDuration } from './punishment-durations'

/** The most text the server accepts in a ban reason or admin notes. */
const MAX_TEXT_LENGTH = 500

export interface DurationFormModel {
  duration: PunishmentDuration
  /** Only used when `duration` is `Custom`. */
  endTime: string
}

export interface BanFormModel extends DurationFormModel {
  /** The preset reason, or an empty string for a ban given no reason. */
  reasonKind: BanReasonKind | ''
  /** Only used when `reasonKind` is `Other`. */
  reason?: string
  adminNotes?: string
  refundGames: boolean
}

export interface RestrictionFormModel extends DurationFormModel {
  kind: RestrictionKind
  reason?: RestrictionReason
  adminNotes?: string
}

/**
 * Returns the end time (in ms) to submit for a form's chosen duration. Presets are measured from
 * `now`, so this should be called at submit time.
 */
export function resolveEndTime(
  { duration, endTime }: ReadonlyDeep<DurationFormModel>,
  now = Date.now(),
): number {
  return duration === PunishmentDuration.Custom ? Date.parse(endTime) : presetEndTime(duration, now)
}

export function validateCustomEndTime(
  value: string,
  model: ReadonlyDeep<DurationFormModel>,
): string | undefined {
  if (model.duration !== PunishmentDuration.Custom) {
    return undefined
  }
  if (!value || Date.parse(value) <= Date.now()) {
    return 'End time must be in the future'
  }
  return undefined
}

/** Trims `text` and caps it at the server's length limit, or returns `undefined` if it's empty. */
function normalizeText(text: string | undefined): string | undefined {
  const trimmed = text?.trim()
  return trimmed?.length ? trimmed.slice(0, MAX_TEXT_LENGTH) : undefined
}

/**
 * Builds the ban request for a ban form's values, leaving out the origin references (which the
 * caller adds). Only `Other` takes free text: the other presets are shown as their own label, so any
 * text left over from picking `Other` earlier is dropped.
 */
export function toBanRequest(
  model: ReadonlyDeep<Omit<BanFormModel, 'refundGames'>>,
  now = Date.now(),
): AdminBanUserRequest {
  const reasonKind = model.reasonKind || undefined
  return {
    endTime: resolveEndTime(model, now),
    reasonKind,
    reason: reasonKind === BanReasonKind.Other ? normalizeText(model.reason) : undefined,
    adminNotes: normalizeText(model.adminNotes),
  }
}

/**
 * Builds the restriction request for a restriction form's values, leaving out the origin
 * references (which the caller adds). A reason that isn't one of the kind's presets is dropped.
 */
export function toRestrictionRequest(
  model: ReadonlyDeep<RestrictionFormModel>,
  now = Date.now(),
): AdminApplyRestrictionRequest {
  return {
    kind: model.kind,
    endTime: resolveEndTime(model, now),
    reason:
      model.reason !== undefined && RESTRICTION_REASONS_BY_KIND[model.kind].includes(model.reason)
        ? model.reason
        : undefined,
    adminNotes: normalizeText(model.adminNotes),
  }
}

/**
 * Describes the games a refund went through for, e.g. `Refunded points in 4 game(s), skipped 1
 * with nothing to refund.` Games that failed to refund are left to the caller, which knows how
 * they can be retried.
 */
export function describeGamesRefund(summary: ReadonlyDeep<UserGamesRefundSummary>): string {
  return (
    `Refunded points in ${summary.refundedGames} game(s)` +
    (summary.skippedGames ? `, skipped ${summary.skippedGames} with nothing to refund` : '') +
    '.'
  )
}
