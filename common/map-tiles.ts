import { MapExtension } from './maps'

/**
 * Full-detail map images, served by the app in square tiles rendered one at a time from the
 * StarCraft install, so neither the app nor a zoomed-in view ever holds more of a map than is on
 * screen. Each density is the map at a fixed number of pixels per map tile, cut into
 * `MAP_TILE_SIZE` pieces.
 */

/** The side of a map image tile, in pixels. */
export const MAP_TILE_SIZE = 512
/** Pixels per map tile at the SD art's native resolution. */
export const MAP_TILE_SD_DENSITY = 32
/**
 * Pixels per map tile at the native resolution of the half-size Remastered (HD) art, the most detail
 * tiles are rendered at. The full-size art has twice as much, but looks nearly the same at the zooms
 * a viewer reaches, and takes several times the memory to render.
 */
export const MAP_TILE_HD_DENSITY = 64
/** The longest side of the largest image the server renders of every map. */
const SERVER_IMAGE_SIZE = 2048

/** The path the app serves map image tiles under. */
export const MAP_TILE_PATH_PREFIX = '/map-tile/'

/**
 * The densities (pixels per map tile, highest first) the app renders tiles of a map at: the HD
 * density for every map, then the SD density and halves of it, as long as they have more detail than
 * the server's largest image.
 */
export function mapTileDensities(width: number, height: number): number[] {
  const longest = Math.max(width, height)
  const densities = [MAP_TILE_HD_DENSITY]
  for (let density = MAP_TILE_SD_DENSITY; longest * density > SERVER_IMAGE_SIZE; density /= 2) {
    densities.push(density)
  }
  return densities
}

/**
 * The pixels per map tile of the server's largest image of a map. The server renders a whole number
 * of pixels per tile, at most the SD density.
 */
export function serverImageDensity(width: number, height: number): number {
  return Math.min(
    MAP_TILE_SD_DENSITY,
    Math.max(1, Math.floor(SERVER_IMAGE_SIZE / Math.max(width, height))),
  )
}

/** How many map tiles one image tile covers along each side, at `density`. */
export function mapTileSpan(density: number): number {
  return MAP_TILE_SIZE / density
}

/** A tile of a map file's image, identified by the file's hash and format. */
export interface MapTileId {
  hash: string
  format: MapExtension
  density: number
  x: number
  y: number
}

/** The URL of one tile of a map's image. Only the app serves these. */
export function mapTileUrl({ hash, format, density, x, y }: MapTileId): string {
  return `shieldbattery://app${MAP_TILE_PATH_PREFIX}${hash}/${format}/${density}/${x}-${y}`
}

const TILE_PATH_PATTERN = /^([0-9a-f]{64})\/(scm|scx)\/(\d+)\/(\d+)-(\d+)$/

/** Parses the part of a tile URL's path after `MAP_TILE_PATH_PREFIX`, if it names a tile. */
export function parseMapTilePath(tilePath: string): MapTileId | undefined {
  const match = TILE_PATH_PATTERN.exec(tilePath)
  if (!match) {
    return undefined
  }
  return {
    hash: match[1],
    format: match[2] as MapExtension,
    density: Number(match[3]),
    x: Number(match[4]),
    y: Number(match[5]),
  }
}
