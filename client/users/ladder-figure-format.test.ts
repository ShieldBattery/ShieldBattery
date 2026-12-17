import { describe, expect, test } from 'vitest'
import { ladderFigureFormat } from './ladder-figure-format'

describe('client/users/ladder-figure-format', () => {
  test('has no thousands separators in any locale', () => {
    for (const locale of ['en', 'de', 'ru', 'ko', 'zh-Hans', 'es']) {
      expect(ladderFigureFormat.forLocale(locale).format(1234)).toBe('1234')
      expect(ladderFigureFormat.forLocale(locale).format(12345)).toBe('12345')
    }
  })

  test('rounds to a whole number', () => {
    const format = ladderFigureFormat.forLocale('en')
    expect(format.format(2184.4)).toBe('2184')
    expect(format.format(2184.6)).toBe('2185')
  })

  test('leaves small numbers alone', () => {
    expect(ladderFigureFormat.forLocale('en').format(7)).toBe('7')
  })
})
