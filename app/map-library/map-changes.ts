import { type ComparedUnit, compareMapsJson, type MapComparison } from '@shieldbattery/broodmap'
import { MAP_LIMIT_OPTIONS } from './map-summary'

/** What a game playing a map has to do to match a later version of the map's file. */
export interface MapChanges {
  /**
   * Whether more than the units the map places changed, or units a running game can't change. Such a
   * game has to be started again.
   */
  needsRestart: boolean
  /** The placed units only one of the versions has. One that was moved or changed is in both. */
  units: { removedUnits: ComparedUnit[]; addedUnits: ComparedUnit[] }
}

/**
 * Units that belong to others or to the terrain, and markers that aren't units in a game: turrets,
 * spells, installation doors and wall traps, map revealers and start locations.
 */
const FIXED_UNIT_IDS: ReadonlySet<number> = new Set([
  4, 6, 18, 24, 26, 31, 33, 101, 105, 202, 203, 204, 205, 206, 207, 208, 209, 210, 211, 212, 213,
  214,
])
const UNIT_TYPE_COUNT = 228

/** Whether a running game can add and remove `unit` and end up with what the map describes. */
function canChangeWhileRunning(unit: ComparedUnit): boolean {
  return (
    unit.unitId < UNIT_TYPE_COUNT &&
    !FIXED_UNIT_IDS.has(unit.unitId) &&
    !unit.linkedTo &&
    !unit.hangarCount &&
    !unit.cloaked &&
    !unit.burrowed &&
    !unit.inTransit &&
    !unit.hallucinated
  )
}

/** Returns what `comparison` takes of a running game, or `undefined` if nothing changed. */
export function changesOf(comparison: MapComparison): MapChanges | undefined {
  const { removedUnits, addedUnits, otherChanges } = comparison
  if (!removedUnits.length && !addedUnits.length && !otherChanges.length) {
    return undefined
  }
  return {
    needsRestart:
      otherChanges.length > 0 || ![...removedUnits, ...addedUnits].every(canChangeWhileRunning),
    units: { removedUnits, addedUnits },
  }
}

/** Compares two versions of a map file. Throws if either isn't a readable map. */
export function compareMaps(before: Uint8Array, after: Uint8Array): MapChanges | undefined {
  return changesOf(JSON.parse(compareMapsJson(before, after, MAP_LIMIT_OPTIONS)) as MapComparison)
}
