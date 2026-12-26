import { describe, expect, test } from 'vitest'
import {
  getAllDivisionsWithBounds,
  getDivisionContext,
  makeSeasonId,
  MATCHMAKING_BONUS_FREEZE_PERIOD_MS,
  MatchmakingDivision,
  MatchmakingSeasonJson,
} from '../../common/matchmaking'
import {
  buildLineSpans,
  buildSeasonTiers,
  dateAxisTicks,
  divisionAtPoint,
  gameAxisTicks,
  plotPoints,
  PlottedPoint,
  pointsForMetric,
  RatingChartPoint,
  RatingChartSeason,
  seasonAxisTicks,
  splitOnDiscontinuity,
  TIER_STARTS,
  valueExtent,
} from './rating-chart-data'

const DAY = 24 * 60 * 60 * 1000
const SEASON_LENGTH = 120 * DAY
const START = Date.UTC(2025, 0, 1)

function season(id: number, resetMmr: boolean): RatingChartSeason {
  return {
    id,
    name: `Season ${id}`,
    startDate: START + (id - 1) * SEASON_LENGTH,
    resetMmr,
    divisionTableVersion: 2,
  }
}

/** `count` games inside `seasonId`, evenly spaced through that season. */
function games(
  seasonId: number,
  count: number,
  ratingAt: (i: number) => number,
): RatingChartPoint[] {
  const seasonStart = START + (seasonId - 1) * SEASON_LENGTH
  return Array.from({ length: count }, (_, i) => ({
    gameNumber: (seasonId - 1) * 1000 + i + 1,
    changeDate: seasonStart + DAY + (i * (SEASON_LENGTH - 2 * DAY)) / Math.max(count, 1),
    rating: ratingAt(i),
    points: ratingAt(i) * 4,
    seasonId,
  }))
}

describe('splitOnDiscontinuity', () => {
  // Season 2 carries MMR over; season 3 resets it.
  const seasons = [season(1, true), season(2, false), season(3, true)]
  const history = [
    ...games(1, 5, i => 1500 + i),
    ...games(2, 5, i => 1600 + i),
    ...games(3, 5, i => 1500 + i),
  ]

  test('rating breaks only where a season reset it', () => {
    const runs = splitOnDiscontinuity(history, seasons, 'rating')
    // seasons 1+2 join (no reset), season 3 starts a new run
    expect(runs).toHaveLength(2)
    expect(runs[0].map(p => p.seasonId)).toEqual([1, 1, 1, 1, 1, 2, 2, 2, 2, 2])
    expect(runs[1].every(p => p.seasonId === 3)).toBe(true)
  })

  test('points break at every season boundary, reset or not', () => {
    const runs = splitOnDiscontinuity(history, seasons, 'points')
    expect(runs).toHaveLength(3)
    expect(runs.map(r => r[0].seasonId)).toEqual([1, 2, 3])
  })

  test('every point survives the split', () => {
    for (const metric of ['rating', 'points'] as const) {
      const runs = splitOnDiscontinuity(history, seasons, metric)
      expect(runs.flat()).toEqual(history)
    }
  })

  test('an empty history produces no runs', () => {
    expect(splitOnDiscontinuity([], seasons, 'rating')).toEqual([])
  })

  test('a reset in a season the player sat out still breaks the line', () => {
    // Play season 1, skip season 2 entirely (which resets), come back in season 3 (which
    // doesn't). The server voids the season 1 rating at season 2's reset whether or not it was
    // played, so joining these would draw a fall that never happened.
    const skipped = [season(1, false), season(2, true), season(3, false)]
    const history = [...games(1, 4, () => 1800), ...games(3, 4, () => 1500)]

    const runs = splitOnDiscontinuity(history, skipped, 'rating')
    expect(runs).toHaveLength(2)
    expect(runs[0].every(p => p.seasonId === 1)).toBe(true)
    expect(runs[1].every(p => p.seasonId === 3)).toBe(true)
  })

  test('a skipped season without a reset still joins', () => {
    // Same shape, but nothing in the gap resets, so the rating genuinely carried across.
    const skipped = [season(1, false), season(2, false), season(3, false)]
    const history = [...games(1, 4, () => 1800), ...games(3, 4, () => 1820)]

    expect(splitOnDiscontinuity(history, skipped, 'rating')).toHaveLength(1)
  })

  test('a single season is one run regardless of metric', () => {
    const single = games(2, 4, i => 1600 + i)
    expect(splitOnDiscontinuity(single, seasons, 'rating')).toHaveLength(1)
    expect(splitOnDiscontinuity(single, seasons, 'points')).toHaveLength(1)
  })
})

