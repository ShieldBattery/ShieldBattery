import { ScenarioUnitBounds } from '../../common/sandbox/scenario-api'

const TILE_PIXELS = 32
/** How much of the map is shown around the units, on every side, in map pixels. */
const CROP_MARGIN = 6 * TILE_PIXELS
/**
 * The least of the map a crop shows, in map pixels, so that a few units close together aren't
 * blown up past what the map's image has detail for, and some of what is around them shows.
 */
const MIN_CROP_SIZE = 24 * TILE_PIXELS

/** A square part of a map, in map pixels. */
export interface ScenarioImageCrop {
  left: number
  top: number
  size: number
}

/**
 * The square part of a `mapWidth` x `mapHeight` (in tiles) map that shows the units of a scenario,
 * which stand in `bounds`: centered on them with a margin around them, and kept on the map. A map
 * too small to need a crop, or units spread wider than the map's shorter side, are shown as wide
 * as that side allows. Returns `undefined` where nothing is known of where the units stand.
 */
export function scenarioImageCrop(
  bounds: ScenarioUnitBounds | undefined,
  mapWidth: number,
  mapHeight: number,
): ScenarioImageCrop | undefined {
  if (!bounds || mapWidth <= 0 || mapHeight <= 0) {
    return undefined
  }
  const width = mapWidth * TILE_PIXELS
  const height = mapHeight * TILE_PIXELS
  const wanted = Math.max(
    bounds.right - bounds.left + 2 * CROP_MARGIN,
    bounds.bottom - bounds.top + 2 * CROP_MARGIN,
    MIN_CROP_SIZE,
  )
  const size = Math.min(wanted, width, height)
  const clamp = (value: number, max: number) => Math.min(Math.max(value, 0), max)
  return {
    left: clamp((bounds.left + bounds.right) / 2 - size / 2, width - size),
    top: clamp((bounds.top + bounds.bottom) / 2 - size / 2, height - size),
    size,
  }
}
