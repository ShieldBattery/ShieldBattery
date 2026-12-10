/**
 * How a new observation of a progress metric combines with the value already stored for it.
 *
 * - `sum`: observations are added together. Each real occurrence must be recorded exactly once, so
 *   a `sum` metric has to be recorded in the same database transaction as whatever marks the
 *   occurrence as handled (e.g. a game's results being applied).
 * - `max`: the stored value is the highest observation seen. Recording the same observation again
 *   changes nothing, so a `max` metric can be recomputed and recorded as often as is convenient.
 */
export type ProgressMetricKind = 'sum' | 'max'

/**
 * Every per-user progress metric, and how its observations combine. Metrics are stored by name
 * (`user_progress.metrics`), so a name must never be reused for a different measurement. Adding a
 * metric needs no database change: one that has never been recorded counts as 0. The server also
 * needs to know whether a metric is derived from history (`METRICS_DERIVED_FROM_HISTORY`).
 */
export const PROGRESS_METRICS = {
  /** Non-UMS games with a win or a loss, which is the total a profile shows. */
  gamesPlayed: 'sum',
  /** Milliseconds spent in games of any type that ended with a win, loss or draw. */
  msPlayed: 'sum',
  /** Use map settings games that ended with a win, loss or draw. */
  umsGames: 'sum',
  /** Free for all games won. */
  ffaWins: 'sum',
  /** Non-UMS wins with Protoss selected. */
  raceWinsP: 'sum',
  /** Non-UMS wins with Terran selected. */
  raceWinsT: 'sum',
  /** Non-UMS wins with Zerg selected. */
  raceWinsZ: 'sum',
  /** Non-UMS wins with Random selected. */
  raceWinsR: 'sum',
  /** Rated 1v1 wins. */
  rankedWins1v1: 'sum',
  /** Rated 2v2 wins. */
  rankedWins2v2: 'sum',
  /** Rated wins in either Big Game Hunters mode (2v2 or 3v3). */
  rankedWinsBgh: 'sum',
  /** Rated wins in games the winner spent less than `QUICK_WIN_MAX_MS` in. */
  rankedQuickWins: 'sum',
  /** Rated wins in games the winner spent more than `LONG_WIN_MIN_MS` in. */
  rankedLongWins: 'sum',
  /** Rated 1v1 wins against the same race. */
  rankedMirrorWins: 'sum',
  /** Number of matchmaking seasons with at least one rated game. */
  rankedSeasons: 'max',
  /** The highest `TitleDivision` reached outside of placement matches, in any ranked mode. */
  peakDivision: 'max',
  /** League game wins, counted once per league the game counted in. */
  leagueWins: 'sum',
  /** Text messages sent in chat channels. */
  chatMessages: 'sum',
} as const satisfies Record<string, ProgressMetricKind>

export type ProgressMetric = keyof typeof PROGRESS_METRICS

/** Values of some progress metrics. A metric that's absent is 0. */
export type ProgressValues = Partial<Record<ProgressMetric, number>>

/** A rated win in a game shorter than this counts as a quick win. */
export const QUICK_WIN_MAX_MS = 4 * 60 * 1000
/** A rated win in a game longer than this counts as a long win. */
export const LONG_WIN_MIN_MS = 60 * 60 * 1000

export function isProgressMetric(value: string): value is ProgressMetric {
  return Object.hasOwn(PROGRESS_METRICS, value)
}

export function getProgressValue(values: Readonly<ProgressValues>, metric: ProgressMetric): number {
  return values[metric] ?? 0
}

/**
 * Combines observations into `current` (which may itself be a set of earlier observations), by each
 * metric's kind.
 *
 * @returns the new value of every metric in `observed` that changed
 */
export function combineProgress(
  current: Readonly<ProgressValues>,
  observed: Readonly<ProgressValues>,
): ProgressValues {
  const changed: ProgressValues = {}
  for (const [key, value] of Object.entries(observed)) {
    if (!isProgressMetric(key) || typeof value !== 'number' || !Number.isFinite(value)) {
      continue
    }

    const before = getProgressValue(current, key)
    const kind: ProgressMetricKind = PROGRESS_METRICS[key]
    let after: number
    switch (kind) {
      case 'sum':
        after = before + value
        break
      case 'max':
        after = Math.max(before, value)
        break
      default:
        kind satisfies never
        after = before
    }
    if (after !== before) {
      changed[key] = after
    }
  }
  return changed
}
