import { atom, useAtomValue, useSetAtom } from 'jotai'
import { debounce } from 'lodash-es'
import { useEffect, useState } from 'react'
import { Client, useClient } from 'urql'
import { timeoutPromise } from '../../common/async/timeout-promise'
import { FilesErrorCode } from '../../common/files'
import { TypedIpcRenderer } from '../../common/ipc'
import {
  LocalMapFile,
  LocalMapFileDetails,
  LocalMapFileRead,
  LocalMapFolder,
  LocalMapIndexProgress,
  LocalMapLibraryStatus,
  LocalMapQuery,
  LocalMapQueryResult,
} from '../../common/map-library'
import { urlForMap } from '../../common/map-url'
import { MapServiceErrorCode, SbMapId } from '../../common/maps'
import { SbUserId } from '../../common/users/sb-user-id'
import { useSelfUser } from '../auth/auth-utils'
import { graphql } from '../gql'
import { jotaiStore } from '../jotai-store'
import { push } from '../navigation/routing'
import { mapUploadErrorMessage } from './action-creators'
import { UploadedMap } from './actions'
import { rememberKnownSave } from './known-map-saves'
import { canReadLocalMapPath, openChosenMapFilePage } from './local-map-paths'
import { isServerMap, MapChoice } from './map-choice'
import { useAddMapFileToLibrary } from './map-uploads'
import { ClientSideUploadError, LocalMapFileMissingError } from './upload'

/**
 * Access to the app's index of the map files in the user's map folders (the "On this PC" maps). Only
 * meaningful in the desktop app.
 */

const ipcRenderer = new TypedIpcRenderer()

/** Changes whenever the index does, so anything read from it knows to read again. */
const localMapsVersionAtom = atom(0)
/** How far the index is through scanning or indexing files, while it is. */
const localMapsProgressAtom = atom<LocalMapIndexProgress | undefined>(undefined)

/** Index changes come in bursts while files are indexed; reading once per burst is enough. */
const CHANGE_DEBOUNCE_MS = 300

let listening = false

/** Starts relaying the index's events into the atoms above, once for the whole renderer. */
function listenForIndexEvents() {
  if (listening || !IS_ELECTRON) {
    return
  }
  listening = true
  ipcRenderer.on(
    'localMapsChanged',
    debounce(() => jotaiStore.set(localMapsVersionAtom, v => v + 1), CHANGE_DEBOUNCE_MS),
  )
  ipcRenderer.on('localMapsIndexProgress', (_event, progress) => {
    jotaiStore.set(localMapsProgressAtom, progress)
  })
  ipcRenderer.on('localMapsFollowedFileChanged', (_event, path) => {
    for (const onChanged of Array.from(followers.get(path) ?? [])) {
      onChanged(path)
    }
  })
}

/** A number that changes whenever the local map index does. */
export function useLocalMapsVersion(): number {
  useEffect(() => {
    listenForIndexEvents()
  }, [])
  return useAtomValue(localMapsVersionAtom)
}

/** How far the local map index is through scanning or indexing, while it is. */
export function useLocalMapsProgress(): LocalMapIndexProgress | undefined {
  useEffect(() => {
    listenForIndexEvents()
  }, [])
  return useAtomValue(localMapsProgressAtom)
}

/** A read from the index, which never rejects, so it can be handed to `use()` directly. */
export type IndexRead<T> = { ok: true; value: T } | { ok: false; error: unknown }

/** The most reads kept, so returning to a listing or scrolling back reads nothing again. */
const MAX_CACHED_READS = 200
const readCache = new Map<string, Promise<IndexRead<unknown>>>()

/**
 * Reads from the index once per `version` and arguments, sharing the promise between every caller
 * (as `use()` needs a stable promise across renders).
 */
function cachedRead<T>(key: string, read: () => Promise<T>): Promise<IndexRead<T>> {
  const cached = readCache.get(key)
  if (cached) {
    return cached as Promise<IndexRead<T>>
  }
  const promise = read().then(
    value => ({ ok: true as const, value }),
    error => ({ ok: false as const, error }),
  )
  readCache.set(key, promise)
  while (readCache.size > MAX_CACHED_READS) {
    readCache.delete(readCache.keys().next().value!)
  }
  return promise
}

