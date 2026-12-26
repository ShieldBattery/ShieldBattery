import {
  DivisionTableVersion,
  getAllDivisionsWithBounds,
  getTotalBonusPool,
  MATCHMAKING_BONUS_FREEZE_PERIOD_MS,
  MatchmakingDivision,
  pointsToMatchmakingDivision,
} from '../../common/matchmaking'

/**
 * Shaping logic for the profile rating chart, kept apart from the component so it can be
 * tested without rendering.
 */

/** What the chart plots. Divisions are defined on points, so bands only apply to that. */
export type RatingMetric = 'rating' | 'points'

/**
 * What the chart is laid out by. `game` gives every game the same width; `date` plots one point per
 * day played at its real date.
 */
export type RatingAxis = 'game' | 'date'

const DAY_MS = 24 * 60 * 60 * 1000

/**
 * How many days apart two days played have to be for the date axis to mark the gap as a break
 * rather than draw it like play.
 */
const BREAK_DAYS = 14

export interface RatingChartSeason {
  id: number
  name: string
  startDate: number
  /**
   * When the season is scheduled to end, if known. The bonus pool freezes for the period before
   * it, so the bands stop growing then, matching where players are actually placed.
   */
  endDate?: number
  resetMmr: boolean
  divisionTableVersion: DivisionTableVersion
}

export interface RatingChartPoint {
  /** Counts from 1 across every season of the mode, including games left out by downsampling. */
  gameNumber: number
  changeDate: number
  /**
   * `null` for games played during placement matches: the server never sends a provisional
   * rating. Points are public throughout, so those are always present.
   */
  rating: number | null
  points: number
  seasonId: number
}

/**
 * The points that carry a value for the given metric. The rating view drops placement games
 * (their rating is hidden), while the points view plots every game.
 */
export function pointsForMetric(
  points: ReadonlyArray<RatingChartPoint>,
  metric: RatingMetric,
): ReadonlyArray<RatingChartPoint> {
  return metric === 'rating' ? points.filter(p => p.rating !== null) : points
}

/** A point placed on the chart's horizontal axis. */
export interface PlottedPoint extends RatingChartPoint {
  /** A game number or a timestamp, depending on the axis. */
  x: number
  /**
   * What a point standing for a whole day covers. Only set on the date axis. `games` includes
   * placement games, but `low` and `high` only cover games with a value for the metric.
   */
  day?: { games: number; low: number; high: number }
}

/**
 * Places a history on an axis, leaving out the points with no value for the metric.
 *
 * Games are numbered from the first one in `points`, so a single season starts at game 1. Placement
 * games count toward that number even when they aren't plotted.
 */
export function plotPoints(
  points: ReadonlyArray<RatingChartPoint>,
  metric: RatingMetric,
  axis: RatingAxis,
  seasons: ReadonlyArray<RatingChartSeason>,
): PlottedPoint[] {
  const visible = pointsForMetric(points, metric)
  if (axis === 'game') {
    return visible.map(p => ({ ...p, x: p.gameNumber - points[0].gameNumber + 1 }))
  }

  // The viewer's calendar day. A season that rolls over mid-day splits it, since a day can't belong
  // to both.
  const dayOf = (point: RatingChartPoint) =>
    `${point.seasonId}|${new Date(point.changeDate).toDateString()}`
  const gamesByDay = new Map<string, number>()
  for (const point of points) {
    const day = dayOf(point)
    gamesByDay.set(day, (gamesByDay.get(day) ?? 0) + 1)
  }

  const days: PlottedPoint[] = []
  let currentDay: string | undefined
  for (const point of visible) {
    const value = metric === 'points' ? point.points : point.rating!
    const day = dayOf(point)
    const previous = days[days.length - 1]
    if (day === currentDay && previous?.day) {
      days[days.length - 1] = {
        ...point,
        x: previous.x,
        day: {
          games: previous.day.games,
          low: Math.min(previous.day.low, value),
          high: Math.max(previous.day.high, value),
        },
      }
    } else {
      // Midday rather than the time of the game, so that a session running past midnight doesn't
      // put two days' points minutes apart and draw a jump between them.
      const midday = new Date(point.changeDate).setHours(12, 0, 0, 0)
      // A season can start or end on either side of midday, and its points have to stay within it.
      const seasonIndex = seasons.findIndex(s => s.id === point.seasonId)
      const x = Math.min(
        Math.max(midday, seasons[seasonIndex]?.startDate ?? -Infinity),
        seasons[seasonIndex + 1]?.startDate ?? Infinity,
      )
      days.push({ ...point, x, day: { games: gamesByDay.get(day)!, low: value, high: value } })
      currentDay = day
    }
  }
  return days
}

/**
 * Splits a history into runs drawn as separate lines. Points restart at zero every season, so
 * they always break at a boundary; rating only breaks where a season reset it. Joining across
 * either would draw a fall the player never took.
 */
