import { describe, expect, test } from 'vitest'
import { hashNormalizedEmail, normalizeEmailForComparison } from './email-normalization'

describe('normalizeEmailForComparison', () => {
  test('collapses Gmail dot, tag and googlemail variants', () => {
    const variants = [
      'first.last@gmail.com',
      'firstlast+smurf@gmail.com',
      'F.i.r.s.t.L.a.s.t@GoogleMail.com',
      '  firstlast@gmail.com ',
    ]
    for (const variant of variants) {
      expect(normalizeEmailForComparison(variant)).toBe('firstlast@gmail.com')
    }
  })

  test('drops subaddresses at providers known to use them', () => {
    expect(normalizeEmailForComparison('Someone+tag@outlook.com')).toBe('someone@outlook.com')
    expect(normalizeEmailForComparison('someone+tag@icloud.com')).toBe('someone@icloud.com')
  })

  test('keeps tags and dots on other domains', () => {
    expect(normalizeEmailForComparison('first.last+tag@example.org')).toBe(
      'first.last+tag@example.org',
    )
    expect(normalizeEmailForComparison('first.last+tag@example.org')).not.toBe(
      normalizeEmailForComparison('firstlast@example.org'),
    )
  })

  test('ignores case', () => {
    expect(normalizeEmailForComparison('Some.One@Example.ORG')).toBe('some.one@example.org')
  })

  test('falls back to the trimmed lowercase address when nothing is left of the local part', () => {
    expect(normalizeEmailForComparison(' +Tag@Gmail.com ')).toBe('+tag@gmail.com')
  })
})

describe('hashNormalizedEmail', () => {
  test('hashes variants of the same mailbox identically', () => {
    expect(hashNormalizedEmail('first.last+a@gmail.com')).toEqual(
      hashNormalizedEmail('FirstLast@googlemail.com'),
    )
  })

  test('hashes different mailboxes differently', () => {
    expect(hashNormalizedEmail('someone+a@example.org')).not.toEqual(
      hashNormalizedEmail('someone@example.org'),
    )
  })
})