export function readLocalMaps(
  query: LocalMapQuery,
  version: number,
): Promise<IndexRead<LocalMapQueryResult>> {
  return cachedRead(JSON.stringify(['query', version, query]), async () => {
    const result = await ipcRenderer.invoke('localMapsQuery', query)
    return result ?? { files: [], total: 0 }
  })
}

export function readLocalMapFolders(
  parent: string | undefined,
  version: number,
): Promise<IndexRead<LocalMapFolder[]>> {
  return cachedRead(JSON.stringify(['folders', version, parent ?? null]), async () => {
    return (await ipcRenderer.invoke('localMapsFolders', parent)) ?? []
  })
}

export function readLocalMapsStatus(version: number): Promise<IndexRead<LocalMapLibraryStatus>> {
  return cachedRead(JSON.stringify(['status', version]), async () => {
    const status = await ipcRenderer.invoke('localMapsStatus')
    if (!status) {
      throw new Error('the local map index is not available')
    }
    return status
  })
}

/** What to call when each followed map file changes, by the file's path. */
const followers = new Map<string, Set<(path: string) => void>>()

/**
 * Calls `onChanged` whenever one of the map files at `paths` is saved, moved or deleted. They can be
 * in any folder on this PC. Returns a function that stops that.
 */
export function followLocalMapFiles(
  paths: ReadonlyArray<string>,
  onChanged: (path: string) => void,
): () => void {
  listenForIndexEvents()
  const sendFollowed = () => {
    ipcRenderer.send('localMapsFollowFiles', Array.from(followers.keys()))
  }

  const newPaths = paths.filter(path => !followers.has(path))
  for (const path of paths) {
    followers.set(path, (followers.get(path) ?? new Set()).add(onChanged))
  }
  if (newPaths.length) {
    sendFollowed()
  }

  return () => {
    for (const path of paths) {
      followers.get(path)?.delete(onChanged)
    }
    // A file that's followed again right away (by an effect that runs again) stays followed
    // throughout, so none of its changes are missed
    queueMicrotask(() => {
      const unfollowed = paths.filter(path => followers.get(path)?.size === 0)
      for (const path of unfollowed) {
        followers.delete(path)
      }
      if (unfollowed.length) {
        sendFollowed()
      }
    })
  }
}

/**
 * What reading the map file at `path` gave, which can be in any folder on this PC, or `undefined`
 * until it's been read. The file is read again whenever it's saved, moved or deleted. A path that may
 * not be read (see {@link canReadLocalMapPath}) counts as unreadable.
 */
export function useLocalMapFile(path: string): LocalMapFileRead | undefined {
  const [version, setVersion] = useState(0)
  const [read, setRead] = useState<LocalMapFileRead>()

  // Runs before the first read, so a save right after that read isn't missed
  useEffect(() => {
    return canReadLocalMapPath(path)
      ? followLocalMapFiles([path], () => setVersion(v => v + 1))
      : undefined
  }, [path])

  useEffect(() => {
    let canceled = false
    Promise.resolve(
      canReadLocalMapPath(path) ? ipcRenderer.invoke('localMapsReadFile', path) : undefined,
    )
      .catch(() => undefined)
      .then(result => {
        if (!canceled) {
          setRead(result ?? { status: 'unreadable' })
        }
      })
      .catch(() => {})
    return () => {
      canceled = true
    }
  }, [path, version])

  return read
}

/** The state of a file on this PC that was chosen, by the file's path, until it's done with. */
export interface LocalMapUpload {
  /** Whether the server is being asked if it has the file. Nothing is sent until it answers. */
  checking?: boolean
  /** The fraction of the file sent so far, once sending it has started. */
  progress?: number
  /** Why the upload failed. */
  error?: string
  /** Whether the map is on the server, but picking it failed. */
  pickFailed?: boolean
}

const localUploadsAtom = atom<ReadonlyMap<string, LocalMapUpload>>(new Map())

export function useLocalMapUploads(): ReadonlyMap<string, LocalMapUpload> {
  return useAtomValue(localUploadsAtom)
}

const LocalKnownMapQuery = graphql(/* GraphQL */ `
  query LocalKnownMap($hashes: [String!]!) {
    mapsByHash(hashes: $hashes) {
      id
      name
    }
  }
`)

