import { describe, expect, test } from 'vitest'
import {
  countText,
  dateNeedsYear,
  reportedByText,
  reportedGamesPercent,
  reportedGamesShareText,
  reportedGamesValueText,
  resolutionBreakdownText,
  timesReportedText,
} from './report-history-format'

const grouped = (value: number) => value.toLocaleString('en-US')

describe('client/games/report-history-format/countText', () => {
  test('uses the singular noun only for exactly one', () => {
    expect(countText(0, 'player', 'players')).toBe('0 players')
    expect(countText(1, 'player', 'players')).toBe('1 player')
    expect(countText(2, 'player', 'players')).toBe('2 players')
  })

  test('formats the count', () => {
    expect(countText(1234, 'game', 'games', grouped)).toBe('1,234 games')
  })
})

describe('client/games/report-history-format/reportedGamesPercent', () => {
  test('is undefined when no games were played', () => {
    expect(reportedGamesPercent(0, 0)).toBeUndefined()
    expect(reportedGamesPercent(3, 0)).toBeUndefined()
  })

  test('rounds to a whole percentage', () => {
    expect(reportedGamesPercent(0, 40)).toBe(0)
    expect(reportedGamesPercent(3, 40)).toBe(8)
    expect(reportedGamesPercent(1, 3)).toBe(33)
    expect(reportedGamesPercent(2, 3)).toBe(67)
  })

  test('is capped at 100', () => {
    expect(reportedGamesPercent(5, 5)).toBe(100)
    expect(reportedGamesPercent(7, 5)).toBe(100)
  })
})

describe('client/games/report-history-format/reportedGamesShareText', () => {
  test('describes the share of games played', () => {
    expect(reportedGamesShareText(3, 40, 90)).toBe(
      'Reported in 3 of 40 games played in the last 90 days (8%)',
    )
    expect(reportedGamesShareText(1, 1, 1)).toBe(
      'Reported in 1 of 1 game played in the last 1 day (100%)',
    )
  })

  test('caps the share at 100%', () => {
    expect(reportedGamesShareText(4, 2, 90)).toBe(
      'Reported in 4 of 2 games played in the last 90 days (100%)',
    )
  })

  test('says when no games were played', () => {
    expect(reportedGamesShareText(0, 0, 90)).toBe('No games played in the last 90 days')
  })

  test('still mentions reported games when none were played', () => {
    expect(reportedGamesShareText(2, 0, 90)).toBe(
      'No games played in the last 90 days, but reported in 2 games',
    )
    expect(reportedGamesShareText(1, 0, 90)).toBe(
      'No games played in the last 90 days, but reported in 1 game',
    )
  })

  test('formats the counts', () => {
    expect(reportedGamesShareText(1200, 4000, 90, grouped)).toBe(
      'Reported in 1,200 of 4,000 games played in the last 90 days (30%)',
    )
  })
})

describe('client/games/report-history-format/resolutionBreakdownText', () => {
  test('joins the nonzero counts', () => {
    expect(resolutionBreakdownText({ actioned: 2, abusive: 1, pending: 1 })).toBe(
      '2 actioned · 1 abusive · 1 pending',
    )
  })

  test('omits zero counts', () => {
    expect(resolutionBreakdownText({ actioned: 0, abusive: 3, pending: 0 })).toBe('3 abusive')
    expect(resolutionBreakdownText({ actioned: 2, abusive: 0, pending: 5 })).toBe(
      '2 actioned · 5 pending',
    )
  })

  test('is empty when every count is zero', () => {
    expect(resolutionBreakdownText({ actioned: 0, abusive: 0, pending: 0 })).toBe('')
    expect(
      resolutionBreakdownText({ actioned: 0, abusive: 0, pending: 0, dismissed: 0, duplicate: 0 }),
    ).toBe('')
  })

  test('includes dismissed and duplicate counts when given', () => {
    expect(
      resolutionBreakdownText({ actioned: 1, abusive: 0, pending: 1, dismissed: 2, duplicate: 3 }),
    ).toBe('1 actioned · 2 dismissed · 3 duplicate · 1 pending')
  })
})

describe('client/games/report-history-format/reportedByText', () => {
  test('handles the singular', () => {
    expect(reportedByText(0)).toBe('Reported by 0 players')
    expect(reportedByText(1)).toBe('Reported by 1 player')
    expect(reportedByText(12)).toBe('Reported by 12 players')
  })
})

describe('client/games/report-history-format/timesReportedText', () => {
  test('handles the singular', () => {
    expect(timesReportedText(1)).toBe('has reported this player 1 time')
    expect(timesReportedText(6)).toBe('has reported this player 6 times')
  })
})

describe('client/games/report-history-format/reportedGamesValueText', () => {
  test('includes the share of games played', () => {
    expect(reportedGamesValueText(3, 40)).toBe('3 games (8%)')
    expect(reportedGamesValueText(0, 40)).toBe('0 games (0%)')
    expect(reportedGamesValueText(1, 4)).toBe('1 game (25%)')
  })

  test('caps the share at 100%', () => {
    expect(reportedGamesValueText(4, 2)).toBe('4 games (100%)')
  })

  test('leaves the share out when no games were played', () => {
    expect(reportedGamesValueText(0, 0)).toBe('0 games')
    expect(reportedGamesValueText(1, 0)).toBe('1 game')
    expect(reportedGamesValueText(2, 0)).toBe('2 games')
  })

  test('formats the count', () => {
    expect(reportedGamesValueText(1200, 4000, grouped)).toBe('1,200 games (30%)')
  })
})

describe('client/games/report-history-format/dateNeedsYear', () => {
  const now = new Date(2026, 11, 8, 12)

  test('is false within the same year', () => {
    expect(dateNeedsYear(new Date(2026, 0, 1), now)).toBe(false)
    expect(dateNeedsYear(new Date(2026, 10, 30), now)).toBe(false)
  })

  test('is true for other years', () => {
    expect(dateNeedsYear(new Date(2025, 11, 31), now)).toBe(true)
    expect(dateNeedsYear(new Date(2027, 0, 1), now)).toBe(true)
  })
})
