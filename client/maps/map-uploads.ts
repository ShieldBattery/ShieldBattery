import { TFunction } from 'i18next'
import { atom, useSetAtom, useStore } from 'jotai'
import { nanoid } from 'nanoid'
import { useTranslation } from 'react-i18next'
import { ReadonlyDeep } from 'type-fest'
import { Client, useClient, useMutation } from 'urql'
import { timeoutPromise } from '../../common/async/timeout-promise'
import { TypedIpcRenderer } from '../../common/ipc'
import { MapCatalogTab, urlForMap, urlForMapCatalog } from '../../common/map-url'
import { filterColorCodes, MapInfoJson, SbMapId } from '../../common/maps'
import { useSelfUser } from '../auth/auth-utils'
import { graphql } from '../gql'
import { push } from '../navigation/routing'
import { isFetchError } from '../network/fetch-errors'
import { useAppDispatch } from '../redux-hooks'
import { useSnackbarController } from '../snackbars/snackbar-overlay'
import {
  loadMapAddedToLibrary,
  mapUploadErrorMessage,
  openMapUploadConfirmDialog,
  uploadMapFile,
} from './action-creators'
import { UploadedMap } from './actions'
import {
  getKnownSave,
  isNextSaveSeparate,
  rememberKnownSave,
  rememberSeparateMap,
} from './known-map-saves'
import { CatalogSort } from './map-catalog-params'
import { hashMapFile } from './map-file-hash'

const ipcRenderer = new TypedIpcRenderer()

/**
 * A map file being uploaded from the catalog or the map picker, one waiting its turn to be, or one
 * that failed to upload.
 */
export interface PendingMapUpload {
  key: string
  fileName: string
  /** Whether the file is still waiting for its turn, or for the server to take more uploads. */
  queued?: boolean
  /** The fraction of the file sent so far, once sending it has started. */
  progress?: number
  /** Why the upload failed. Unset while it's still uploading. */
  error?: string
}

/** Uploads that haven't succeeded yet, oldest first. */
export const pendingMapUploadsAtom = atom<ReadonlyArray<PendingMapUpload>>([])

/** Changes whenever maps are added to the viewer's library, so lists of it know to reload. */
export const mapLibraryVersionAtom = atom(0)

/** The extensions of map files that can be uploaded. */
export const MAP_FILE_EXTENSIONS: ReadonlyArray<string> = ['scm', 'scx']

export function isMapFile(file: File) {
  const dot = file.name.lastIndexOf('.')
  return dot !== -1 && MAP_FILE_EXTENSIONS.includes(file.name.slice(dot + 1).toLowerCase())
}

const MapUploadKnownMapQuery = graphql(/* GraphQL */ `
  query MapUploadKnownMap($hashes: [String!]!) {
    mapsByHash(hashes: $hashes) {
      id
    }
  }
`)

const MapUploadAddToLibraryMutation = graphql(/* GraphQL */ `
  mutation MapUploadAddToLibrary($id: SbMapId!) {
    mapAddToLibrary(id: $id) {
      id
      inLibrary
    }
  }
`)

/** The id of the map file with `hash`, or `undefined` if the server doesn't have it. */
async function findMapWithHash(client: Client, hash: string): Promise<SbMapId | undefined> {
  const { data } = await client
    .query(MapUploadKnownMapQuery, { hashes: [hash] }, { requestPolicy: 'network-only' })
    .toPromise()
  return data?.mapsByHash[0]?.id as SbMapId | undefined
}

/**
 * Adds the map in `file` to the viewer's library without uploading the file, if the server already
 * has it. Returns the map's id, or `undefined` if the file has to be uploaded.
 */
async function addKnownMapToLibrary(client: Client, file: File): Promise<SbMapId | undefined> {
  const mapId = await findMapWithHash(client, await hashMapFile(file))
  if (!mapId) {
    return undefined
  }

  const added = await client.mutation(MapUploadAddToLibraryMutation, { id: mapId }).toPromise()
  return added.error ? undefined : mapId
}

/**
 * Returns a function that adds a map file the server has to the viewer's own maps. Rejects if it
 * couldn't be added.
 */
export function useAddMapToLibrary(): (mapId: SbMapId) => Promise<void> {
  const [, addToLibrary] = useMutation(MapUploadAddToLibraryMutation)
  const setLibraryVersion = useSetAtom(mapLibraryVersionAtom)

  return async mapId => {
    const { error } = await addToLibrary({ id: mapId })
    if (error) {
      throw error
    }
    setLibraryVersion(v => v + 1)
  }
}