describe('buildSeasonTiers', () => {
  const seasons = [season(1, true), season(2, false), season(3, true)]
  const allGames = [
    ...games(1, 4, () => 1500),
    ...games(2, 4, () => 1600),
    ...games(3, 4, () => 1700),
  ]
  const byDate = plotPoints(allGames, 'points', 'date', seasons)
  const byGame = plotPoints(allGames, 'points', 'game', seasons)
  const CHAMPION = TIER_STARTS.indexOf(MatchmakingDivision.Champion)

  test('has one entry per season played', () => {
    const ids = (points: PlottedPoint[]) =>
      buildSeasonTiers(points, seasons, true, 'date').map(s => s.seasonId)
    expect(ids(byDate)).toEqual([1, 2, 3])
    expect(
      ids(
        plotPoints(
          games(3, 4, () => 1700),
          'points',
          'date',
          seasons,
        ),
      ),
    ).toEqual([3])
  })

  test('by date, seasons meet where the next one starts', () => {
    const [one, two, three] = buildSeasonTiers(byDate, seasons, true, 'date')
    expect(one.samples[0].x).toBe(byDate[0].x)
    expect(one.samples.at(-1)!.x).toBe(seasons[1].startDate)
    expect(two.samples[0].x).toBe(seasons[1].startDate)
    expect(three.samples.at(-1)!.x).toBe(byDate.at(-1)!.x)
  })

  test("by game, seasons meet at the next one's first game", () => {
    const [one, two] = buildSeasonTiers(byGame, seasons, true, 'game')
    expect(one.samples.map(s => s.x)).toEqual([1, 2, 3, 4, 1001])
    expect(two.samples[0].x).toBe(1001)
  })

  test('borders rise through a season and start over in the next', () => {
    for (const [points, axis] of [
      [byDate, 'date'],
      [byGame, 'game'],
    ] as const) {
      const [one, two] = buildSeasonTiers(points, seasons, true, axis)
      const start = one.samples[0].borders[CHAMPION]
      const end = one.samples.at(-1)!.borders[CHAMPION]
      expect(end).toBeGreaterThan(start)
      expect(two.samples[0].borders[CHAMPION]).toBeLessThan(end)
    }
  })

  test('by date, borders stop where a season that was sat out starts', () => {
    const points = plotPoints(
      [...games(1, 4, () => 1500), ...games(3, 4, () => 1700)],
      'points',
      'date',
      seasons,
    )
    const [one, three] = buildSeasonTiers(points, seasons, true, 'date')
    expect(one.samples.at(-1)!.x).toBe(seasons[1].startDate)
    expect(three.samples[0].x).toBe(seasons[2].startDate)
  })

  test('by date, borders go flat once the bonus pool freezes', () => {
    const [one] = buildSeasonTiers(byDate, seasons, true, 'date')
    const [, freeze, end] = one.samples
    expect(freeze.x).toBe(seasons[1].startDate - MATCHMAKING_BONUS_FREEZE_PERIOD_MS)
    expect(end.borders).toEqual(freeze.borders)
  })

  test('by game, borders are where players were placed at the time', () => {
    const [one] = buildSeasonTiers(byGame, seasons, true, 'game')
    const placementSeason: MatchmakingSeasonJson = {
      ...seasons[0],
      id: makeSeasonId(1),
      endDate: seasons[1].startDate,
    }
    for (const [i, game] of byGame.slice(0, 4).entries()) {
      const bounds = getAllDivisionsWithBounds(
        true,
        getDivisionContext(new Date(game.changeDate), placementSeason),
      )
      expect(one.samples[i].borders).toEqual(
        TIER_STARTS.map(d => bounds.find(([division]) => division === d)![1]),
      )
    }
  })

  test('solo and team ladders have different borders', () => {
    const at = (solo: boolean) => buildSeasonTiers(byDate, seasons, solo, 'date')[0].samples[0]
    expect(at(true).borders).not.toEqual(at(false).borders)
  })

  test('an empty history has no tiers', () => {
    expect(buildSeasonTiers([], seasons, true, 'date')).toEqual([])
  })
})

