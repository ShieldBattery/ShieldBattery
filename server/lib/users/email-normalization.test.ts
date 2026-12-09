import { describe, expect, test } from 'vitest'
import {
  asciiEmailDomain,
  hashNormalizedEmail,
  normalizeEmailForComparison,
} from './email-normalization'

describe('asciiEmailDomain', () => {
  test('gives the Unicode and xn-- spellings of a domain one form', () => {
    expect(asciiEmailDomain('b\u00fccher.example')).toBe('xn--bcher-kva.example')
    expect(asciiEmailDomain(' B\u00dcCHER.Example ')).toBe('xn--bcher-kva.example')
    expect(asciiEmailDomain('XN--bcher-kva.example')).toBe('xn--bcher-kva.example')
  })

  test('only lowercases an ASCII domain or text that is not a domain', () => {
    expect(asciiEmailDomain('Example.ORG')).toBe('example.org')
    expect(asciiEmailDomain('Not A Domain')).toBe('not a domain')
    expect(asciiEmailDomain('')).toBe('')
  })
})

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
    for (const domain of ['proton.me', 'protonmail.com', 'protonmail.ch', 'pm.me']) {
      expect(normalizeEmailForComparison(`Some.One+tag+more@${domain.toUpperCase()}`)).toBe(
        `some.one@${domain}`,
      )
      expect(normalizeEmailForComparison(`some.one@${domain}`)).toBe(`some.one@${domain}`)
    }
  })

  test('compares the Unicode and xn-- spellings of a domain as one address', () => {
    expect(normalizeEmailForComparison('Someone@B\u00dcCHER.example')).toBe(
      'someone@xn--bcher-kva.example',
    )
    expect(hashNormalizedEmail('someone@b\u00fccher.example')).toEqual(
      hashNormalizedEmail('someone@xn--bcher-kva.example'),
    )
  })

  test('compares composed and decomposed spellings of a local part as one address', () => {
    expect(normalizeEmailForComparison('jose\u0301@example.org')).toBe(
      normalizeEmailForComparison('jos\u00e9@example.org'),
    )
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
    expect(normalizeEmailForComparison(' +Tag@Proton.me ')).toBe('+tag@proton.me')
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
