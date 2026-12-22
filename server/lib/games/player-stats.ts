import { GamePlayerStats, StoredRawGameResultsV3 } from '../../../common/games/results'
import { SbUserId } from '../../../common/users/sb-user-id'
import type { StoredResultReport } from '../models/games-users'

/**
 * The highest APM the server stores, which is the most an `integer` column (`games_users.apm`)
 * holds. A game client reports APM as an unsigned 32-bit number, so a figure above this is cut down
 * to it rather than failing the write that reconciles the game.
 */
export const MAX_STORED_APM = 2_147_483_647

/** A reported APM figure as the server stores it, everywhere it stores one. */
export function storedApm(apm: number): number {
  return Math.min(apm, MAX_STORED_APM)
}

/**
 * Picks the numbers to store for each human player of a game that is reconciling. They're display
 * only, and nothing about the game's outcome is read from them.
 *
 * Reports from excluded reporters (those whose simulation diverged) contribute nothing, since their
 * client's game isn't the one that happened. Every player's totals come from the report whose game
 * ran longest among the rest that carry numbers, since that client saw the most of the game. A
 * player's APM comes only from their own report: every client divides each player's actions by the
 * frames it counted itself, so another client's figure for a player who left early is diluted by
 * the frames after they left. A player with no report of their own that carries numbers, or whose
 * own report is excluded, gets `null`.
 *
 * @param humans every human player's user ID
 * @param reports the stored reports, one entry per human, null for a human who hasn't reported
 * @param excludedReporters the reporters whose reports must not contribute
 * @returns the numbers for each human the chosen report has a row for; empty when no report that
 *   counts carries numbers
 */
export function selectPlayerStats({
  humans,
  reports,
  excludedReporters,
}: {
  humans: ReadonlyArray<SbUserId>
  reports: ReadonlyArray<StoredResultReport | null>
  excludedReporters: ReadonlySet<SbUserId>
}): Map<SbUserId, GamePlayerStats> {
  const withStats = new Map<SbUserId, StoredRawGameResultsV3>()
  for (const report of reports) {
    if (
      report?.kind === 'raw' &&
      report.raw.version === 3 &&
      !excludedReporters.has(report.reporter)
    ) {
      withStats.set(report.reporter, report.raw)
    }
  }

  let longest: StoredRawGameResultsV3 | undefined
  let longestReporter: SbUserId | undefined
  for (const [reporter, raw] of withStats) {
    // Ties go to the lowest reporter ID, so the choice doesn't depend on the order reports are read
    if (
      !longest ||
      raw.time > longest.time ||
      (raw.time === longest.time && reporter < longestReporter!)
    ) {
      longest = raw
      longestReporter = reporter
    }
  }

  const stats = new Map<SbUserId, GamePlayerStats>()
  if (!longest) {
    return stats
  }

  for (const userId of humans) {
    const row = longest.players.find(p => p.userId === userId)
    if (!row) {
      continue
    }
    const ownApm = withStats.get(userId)?.players.find(p => p.userId === userId)?.apm ?? null
    stats.set(userId, {
      version: 1,
      time: longest.time,
      unitsProduced: row.unitsProduced,
      unitsKilled: row.unitsKilled,
      unitsLost: row.unitsLost,
      mineralsGathered: row.mineralsGathered,
      gasGathered: row.gasGathered,
      workerKills: row.workerKills,
      workerLosses: row.workerLosses,
      apm: ownApm !== null ? storedApm(ownApm) : null,
    })
  }
  return stats
}