export function splitOnDiscontinuity<T extends RatingChartPoint>(
  points: ReadonlyArray<T>,
  seasons: ReadonlyArray<RatingChartSeason>,
  metric: RatingMetric,
): T[][] {
  const indexById = new Map(seasons.map((s, i) => [s.id, i]))

  /**
   * Whether a reset fell between two games. Every season in the gap counts, not just the one
   * being arrived in: a reset voids every rating older than itself, so a season the player sat
   * out still breaks the line. The server does the same when it walks back for a previous
   * rating (`getMatchmakingRating` stops at the first reset season it passes, played or not).
   */
  const crossedReset = (from: RatingChartPoint, to: RatingChartPoint) => {
    const fromIndex = indexById.get(from.seasonId)
    const toIndex = indexById.get(to.seasonId)
    // An unknown season shouldn't happen, since seasonId is derived from this same list. If it
    // does, break the line: a spurious gap misleads less than a fall the player never took.
    if (fromIndex === undefined || toIndex === undefined) return true
    return seasons.slice(fromIndex + 1, toIndex + 1).some(s => s.resetMmr)
  }

  const runs: T[][] = []
  let current: T[] = []

  for (const point of points) {
    const previous = current[current.length - 1]
    const crossedSeason = previous !== undefined && previous.seasonId !== point.seasonId
    if (crossedSeason && (metric === 'points' || crossedReset(previous, point))) {
      runs.push(current)
      current = []
    }
    current.push(point)
  }
  if (current.length) runs.push(current)
  return runs
}

/** A stretch of neighboring points drawn as one line, as inclusive indices into the plotted points. */
export interface LineSpan {
  from: number
  to: number
  /** Whether this only bridges a long break between two days played. */
  isBreak: boolean
}

/**
 * Works out which points to join up: see `splitOnDiscontinuity` for where a line has to stop. On
 * the date axis long breaks get a span of their own, so they can be drawn differently from play. By
 * game there are none to mark, since the games on either side sit next to each other.
 */
export function buildLineSpans(
  points: ReadonlyArray<PlottedPoint>,
  seasons: ReadonlyArray<RatingChartSeason>,
  metric: RatingMetric,
  axis: RatingAxis,
): LineSpan[] {
  const spans: LineSpan[] = []
  let index = 0
  for (const run of splitOnDiscontinuity(points, seasons, metric)) {
    let from = index
    for (let i = 1; i < run.length; i++) {
      // Rounded because a clock change makes one of the days an hour shorter or longer.
      const daysApart = Math.round((run[i].x - run[i - 1].x) / DAY_MS)
      if (axis === 'date' && daysApart >= BREAK_DAYS) {
        spans.push({ from, to: index + i - 1, isBreak: false })
        spans.push({ from: index + i - 1, to: index + i, isBreak: true })
        from = index + i
      }
    }
    index += run.length
    spans.push({ from, to: index - 1, isBreak: false })
  }
  return spans
}

/**
 * The division each metal tier starts at, lowest first. The chart only marks these: borders for
 * every sub-division would be too many lines to read.
 */
export const TIER_STARTS: ReadonlyArray<MatchmakingDivision> = [
  MatchmakingDivision.Bronze1,
  MatchmakingDivision.Silver1,
  MatchmakingDivision.Gold1,
  MatchmakingDivision.Platinum1,
  MatchmakingDivision.Diamond1,
  MatchmakingDivision.Champion,
]

export interface SeasonTiers {
  seasonId: number
  /**
   * Where the borders stood at places along the horizontal axis, in order. `borders` holds the
   * points each of `TIER_STARTS` began at; between samples they move in a straight line.
   */
  samples: Array<{ x: number; borders: number[] }>
}

/** The bonus pool and division table that applied at a moment within a season. */
function divisionContextAt(
  seasonIndex: number,
  seasons: ReadonlyArray<RatingChartSeason>,
  at: number,
) {
  const season = seasons[seasonIndex]
  // A season with no scheduled end is bounded by the one that replaced it, if any.
  const end = season.endDate ?? seasons[seasonIndex + 1]?.startDate
  return {
    bonusPool: getTotalBonusPool(
      new Date(at),
      new Date(season.startDate),
      end !== undefined ? new Date(end) : undefined,
    ),
    tableVersion: season.divisionTableVersion,
  }
}

/**
 * How the borders between metal tiers moved during each season on screen.
 *
 * Division bounds are `low + bonusPool * factor` and the pool grows through a season, so the same
 * points are worth a lower division later on. Judging a whole season by one pool would show players
 * in divisions they weren't in at the time.
 */