describe('divisionAtPoint', () => {
  const seasons = [season(1, true), season(2, false)]
  const pointAt = (day: number, rating: number | null = 1700): RatingChartPoint => ({
    gameNumber: 1,
    changeDate: START + day * DAY,
    rating,
    points: 6000,
    seasonId: 1,
  })

  test('the same points are worth less later in the season', () => {
    const early = divisionAtPoint(pointAt(1), seasons, true)!
    const late = divisionAtPoint(pointAt(100), seasons, true)!
    const order = Object.values(MatchmakingDivision)
    expect(order.indexOf(late)).toBeLessThan(order.indexOf(early))
  })

  test('there is no division during placement matches', () => {
    expect(divisionAtPoint(pointAt(1, null), seasons, true)).toBeUndefined()
  })
})

describe('pointsForMetric', () => {
  // The first games of a reset are placements: the server sends them without a rating.
  const history = games(1, 6, i => 1500 + i).map((p, i) => ({
    ...p,
    rating: i < 4 ? null : p.rating,
  }))

  test('the rating view drops placement games', () => {
    const visible = pointsForMetric(history, 'rating')
    expect(visible).toHaveLength(2)
    expect(visible.every(p => p.rating !== null)).toBe(true)
  })

  test('the points view keeps every game', () => {
    expect(pointsForMetric(history, 'points')).toHaveLength(6)
  })
})

describe('valueExtent', () => {
  const points = games(1, 3, i => 1500 + i * 100)

  test('reads the metric being plotted', () => {
    expect(valueExtent(points, 'rating')).toEqual({ min: 1500, max: 1700 })
    expect(valueExtent(points, 'points')).toEqual({ min: 6000, max: 6800 })
  })

  test('a hidden rating cannot drag the extent', () => {
    // Placement games carry no rating; even if one reaches this unfiltered, it must not
    // register as a bound.
    const withHidden: RatingChartPoint[] = [
      { gameNumber: 1, changeDate: 0, rating: null, points: 6000, seasonId: 1 },
      { gameNumber: 2, changeDate: 1, rating: 1600, points: 6400, seasonId: 1 },
    ]
    expect(valueExtent(withHidden, 'rating')).toEqual({ min: 1600, max: 1600 })
  })

  test('handles a history far past the argument-spread limit', () => {
    // Math.min(...values) throws RangeError somewhere north of ~100k arguments; a veteran's
    // history is well within reach of that, so the implementation must not spread.
    const huge: RatingChartPoint[] = Array.from({ length: 200_000 }, (_, i) => ({
      gameNumber: i + 1,
      changeDate: i,
      rating: 1500 + (i % 500),
      points: 6000,
      seasonId: 1,
    }))
    expect(() => valueExtent(huge, 'rating')).not.toThrow()
    expect(valueExtent(huge, 'rating')).toEqual({ min: 1500, max: 1999 })
  })
})

