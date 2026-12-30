import { ReadonlyDeep } from 'type-fest'
import { MapExtension, MapForce, MapStartLocation } from './maps'

/**
 * Types for the app's index of the map files in the user's map folders (the "On this PC" maps),
 * shared between the app's indexing worker and the renderer.
 */

/** StarCraft's own map folders, which are always indexed, by their `LocalMapRootFolder.key`. */
export enum LocalMapRoot {
  /** The `Maps` folder of the StarCraft install. */
  Install = 'install',
  /** `Documents\StarCraft\maps`, where maps downloaded from battle.net lobbies also land. */
  Documents = 'documents',
}

/** A folder the app indexes map files in, along with the folders below it. */
export interface LocalMapRootFolder {
  /**
   * What the `LocalMapFile.folder` of the files in it starts with: a `LocalMapRoot` for StarCraft's
   * own folders, or the folder's own path for one the user added. A path always has a drive or a
   * server in it, so no added folder can be mistaken for StarCraft's.
   */
  key: string
  /** The folder's absolute path. */
  path: string
}

/** The path the app serves local map files' images under, followed by the file's hash. */
export const LOCAL_MAP_IMAGE_PATH_PREFIX = '/local-map-image/'

/**
 * The URL of the image of the local map file with this hash, rendered by the app from the
 * StarCraft install. Only the app serves these; the request fails if the image can't be made.
 */
export function localMapImageUrl(hash: string): string {
  return `shieldbattery://app${LOCAL_MAP_IMAGE_PATH_PREFIX}${hash}`
}

/** What follows the hash in the path of a local map file's large image. */
export const LOCAL_MAP_LARGE_IMAGE_SUFFIX = '/large'

/** The URL of a large version of `localMapImageUrl`, as detailed as the server's largest images. */
export function localMapLargeImageUrl(hash: string): string {
  return localMapImageUrl(hash) + LOCAL_MAP_LARGE_IMAGE_SUFFIX
}

/** Whether a map is meant for melee games or has its own Use Map Settings rules. */
export enum LocalMapKind {
  Melee = 'melee',
  Ums = 'ums',
}

/** A map file in one of the indexed folders. */
export interface LocalMapFile {
  id: number
  /** The file's absolute path. */
  path: string
  /**
   * The file's folder: the key of the `LocalMapRootFolder` it's in, then the folders below that one,
   * `/`-separated (e.g. `documents/Download/UMS` or `D:\Maps/UMS`).
   */
  folder: string
  fileName: string
  /** Last modified time, in milliseconds since the epoch. */
  fileMtime: number
  fileSize: number
  /**
   * The hex-encoded SHA-256 of the file's lowercase extension followed by its contents, which is
   * how the server identifies map files (`MapFile.id` is the same hash, base64-encoded). Unset if
   * the file couldn't be read.
   */
  hash?: string
  /** What the file says about itself. Unset if it couldn't be read as a map. */
  map?: LocalMapInfo
}

/** The facts read from a map file. */
export interface LocalMapInfo {
  /** The map's own name, with color codes removed. Empty if the map doesn't set one. */
  name: string
  /** Width in tiles. */
  width: number
  /** Height in tiles. */
  height: number
  tileset: number
  kind: LocalMapKind
  /** The player slots for the map's kind. */
  playerCount: number
  isEud: boolean
}

/** Everything a page about a single map file shows of what the file says about itself. */
export interface LocalMapDetails extends LocalMapInfo {
  /** The map's own description, with color codes removed. Empty if the map doesn't set one. */
  description: string
  /** The player slots in every game type but Use Map Settings, whatever the map's kind is. */
  slots: number
  /** The player slots with Use Map Settings, whatever the map's kind is. */
  umsSlots: number
  /** How the map groups its slots into forces with Use Map Settings (see `MapData.umsForces`). */
  umsForces: ReadonlyDeep<MapForce[]>
  /** Whether the map has UMS content (see `MapData.umsContent`). */
  umsContent: boolean
  startLocations: ReadonlyDeep<MapStartLocation[]>
}

/** A map file read by its path, which can be in any folder on this PC. */
export interface LocalMapFileDetails {
  /** The file's absolute path. */
  path: string
  /** The absolute path of the folder the file is in. */
  folder: string
  fileName: string
  format: MapExtension
  /** Last modified time, in milliseconds since the epoch. */
  fileMtime: number
  /** The hash the server identifies the file by (see `LocalMapFile.hash`). */
  hash: string
  map: LocalMapDetails
}

/** The name a map file on this PC goes by: its own name, else its file name. */
export function localMapName(file: { fileName: string; map?: Pick<LocalMapInfo, 'name'> }): string {
  if (file.map?.name) {
    return file.map.name
  }
  const dot = file.fileName.lastIndexOf('.')
  return dot === -1 ? file.fileName : file.fileName.slice(0, dot)
}

/** How reading a map file by its path went. */
export type LocalMapFileRead =
  | { status: 'read'; file: LocalMapFileDetails }
  /** There's no file at the path. */
  | { status: 'missing' }
  /** The file is larger than the largest map file ShieldBattery takes. */
  | { status: 'tooLarge' }
  /** The file isn't a map that can be read, or couldn't be opened. */
  | { status: 'unreadable' }

/** Size classes by the larger of a map's width and height, matching the server's `MapSizeClass`. */
export enum LocalMapSize {
  /** Up to 64. */
  Tiny = 'tiny',
  /** 65 to 96. */
  Small = 'small',
  /** 97 to 128. */
  Medium = 'medium',
  /** 129 to 192. */
  Large = 'large',
  /** Larger than 192. */
  Huge = 'huge',
}

export enum LocalMapSort {
  Name = 'name',
  Players = 'players',
  /** Most recently modified file first (for most files, when it was added to the folder). */
  Newest = 'newest',
}

export interface LocalMapQuery {
  /** Text to find in map names and file names. Case and punctuation are ignored. */
  search?: string
  /** Only maps of this kind. */
  kind?: LocalMapKind
  /** Exact player counts to include. */
  players?: number[]
  sizes?: LocalMapSize[]
  tilesets?: number[]
  /** `true` for only EUD maps, `false` to leave them out. */
  eud?: boolean
  /** Only maps in this folder, and with `recursive`, in the folders beneath it. */
  folder?: { path: string; recursive: boolean }
  sort: LocalMapSort
  offset: number
  limit: number
}

export interface LocalMapQueryResult {
  files: LocalMapFile[]
  /** How many files match the query across every page. */
  total: number
}

/** A folder holding map files, directly or at any depth below it. */
export interface LocalMapFolder {
  /** The folder's path, in the same form as `LocalMapFile.folder`. */
  path: string
  /** The folder's own name (its last path segment). */
  name: string
  /** How many map files are in this folder and the ones beneath it. */
  fileCount: number
}

export type LocalMapIndexProgress =
  | { phase: 'scanning' }
  | { phase: 'indexing'; done: number; total: number }

export interface LocalMapLibraryStatus {
  /** Number of map files in the index. */
  totalIndexed: number
  /** Present while files are being scanned or indexed. */
  progress?: LocalMapIndexProgress
  /**
   * The folders being indexed. One whose files are all listed under another of them isn't included.
   */
  roots: LocalMapRootFolder[]
}
