import { describe, expect, test } from 'vitest'
import { BanReasonKind } from '../../../common/users/ban-reasons'
import { RestrictionKind, RestrictionReason } from '../../../common/users/restrictions'
import { presetEndTime, PunishmentDuration } from './punishment-durations'
import {
  describeGamesRefund,
  resolveEndTime,
  toBanRequest,
  toRestrictionRequest,
} from './punishment-form'

const NOW = new Date(2026, 11, 8, 12, 40).getTime()
const CUSTOM_END = '2026-12-20T18:00'

describe('client/users/admin/punishment-form', () => {
  test('resolveEndTime uses the preset from now, or the custom end time', () => {
    expect(
      resolveEndTime({ duration: PunishmentDuration.ThreeDays, endTime: CUSTOM_END }, NOW),
    ).toBe(presetEndTime(PunishmentDuration.ThreeDays, NOW))
    expect(resolveEndTime({ duration: PunishmentDuration.Custom, endTime: CUSTOM_END }, NOW)).toBe(
      Date.parse(CUSTOM_END),
    )
  })

  test('toBanRequest only sends free text for Other, trimmed and capped', () => {
    const base = {
      duration: PunishmentDuration.OneDay,
      endTime: '',
      reason: '  spoke ill of the overmind  ',
      adminNotes: '',
    }

    expect(toBanRequest({ ...base, reasonKind: BanReasonKind.Other }, NOW)).toEqual({
      endTime: presetEndTime(PunishmentDuration.OneDay, NOW),
      reasonKind: BanReasonKind.Other,
      reason: 'spoke ill of the overmind',
      adminNotes: undefined,
    })

    const preset = toBanRequest({ ...base, reasonKind: BanReasonKind.Cheating }, NOW)
    expect(preset.reasonKind).toBe(BanReasonKind.Cheating)
    expect(preset.reason).toBeUndefined()

    const noReason = toBanRequest({ ...base, reasonKind: '' }, NOW)
    expect(noReason.reasonKind).toBeUndefined()
    expect(noReason.reason).toBeUndefined()

    const blankOther = toBanRequest(
      { ...base, reasonKind: BanReasonKind.Other, reason: '   ' },
      NOW,
    )
    expect(blankOther.reason).toBeUndefined()

    const long = toBanRequest(
      {
        ...base,
        reasonKind: BanReasonKind.Other,
        reason: 'a'.repeat(600),
        adminNotes: 'b'.repeat(600),
      },
      NOW,
    )
    expect(long.reason).toBe('a'.repeat(500))
    expect(long.adminNotes).toBe('b'.repeat(500))
  })

  test('toRestrictionRequest trims notes and drops reasons the kind does not take', () => {
    const base = {
      duration: PunishmentDuration.Custom,
      endTime: CUSTOM_END,
      adminNotes: '  slurs in all-chat  ',
    }

    expect(
      toRestrictionRequest(
        { ...base, kind: RestrictionKind.Chat, reason: RestrictionReason.Toxicity },
        NOW,
      ),
    ).toEqual({
      kind: RestrictionKind.Chat,
      endTime: Date.parse(CUSTOM_END),
      reason: RestrictionReason.Toxicity,
      adminNotes: 'slurs in all-chat',
    })

    const reporting = toRestrictionRequest(
      { ...base, kind: RestrictionKind.Reporting, reason: RestrictionReason.Toxicity },
      NOW,
    )
    expect(reporting.reason).toBeUndefined()

    const blankNotes = toRestrictionRequest(
      { ...base, kind: RestrictionKind.Matchmaking, reason: undefined, adminNotes: '  ' },
      NOW,
    )
    expect(blankNotes.adminNotes).toBeUndefined()
    expect(
      toRestrictionRequest(
        { ...base, kind: RestrictionKind.Chat, adminNotes: 'c'.repeat(501) },
        NOW,
      ).adminNotes,
    ).toBe('c'.repeat(500))
  })

  test('describeGamesRefund mentions skipped games only when there are some', () => {
    expect(describeGamesRefund({ refundedGames: 4, skippedGames: 0, failedGames: 0 })).toBe(
      'Refunded points in 4 game(s).',
    )
    expect(describeGamesRefund({ refundedGames: 4, skippedGames: 2, failedGames: 1 })).toBe(
      'Refunded points in 4 game(s), skipped 2 with nothing to refund.',
    )
  })
})
