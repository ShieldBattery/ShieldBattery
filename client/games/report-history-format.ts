/** Formats a count for display, e.g. with locale digit grouping. */
export type NumberFormatter = (value: number) => string

/** `count` followed by the singular or plural noun to go with it, e.g. `1 player`, `3 players`. */
export function countText(
  count: number,
  singular: string,
  plural: string,
  formatNumber: NumberFormatter = String,
): string {
  return `${formatNumber(count)} ${count === 1 ? singular : plural}`
}

/**
 * The percentage (0 to 100, rounded) of `gamesPlayed` that `reportedGames` makes up, or undefined
 * when no games were played. Reports can be about games outside the window games are counted in
 * (e.g. a report filed shortly after the window started about a game that began before it), so the
 * share is capped at 100.
 */
export function reportedGamesPercent(
  reportedGames: number,
  gamesPlayed: number,
): number | undefined {
  if (gamesPlayed <= 0) {
    return undefined
  }
  return Math.min(100, Math.round((100 * reportedGames) / gamesPlayed))
}

/**
 * How many of the games a player played in the last `days` days they were reported in, e.g.
 * `Reported in 3 of 40 games played in the last 90 days (8%)`.
 */
export function reportedGamesShareText(
  reportedGames: number,
  gamesPlayed: number,
  days: number,
  formatNumber: NumberFormatter = String,
): string {
  const percent = reportedGamesPercent(reportedGames, gamesPlayed)
  if (percent === undefined) {
    const noGames = `No games played in the last ${countText(days, 'day', 'days', formatNumber)}`
    return reportedGames > 0
      ? `${noGames}, but reported in ${countText(reportedGames, 'game', 'games', formatNumber)}`
      : noGames
  }

  return (
    `Reported in ${formatNumber(reportedGames)} of ` +
    `${countText(gamesPlayed, 'game', 'games', formatNumber)} played in the last ` +
    `${countText(days, 'day', 'days', formatNumber)} (${percent}%)`
  )
}

/**
 * How many games a player was reported in, followed by what share of the games they played that is
 * (when they played any), e.g. `3 games (8%)`.
 */
export function reportedGamesValueText(
  reportedGames: number,
  gamesPlayed: number,
  formatNumber: NumberFormatter = String,
): string {
  const games = countText(reportedGames, 'game', 'games', formatNumber)
  const percent = reportedGamesPercent(reportedGames, gamesPlayed)
  return percent === undefined ? games : `${games} (${percent}%)`
}

/** Whether a date shown near `now` needs its year to be unambiguous. */
export function dateNeedsYear(date: Date, now: Date): boolean {
  return date.getFullYear() !== now.getFullYear()
}

export interface ResolutionBreakdown {
  actioned: number
  abusive: number
  pending: number
  dismissed?: number
  duplicate?: number
}

/**
 * The nonzero resolution counts of a set of reports joined into one line, e.g.
 * `2 actioned · 1 abusive · 1 pending`. Dismissed and duplicate counts are only included when
 * given. Empty when every count is zero.
 */
export function resolutionBreakdownText(
  breakdown: ResolutionBreakdown,
  formatNumber: NumberFormatter = String,
): string {
  const parts: Array<[count: number | undefined, label: string]> = [
    [breakdown.actioned, 'actioned'],
    [breakdown.abusive, 'abusive'],
    [breakdown.dismissed, 'dismissed'],
    [breakdown.duplicate, 'duplicate'],
    [breakdown.pending, 'pending'],
  ]
  return parts
    .filter(([count]) => count !== undefined && count > 0)
    .map(([count, label]) => `${formatNumber(count!)} ${label}`)
    .join(' · ')
}

/** The heading over a player's reporters, e.g. `Reported by 3 players`. */
export function reportedByText(reporters: number, formatNumber: NumberFormatter = String): string {
  return `Reported by ${countText(reporters, 'player', 'players', formatNumber)}`
}

/** How often one player reported another, e.g. `has reported this player 6 times`. */
export function timesReportedText(times: number, formatNumber: NumberFormatter = String): string {
  return `has reported this player ${countText(times, 'time', 'times', formatNumber)}`
}
