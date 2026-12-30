import {
  LocalMapDetails,
  LocalMapFolder,
  LocalMapIndexProgress,
  LocalMapInfo,
  LocalMapLibraryStatus,
  LocalMapQuery,
  LocalMapQueryResult,
  LocalMapRootFolder,
} from '../../../common/map-library'
import { MapChanges } from '../map-changes'

/** The data handed to the map index worker at construction time (via `workerData`). */
export interface MapIndexWorkerData {
  /** Absolute path to the SQLite index file. */
  dbPath: string
  roots: LocalMapRootFolder[]
}

/**
 * The operations the main thread can invoke on the worker. The worker runs the method and answers
 * with a `CallResultMessage`; adding an operation here means implementing it in the worker's
 * `calls` table.
 */
export interface MapIndexCalls {
  query: (query: LocalMapQuery) => LocalMapQueryResult
  folders: (parent?: string) => LocalMapFolder[]
  status: () => LocalMapLibraryStatus
  /** The path of an indexed, readable map file with this hash, for rendering its image. */
  findPathByHash: (hash: string) => Promise<string | undefined>
  /** Replaces the indexed folders. Rides the call channel so it stays ordered with queries. */
  setRoots: (roots: LocalMapRootFolder[]) => void
}

// --- Main thread -> worker ---

/** A request to run one of `MapIndexCalls` in the worker, correlated by `id`. */
export interface CallRequest<M extends keyof MapIndexCalls = keyof MapIndexCalls> {
  type: 'call'
  id: number
  method: M
  args: Parameters<MapIndexCalls[M]>
}

export type ToWorkerMessage = CallRequest

// --- Worker -> main thread ---

/** Posted once the index is open and the watcher has started. */
export interface ReadyMessage {
  type: 'ready'
}

export type CallResultMessage = {
  type: 'callResult'
  id: number
} & ({ result: unknown } | { error: Error })

/** Mirrors `MapWatcher`'s `onProgress`, forwarded to the renderer as `localMapsIndexProgress`. */
export interface ProgressMessage {
  type: 'progress'
  progress: LocalMapIndexProgress | undefined
}

/** Mirrors `MapWatcher`'s `onChange`, forwarded to the renderer as `localMapsChanged`. */
export interface ChangedMessage {
  type: 'changed'
}

/** A log line from the worker, written to the app log by the main thread. */
export interface LogMessage {
  type: 'log'
  level: 'error' | 'warning' | 'verbose'
  message: string
}

// --- Index worker <-> map reader worker ---

/**
 * Asks a map reader to read and hash a file, to read the facts of the file it last hashed
 * (`summarize` for what the index stores, `describe` for everything about a single file), or to
 * compare two versions of a file.
 */
export type ReaderRequest =
  | { type: 'hash'; id: number; path: string; size: number }
  | { type: 'summarize'; id: number }
  | { type: 'describe'; id: number }
  | { type: 'compare'; id: number; beforePath: string; afterPath: string }

export type ReaderResponse = { id: number } & (
  | { hash: string }
  | { map: LocalMapInfo }
  | { details: LocalMapDetails }
  | { changes: MapChanges | undefined }
  | { error: string }
)

// --- Main thread <-> map renderer worker ---

/** The data handed to a map renderer worker at construction time (via `workerData`). */
export interface MapRendererWorkerData {
  /** The StarCraft install directory (the one containing `.build.info`) to read assets from. */
  installPath: string
}

/** One tile of a map's full-detail image (see `mapTileDensities`). */
export interface RenderTile {
  density: number
  x: number
  y: number
}

/**
 * Asks a map renderer to render the file at `path`, which must still hash to `hash`: either the
 * whole map, its longest side `size` pixels, or one `tile` of it.
 */
export type RenderRequest = { id: number; path: string; hash: string } & (
  | { size: number }
  | { tile: RenderTile }
)

export type RenderResponse = { id: number } & (
  | {
      width: number
      height: number
      /** The image's pixels, 4 bytes each in BGRA order (what `nativeImage` takes). */
      bgra: Uint8Array
      /** The size of the map file, so the renderer can be replaced after very large ones. */
      fileSize: number
    }
  | {
      error: string
      /** Whether the file was gone, locked or changed, which says nothing about the map itself. */
      fileUnavailable: boolean
    }
)

export type FromWorkerMessage =
  | ReadyMessage
  | CallResultMessage
  | ProgressMessage
  | ChangedMessage
  | LogMessage