describe('seasonAxisTicks', () => {
  const seasons = [season(1, true), season(2, false), season(3, true)]
  const allGames = [
    ...games(1, 4, () => 1500),
    ...games(2, 4, () => 1600),
    ...games(3, 4, () => 1700),
  ]

  const history = plotPoints(allGames, 'rating', 'date', seasons)

  test('one tick per season played, labelled by season', () => {
    const ticks = seasonAxisTicks(history, seasons, 'date')
    expect(ticks.map(t => t.label)).toEqual(['Season 1', 'Season 2', 'Season 3'])
  })

  test('the first tick is clamped to the first game, not the season start', () => {
    // Season 1 began before this player's first game; a tick at the season start would sit
    // off the left edge of the axis.
    const ticks = seasonAxisTicks(history, seasons, 'date')
    expect(ticks[0].value).toBe(history[0].x)
  })

  test('by game, a season sits at its first plotted game', () => {
    const byGame = plotPoints(allGames, 'rating', 'game', seasons)
    expect(seasonAxisTicks(byGame, seasons, 'game').map(t => t.value)).toEqual([1, 1001, 2001])
  })

  test('ignores seasons with no games', () => {
    const onlyMiddle = plotPoints(
      games(2, 4, () => 1600),
      'rating',
      'date',
      seasons,
    )
    expect(seasonAxisTicks(onlyMiddle, seasons, 'date').map(t => t.label)).toEqual(['Season 2'])
  })

  test('an empty history has no ticks', () => {
    expect(seasonAxisTicks([], seasons, 'date')).toEqual([])
  })
})

describe('plotPoints', () => {
  const seasons = [season(1, true), season(2, false)]

  /** Games at the given local times, rated 1500, 1510, 1520... */
  const at = (...times: Date[]): RatingChartPoint[] =>
    times.map((time, i) => ({
      gameNumber: 41 + i,
      changeDate: Number(time),
      rating: 1500 + i * 10,
      points: 6000 + i,
      seasonId: 1,
    }))

  test('by game, numbering starts at the first game given', () => {
    const plotted = plotPoints(
      at(new Date(2025, 0, 5, 20), new Date(2025, 0, 5, 21), new Date(2025, 5, 1)),
      'rating',
      'game',
      seasons,
    )
    expect(plotted.map(p => p.x)).toEqual([1, 2, 3])
  })

  test('by game, hidden placement games still count', () => {
    const history = games(1, 6, i => 1500 + i).map((p, i) => ({
      ...p,
      rating: i < 4 ? null : p.rating,
    }))
    expect(plotPoints(history, 'rating', 'game', seasons).map(p => p.x)).toEqual([5, 6])
  })

  test('by date, a day becomes one point at its last game', () => {
    const history = at(
      new Date(2025, 0, 5, 20),
      new Date(2025, 0, 5, 21),
      new Date(2025, 0, 5, 22),
      new Date(2025, 0, 6, 0, 5),
    )
    history[1].rating = 1400

    const plotted = plotPoints(history, 'rating', 'date', seasons)
    expect(plotted.map(p => p.rating)).toEqual([1520, 1530])
    expect(plotted[0].changeDate).toBe(history[2].changeDate)
    // A session running past midnight still leaves its days a day apart.
    expect(plotted.map(p => p.x)).toEqual([
      Number(new Date(2025, 0, 5, 12)),
      Number(new Date(2025, 0, 6, 12)),
    ])
    expect(plotted.map(p => p.day)).toEqual([
      { games: 3, low: 1400, high: 1520 },
      { games: 1, low: 1530, high: 1530 },
    ])
  })

  test("by date, a day's count includes hidden placement games but its range does not", () => {
    const history = at(...[18, 19, 20, 21].map(hour => new Date(2025, 0, 5, hour)))
    history[0].rating = null
    history[1].rating = null

    const [day] = plotPoints(history, 'rating', 'date', seasons)
    expect(day.day).toEqual({ games: 4, low: 1520, high: 1530 })
  })

  test.each([9, 18])('by date, a season roll at %i:00 splits the day it falls on', hour => {
    const roll = Number(new Date(2025, 0, 5, hour))
    const rollingSeasons = [season(1, true), { ...season(2, false), startDate: roll }]
    const history = at(new Date(2025, 0, 5, hour - 1), new Date(2025, 0, 5, hour + 1))
    history[1].seasonId = 2

    const plotted = plotPoints(history, 'points', 'date', rollingSeasons)
    expect(plotted).toHaveLength(2)
    // Each half stays on its own side of the roll, wherever midday is.
    expect(plotted[0].x).toBeLessThanOrEqual(roll)
    expect(plotted[1].x).toBeGreaterThanOrEqual(roll)
    expect(seasonAxisTicks(plotted, rollingSeasons, 'date')).toHaveLength(2)
  })

  test('an empty history plots nothing', () => {
    expect(plotPoints([], 'rating', 'game', seasons)).toEqual([])
    expect(plotPoints([], 'rating', 'date', seasons)).toEqual([])
  })
})

