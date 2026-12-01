import { describe, expect, test } from 'vitest'
import {
  EMAIL_MAXLENGTH,
  EMAIL_MINLENGTH,
  isValidEmail,
  isValidUsername,
  USERNAME_PATTERN,
} from './constants'

describe('common/constants/isValidUsername', () => {
  test('rejects dot-segment usernames', () => {
    expect(isValidUsername('.')).toBe(false)
    expect(isValidUsername('..')).toBe(false)
    expect(USERNAME_PATTERN.test('.')).toBe(false)
    expect(USERNAME_PATTERN.test('..')).toBe(false)
  })

  test('accepts other dot-containing usernames', () => {
    expect(isValidUsername('...')).toBe(true)
    expect(isValidUsername('.a')).toBe(true)
    expect(isValidUsername('a.')).toBe(true)
    expect(isValidUsername('a..b')).toBe(true)
  })
})

describe('isValidEmail', () => {
  test.each([
    'foo@example.org',
    'foo.bar+baz@mail.example.org',
    'jos\u00e9@example.org',
    '\u00fcser@b\u00fccher.example',
    '\u7528\u6237@\u4f8b\u5b50.\u4e2d\u56fd',
  ])('accepts %j', email => {
    expect(isValidEmail(email)).toBe(true)
  })

  test.each([
    ['internal space in local part', 'foo @example.org'],
    ['internal space in domain', 'foo@exa mple.org'],
    ['leading space', ' foo@example.org'],
    ['trailing space', 'foo@example.org '],
    ['tab', 'foo\t@example.org'],
    ['newline', 'foo@example.org\n'],
    ['non-breaking space', 'foo\u00a0@example.org'],
    ['zero-width space', 'fo\u200bo@example.org'],
    ['byte order mark', '\ufefffoo@example.org'],
    ['two at signs', 'foo@bar@example.org'],
    ['adjacent at signs', 'foo@@example.org'],
    ['no at sign', 'fooexample.org'],
    ['empty local part', '@example.org'],
    ['no dot in domain', 'foo@gmail'],
    ['empty domain label', 'foo@example..org'],
    ['leading dot in domain', 'foo@.org'],
    ['trailing dot in domain', 'foo@example.org.'],
    ['empty string', ''],
  ])('rejects %s', (_name, email) => {
    expect(isValidEmail(email)).toBe(false)
  })

  test('enforces length limits', () => {
    const withLength = (length: number) => 'a'.repeat(length - '@b.co'.length) + '@b.co'
    expect(isValidEmail(withLength(EMAIL_MINLENGTH + 4))).toBe(true)
    expect(isValidEmail(withLength(EMAIL_MAXLENGTH))).toBe(true)
    expect(isValidEmail(withLength(EMAIL_MAXLENGTH + 1))).toBe(false)
    expect(isValidEmail('a@b')).toBe(false)
  })
})
