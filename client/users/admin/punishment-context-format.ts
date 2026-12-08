import { ReadonlyDeep } from 'type-fest'
import {
  PunishmentContextKind,
  PunishmentContextReports,
  StoredGameReportReason,
  StoredGameReportResolution,
} from '../../../common/punishment-context'
import { urlPath } from '../../../common/urls'
import { RestrictionKind } from '../../../common/users/restrictions'
import { SbUserId } from '../../../common/users/sb-user-id'
import {
  gameReportReasonToLabel,
  gameReportResolutionToLabel,
  gameReportResolvedTone,
  GameReportTone,
} from '../../games/game-report-labels'
import { GameReportReason, GameReportResolution } from '../../gql/graphql'
import { restrictionKindToLabel } from './punishment-labels'

/** Formats a time given in ms since the epoch. */
export type TimeFormatter = (time: number) => string

/**
 * The line describing the stretch of history a context covers, e.g.
 * `Nov 29, 2026, 1:00 PM – Dec 2, 2026, 3:00 PM · since their previous punishment (ones through
 * linked accounts aside)`.
 */
export function periodText(
  { periodStart, periodEnd }: { periodStart?: number; periodEnd: number },
  formatDateTime: TimeFormatter,
): string {
  return periodStart !== undefined
    ? `${formatDateTime(periodStart)} – ${formatDateTime(periodEnd)} · since their previous punishment (ones through linked accounts aside)`
    : `Everything before ${formatDateTime(periodEnd)} · no earlier punishment of their own`
}

/** The heading over earlier punishments, e.g. `Earlier bans` or `Earlier chat restrictions`. */
export function earlierHeading(
  kind: PunishmentContextKind,
  restrictionKind: RestrictionKind | undefined,
): string {
  if (kind === 'ban') {
    return 'Earlier bans'
  }
  return restrictionKind
    ? `Earlier ${restrictionKindToLabel(restrictionKind).toLowerCase()} restrictions`
    : 'Earlier restrictions'
}

/**
 * Describes earlier punishments by count and the dates of the listed ones, e.g.
 * `3 earlier bans · Nov 27, 2026, Oct 2, 2026 and 1 older`.
 */
export function earlierText(
  kind: PunishmentContextKind,
  earlier: { total: number; latest: ReadonlyArray<number> },
  formatDate: TimeFormatter,
): string {
  const noun = `earlier ${kind}${earlier.total === 1 ? '' : 's'}`
  if (!earlier.latest.length) {
    return `${earlier.total} ${noun}`
  }
  const older = earlier.total - earlier.latest.length
  return (
    `${earlier.total} ${noun} · ${earlier.latest.map(formatDate).join(', ')}` +
    (older > 0 ? ` and ${older} older` : '')
  )
}

/** The words before the list of accounts punished by the same action. */
export function togetherWithText(kind: PunishmentContextKind): string {
  return kind === 'ban' ? 'Banned together with' : 'Restricted together with'
}

export function refundsHeading(nextPunishmentStart: number | undefined): string {
  return (
    'Points refunds in games they played ' +
    (nextPunishmentStart !== undefined ? '(until the next punishment)' : '(until now)')
  )
}

export function playersRefundedText(count: number): string {
  return `${count} player${count === 1 ? '' : 's'}`
}

/** The footer under a list that holds fewer rows than there are, e.g. `Showing the newest 20 of 34`. */
export function showingNewestText(shown: number, total: number): string {
  return `Showing the newest ${shown} of ${total}`
}

const REASONS: Record<StoredGameReportReason, GameReportReason> = {
  cheating: GameReportReason.Cheating,
  abandoning: GameReportReason.Abandoning,
  griefing: GameReportReason.Griefing,
  ['abusive_chat']: GameReportReason.AbusiveChat,
  other: GameReportReason.Other,
}

const RESOLUTIONS: Record<StoredGameReportResolution, GameReportResolution> = {
  actioned: GameReportResolution.Actioned,
  dismissed: GameReportResolution.Dismissed,
  abusive: GameReportResolution.Abusive,
  duplicate: GameReportResolution.Duplicate,
}

/**
 * The name of a stored report reason as the admin report list shows it. A value this client doesn't
 * know is shown as-is.
 */
export function reportReasonLabel(reason: StoredGameReportReason): string {
  const known: GameReportReason | undefined = REASONS[reason]
  return known !== undefined ? gameReportReasonToLabel(known) : reason
}

/**
 * The name of a stored report resolution as the admin report list shows it, `Pending` for a report
 * that has none. A value this client doesn't know is shown as-is.
 */
export function reportResolutionLabel(resolution: StoredGameReportResolution | undefined): string {
  if (resolution === undefined) {
    return 'Pending'
  }
  const known: GameReportResolution | undefined = RESOLUTIONS[resolution]
  return known !== undefined ? gameReportResolutionToLabel(known) : resolution
}

/**
 * How a report's outcome is colored, matching the admin report list: actioned and duplicate
 * reports stand out, dismissed and abusive ones are muted, pending ones ask for attention.
 */
export function outcomeTone(resolution: StoredGameReportResolution | undefined): GameReportTone {
  if (resolution === undefined) {
    return 'pending'
  }
  const known: GameReportResolution | undefined = RESOLUTIONS[resolution]
  return gameReportResolvedTone(true, known)
}

/** Report counts per reason, most frequent first, e.g. `Cheating or exploiting 6 · Abusive chat 5`. */
export function reasonCountsText(
  byReason: ReadonlyDeep<PunishmentContextReports['byReason']>,
): string {
  return byReason.map(({ reason, count }) => `${reportReasonLabel(reason)} ${count}`).join(' · ')
}

/** Report counts per resolution, most frequent first, e.g. `Actioned 7 · Pending 1`. */
export function resolutionCountsText(
  byResolution: ReadonlyDeep<PunishmentContextReports['byResolution']>,
): string {
  return byResolution
    .map(({ resolution, count }) => `${reportResolutionLabel(resolution)} ${count}`)
    .join(' · ')
}

/**
 * Whether a row's date needs its year to be unambiguous: rows are dated without one when they fall
 * in the same year as the punishment.
 */
export function rowDateIncludesYear(time: number, punishmentStartTime: number): boolean {
  return new Date(time).getFullYear() !== new Date(punishmentStartTime).getFullYear()
}

// The query parameters below are the ones the admin game report list reads its filters from
// (`filtersFromQuery` in `client/games/admin-game-reports.tsx`).

/** The admin report list, narrowed to reports against `userId`, resolved ones included. */
export function reportsAgainstUrl(userId: SbUserId): string {
  const params = new URLSearchParams({ reportedUserId: String(userId), resolved: 'true' })
  return `${urlPath`/admin/game-reports`}?${params}`
}

/** The admin report list, narrowed to reports `userId` filed that were resolved as abusive. */
export function filedAbusiveReportsUrl(userId: SbUserId): string {
  const params = new URLSearchParams({
    reporterId: String(userId),
    resolution: GameReportResolution.Abusive,
  })
  return `${urlPath`/admin/game-reports`}?${params}`
}

/**
 * A short line naming the accounts punished together with a feed row's account, e.g. `with a, b +3`.
 * `names` holds the names to show (at most the first two are used); `total` is how many accounts
 * there are in all.
 */
export function linkedAccountsSummary(names: ReadonlyArray<string>, total: number): string {
  const shown = names.slice(0, 2)
  if (!shown.length) {
    return `with ${total} linked account${total === 1 ? '' : 's'}`
  }
  const rest = total - shown.length
  return `with ${shown.join(', ')}${rest > 0 ? ` +${rest}` : ''}`
}