export interface AddMapFileOptions {
  /** Called with the fraction of the file sent so far, if it's uploaded. */
  onProgress?: (fraction: number) => void
  /**
   * The file's path on this PC. Only needed for a file that was read by its path: one the user
   * picked or dropped in the app knows its own.
   */
  path?: string
}

/** The path of a file the user picked or dropped in the app, if it's on disk. */
function pathOfFile(file: File): string | undefined {
  return window.SHIELDBATTERY_ELECTRON_API?.webUtils.getPathForFile(file) || undefined
}

/**
 * Returns a function that adds the map in `file` to the viewer's own maps, resolving to the map once
 * it's in. A file the server already has is added without uploading it; otherwise the file is
 * uploaded, joining the map of the last save of the same file that the server has, if it can.
 * Rejects with what went wrong, for {@link mapUploadErrorMessage}.
 */
export function useAddMapFileToLibrary(): (
  file: File,
  options?: AddMapFileOptions,
) => Promise<UploadedMap> {
  const dispatch = useAppDispatch()
  const client = useClient()
  const selfUserId = useSelfUser()?.id
  const setLibraryVersion = useSetAtom(mapLibraryVersionAtom)

  return async (file, { onProgress, path: givenPath } = {}) => {
    const path = givenPath || pathOfFile(file)
    // Failing to check is no reason not to upload, so any error here just means uploading
    const knownMapId = await addKnownMapToLibrary(client, file).catch(() => undefined)
    const uploaded = await new Promise<UploadedMap>((resolve, reject) => {
      const spec = { onSuccess: resolve, onError: reject }
      dispatch(
        knownMapId
          ? loadMapAddedToLibrary(knownMapId, spec)
          : uploadMapFile(file, spec, {
              onProgress,
              earlierSave: path && selfUserId ? getKnownSave(selfUserId, path) : undefined,
            }),
      )
    })
    if (path) {
      ipcRenderer.send('miningRatesMapUploaded', path, uploaded.map.hash)
    }
    if (path && selfUserId) {
      if (isNextSaveSeparate(selfUserId, path)) {
        rememberSeparateMap(selfUserId, uploaded.map.id)
      }
      rememberKnownSave(selfUserId, path, uploaded.map.hash)
    }
    setLibraryVersion(v => v + 1)
    return uploaded
  }
}

export interface UploadMapVersionOptions {
  /** Whether the file is put in the viewer's own maps too. */
  addToLibrary: boolean
  /** Called with the fraction of the file sent so far, if it's uploaded. */
  onProgress?: (fraction: number) => void
}

/**
 * Returns a function that gets the map in `file` onto the server, for adding it to another map as a
 * version of it, and resolves to its id. Until it's added it's in a map of its own, even if an
 * earlier save of the same file has one. Rejects with what went wrong, for
 * {@link mapUploadErrorMessage}.
 */
export function useUploadMapVersion(): (
  file: File,
  options: UploadMapVersionOptions,
) => Promise<SbMapId> {
  const dispatch = useAppDispatch()
  const client = useClient()
  const selfUserId = useSelfUser()?.id
  const addMapToLibrary = useAddMapToLibrary()
  const setLibraryVersion = useSetAtom(mapLibraryVersionAtom)

  return async (file, { addToLibrary, onProgress }) => {
    const hash = await hashMapFile(file)
    // Failing to check is no reason not to upload, so any error here just means uploading
    let mapId = await findMapWithHash(client, hash).catch(() => undefined)
    if (!mapId) {
      const { map } = await new Promise<UploadedMap>((resolve, reject) => {
        dispatch(
          uploadMapFile(
            file,
            { onSuccess: resolve, onError: reject },
            { onProgress, addToLibrary },
          ),
        )
      })
      mapId = map.id
      if (addToLibrary) {
        setLibraryVersion(v => v + 1)
      }
    } else if (addToLibrary) {
      await addMapToLibrary(mapId)
    }

    const path = pathOfFile(file)
    if (path) {
      ipcRenderer.send('miningRatesMapUploaded', path, hash)
    }
    if (path && selfUserId) {
      rememberKnownSave(selfUserId, path, hash)
    }
    return mapId
  }
}

/**
 * How long to wait before trying an upload that failed with `err` again, if it was only refused for
 * coming too soon after the ones before it.
 */
export function uploadRetryDelay(err: unknown): number | undefined {
  if (!isFetchError(err) || err.status !== 429) {
    return undefined
  }
  const { retryAfterMs } = (err.body ?? {}) as { retryAfterMs?: unknown }
  return typeof retryAfterMs === 'number' ? retryAfterMs : undefined
}

