import { describe, expect, test } from 'vitest'
import {
  combineProgress,
  isProgressMetric,
  PROGRESS_METRICS,
  ProgressValues,
  toProgressDay,
} from './progress'

describe('common/progress#isProgressMetric', () => {
  test('accepts every metric in the registry', () => {
    for (const metric of Object.keys(PROGRESS_METRICS)) {
      expect(isProgressMetric(metric)).toBe(true)
    }
  })

  test('rejects unknown names, including inherited object properties', () => {
    expect(isProgressMetric('notAMetric')).toBe(false)
    expect(isProgressMetric('')).toBe(false)
    expect(isProgressMetric('toString')).toBe(false)
    expect(isProgressMetric('__proto__')).toBe(false)
  })
})

describe('common/progress#combineProgress', () => {
  test('adds observations of sum metrics to the stored value', () => {
    expect(combineProgress({ gamesPlayed: 4 }, { gamesPlayed: 3 })).toEqual({ gamesPlayed: 7 })
  })

  test('takes the maximum for max metrics', () => {
    expect(combineProgress({ peakDivision: 2 }, { peakDivision: 5 })).toEqual({ peakDivision: 5 })
  })

  test('omits a max observation below the stored value', () => {
    expect(combineProgress({ peakDivision: 5 }, { peakDivision: 2 })).toEqual({})
  })

  test('omits a max observation equal to the stored value', () => {
    expect(combineProgress({ rankedSeasons: 3 }, { rankedSeasons: 3 })).toEqual({})
  })

  test('omits a sum observation of 0', () => {
    expect(combineProgress({ gamesPlayed: 4 }, { gamesPlayed: 0 })).toEqual({})
  })

  test('treats metrics that have no stored value as 0', () => {
    expect(combineProgress({}, { gamesPlayed: 2, peakDivision: 3 })).toEqual({
      gamesPlayed: 2,
      peakDivision: 3,
    })
    expect(combineProgress({}, { peakDivision: 0 })).toEqual({})
  })

  test('returns only the metrics that changed', () => {
    expect(
      combineProgress(
        { gamesPlayed: 4, peakDivision: 5, leagueWins: 10 },
        { gamesPlayed: 1, peakDivision: 2, leagueWins: 0 },
      ),
    ).toEqual({ gamesPlayed: 5 })
  })

  test('counts a day once, however often it is observed', () => {
    const day = toProgressDay(new Date('2026-07-01T23:59:59Z'))
    const first = combineProgress({}, { lastChatDay: day })
    expect(first).toEqual({ lastChatDay: day, chatDays: 1 })
    expect(combineProgress(first, { lastChatDay: day })).toEqual({})
    expect(combineProgress(first, { lastChatDay: day - 1 })).toEqual({})
    expect(
      combineProgress(first, { lastChatDay: toProgressDay(new Date('2026-07-02T00:00:00Z')) }),
    ).toEqual({ lastChatDay: day + 1, chatDays: 2 })
  })

  test('ignores observations of a metric that counts increases', () => {
    expect(combineProgress({ lastChatDay: 5, chatDays: 3 }, { chatDays: 1 })).toEqual({})
    expect(
      combineProgress({ lastChatDay: 5, chatDays: 3 }, { lastChatDay: 6, chatDays: 1 }),
    ).toEqual({ lastChatDay: 6, chatDays: 4 })
  })

  test("doesn't modify its inputs", () => {
    const current: ProgressValues = { gamesPlayed: 4 }
    const observed: ProgressValues = { gamesPlayed: 1 }
    combineProgress(current, observed)
    expect(current).toEqual({ gamesPlayed: 4 })
    expect(observed).toEqual({ gamesPlayed: 1 })
  })

  test('ignores keys that are not known metrics', () => {
    const observed = { gamesPlayed: 1, bogus: 5, toString: 2 } as unknown as ProgressValues
    expect(combineProgress({}, observed)).toEqual({ gamesPlayed: 1 })
  })

  test('ignores non-finite and non-numeric values', () => {
    const observed = {
      gamesPlayed: Number.NaN,
      msPlayed: Infinity,
      ffaWins: -Infinity,
      umsGames: '3',
      leagueWins: 2,
    } as unknown as ProgressValues
    expect(combineProgress({}, observed)).toEqual({ leagueWins: 2 })
  })
})
