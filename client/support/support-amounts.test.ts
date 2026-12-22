import { describe, expect, test } from 'vitest'
import { formatUsd, parseDollarsToCents, pickedAmountCents } from './support-amounts'

describe('parseDollarsToCents', () => {
  test.each([
    ['40', 4000],
    ['  40 ', 4000],
    ['$40', 4000],
    ['$ 40', 4000],
    ['40.5', 4050],
    ['40.50', 4050],
    ['40.', 4000],
    ['40,5', 4050],
    ['40,50', 4050],
    ['1,000', 100_000],
    ['1,000.25', 100_025],
    ['0', 0],
  ])('parses %j as %d cents', (text, cents) => {
    expect(parseDollarsToCents(text)).toBe(cents)
  })

  test.each(['', ' ', '$', 'abc', '40.505', '-5', '4e2', '.50', '40$', '1.000.000', '10 20'])(
    'rejects %j',
    text => {
      expect(parseDollarsToCents(text)).toBeUndefined()
    },
  )
})

describe('pickedAmountCents', () => {
  test('uses the preset while the other amount is empty', () => {
    expect(pickedAmountCents('oneTime', 1000, '')).toBe(1000)
    expect(pickedAmountCents('oneTime', 1000, '   ')).toBe(1000)
  })

  test('prefers the other amount when one is typed', () => {
    expect(pickedAmountCents('oneTime', 1000, '40')).toBe(4000)
  })

  test('checks the bounds of the kind', () => {
    expect(pickedAmountCents('oneTime', 1000, '2.99')).toBeUndefined()
    expect(pickedAmountCents('oneTime', 1000, '3')).toBe(300)
    expect(pickedAmountCents('oneTime', 1000, '1000')).toBe(100_000)
    expect(pickedAmountCents('oneTime', 1000, '1000.01')).toBeUndefined()
    expect(pickedAmountCents('monthly', 1500, '500')).toBe(50_000)
    expect(pickedAmountCents('monthly', 1500, '600')).toBeUndefined()
  })

  test('rejects an other amount that does not parse', () => {
    expect(pickedAmountCents('oneTime', 1000, 'ten')).toBeUndefined()
  })
})

describe('formatUsd', () => {
  test('always shows cents by default', () => {
    expect(formatUsd(1000, 'en-US')).toBe('$10.00')
    expect(formatUsd(1050, 'en-US')).toBe('$10.50')
    expect(formatUsd(100_000, 'en-US')).toBe('$1,000.00')
  })

  test('drops the cents of whole-dollar amounts when trimming', () => {
    expect(formatUsd(1000, 'en-US', { trimWholeDollars: true })).toBe('$10')
    expect(formatUsd(100_000, 'en-US', { trimWholeDollars: true })).toBe('$1,000')
    expect(formatUsd(1050, 'en-US', { trimWholeDollars: true })).toBe('$10.50')
  })

  test('follows the locale', () => {
    expect(formatUsd(1050, 'de-DE')).toMatch(/^10,50\s\$$/)
  })
})
