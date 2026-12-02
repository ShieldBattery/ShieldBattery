import { describe, expect, test } from 'vitest'
import { formatGameLength } from './game-time'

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
