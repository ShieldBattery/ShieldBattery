import { describe, expect, test } from 'vitest'
import { nameStartLocations, startLocationLabel } from './start-locations'

// A 128x128 map is 4096 map pixels across, centered on 2048.
const SIZE = 128

describe('nameStartLocations', () => {
  test('names four corners by their clock hours, listed from 12 o clock', () => {
    const named = nameStartLocations(
      [
        { slot: 0, x: 3800, y: 3000 },
        { slot: 1, x: 300, y: 1100 },
        { slot: 2, x: 3800, y: 1100 },
        { slot: 3, x: 300, y: 3000 },
      ],
      SIZE,
      SIZE,
    )
    expect(named.map(l => [l.slot, startLocationLabel(l)])).toEqual([
      [2, '2'],
      [0, '4'],
      [3, '8'],
      [1, '10'],
    ])
    expect(named.every(l => l.naming === 'clock')).toBe(true)
  })

  test('puts 12 o clock first', () => {
    const named = nameStartLocations(
      [
        { slot: 0, x: 2048, y: 3800 },
        { slot: 1, x: 2048, y: 300 },
      ],
      SIZE,
      SIZE,
    )
    expect(named.map(l => startLocationLabel(l))).toEqual(['12', '6'])
  })

  test('numbers the locations when two share an hour', () => {
    const named = nameStartLocations(
      [
        { slot: 0, x: 3700, y: 300 },
        { slot: 1, x: 3300, y: 200 },
        { slot: 2, x: 600, y: 3500 },
      ],
      SIZE,
      SIZE,
    )
    expect(named.every(l => l.naming === 'numbered')).toBe(true)
    // Clockwise from the one nearest 12 o'clock
    expect(named.map(l => [l.slot, startLocationLabel(l)])).toEqual([
      [1, '1'],
      [0, '2'],
      [2, '3'],
    ])
  })

  test('numbers the locations when one is central', () => {
    const named = nameStartLocations(
      [
        { slot: 0, x: 2048, y: 300 },
        { slot: 1, x: 2100, y: 2000 },
      ],
      SIZE,
      SIZE,
    )
    expect(named.every(l => l.naming === 'numbered')).toBe(true)
    expect(named.map(l => l.slot)).toEqual([0, 1])
  })

  test('leaves out locations off the map', () => {
    const named = nameStartLocations(
      [
        { slot: 0, x: 2048, y: 300 },
        { slot: 1, x: -5, y: 2000 },
        { slot: 2, x: 2000, y: 9000 },
      ],
      SIZE,
      SIZE,
    )
    expect(named.map(l => l.slot)).toEqual([0])
  })

  test('uses the map center of a non-square map', () => {
    // 256x128: 8192 x 4096 map pixels, centered on 4096, 2048
    const named = nameStartLocations(
      [
        { slot: 0, x: 7800, y: 2048 },
        { slot: 1, x: 300, y: 2048 },
      ],
      256,
      128,
    )
    expect(named.map(l => startLocationLabel(l))).toEqual(['3', '9'])
  })
})
