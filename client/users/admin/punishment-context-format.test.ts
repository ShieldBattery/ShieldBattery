import { describe, expect, test } from 'vitest'
import {
  StoredGameReportReason,
  StoredGameReportResolution,
} from '../../../common/punishment-context'
import { RestrictionKind } from '../../../common/users/restrictions'
import { makeSbUserId } from '../../../common/users/sb-user-id'
import {
  earlierHeading,
  earlierText,
  filedAbusiveReportsUrl,
  linkedAccountsSummary,
  outcomeTone,
  periodText,
  playersRefundedText,
  reasonCountsText,
  refundsHeading,
  reportReasonLabel,
  reportResolutionLabel,
  reportsAgainstUrl,
  resolutionCountsText,
  rowDateIncludesYear,
  showingNewestText,
  togetherWithText,
} from './punishment-context-format'

const dateTimeFormatter = new Intl.DateTimeFormat('en-US', {
  year: 'numeric',
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  timeZone: 'UTC',
})
// ICU puts a narrow no-break space before the day period; plain spaces keep the expectations legible
const formatDateTime = (time: number) => dateTimeFormatter.format(time).replace(/ /g, ' ')

const dateFormatter = new Intl.DateTimeFormat('en-US', {
  year: 'numeric',
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
})
const formatDate = (time: number) => dateFormatter.format(time)

const START = Date.UTC(2026, 11, 2, 15, 0)
const PERIOD_START = Date.UTC(2026, 10, 29, 13, 0)

describe('client/users/admin/punishment-context-format', () => {
  test('periodText describes the period since the previous punishment, or all of history', () => {
    expect(periodText({ periodStart: PERIOD_START, periodEnd: START }, formatDateTime)).toBe(
      'Nov 29, 2026, 1:00 PM – Dec 2, 2026, 3:00 PM · since their previous punishment (ones through linked accounts aside)',
    )
    expect(periodText({ periodEnd: START }, formatDateTime)).toBe(
      'Everything before Dec 2, 2026, 3:00 PM · no earlier punishment of their own',
    )
  })

  test('earlierHeading names the kind of punishment', () => {
    expect(earlierHeading('ban', undefined)).toBe('Earlier bans')
    expect(earlierHeading('restriction', RestrictionKind.Chat)).toBe('Earlier chat restrictions')
    expect(earlierHeading('restriction', RestrictionKind.AvatarUpload)).toBe(
      'Earlier avatar upload restrictions',
    )
  })

  test('earlierText counts earlier punishments and lists their dates', () => {
    const nov27 = Date.UTC(2026, 10, 27, 9)
    const oct2 = Date.UTC(2026, 9, 2, 9)
    expect(earlierText('ban', { total: 1, latest: [nov27] }, formatDate)).toBe(
      '1 earlier ban · Nov 27, 2026',
    )
    expect(earlierText('ban', { total: 2, latest: [nov27, oct2] }, formatDate)).toBe(
      '2 earlier bans · Nov 27, 2026, Oct 2, 2026',
    )
    expect(earlierText('restriction', { total: 5, latest: [nov27, oct2] }, formatDate)).toBe(
      '5 earlier restrictions · Nov 27, 2026, Oct 2, 2026 and 3 older',
    )
  })

  test('togetherWithText and refundsHeading follow the punishment', () => {
    expect(togetherWithText('ban')).toBe('Banned together with')
    expect(togetherWithText('restriction')).toBe('Restricted together with')
    expect(refundsHeading(START)).toBe(
      'Points refunds in games they played (until the next punishment)',
    )
    expect(refundsHeading(undefined)).toBe('Points refunds in games they played (until now)')
  })

  test('playersRefundedText and showingNewestText', () => {
    expect(playersRefundedText(1)).toBe('1 player')
    expect(playersRefundedText(3)).toBe('3 players')
    expect(showingNewestText(20, 34)).toBe('Showing the newest 20 of 34')
  })

  test('report reasons and resolutions get staff labels, unknown values pass through', () => {
    expect(reportReasonLabel('abandoning')).toBe('Left the game')
    expect(reportReasonLabel('abusive_chat')).toBe('Abusive chat')
    expect(reportReasonLabel('cheating')).toBe('Cheating or exploiting')
    expect(reportReasonLabel('spamming' as StoredGameReportReason)).toBe('spamming')
    expect(reportResolutionLabel('duplicate')).toBe('Duplicate')
    expect(reportResolutionLabel('abusive')).toBe('Abusive report')
    expect(reportResolutionLabel(undefined)).toBe('Pending')
    expect(reportResolutionLabel('escalated' as StoredGameReportResolution)).toBe('escalated')
  })

  test('outcomeTone matches the admin report list', () => {
    expect(outcomeTone('actioned')).toBe('positive')
    expect(outcomeTone('duplicate')).toBe('positive')
    expect(outcomeTone('dismissed')).toBe('muted')
    expect(outcomeTone('abusive')).toBe('muted')
    expect(outcomeTone(undefined)).toBe('pending')
  })

  test('counts lines join each count with its label', () => {
    expect(
      reasonCountsText([
        { reason: 'cheating', count: 6 },
        { reason: 'abusive_chat', count: 5 },
        { reason: 'griefing', count: 3 },
      ]),
    ).toBe('Cheating or exploiting 6 · Abusive chat 5 · Griefing 3')
    expect(
      resolutionCountsText([
        { resolution: 'actioned', count: 7 },
        { resolution: 'dismissed', count: 4 },
        { resolution: 'duplicate', count: 2 },
        { resolution: undefined, count: 1 },
      ]),
    ).toBe('Actioned 7 · Dismissed 4 · Duplicate 2 · Pending 1')
  })

  test('rowDateIncludesYear only when the row is in a different year than the punishment', () => {
    const start = new Date(2026, 5, 15).getTime()
    expect(rowDateIncludesYear(new Date(2026, 1, 3).getTime(), start)).toBe(false)
    expect(rowDateIncludesYear(new Date(2025, 11, 3).getTime(), start)).toBe(true)
    expect(rowDateIncludesYear(new Date(2027, 0, 3).getTime(), start)).toBe(true)
  })

  test('view-all URLs filter the report list to the subject', () => {
    const userId = makeSbUserId(42)
    expect(reportsAgainstUrl(userId)).toBe('/admin/game-reports?reportedUserId=42&resolved=true')
    expect(filedAbusiveReportsUrl(userId)).toBe(
      '/admin/game-reports?reporterId=42&resolution=ABUSIVE',
    )
  })

  test('linkedAccountsSummary names up to two accounts and counts the rest', () => {
    expect(linkedAccountsSummary(['Stardust'], 1)).toBe('with Stardust')
    expect(linkedAccountsSummary(['a', 'b'], 2)).toBe('with a, b')
    expect(linkedAccountsSummary(['a', 'b', 'c'], 5)).toBe('with a, b +3')
    expect(linkedAccountsSummary([], 2)).toBe('with 2 linked accounts')
  })
})
