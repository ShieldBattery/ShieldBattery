import { describe, expect, test } from 'vitest'
import { MATCHMAKING_BONUS_FREEZE_PERIOD_MS } from '../../common/matchmaking'
import {
  getBarSegments,
  getFinalStretchSpan,
  getSeasonProgress,
  MAX_WEEK_SEGMENTS,
  SEASON_FINAL_STRETCH_MS,
  SeasonPhase,
} from './season-strip'

const DAY_MS = 24 * 60 * 60 * 1000
const WEEK_MS = 7 * DAY_MS
const START = 1_700_000_000_000

describe('client/ladder/season-strip/getSeasonProgress', () => {
  test('counts weeks back from the end and rounds the total up', () => {
    const end = START + 11 * WEEK_MS + 3 * DAY_MS
    expect(getSeasonProgress(START, end, START)).toMatchObject({ week: 1, totalWeeks: 12 })
    expect(getSeasonProgress(START, end, START + 3 * DAY_MS - 1)).toMatchObject({ week: 1 })
    expect(getSeasonProgress(START, end, START + 3 * DAY_MS)).toMatchObject({ week: 2 })
    expect(getSeasonProgress(START, end, end - WEEK_MS - 1)).toMatchObject({ week: 11 })
    expect(getSeasonProgress(START, end, end - WEEK_MS)).toMatchObject({ week: 12 })
    expect(getSeasonProgress(START, end, end)).toMatchObject({ week: 12, totalWeeks: 12 })
  })

  test('counts a whole-week season from its start and never reports a week past the total', () => {
    const end = START + 12 * WEEK_MS
    expect(getSeasonProgress(START, end, START)).toMatchObject({ week: 1, totalWeeks: 12 })
    expect(getSeasonProgress(START, end, START + WEEK_MS)).toMatchObject({ week: 2 })
    expect(getSeasonProgress(START, end, end - 1)).toMatchObject({ week: 12, totalWeeks: 12 })
    expect(getSeasonProgress(START, end, end)).toMatchObject({ week: 12, progress: 1 })
  })

  test('switches phase at the final stretch and the bonus freeze', () => {
    const end = START + 12 * WEEK_MS
    expect(getSeasonProgress(START, end, end - SEASON_FINAL_STRETCH_MS - 1).phase).toBe(
      SeasonPhase.Regular,
    )
    expect(getSeasonProgress(START, end, end - SEASON_FINAL_STRETCH_MS).phase).toBe(
      SeasonPhase.FinalStretch,
    )
    expect(getSeasonProgress(START, end, end - MATCHMAKING_BONUS_FREEZE_PERIOD_MS - 1).phase).toBe(
      SeasonPhase.FinalStretch,
    )
    expect(getSeasonProgress(START, end, end - MATCHMAKING_BONUS_FREEZE_PERIOD_MS).phase).toBe(
      SeasonPhase.FinalWeek,
    )
  })

  test('splits the bar into weeks counted back from the end', () => {
    const end = START + 10 * WEEK_MS + 3 * DAY_MS
    const segments = getBarSegments(START, end, START + 3 * DAY_MS + DAY_MS)
    expect(segments).toHaveLength(11)
    expect(segments[0].weeks).toBeCloseTo(3 / 7)
    expect(segments[0].elapsed).toBe(1)
    segments.slice(1).forEach(segment => expect(segment.weeks).toBe(1))
    expect(segments[1].elapsed).toBeCloseTo(1 / 7)
    expect(segments[2].elapsed).toBe(0)
    expect(segments.map(segment => segment.final)).toEqual([
      ...Array<boolean>(9).fill(false),
      true,
      true,
    ])
  })

  test('merges the weeks before the final two on a season with too many weeks to show', () => {
    const end = START + (MAX_WEEK_SEGMENTS + 1) * WEEK_MS
    const segments = getBarSegments(START, end, START)
    expect(segments.map(segment => segment.weeks)).toEqual([MAX_WEEK_SEGMENTS - 1, 1, 1])
    expect(segments.map(segment => segment.final)).toEqual([false, true, true])
  })

  test('draws a season shorter than the final stretch as all final segments', () => {
    const end = START + 10 * DAY_MS
    const segments = getBarSegments(START, end, START)
    expect(segments).toHaveLength(2)
    expect(segments[0].weeks).toBeCloseTo(3 / 7)
    expect(segments[1].weeks).toBe(1)
    expect(segments.every(segment => segment.final)).toBe(true)
  })

  test('finds where the final stretch starts along a multi-week bar', () => {
    const end = START + 10 * WEEK_MS + 3 * DAY_MS
    const span = getFinalStretchSpan(getBarSegments(START, end, START))
    expect(span.gapsBefore).toBe(9)
    expect(span.fraction).toBeCloseTo((8 + 3 / 7) / (10 + 3 / 7))
  })

  test('finds where the final stretch starts along a merged bar', () => {
    const end = START + (MAX_WEEK_SEGMENTS + 1) * WEEK_MS
    const span = getFinalStretchSpan(getBarSegments(START, end, START))
    expect(span.gapsBefore).toBe(1)
    expect(span.fraction).toBeCloseTo((MAX_WEEK_SEGMENTS - 1) / (MAX_WEEK_SEGMENTS + 1))
  })

  test('starts the final stretch at the beginning of a season shorter than it', () => {
    const end = START + 10 * DAY_MS
    const span = getFinalStretchSpan(getBarSegments(START, end, START))
    expect(span).toEqual({ fraction: 0, gapsBefore: 0 })
  })
})
