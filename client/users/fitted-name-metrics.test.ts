import { describe, expect, test } from 'vitest'
import {
  fitFontSize,
  getFirstGlyphSideBearing,
  getOpticalMarginLeft,
  TITLE_STEM_SIDE_BEARING,
} from './fitted-name-metrics'

describe('client/users/fitted-name-metrics', () => {
  describe('getFirstGlyphSideBearing', () => {
    test('is largest for straight stems and smallest for diagonals', () => {
      expect(getFirstGlyphSideBearing('Nova')).toBeGreaterThan(getFirstGlyphSideBearing('Sam'))
      expect(getFirstGlyphSideBearing('Sam')).toBeGreaterThan(getFirstGlyphSideBearing('xeno'))
      expect(getFirstGlyphSideBearing('Vee')).toBeLessThan(getFirstGlyphSideBearing('Oscar'))
    })

    test('uses a default for unmeasured characters and empty text', () => {
      expect(getFirstGlyphSideBearing('7up')).toBeGreaterThan(0)
      expect(getFirstGlyphSideBearing('')).toBeGreaterThan(0)
    })
  })

  describe('getOpticalMarginLeft', () => {
    test('pulls a stem left by its bearing less the reference bearing', () => {
      expect(getOpticalMarginLeft('N', 22)).toBe(
        `calc(-0.0625em + ${TITLE_STEM_SIDE_BEARING * 22}px)`,
      )
    })
  })

  describe('fitFontSize', () => {
    const linear = (fontSize: number) => fontSize * 8

    test('returns the maximum when it fits', () => {
      expect(fitFontSize(linear, 800, 100, 20)).toBe(100)
    })

    test('returns the largest size that fits', () => {
      expect(fitFontSize(linear, 500, 100, 20)).toBe(62)
    })

    test('never goes below the minimum', () => {
      expect(fitFontSize(linear, 10, 100, 20)).toBe(20)
    })

    test('corrects a proportional guess that is too big', () => {
      // A fixed 40px of padding makes the width grow slower than the size, so the guess overshoots.
      expect(fitFontSize(s => s * 8 + 40, 500, 100, 20)).toBe(57)
    })
  })
})