export function buildSeasonTiers(
  points: ReadonlyArray<PlottedPoint>,
  seasons: ReadonlyArray<RatingChartSeason>,
  solo: boolean,
  axis: RatingAxis,
): SeasonTiers[] {
  if (!points.length) return []
  const first = points[0].x
  const last = points[points.length - 1].x
  const played = seasons.flatMap((season, index) => {
    const inSeason = points.filter(p => p.seasonId === season.id)
    return inSeason.length ? [{ season, index, inSeason }] : []
  })

  return played.map(({ season, index, inSeason }, i) => {
    const next = played[i + 1]
    let moments: Array<{ x: number; at: number }>
    if (axis === 'game') {
      moments = inSeason.map(p => ({ x: p.x, at: p.changeDate }))
      // Reach the next season's first game, so that the seasons meet.
      if (next) moments.push({ x: next.inSeason[0].x, at: moments[moments.length - 1].at })
    } else {
      const from = i === 0 ? first : Math.max(first, season.startDate)
      // Not the next season played: the borders in between belong to seasons that were sat out.
      const nextStart = seasons[index + 1]?.startDate
      const to = Math.min(nextStart ?? last, last)
      const end = season.endDate ?? nextStart
      // The pool grows steadily until it freezes, so that's the only place a border bends.
      const freeze = end !== undefined ? end - MATCHMAKING_BONUS_FREEZE_PERIOD_MS : undefined
      moments = [from, ...(freeze && freeze > from && freeze < to ? [freeze] : []), to].map(x => ({
        x,
        at: x,
      }))
    }

    return {
      seasonId: season.id,
      samples: moments.map(({ x, at }) => {
        const lows = new Map(
          getAllDivisionsWithBounds(solo, divisionContextAt(index, seasons, at)).map(
            ([division, low]) => [division, low],
          ),
        )
        return { x, borders: TIER_STARTS.map(division => lows.get(division)!) }
      }),
    }
  })
}

/**
 * The division a point's total placed the player in at the time, or `undefined` during placement
 * matches, when they had none.
 */
export function divisionAtPoint(
  point: RatingChartPoint,
  seasons: ReadonlyArray<RatingChartSeason>,
  solo: boolean,
): MatchmakingDivision | undefined {
  const index = seasons.findIndex(s => s.id === point.seasonId)
  if (point.rating === null || index < 0) return undefined
  return pointsToMatchmakingDivision(
    solo,
    point.points,
    divisionContextAt(index, seasons, point.changeDate),
  )
}

/**
 * Lowest and highest value in view for the given metric.
 *
 * A loop rather than `Math.min(...values)`: a spread passes one argument per game, which a
 * long history can push past the engine's call-argument limit.
 */
export function valueExtent(
  points: ReadonlyArray<RatingChartPoint>,
  metric: RatingMetric,
): { min: number; max: number } {
  let min = Infinity
  let max = -Infinity
  for (const point of points) {
    const value = metric === 'points' ? point.points : point.rating
    if (value === null) continue
    if (value < min) min = value
    if (value > max) max = value
  }
  return { min, max }
}

/**
 * Ticks for an all-time x-axis: one per season roll, labelled by season name. Evenly spaced
 * values land wherever the tick algorithm likes and crowd each other; season rolls are the
 * landmarks that mean something. By date they sit where the season started, and by game at the
 * season's first plotted game.
 */
export function seasonAxisTicks(
  points: ReadonlyArray<PlottedPoint>,
  seasons: ReadonlyArray<RatingChartSeason>,
  axis: RatingAxis,
): Array<{ value: number; label: string }> {
  if (!points.length) return []
  const first = points[0].x
  const last = points[points.length - 1].x
  return seasons
    .flatMap(s => {
      const firstInSeason = points.find(p => p.seasonId === s.id)
      if (!firstInSeason) return []
      const value = axis === 'game' ? firstInSeason.x : Math.max(s.startDate, first)
      return [{ value, label: s.name }]
    })
    .filter(tick => tick.value <= last)
}

/** Round game numbers to label along `first`..`last`, plus the first game itself. */
export function gameAxisTicks(first: number, last: number): number[] {
  const MAX_TICKS = 8
  let step = 1
  for (let scale = 1; (last - first) / step > MAX_TICKS; scale *= 10) {
    step = [1, 2, 5, 10].map(n => n * scale).find(s => (last - first) / s <= MAX_TICKS) ?? step
  }
  const ticks = [first]
  for (let tick = (Math.floor(first / step) + 1) * step; tick <= last; tick += step) {
    // Anything closer to the first game than this would have its label run into it.
    if (tick - first >= step / 2) ticks.push(tick)
  }
  return ticks
}

/** Evenly spaced dates to label along `first`..`last`, never more than one per day. */
export function dateAxisTicks(first: number, last: number): number[] {
  const MAX_INTERVALS = 5
  const days = Math.floor((last - first) / DAY_MS)
  const intervals = Math.min(MAX_INTERVALS, days)
  if (intervals < 1) return [first]
  return Array.from({ length: intervals + 1 }, (_, i) => first + ((last - first) * i) / intervals)
}