/** A file on this PC, as the save of it that has this hash. */
export interface LocalMapSave {
  path: string
  hash: string
}

/**
 * The server's map for a file, if it has one, which `userId`'s newer saves of the file then go by
 * (see {@link rememberKnownSave}). Failing to ask counts as not having it.
 */
async function findKnownMap(
  client: Client,
  { path, hash }: LocalMapSave,
  userId: SbUserId | undefined,
): Promise<{ id: SbMapId; name: string } | undefined> {
  const result = await client
    .query(LocalKnownMapQuery, { hashes: [hash] }, { requestPolicy: 'network-only' })
    .toPromise()
  const map = result.data?.mapsByHash[0]
  if (!map) {
    return undefined
  }
  if (userId) {
    rememberKnownSave(userId, path, hash)
  }
  return { id: map.id as SbMapId, name: map.name }
}

/**
 * How long opening or choosing a file waits for the server to say whether it has the file. Neither
 * needs the server, so one that doesn't answer mustn't hold them up.
 */
const OPEN_CHECK_TIMEOUT_MS = 3000

/** The server's map for a file that's being opened or chosen, if it has one and says so in time. */
export function findMapToOpen(
  client: Client,
  save: LocalMapSave,
  userId: SbUserId | undefined,
): Promise<{ id: SbMapId; name: string } | undefined> {
  return Promise.race([
    findKnownMap(client, save, userId).catch(() => undefined),
    timeoutPromise(OPEN_CHECK_TIMEOUT_MS)[0].then(() => undefined),
  ])
}

const LocalAddToLibraryMutation = graphql(/* GraphQL */ `
  mutation LocalAddToLibrary($id: SbMapId!) {
    mapAddToLibrary(id: $id) {
      id
      inLibrary
    }
  }
`)

/**
 * Puts the server's map for a file the viewer picked in the viewer's own maps, as uploading the file
 * would have.
 */
export function addPickedMapToLibrary(client: Client, mapId: SbMapId): void {
  client
    .mutation(LocalAddToLibraryMutation, { id: mapId })
    .toPromise()
    .catch(() => {})
}

/**
 * Reads the map file at `path`. Rejects if it can't be played, with an error whose message
 * {@link mapUploadErrorMessage} has.
 */
export async function readPlayableMapFile(path: string): Promise<LocalMapFileDetails> {
  const read = await ipcRenderer.invoke('localMapsReadFile', path)
  if (read?.status === 'missing') {
    throw new LocalMapFileMissingError(`there is no file at ${path}`)
  }
  if (read?.status === 'tooLarge') {
    throw new ClientSideUploadError(FilesErrorCode.MaxFileSizeExceeded, 'the file is too large')
  }
  if (read?.status !== 'read') {
    throw new ClientSideUploadError(MapServiceErrorCode.InvalidMapFile, "the file can't be read")
  }
  const { file } = read
  if (!file.map.slots && !file.map.umsSlots) {
    throw new ClientSideUploadError(MapServiceErrorCode.NoPlayerSlots, 'the map has no slots')
  }
  return file
}

/**
 * Chooses the map file at `path` to be played, without uploading it: resolves to the server's map
 * with the same contents, or else to the file itself. Rejects if the file can't be played, with an
 * error whose message {@link mapUploadErrorMessage} has.
 */
export async function chooseLocalMap(
  client: Client,
  path: string,
  userId: SbUserId | undefined,
): Promise<MapChoice> {
  const file = await readPlayableMapFile(path)
  return (await findMapToOpen(client, file, userId))?.id ?? file
}

/**
 * Returns a function that adds the map file at `path` to the viewer's own maps as it's on disk by
 * then, uploading it if the server doesn't have it. Rejects like {@link chooseLocalMap}.
 */
export function useUploadLocalMap(): (
  path: string,
  onProgress?: (fraction: number) => void,
) => Promise<UploadedMap> {
  const addToLibrary = useAddMapFileToLibrary()
  return async (path, onProgress) => {
    const { fileName } = await readPlayableMapFile(path)
    const bytes = await ipcRenderer.invoke('fsReadFile', path)
    return addToLibrary(new File([bytes!], fileName), { path, onProgress })
  }
}

