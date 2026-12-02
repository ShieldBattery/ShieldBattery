import { readFileSync } from 'node:fs'
import path from 'node:path'
import { domainToUnicode } from 'node:url'
import { describe, expect, test } from 'vitest'
import { isDisposableEmail } from './disposable-email'

const listedDomains = readFileSync(path.join(__dirname, 'disposable-email-domains.txt'), 'utf8')
  .split('\n')
  .filter(line => line.length > 0)

describe('users/disposable-email/isDisposableEmail', () => {
  test('matches a listed domain exactly', () => {
    expect(isDisposableEmail('someone@mailinator.com')).toBe(true)
  })

  test('matches a subdomain of a listed domain', () => {
    expect(isDisposableEmail('someone@foo.mailinator.com')).toBe(true)
    expect(isDisposableEmail('someone@a.b.mailinator.com')).toBe(true)
  })

  test('ignores case and surrounding whitespace', () => {
    expect(isDisposableEmail('Someone@MAILINATOR.COM')).toBe(true)
    expect(isDisposableEmail('someone@mailinator.com  ')).toBe(true)
  })

  test('matches an internationalized domain in either spelling', () => {
    const listed = listedDomains.find(domain => domain.startsWith('xn--'))!
    const unicode = domainToUnicode(listed)
    expect(unicode).not.toBe(listed)
    expect(isDisposableEmail(`someone@${listed}`)).toBe(true)
    expect(isDisposableEmail(`someone@${unicode}`)).toBe(true)
    expect(isDisposableEmail(`someone@mail.${unicode.toUpperCase()}`)).toBe(true)
  })

  test('uses the part after the last @', () => {
    expect(isDisposableEmail('"a@mailinator.com"@example.org')).toBe(false)
    expect(isDisposableEmail('a@example.org@mailinator.com')).toBe(true)
  })

  test('does not match ordinary providers', () => {
    expect(isDisposableEmail('someone@gmail.com')).toBe(false)
    expect(isDisposableEmail('someone@example.org')).toBe(false)
  })

  test('does not match a domain that merely ends with a listed one', () => {
    expect(isDisposableEmail('someone@zzqmailinator.com')).toBe(false)
  })

  test('does not match a bare top-level domain', () => {
    expect(isDisposableEmail('someone@com')).toBe(false)
    expect(isDisposableEmail('someone@')).toBe(false)
  })

  test('does not match an address without an @', () => {
    expect(isDisposableEmail('mailinator.com')).toBe(false)
    expect(isDisposableEmail('')).toBe(false)
  })
})

describe('users/disposable-email/domain list', () => {
  test('is a substantial, normalized list', () => {
    expect(listedDomains.length).toBeGreaterThan(1000)
    for (const domain of listedDomains) {
      expect(domain).toBe(domain.trim().toLowerCase())
      expect(domain).toContain('.')
    }
    expect(listedDomains).toEqual([...new Set(listedDomains)].sort())
  })

  test('does not contain major mail providers', () => {
    const majorProviders = [
      'gmail.com',
      'outlook.com',
      'yahoo.com',
      'icloud.com',
      'proton.me',
      'naver.com',
      'qq.com',
      '163.com',
      'mail.ru',
      'yandex.ru',
    ]
    expect(majorProviders.filter(domain => listedDomains.includes(domain))).toEqual([])
  })
})
