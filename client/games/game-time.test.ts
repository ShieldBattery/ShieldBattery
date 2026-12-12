import { describe, expect, test } from 'vitest'
import { formatGameLength, formatGameLengthWithUnits } from './game-time'

describe('client/games/game-time/formatGameLength', () => {
  test('formats a known length', () => {
    expect(formatGameLength(754_000)).toBe('12:34')
    expect(formatGameLength(3_723_000)).toBe('01:02:03')
  })

  test('shows the placeholder for an unknown length', () => {
    expect(formatGameLength(undefined)).toBe('—')
    expect(formatGameLength(null)).toBe('—')
    expect(formatGameLength(0)).toBe('—')
  })

  test('shows the placeholder for a masked length', () => {
    expect(formatGameLength(754_000, true)).toBe('—')
  })

  test('masking and an unknown length share one placeholder', () => {
    expect(formatGameLength(754_000, true)).toBe(formatGameLength(undefined))
  })
})

describe('client/games/game-time/formatGameLengthWithUnits', () => {
  const formatter = new Intl.DurationFormat('en', {
    style: 'narrow',
    minutesDisplay: 'always',
    secondsDisplay: 'always',
  })

  test('writes minutes and seconds with units', () => {
    expect(formatGameLengthWithUnits(807_000, formatter)).toBe('13m 27s')
  })

  test('pads every unit after the first', () => {
    expect(formatGameLengthWithUnits(548_000, formatter)).toBe('9m 08s')
    expect(formatGameLengthWithUnits(3_731_000, formatter)).toBe('1h 02m 11s')
  })

  test('keeps zero minutes and seconds once there are hours', () => {
    expect(formatGameLengthWithUnits(3_600_000, formatter)).toBe('1h 00m 00s')
  })

  test('ignores fractions of a second', () => {
    expect(formatGameLengthWithUnits(60_999, formatter)).toBe('1m 00s')
  })
})