describe('buildLineSpans', () => {
  const onDays = (...days: Array<[day: number, seasonId?: number]>) =>
    days.map(([day, seasonId = 1], i) => ({
      gameNumber: i + 1,
      changeDate: START + day * DAY,
      rating: 1500,
      points: 6000,
      seasonId,
      x: START + day * DAY,
    }))
  const seasons = [season(1, true), season(2, false)]

  test('a clock change does not shorten a two-week break', () => {
    const points = onDays([0], [14])
    points[1].x -= 60 * 60 * 1000
    expect(buildLineSpans(points, seasons, 'rating', 'date').some(s => s.isBreak)).toBe(true)
  })

  test('breaks of two weeks or more get a span of their own', () => {
    const points = onDays([0], [13], [27], [28])
    expect(buildLineSpans(points, seasons, 'rating', 'date')).toEqual([
      { from: 0, to: 1, isBreak: false },
      { from: 1, to: 2, isBreak: true },
      { from: 2, to: 3, isBreak: false },
    ])
  })

  test('a lone day between breaks still gets a span', () => {
    const points = onDays([0], [20], [40])
    expect(buildLineSpans(points, seasons, 'rating', 'date').filter(s => !s.isBreak)).toEqual([
      { from: 0, to: 0, isBreak: false },
      { from: 1, to: 1, isBreak: false },
      { from: 2, to: 2, isBreak: false },
    ])
  })

  test('by game there are no breaks', () => {
    const points = plotPoints(onDays([0], [40], [41]), 'rating', 'game', seasons)
    expect(buildLineSpans(points, seasons, 'rating', 'game')).toEqual([
      { from: 0, to: 2, isBreak: false },
    ])
  })

  test('nothing bridges a season where points restart', () => {
    const points = onDays([0], [1], [130, 2], [131, 2])
    expect(buildLineSpans(points, seasons, 'points', 'date')).toEqual([
      { from: 0, to: 1, isBreak: false },
      { from: 2, to: 3, isBreak: false },
    ])
  })

  test('an empty history has no spans', () => {
    expect(buildLineSpans([], seasons, 'rating', 'date')).toEqual([])
  })
})

describe('dateAxisTicks', () => {
  test('spaces labels evenly from the first day to the last', () => {
    expect(dateAxisTicks(START, START + 100 * DAY)).toEqual(
      [0, 20, 40, 60, 80, 100].map(day => START + day * DAY),
    )
  })

  test('never labels the same day twice', () => {
    expect(dateAxisTicks(START, START + 2 * DAY)).toHaveLength(3)
    expect(dateAxisTicks(START, START)).toEqual([START])
  })
})

describe('gameAxisTicks', () => {
  test('labels the first game and then round numbers', () => {
    expect(gameAxisTicks(1, 196)).toEqual([1, 50, 100, 150])
    expect(gameAxisTicks(1, 6)).toEqual([1, 2, 3, 4, 5, 6])
  })

  test('skips a round number too close to the first game', () => {
    expect(gameAxisTicks(48, 240)).toEqual([48, 100, 150, 200])
  })

  test('handles a single game', () => {
    expect(gameAxisTicks(1, 1)).toEqual([1])
  })

  test('stays readable for the longest histories', () => {
    expect(gameAxisTicks(1, 8000).length).toBeLessThanOrEqual(9)
  })
})
