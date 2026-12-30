import type { ComparedUnit, MapComparison } from '@shieldbattery/broodmap'
import { describe, expect, test } from 'vitest'
import { changesOf } from './map-changes'

const MINERAL_FIELD: ComparedUnit = {
  unitId: 176,
  x: 640,
  y: 320,
  owner: 11,
  hpPercent: null,
  shieldPercent: null,
  energyPercent: null,
  resourceAmount: 1500,
  hangarCount: null,
  cloaked: false,
  burrowed: false,
  inTransit: false,
  hallucinated: false,
  invincible: false,
  linkedTo: null,
}

function compared(changes: Partial<MapComparison>): MapComparison {
  return { removedUnits: [], addedUnits: [], otherChanges: [], ...changes }
}

describe('app/map-library/map-changes/changesOf', () => {
  test('finds nothing to do for a map that plays the same', () => {
    expect(changesOf(compared({}))).toBeUndefined()
  })

  test('changes the units of a running game', () => {
    const moved = { ...MINERAL_FIELD, x: 704 }
    expect(changesOf(compared({ removedUnits: [MINERAL_FIELD], addedUnits: [moved] }))).toEqual({
      needsRestart: false,
      units: { removedUnits: [MINERAL_FIELD], addedUnits: [moved] },
    })
  })

  test('starts the game again for anything but units', () => {
    expect(changesOf(compared({ otherChanges: ['terrain'] }))?.needsRestart).toBe(true)
    expect(
      changesOf(compared({ addedUnits: [MINERAL_FIELD], otherChanges: ['triggers'] }))
        ?.needsRestart,
    ).toBe(true)
  })

  test.each<[string, Partial<ComparedUnit>]>([
    ['a start location', { unitId: 214 }],
    ['a trap in a wall', { unitId: 209 }],
    ['a unit StarCraft does not have', { unitId: 228 }],
    ['an addon linked to its building', { unitId: 107, linkedTo: { unitId: 106, x: 0, y: 0 } }],
    ['a carrier with interceptors', { unitId: 72, hangarCount: 4 }],
    ['a burrowed unit', { unitId: 37, burrowed: true }],
    ['a hallucination', { unitId: 65, hallucinated: true }],
  ])('starts the game again for %s, added or removed', (_, unit) => {
    const changed = { ...MINERAL_FIELD, ...unit }
    expect(changesOf(compared({ addedUnits: [changed] }))?.needsRestart).toBe(true)
    expect(changesOf(compared({ removedUnits: [changed] }))?.needsRestart).toBe(true)
  })
})