/**
 * A map upload's status: how much of the file has been sent, then that the server is processing it
 * (parsing it and rendering its images), which it does before it answers.
 */
export function uploadStatusText(progress: number | undefined, t: TFunction): string {
  if (progress === undefined) {
    return t('maps.catalog.uploading', 'Uploading…')
  } else if (progress >= 1) {
    return t('maps.catalog.processing', 'Processing…')
  }
  return t('maps.catalog.uploadingPercent', {
    defaultValue: 'Uploading… {{percent}}%',
    percent: Math.floor(progress * 100),
  })
}

export interface UploadMapFilesOptions {
  /**
   * Called when map files start uploading. By default they're shown on the catalog's Your maps
   * tab.
   */
  onStart?: (files: ReadonlyArray<File>) => void
  /**
   * Called with each map once it's in the viewer's maps. By default a snackbar links to it.
   */
  onUploaded?: (map: ReadonlyDeep<MapInfoJson>, files: ReadonlyArray<File>) => void
}

/**
 * The number of map files picked or dropped at once above which the user is asked to confirm
 * uploading them.
 */
export const MAP_UPLOAD_CONFIRM_THRESHOLD = 20

/**
 * Returns a function that adds map files the user picked or dropped to their own maps, one at a
 * time, tracking them in {@link pendingMapUploadsAtom} until they're in. A file the server already
 * has is added without uploading it. Files that aren't maps are ignored. More than
 * {@link MAP_UPLOAD_CONFIRM_THRESHOLD} files are only uploaded once the user confirms.
 */
export function useUploadMapFiles(
  options: UploadMapFilesOptions = {},
): (files: Iterable<File>) => void {
  const { t } = useTranslation()
  const snackbarController = useSnackbarController()
  const dispatch = useAppDispatch()
  const store = useStore()
  const setPending = useSetAtom(pendingMapUploadsAtom)
  const addToLibrary = useAddMapFileToLibrary()

  const showUploaded = (map: ReadonlyDeep<MapInfoJson>) => {
    snackbarController.showSnackbar(
      t('maps.catalog.uploaded', {
        defaultValue: 'Uploaded {{name}}',
        name: filterColorCodes(map.name),
      }),
      undefined,
      {
        action: {
          label: t('maps.catalog.viewMap', 'View map'),
          onClick: () => push(urlForMap(map.id, map.name)),
        },
      },
    )
  }

  const uploadOne = async (key: string, file: File, files: ReadonlyArray<File>) => {
    const update = (changes: Partial<PendingMapUpload>) =>
      setPending(pending => pending.map(p => (p.key === key ? { ...p, ...changes } : p)))

    // The user takes a file out of the queue by removing its entry
    while (store.get(pendingMapUploadsAtom).some(p => p.key === key)) {
      update({ queued: false })
      try {
        const { map } = await addToLibrary(file, {
          onProgress: progress => update({ progress }),
        })
        setPending(pending => pending.filter(p => p.key !== key))
        if (options.onUploaded) {
          options.onUploaded(map, files)
        } else {
          showUploaded(map)
        }
        return
      } catch (err) {
        const retryDelay = uploadRetryDelay(err)
        if (retryDelay === undefined) {
          update({ error: mapUploadErrorMessage(err) })
          return
        }
        update({ queued: true, progress: undefined })
        await timeoutPromise(retryDelay)[0]
      }
    }
  }

  const startUploads = (mapFiles: ReadonlyArray<File>) => {
    if (options.onStart) {
      options.onStart(mapFiles)
    } else {
      // Newest first, so the uploads land at the top of the list, with no filters that might hide
      // them
      push(urlForMapCatalog(MapCatalogTab.Yours, `sort=${CatalogSort.Newest}`))
    }

    const queued = mapFiles.map(file => ({ key: nanoid(), file }))
    setPending(pending => [
      ...pending,
      ...queued.map(({ key, file }) => ({ key, fileName: file.name, queued: true })),
    ])
    // One at a time, so that hitting the server's limit on uploads holds up the ones after it too
    queued
      .reduce(
        (prev, { key, file }) => prev.then(() => uploadOne(key, file, mapFiles)),
        Promise.resolve(),
      )
      .catch(() => {})
  }

  return files => {
    const mapFiles = Array.from(files).filter(isMapFile)
    if (!mapFiles.length) {
      return
    }

    if (mapFiles.length > MAP_UPLOAD_CONFIRM_THRESHOLD) {
      dispatch(
        openMapUploadConfirmDialog({
          count: mapFiles.length,
          onConfirm: () => startUploads(mapFiles),
        }),
      )
    } else {
      startUploads(mapFiles)
    }
  }
}
