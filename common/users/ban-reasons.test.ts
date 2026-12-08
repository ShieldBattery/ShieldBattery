import { TFunction } from 'i18next'
import { describe, expect, test } from 'vitest'
import {
  ADMIN_BAN_REASON_KINDS,
  ALL_BAN_REASON_KINDS,
  BAN_REASON_KIND_ENGLISH_LABELS,
  banReasonForPlayer,
  BanReasonKind,
  banReasonKindToLabel,
  banReasonToStaffLabel,
} from './ban-reasons'

/** Returns each string's English default, as an untranslated client would. */
const passThroughT = ((key: string, options?: string | { defaultValue?: string }) =>
  typeof options === 'string' ? options : (options?.defaultValue ?? key)) as unknown as TFunction

/** Returns the key instead of the default, to tell translated labels from stored text. */
const keyT = ((key: string) => `[${key}]`) as unknown as TFunction

describe('common/users/ban-reasons', () => {
  test('every kind has a label', () => {
    for (const kind of ALL_BAN_REASON_KINDS) {
      expect(banReasonKindToLabel(kind, passThroughT)).toMatch(/\S/)
    }
  })

  test('the stored English labels match the untranslated labels', () => {
    for (const kind of ALL_BAN_REASON_KINDS) {
      expect(BAN_REASON_KIND_ENGLISH_LABELS[kind]).toBe(banReasonKindToLabel(kind, passThroughT))
    }
  })

  test('admins are offered every kind but client integrity, with other last', () => {
    expect(ADMIN_BAN_REASON_KINDS).toEqual([
      BanReasonKind.Cheating,
      BanReasonKind.BanEvasion,
      BanReasonKind.AbusiveBehavior,
      BanReasonKind.Griefing,
      BanReasonKind.InappropriateNameOrAvatar,
      BanReasonKind.Other,
    ])
  })

  describe('banReasonForPlayer', () => {
    test('shows the translated label of a known preset', () => {
      expect(
        banReasonForPlayer(
          { reasonKind: BanReasonKind.Griefing, reason: 'Griefing', expiration: 1 },
          keyT,
        ),
      ).toBe('[users.restrictions.reason.griefing]')
      expect(
        banReasonForPlayer({ reasonKind: BanReasonKind.BanEvasion, reason: 'ban evasion' }, keyT),
      ).toBe('[users.bans.reason.banEvasion]')
    })

    test('shows the written text for other', () => {
      expect(
        banReasonForPlayer({ reasonKind: BanReasonKind.Other, reason: 'Selling accounts' }, keyT),
      ).toBe('Selling accounts')
    })

    test('shows the stored text for a preset this client does not know', () => {
      expect(
        banReasonForPlayer({ reasonKind: 'someNewKind', reason: 'Some new reason' }, keyT),
      ).toBe('Some new reason')
    })

    test('shows the stored text for a ban without a preset', () => {
      expect(banReasonForPlayer({ reason: 'Free text reason', expiration: 1 }, keyT)).toBe(
        'Free text reason',
      )
    })

    test('has nothing to show when there is no reason', () => {
      expect(banReasonForPlayer(undefined, keyT)).toBeUndefined()
      expect(banReasonForPlayer('', keyT)).toBeUndefined()
      expect(banReasonForPlayer({ code: 'accountBanned', expiration: 1 }, keyT)).toBeUndefined()
      expect(banReasonForPlayer({ reasonKind: BanReasonKind.Other }, keyT)).toBeUndefined()
      expect(banReasonForPlayer({ reasonKind: BanReasonKind.Other, reason: '' }, keyT)).toBe(
        undefined,
      )
      expect(banReasonForPlayer({ reasonKind: 'someNewKind' }, keyT)).toBeUndefined()
    })
  })

  describe('banReasonToStaffLabel', () => {
    test('shows the translated label of a preset', () => {
      expect(
        banReasonToStaffLabel(
          { reasonKind: BanReasonKind.Cheating, reason: 'Cheating or exploiting' },
          keyT,
        ),
      ).toBe('[users.restrictions.reason.cheating]')
    })

    test('shows the written text for other, or the label when there is none', () => {
      expect(
        banReasonToStaffLabel(
          { reasonKind: BanReasonKind.Other, reason: 'Selling accounts' },
          keyT,
        ),
      ).toBe('Selling accounts')
      expect(banReasonToStaffLabel({ reasonKind: BanReasonKind.Other }, keyT)).toBe(
        '[users.restrictions.reason.other]',
      )
    })

    test('shows the stored text of a ban without a preset', () => {
      expect(banReasonToStaffLabel({ reason: 'Free text reason' }, keyT)).toBe('Free text reason')
      expect(banReasonToStaffLabel({}, keyT)).toBeUndefined()
    })
  })
})
