import { ReadonlyDeep } from 'type-fest'
import {
  RESTRICTION_REASONS_BY_KIND,
  RestrictionKind,
  RestrictionReason,
} from '../../common/users/restrictions'
import { SbUserId } from '../../common/users/sb-user-id'
import { BanHistoryEntryJson, UserRestrictionHistoryJson } from '../../common/users/user-network'
import { GameReportReason, GameReportResolution } from '../gql/graphql'
import { isPermanentEndTime, restrictionKindToLabel } from '../users/admin/punishment-labels'

/** Which side of a game report a player is on. */
export type ReportRole = 'reported' | 'reporter'

/** The punishment the moderator starts with when punishing a player from a report. */
export interface InitialPunishment {
  kind: RestrictionKind
  reason: RestrictionReason | undefined
}

function withReason(kind: RestrictionKind, reason?: RestrictionReason): InitialPunishment {
  const reasons = RESTRICTION_REASONS_BY_KIND[kind]
  return {
    kind,
    reason: reason !== undefined && reasons.includes(reason) ? reason : reasons[0],
  }
}

/**
 * Picks the restriction that best fits what a player was reported for. A ban is never picked: it's
 * the heaviest punishment, so it has to be chosen deliberately. A reporter is punished for the
 * report itself, so they start with a reporting restriction whatever the reason.
 */
export function initialPunishment(role: ReportRole, reason: GameReportReason): InitialPunishment {
  if (role === 'reporter') {
    return withReason(RestrictionKind.Reporting)
  }

  switch (reason) {
    case GameReportReason.AbusiveChat:
      return withReason(RestrictionKind.Chat, RestrictionReason.Toxicity)
    case GameReportReason.Cheating:
      return withReason(RestrictionKind.Matchmaking, RestrictionReason.Cheating)
    case GameReportReason.Griefing:
      return withReason(RestrictionKind.Matchmaking, RestrictionReason.Griefing)
    case GameReportReason.Abandoning:
      return withReason(RestrictionKind.Matchmaking, RestrictionReason.LeftGame)
    case GameReportReason.Other:
      return withReason(RestrictionKind.Chat, RestrictionReason.Other)
    default:
      return reason satisfies never
  }
}

/**
 * The reason a restriction of `kind` starts with when the moderator picks that kind in the punish
 * dialog. Picking the kind that's already selected keeps `currentReason`, and going back to the kind
 * suggested by the report gets the report's suggested reason back. Any other kind starts on its
 * first preset (or no reason, for kinds that don't take one).
 */
export function reasonForPickedKind({
  kind,
  currentKind,
  currentReason,
  initial,
}: {
  kind: RestrictionKind
  currentKind: RestrictionKind | 'ban'
  currentReason: RestrictionReason | undefined
  initial: InitialPunishment
}): RestrictionReason | undefined {
  if (kind === currentKind) {
    return currentReason
  } else if (kind === initial.kind) {
    return initial.reason
  } else {
    return RESTRICTION_REASONS_BY_KIND[kind][0]
  }
}

/** What a moderator did from a report's punish dialog, once the punishment has been applied. */
export interface PunishFromReportOutcome {
  punishment: 'ban' | 'restriction'
  /** The resolution the moderator asked the report to get, if any. */
  resolveAs?: GameReportResolution
}

/** The resolution a report gets when the player on `role`'s side of it is punished. */
export function resolutionForPunishedRole(role: ReportRole): GameReportResolution {
  return role === 'reported' ? GameReportResolution.Actioned : GameReportResolution.Abusive
}

/**
 * Whether punishing the player on `role`'s side of a report resolves the report unless the moderator
 * opts out. A reporter punished with anything but a reporting restriction is being punished for
 * something other than the report, so the report itself isn't shown to be abusive.
 */
export function resolvesReportByDefault(
  role: ReportRole,
  punishment: RestrictionKind | 'ban',
): boolean {
  return role === 'reported' || punishment === RestrictionKind.Reporting
}

export interface UserPunishmentHistory {
  bans: ReadonlyDeep<BanHistoryEntryJson[]>
  restrictions: ReadonlyDeep<UserRestrictionHistoryJson[]>
}

export type ReportPunishment =
  | { type: 'ban'; entry: ReadonlyDeep<BanHistoryEntryJson> }
  | { type: 'restriction'; entry: ReadonlyDeep<UserRestrictionHistoryJson> }

