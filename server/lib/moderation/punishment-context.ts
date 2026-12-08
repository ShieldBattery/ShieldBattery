import {
  PUNISHMENT_CONTEXT_EARLIER_LIMIT,
  PUNISHMENT_CONTEXT_EVENT_LIMIT,
  PUNISHMENT_CONTEXT_REPORT_LIMIT,
  PunishmentContext,
  PunishmentContextKind,
  PunishmentContextReport,
  PunishmentContextReports,
  StoredGameReportReason,
  StoredGameReportResolution,
} from '../../../common/punishment-context'
import { RestrictionKind } from '../../../common/users/restrictions'
import { SbUserId } from '../../../common/users/sb-user-id'
import { DbClient, withDbClient } from '../db'
import { listManualResolutionsForPlayer } from '../games/game-models'
import { listRefundsForPlayer } from '../games/game-points-refund-models'
import {
  countReportsAgainstUser,
  GameReportSummary,
  listAbusiveReportsFiledByUser,
  listReportsAgainstUser,
} from '../games/game-reports-models'
import { getBanById, getBanStartTimes, getBanUsersFromSameAction } from '../users/ban-models'
import {
  getRestrictionById,
  getRestrictionStartTimes,
  getRestrictionUsersFromSameAction,
} from '../users/restriction-models'

export interface PunishmentPeriod {
  /** The start of the subject's latest punishment before `startTime`. */
  periodStart?: Date
  /** The start of the subject's earliest punishment after `startTime`. */
  nextPunishmentStart?: Date
  /** Start times of the same-kind punishments `userId` had before `startTime`, newest first. */
  earlierStartTimes: Date[]
}

/**
 * Works out where a punishment sits among the others, from the start times of the bans and
 * restrictions of the punished user (`userId`) and of the subject whose history it describes
 * (`subjectId`, which differs from `userId` for a punishment applied through a linked account).
 *
 * The period and next punishment come from the subject's punishments of every kind. Punishments
 * that start at exactly `startTime` are neither earlier nor later. The earlier punishments of the
 * same kind come from `userId` alone.
 *
 * Bans and restrictions are never compared in SQL because their start columns have different time
 * zone semantics; they are read as `Date`s and compared here.
 */
export function computePunishmentPeriod({
  kind,
  restrictionKind,
  userId,
  subjectId,
  startTime,
  bans,
  restrictions,
}: {
  kind: PunishmentContextKind
  /** Required when `kind` is `'restriction'`. */
  restrictionKind?: RestrictionKind
  userId: SbUserId
  subjectId: SbUserId
  startTime: Date
  bans: ReadonlyArray<{ userId: SbUserId; startTime: Date }>
  restrictions: ReadonlyArray<{ userId: SbUserId; kind: RestrictionKind; startTime: Date }>
}): PunishmentPeriod {
  const start = startTime.getTime()

  let periodStart: number | undefined
  let nextPunishmentStart: number | undefined
  const consider = (other: { userId: SbUserId; startTime: Date }) => {
    if (other.userId !== subjectId) return
    const time = other.startTime.getTime()
    if (time < start) {
      if (periodStart === undefined || time > periodStart) periodStart = time
    } else if (time > start) {
      if (nextPunishmentStart === undefined || time < nextPunishmentStart) {
        nextPunishmentStart = time
      }
    }
  }
  bans.forEach(consider)
  restrictions.forEach(consider)

  const sameKind =
    kind === 'ban'
      ? bans.filter(b => b.userId === userId)
      : restrictions.filter(r => r.userId === userId && r.kind === restrictionKind)
  const earlierStartTimes = sameKind
    .map(p => p.startTime)
    .filter(time => time.getTime() < start)
    .sort((a, b) => b.getTime() - a.getTime())

  return {
    periodStart: periodStart !== undefined ? new Date(periodStart) : undefined,
    nextPunishmentStart:
      nextPunishmentStart !== undefined ? new Date(nextPunishmentStart) : undefined,
    earlierStartTimes,
  }
}

function sortedCounts<T extends string | undefined>(counts: Map<T, number>) {
  return Array.from(counts, ([key, count]) => ({ key, count })).sort(
    (a, b) => b.count - a.count || (a.key ?? '').localeCompare(b.key ?? ''),
  )
}

function toContextReport(report: GameReportSummary): PunishmentContextReport {
  return {
    id: report.id,
    reason: report.reason,
    createdAt: report.createdAt.getTime(),
    otherUserId: report.otherUserId,
    resolution: report.resolution,
    resolverId: report.resolverId,
    resolutionNotes: report.resolutionNotes,
  }
}

/** The punishment row fields the context is built from, whichever table it came from. */
interface PunishmentRow {
  userId: SbUserId
  startTime: Date
  cascadedFrom?: SbUserId
  gameReportId?: string
  restrictionKind?: RestrictionKind
}

async function getPunishmentRow(
  kind: PunishmentContextKind,
  id: string,
  client: DbClient,
): Promise<PunishmentRow | undefined> {
  if (kind === 'ban') {
    return await getBanById(id, client)
  }
  const restriction = await getRestrictionById(id, client)
  return restriction ? { ...restriction, restrictionKind: restriction.kind } : undefined
}

/**
 * Assembles what led up to a ban or restriction, or returns `undefined` if there's no such
 * punishment. Also returns the IDs of every user the context references.
 *
 * Runs a fixed number of queries on one connection, however much history there is: the punishment,
 * the two timelines, the same-action rows, the reports (rows and counts), the abusive reports the
 * subject filed (only for a reporting restriction), refunds and manual resolutions.
 */
