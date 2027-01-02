import { timeoutPromise } from '../../../common/async/timeout-promise'
import { GameType } from '../../../common/games/game-type'
import { gameSetupForMap } from '../../../common/lobbies/map-game-type'
import { LocalMapFileDetails } from '../../../common/map-library'
import { SbMapId } from '../../../common/maps'
import { UploadedMap } from '../../maps/actions'
import { isServerMap, localMapChoiceInfo, MapChoice } from '../../maps/map-choice'
import { uploadRetryDelay } from '../../maps/map-uploads'

/** A file chosen for a lobby couldn't be uploaded, for the reason in `cause`. */
export class MapChoiceUploadError extends Error {
  override name = 'MapChoiceUploadError'

  constructor(
    readonly fileName: string,
    cause: unknown,
  ) {
    super(`couldn't upload ${fileName}`, { cause })
  }
}

/** How far uploading the maps chosen for a lobby is. */
export interface MapChoiceUploadProgress {
  /** The file being uploaded. */
  file: LocalMapFileDetails
  /** Which of the `total` files it is, starting at 1. */
  number: number
  total: number
  /** The fraction of the file sent so far, once sending it has started. */
  fraction?: number
}

/**
 * Uploads the files on this PC among the `maps` chosen for a lobby, one at a time, each file once.
 * Resolves to the uploaded maps by their file's path once all of them are in. Rejects with a
 * {@link MapChoiceUploadError} for the first one that fails, and with the signal's reason (without
 * starting another upload) once `signal` is aborted.
 */
export async function uploadMapChoices(
  maps: ReadonlyArray<MapChoice>,
  {
    upload,
    onProgress,
    signal,
  }: {
    upload: (path: string, onProgress: (fraction: number) => void) => Promise<UploadedMap>
    onProgress: (progress: MapChoiceUploadProgress) => void
    signal: AbortSignal
  },
): Promise<Map<string, UploadedMap>> {
  const files = new Map<string, LocalMapFileDetails>()
  for (const map of maps) {
    if (!isServerMap(map)) {
      files.set(map.path, map)
    }
  }

  const uploaded = new Map<string, UploadedMap>()
  for (const file of files.values()) {
    const progress = { file, number: uploaded.size + 1, total: files.size }
    while (!uploaded.has(file.path)) {
      signal.throwIfAborted()
      onProgress(progress)
      try {
        uploaded.set(
          file.path,
          await upload(file.path, fraction => onProgress({ ...progress, fraction })),
        )
      } catch (err) {
        const retryDelay = uploadRetryDelay(err)
        if (retryDelay === undefined) {
          throw new MapChoiceUploadError(file.fileName, err)
        }
        await timeoutPromise(retryDelay)[0]
      }
    }
  }
  signal.throwIfAborted()
  return uploaded
}

/** The server's id for a chosen map, which is among the `uploaded` ones if it was a file. */
export function uploadedMapId(map: MapChoice, uploaded: ReadonlyMap<string, UploadedMap>): SbMapId {
  return isServerMap(map) ? map : uploaded.get(map.path)!.map.id
}

/** A game type, with its sub-type, for a map the server has. */
export interface ServerMapSetup {
  map: SbMapId
  gameType: GameType
  gameSubType: number
}

/**
 * The setup of a lobby on its chosen map, once that's uploaded. A file saved again after the setup was
 * made is uploaded as its newest save, which the game type and sub-type have to fit.
 */
export function toUploadedSetup(
  { map, gameType, gameSubType }: { map: MapChoice; gameType: GameType; gameSubType: number },
  uploaded: ReadonlyMap<string, UploadedMap>,
): ServerMapSetup {
  if (isServerMap(map)) {
    return { map, gameType, gameSubType }
  }
  const { map: uploadedMap } = uploaded.get(map.path)!
  if (uploadedMap.hash === map.hash) {
    return { map: uploadedMap.id, gameType, gameSubType }
  }
  return {
    map: uploadedMap.id,
    ...gameSetupForMap({
      gameType,
      gameSubType,
      prevMap: localMapChoiceInfo(map),
      map: uploadedMap,
      isNewSave: true,
    }),
  }
}
