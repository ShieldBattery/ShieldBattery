import { ReadonlyDeep } from 'type-fest'
import { TypedIpcRenderer } from '../../common/ipc'
import {
  LocalMapFileDetails,
  LocalMapFileRead,
  localMapImageUrl,
  localMapLargeImageUrl,
  localMapName,
} from '../../common/map-library'
import { makeSbMapId, MapInfoJson, MapVisibility } from '../../common/maps'

const ipcRenderer = new TypedIpcRenderer()

/** Why a map file on this PC can't be tried out. */
export type LocalDemoMapProblem = Exclude<LocalMapFileRead['status'], 'read'> | 'noSlots'

export class LocalDemoMapError extends Error {
  constructor(
    readonly problem: LocalDemoMapProblem,
    path: string,
  ) {
    super(`The map file at ${path} can't be played: ${problem}`)
    this.name = this.constructor.name
  }
}

/**
 * Returns what the server would say about `file` if it had it. The server doesn't know the id, which
 * is the file's path: choices made for a map are remembered by its id, and this one stays the same
 * when the file is saved.
 */
export function localDemoMap(file: ReadonlyDeep<LocalMapFileDetails>): ReadonlyDeep<MapInfoJson> {
  const { hash, format, map } = file
  const imageUrl = localMapImageUrl(hash)
  return {
    id: makeSbMapId(file.path),
    hash,
    name: localMapName(file),
    description: map.description,
    kind: map.kind,
    visibility: MapVisibility.Unlisted,
    mapData: {
      format,
      tileset: map.tileset,
      originalName: map.name,
      originalDescription: map.description,
      slots: map.slots,
      umsSlots: map.umsSlots,
      umsForces: map.umsForces,
      width: map.width,
      height: map.height,
      isEud: map.isEud,
      startLocations: map.startLocations,
      umsContent: map.umsContent,
      parserVersion: 0,
    },
    image256Url: imageUrl,
    image512Url: imageUrl,
    image2048Url: localMapLargeImageUrl(hash),
    imageVersion: 0,
    imageSpawnsBaked: false,
  }
}

/**
 * Copies the map file at `path` as it is now for a game to play, and returns its map. Nothing is
 * sent to the server. Rejects with a {@link LocalDemoMapError} if the file can't be played.
 */
export async function copyLocalDemoMap(path: string): Promise<ReadonlyDeep<MapInfoJson>> {
  const read = await ipcRenderer.invoke('localMapsCopyForDemo', path)
  if (read?.status !== 'read') {
    throw new LocalDemoMapError(read?.status ?? 'unreadable', path)
  }
  const { slots, umsSlots } = read.file.map
  if (!slots && !umsSlots) {
    throw new LocalDemoMapError('noSlots', path)
  }
  return localDemoMap(read.file)
}