function useSetLocalMapUpload(): (path: string, upload: LocalMapUpload | undefined) => void {
  const setUploads = useSetAtom(localUploadsAtom)
  return (path, upload) => {
    setUploads(uploads => {
      const next = new Map(uploads)
      if (upload) {
        next.set(path, upload)
      } else {
        next.delete(path)
      }
      return next
    })
  }
}

/**
 * Returns a function that opens a file on this PC: the page of the server's map with the same hash,
 * or else the page of the file itself. Nothing is uploaded.
 */
export function useOpenLocalMapFile(): (file: LocalMapFile) => void {
  const client = useClient()
  const selfUserId = useSelfUser()?.id
  const update = useSetLocalMapUpload()

  return file => {
    if (!file.hash) {
      openChosenMapFilePage(file.path)
      return
    }
    update(file.path, { checking: true })
    findMapToOpen(client, { path: file.path, hash: file.hash }, selfUserId)
      .then(known => {
        update(file.path, undefined)
        if (known) {
          push(urlForMap(known.id, known.name))
        } else {
          openChosenMapFilePage(file.path)
        }
      })
      .catch(() => {})
  }
}

/** A chosen file's map, and whether it was just uploaded or the server already had it. */
export interface ChosenLocalMap {
  id: SbMapId
  uploaded: boolean
}

/**
 * Returns a function that gets the server's map for a file on this PC: the map it already has with
 * the same hash, or else the file uploaded to the viewer's maps. Progress is tracked in
 * {@link useLocalMapUploads} until `onChosen` is done with the map. `onChosen` returns whether it
 * succeeded (picking a map for a lobby can fail), which the file's state then shows.
 */
export function useChooseLocalMapFile(): (
  file: LocalMapFile,
  onChosen: (map: ChosenLocalMap) => boolean | Promise<boolean>,
) => void {
  const client = useClient()
  const selfUserId = useSelfUser()?.id
  const update = useSetLocalMapUpload()
  const addToLibrary = useAddMapFileToLibrary()

  return (file, onChosen) => {
    const finish = (map: ChosenLocalMap) => {
      Promise.resolve(onChosen(map))
        .catch(() => false)
        .then(ok => update(file.path, ok ? undefined : { pickFailed: true }))
        .catch(() => {})
    }

    const upload = () => {
      update(file.path, {})
      Promise.resolve(ipcRenderer.invoke('fsReadFile', file.path))
        .then(bytes =>
          addToLibrary(new File([bytes!], file.fileName), {
            path: file.path,
            onProgress: progress => update(file.path, { progress }),
          }),
        )
        .then(({ map }) => finish({ id: map.id, uploaded: true }))
        .catch((err: unknown) => update(file.path, { error: mapUploadErrorMessage(err) }))
    }

    if (!file.hash) {
      upload()
      return
    }
    update(file.path, { checking: true })
    // Failing to check is no reason not to upload, so any error here just means uploading
    findKnownMap(client, { path: file.path, hash: file.hash }, selfUserId)
      .catch(() => undefined)
      .then(known => (known ? finish({ id: known.id, uploaded: false }) : upload()))
      .catch(() => {})
  }
}

/**
 * Returns a function that picks a file on this PC without uploading it: `onPicked` gets the server's
 * map with the same contents, or else the file itself, and returns whether picking it succeeded.
 * The file's state is tracked in {@link useLocalMapUploads} until then.
 */
export function usePickLocalMapFile(): (
  file: LocalMapFile,
  onPicked: (map: MapChoice) => Promise<boolean>,
) => void {
  const client = useClient()
  const selfUserId = useSelfUser()?.id
  const update = useSetLocalMapUpload()

  return (file, onPicked) => {
    update(file.path, { checking: true })
    chooseLocalMap(client, file.path, selfUserId)
      .then(map => {
        if (isServerMap(map)) {
          addPickedMapToLibrary(client, map)
        }
        return onPicked(map)
      })
      .then(ok => update(file.path, ok ? undefined : { pickFailed: true }))
      .catch((err: unknown) => update(file.path, { error: mapUploadErrorMessage(err) }))
  }
}