export async function getPunishmentContext({
  kind,
  id,
  includeReportRows,
}: {
  kind: PunishmentContextKind
  id: string
  /** Whether the viewer may see individual reports rather than only their counts. */
  includeReportRows: boolean
}): Promise<{ context: PunishmentContext; userIds: SbUserId[] } | undefined> {
  return await withDbClient(async client => {
    const row = await getPunishmentRow(kind, id, client)
    if (!row) return undefined

    const { userId, startTime } = row
    const subjectId = row.cascadedFrom ?? userId
    const timelineUsers = Array.from(new Set([userId, subjectId]))

    const bans = await getBanStartTimes(timelineUsers, client)
    const restrictions = await getRestrictionStartTimes(timelineUsers, client)
    const { periodStart, nextPunishmentStart, earlierStartTimes } = computePunishmentPeriod({
      kind,
      restrictionKind: row.restrictionKind,
      userId,
      subjectId,
      startTime,
      bans,
      restrictions,
    })

    const linkedAccounts =
      kind === 'ban'
        ? await getBanUsersFromSameAction({ banId: id, origin: subjectId }, client)
        : await getRestrictionUsersFromSameAction({ restrictionId: id, origin: subjectId }, client)

    const reportRows = await listReportsAgainstUser(
      {
        userId: subjectId,
        since: periodStart,
        before: startTime,
        limit: PUNISHMENT_CONTEXT_REPORT_LIMIT,
      },
      client,
    )
    const reportCounts = await countReportsAgainstUser(
      { userId: subjectId, since: periodStart, before: startTime },
      client,
    )

    const filedAbusive =
      row.restrictionKind === RestrictionKind.Reporting
        ? await listAbusiveReportsFiledByUser(
            {
              userId: subjectId,
              since: periodStart,
              before: startTime,
              limit: PUNISHMENT_CONTEXT_REPORT_LIMIT,
            },
            client,
          )
        : undefined

    const refunds = await listRefundsForPlayer(
      {
        userId: subjectId,
        since: periodStart,
        until: nextPunishmentStart,
        limit: PUNISHMENT_CONTEXT_EVENT_LIMIT,
      },
      client,
    )
    const manualResolutions = await listManualResolutionsForPlayer(
      {
        userId: subjectId,
        since: periodStart,
        before: startTime,
        limit: PUNISHMENT_CONTEXT_EVENT_LIMIT,
      },
      client,
    )

    const byReason = new Map<StoredGameReportReason, number>()
    const byResolution = new Map<StoredGameReportResolution | undefined, number>()
    let reportTotal = 0
    for (const { reason, resolution, count } of reportCounts) {
      reportTotal += count
      byReason.set(reason, (byReason.get(reason) ?? 0) + count)
      byResolution.set(resolution, (byResolution.get(resolution) ?? 0) + count)
    }
    const reports: PunishmentContextReports = {
      total: reportTotal,
      byReason: sortedCounts(byReason).map(({ key, count }) => ({ reason: key, count })),
      byResolution: sortedCounts(byResolution).map(({ key, count }) => ({
        resolution: key,
        count,
      })),
    }
    if (includeReportRows) reports.rows = reportRows.map(toContextReport)

    let filedAbusiveReports: PunishmentContext['filedAbusiveReports']
    if (filedAbusive) {
      filedAbusiveReports = { total: filedAbusive.total }
      if (includeReportRows) filedAbusiveReports.rows = filedAbusive.rows.map(toContextReport)
    }

    const context: PunishmentContext = {
      kind,
      id,
      restrictionKind: row.restrictionKind,
      userId,
      subjectId,
      startTime: startTime.getTime(),
      periodStart: periodStart?.getTime(),
      nextPunishmentStart: nextPunishmentStart?.getTime(),
      gameReportId: row.gameReportId,
      earlier: {
        total: earlierStartTimes.length,
        latest: earlierStartTimes
          .slice(0, PUNISHMENT_CONTEXT_EARLIER_LIMIT)
          .map(time => time.getTime()),
      },
      linkedAccounts,
      reports,
      filedAbusiveReports,
      refunds: {
        total: refunds.total,
        rows: refunds.rows.map(r => ({
          gameId: r.gameId,
          refundedBy: r.refundedBy,
          refundedAt: r.refundedAt.getTime(),
          playersRefunded: r.playersRefunded,
        })),
      },
      manualResolutions: {
        total: manualResolutions.total,
        rows: manualResolutions.rows.map(r => ({
          gameId: r.gameId,
          resolvedBy: r.resolvedBy,
          resolvedAt: r.resolvedAt.getTime(),
        })),
      },
    }

    const userIds = new Set<SbUserId>([userId, subjectId, ...linkedAccounts])
    const addReportUsers = (rows: PunishmentContextReport[] | undefined) => {
      for (const report of rows ?? []) {
        userIds.add(report.otherUserId)
        if (report.resolverId !== undefined) userIds.add(report.resolverId)
      }
    }
    addReportUsers(context.reports.rows)
    addReportUsers(context.filedAbusiveReports?.rows)
    for (const r of context.refunds.rows) {
      if (r.refundedBy !== undefined) userIds.add(r.refundedBy)
    }
    for (const r of context.manualResolutions.rows) {
      if (r.resolvedBy !== undefined) userIds.add(r.resolvedBy)
    }

    return { context, userIds: Array.from(userIds) }
  })
}