/**
 * Collects the punishments recorded against `reportId` from the report's players' histories, newest
 * first. A ban that cascaded onto one of the players from the other one's ban is left out, since
 * that other ban is already listed and the cascade is the same action.
 */
export function punishmentsForReport(
  reportId: string,
  playerIds: ReadonlyArray<SbUserId>,
  histories: ReadonlyArray<UserPunishmentHistory>,
): ReportPunishment[] {
  const seen = new Set<string>()
  const result: ReportPunishment[] = []
  const add = (punishment: ReportPunishment) => {
    const key = `${punishment.type}|${punishment.entry.id}`
    if (!seen.has(key)) {
      seen.add(key)
      result.push(punishment)
    }
  }

  for (const { bans, restrictions } of histories) {
    for (const entry of bans) {
      if (
        entry.gameReportId === reportId &&
        (entry.cascadedFrom === undefined || !playerIds.includes(entry.cascadedFrom))
      ) {
        add({ type: 'ban', entry })
      }
    }
    for (const entry of restrictions) {
      if (entry.gameReportId === reportId) {
        add({ type: 'restriction', entry })
      }
    }
  }

  return result.sort((a, b) => b.entry.startTime - a.entry.startTime)
}

export type PunishmentStatus =
  | { status: 'active'; endTime: number }
  | { status: 'ended' }
  | { status: 'lifted'; liftedBy: SbUserId | undefined; liftedAt: number | undefined }

export function punishmentStatus(punishment: ReportPunishment, now: number): PunishmentStatus {
  const { endTime } = punishment.entry
  if (punishment.type === 'ban') {
    const { unbannedBy, unbannedAt } = punishment.entry
    if (unbannedBy !== undefined || unbannedAt !== undefined) {
      return { status: 'lifted', liftedBy: unbannedBy, liftedAt: unbannedAt }
    }
  } else {
    const { liftedBy, liftedAt } = punishment.entry
    if (liftedAt !== undefined) {
      return { status: 'lifted', liftedBy, liftedAt }
    }
  }

  return endTime > now ? { status: 'active', endTime } : { status: 'ended' }
}

export interface ActivePunishment {
  kind: 'ban' | RestrictionKind
  endTime: number
}

/**
 * The punishments currently in effect for a player, at most one per kind and at most `limit` in
 * all: a ban first, then restrictions ending last first. Each kind's latest-ending punishment is the
 * one that matters, since it's the one that decides when the player is free of that kind.
 * Punishments take effect when they're applied, so only the end time is checked: a start time just
 * after `now` comes from `now` being slightly stale or the server's clock being ahead.
 */
export function activePunishments(
  { bans, restrictions }: UserPunishmentHistory,
  now: number,
  limit = 2,
): ActivePunishment[] {
  const byKind = new Map<ActivePunishment['kind'], number>()
  const consider = (kind: ActivePunishment['kind'], endTime: number) => {
    if (endTime > now && endTime > (byKind.get(kind) ?? 0)) {
      byKind.set(kind, endTime)
    }
  }

  for (const b of bans) {
    if (b.unbannedAt === undefined && b.unbannedBy === undefined) {
      consider('ban', b.endTime)
    }
  }
  for (const r of restrictions) {
    if (r.liftedAt === undefined) {
      consider(r.kind, r.endTime)
    }
  }

  return Array.from(byKind, ([kind, endTime]) => ({ kind, endTime }))
    .sort((a, b) => {
      if (a.kind === 'ban' || b.kind === 'ban') {
        return a.kind === 'ban' ? -1 : 1
      }
      return b.endTime - a.endTime
    })
    .slice(0, limit)
}

/** e.g. `Banned until Dec 11, 2026, 12:40 PM` or `Chat restricted permanently`. */
export function activePunishmentLabel(
  { kind, endTime }: ActivePunishment,
  formatDate: (time: number) => string,
): string {
  const what = kind === 'ban' ? 'Banned' : `${restrictionKindToLabel(kind)} restricted`
  return isPermanentEndTime(endTime)
    ? `${what} permanently`
    : `${what} until ${formatDate(endTime)}`
}

/** e.g. `Ban` or `Chat restriction`, for naming a punishment in a list. */
export function punishmentKindLabel(punishment: ReportPunishment): string {
  return punishment.type === 'ban'
    ? 'Ban'
    : `${restrictionKindToLabel(punishment.entry.kind)} restriction`
}
