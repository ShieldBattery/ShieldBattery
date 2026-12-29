import { readdir, stat } from 'node:fs/promises'
import path from 'node:path'
import swallowNonBuiltins from '../../common/async/swallow-non-builtins'
import { getErrorStack } from '../../common/errors'
import { LocalMapIndexProgress, LocalMapInfo, LocalMapRootFolder } from '../../common/map-library'
import { MAX_MAP_FILE_SIZE_BYTES } from '../../common/maps'
import { FolderWatchers } from '../folder-watchers'
import { MapDb } from './map-db'
import {
  compareIndexToScan,
  folderKey,
  isMapFilename,
  isSystemFolder,
  mapFolderAt,
  MovedMapFile,
  rootForFolder,
  ScannedMapFile,
} from './map-folders'

/** Debounce window for coalescing filesystem events into a single reconcile. */
const WATCH_DEBOUNCE_MS = 500
/** How long filesystem events can keep putting a reconcile off by following each other closely. */
const WATCH_MAX_WAIT_MS = 5000
/**
 * How much longer than a scan took the next one waits when only things other than map files changed.
 * Any of those could be a folder with maps in it, but in a large, busy map folder (a whole drive,
 * say) they never stop changing, and neither would the scans.
 */
const SCAN_REST_FACTOR = 10
/**
 * How many files are read at once. Indexing reads every byte of every file (to hash it), so it's
 * bound by the disk; a little overlap helps, more just thrashes a hard disk.
 */
const INDEX_CONCURRENCY = 2
/**
 * Minimum time between change notifications while files are still being indexed, so a long first
 * index fills the list in progressively instead of only at the end.
 */
const CHANGE_NOTIFY_INTERVAL_MS = 1000
/** Minimum time between progress reports while indexing, which are forwarded to the renderer. */
const PROGRESS_INTERVAL_MS = 250
/** Base delay before re-running a failed reconcile, doubled on each consecutive failure. */
const RETRY_BASE_DELAY_MS = 2000
/** Cap on consecutive failed-reconcile retries, after which only filesystem events reconcile. */
const MAX_RETRY_ATTEMPTS = 5
/** The most unreadable folders named in the log at once. */
const MAX_LOGGED_FOLDERS = 10

export interface MapWatcherCallbacks {
  /** Reports indexing progress; `undefined` means it finished (or had no work). */
  onProgress: (progress: LocalMapIndexProgress | undefined) => void
  onChange: () => void
}

/** The subset of the app logger the watcher needs (it runs in a worker thread, see `replay-watcher`). */
export interface MapLibraryLogger {
  error(message: string): void
  warning(message: string): void
  verbose(message: string): void
}

/** Reads map files for the watcher. Each one reads a single file at a time. */
export interface MapFileReader {
  /** Reads up to `size` bytes of the file and returns its hash (see `hashMapBytes`). */
  hash(filePath: string, size: number): Promise<string>
  /** Reads the facts of the file last hashed. Rejects if it isn't a readable map. */
  summarize(): Promise<LocalMapInfo>
  /** Releases what the reader holds. It can still be used afterwards. */
  close(): Promise<void>
}

/**
 * Watches the map folders and keeps the index reconciled with them: new and changed files are
 * hashed and read, and files that are gone are removed. A file whose contents were already read
 * under another path (a copy, or a moved file) reuses those facts instead of being read again.
 */
export class MapWatcher {
  private readonly folderWatchers: FolderWatchers
  private reconciling = false
  private reconcileQueued = false
  private debounceTimer: ReturnType<typeof setTimeout> | undefined
  private retryTimer: ReturnType<typeof setTimeout> | undefined
  private retryAttempts = 0
  private progress: LocalMapIndexProgress | undefined
  /** When the first filesystem event that no reconcile has covered yet came in. */
  private firstEventAt: number | undefined
  /** Whether a map file is among what changed since then. */
  private mapFileChanged = false
  /** The earliest time changes to anything other than map files can start a reconcile. */
  private nextOtherReconcileAt = 0
  /** Whether the next scan is reported, as it can find folders full of new files. */
  private reportsNextScan = true
  /** The roots every file in the index was last checked to belong to. */
  private checkedRoots: ReadonlyArray<LocalMapRootFolder> | undefined

  /**
   * `createReader` provides a reader for each concurrent read of a reconcile; each is closed once
   * the reconcile is done with it.
   */
  constructor(
    private roots: ReadonlyArray<LocalMapRootFolder>,
    private readonly db: MapDb,
    private readonly logger: MapLibraryLogger,
    private readonly callbacks: MapWatcherCallbacks,
    private readonly createReader: () => MapFileReader,
  ) {
    this.folderWatchers = new FolderWatchers(fileName => this.onWatchEvent(fileName), logger)
  }

  getProgress(): LocalMapIndexProgress | undefined {
    return this.progress
  }

  getRoots(): LocalMapRootFolder[] {
    return [...this.roots]
  }

  private emitProgress(progress: LocalMapIndexProgress | undefined): void {
    this.progress = progress
    this.callbacks.onProgress(progress)
  }

  start(): void {
    this.folderWatchers.setFolders(this.roots.map(r => r.path))
    this.reconcile().catch(swallowNonBuiltins)
  }

  stop(): void {
    this.folderWatchers.close()
    this.clearPendingEvents()
    if (this.retryTimer) {
      clearTimeout(this.retryTimer)
      this.retryTimer = undefined
    }
  }

  /**
   * Swaps the indexed folders. A reconcile that's running for the previous ones ends early, and the
   * one this starts first puts the files already in the index under the right folders.
   */
  setRoots(roots: ReadonlyArray<LocalMapRootFolder>): void {
    this.stop()
    this.roots = roots
    this.reportsNextScan = true
    this.start()
  }

  private onWatchEvent(fileName: string | undefined): void {
    clearTimeout(this.debounceTimer)
    const now = Date.now()
    this.firstEventAt ??= now
    // Without a name, it's a map folder itself that changed
    this.mapFileChanged ||= fileName === undefined || isMapFilename(fileName)
    const reconcileAt = Math.max(
      Math.min(now + WATCH_DEBOUNCE_MS, this.firstEventAt + WATCH_MAX_WAIT_MS),
      this.mapFileChanged ? 0 : this.nextOtherReconcileAt,
    )
    this.debounceTimer = setTimeout(
      () => {
        this.clearPendingEvents()
        this.reconcile().catch(swallowNonBuiltins)
      },
      Math.max(reconcileAt - now, 0),
    )
  }

  private clearPendingEvents(): void {
    clearTimeout(this.debounceTimer)
    this.debounceTimer = undefined
    this.firstEventAt = undefined
    this.mapFileChanged = false
  }

  /**
   * Runs a reconcile, serialized against other reconciles (a request during a running one queues a
   * single follow-up). Never rejects: failures are logged and a bounded, backed-off retry is
   * scheduled.
   */
  private async reconcile(): Promise<void> {
    if (this.reconciling) {
      this.reconcileQueued = true
      return
    }
    this.reconciling = true
    try {
      const failedCount = await this.runReconcile()
      if (failedCount > 0) {
        this.logger.warning(`Failed to index ${failedCount} map file(s); scheduling a retry`)
        this.scheduleRetry()
      } else {
        this.retryAttempts = 0
        if (this.retryTimer) {
          clearTimeout(this.retryTimer)
          this.retryTimer = undefined
        }
      }
    } catch (err) {
      this.logger.error(`Error reconciling the map index: ${getErrorStack(err)}`)
      this.scheduleRetry()
    } finally {
      this.reconciling = false
      if (this.reconcileQueued) {
        this.reconcileQueued = false
        this.reconcile().catch(swallowNonBuiltins)
      }
    }
  }

  private scheduleRetry(): void {
    if (this.retryTimer) {
      return
    }
    if (this.retryAttempts >= MAX_RETRY_ATTEMPTS) {
      this.logger.error(
        `Reconciling the map index failed ${this.retryAttempts} times in a row; ` +
          `waiting for further filesystem changes`,
      )
      return
    }
    this.retryAttempts += 1
    this.retryTimer = setTimeout(
      () => {
        this.retryTimer = undefined
        this.reconcile().catch(swallowNonBuiltins)
      },
      RETRY_BASE_DELAY_MS * 2 ** (this.retryAttempts - 1),
    )
  }

  /**
   * Returns the number of files whose index write failed. Ends early, leaving the rest to the
   * reconcile queued after it, if the roots are swapped meanwhile.
   */
  private async runReconcile(): Promise<number> {
    const roots = this.roots
    if (this.reportsNextScan) {
      this.reportsNextScan = false
      this.emitProgress({ phase: 'scanning' })
    }
    if (this.checkedRoots !== roots) {
      this.checkIndexedFolders(roots)
      this.checkedRoots = roots
    }
    // Picks back up a watch that failed; this reconcile's scan covers whatever it missed
    await this.folderWatchers.refresh({ notify: false })
    if (this.roots !== roots) {
      return 0
    }

    const scanStart = Date.now()
    const scan = await this.scanMapFiles(roots)
    const scanEnd = Date.now()
    this.nextOtherReconcileAt = scanEnd + (scanEnd - scanStart) * SCAN_REST_FACTOR
    if (!scan) {
      return 0
    }

    const { duplicates, moved, gone, toRead } = compareIndexToScan(
      this.db.getExisting(),
      scan.files,
      scan.unreadableDirs,
    )
    if (duplicates.length > 0 || moved.length > 0) {
      this.db.deleteByPaths(duplicates)
      this.db.moveFiles(moved)
      this.callbacks.onChange()
    }
    if (toRead.length === 0) {
      this.emitProgress(undefined)
      if (gone.length > 0) {
        this.db.deleteByPaths(gone)
        this.callbacks.onChange()
      }
      return 0
    }

    let done = 0
    let failedCount = 0
    const total = toRead.length
    this.emitProgress({ phase: 'indexing', done, total })

    let nextIndex = 0
    let lastChangeNotify = Date.now()
    let lastProgress = Date.now()
    const worker = async () => {
      const reader = this.createReader()
      try {
        while (nextIndex < toRead.length && this.roots === roots) {
          const file = toRead[nextIndex]
          nextIndex++
          try {
            await this.indexFile(file, reader)
          } catch (err) {
            failedCount++
            this.logger.warning(`Error indexing map file '${file.path}': ${getErrorStack(err)}`)
          }
          done++
          const now = Date.now()
          if (done < total && now - lastProgress >= PROGRESS_INTERVAL_MS) {
            lastProgress = now
            this.emitProgress({ phase: 'indexing', done, total })
          }
          if (done < total && now - lastChangeNotify >= CHANGE_NOTIFY_INTERVAL_MS) {
            lastChangeNotify = now
            this.callbacks.onChange()
          }
        }
      } finally {
        await reader.close()
      }
    }
    await Promise.all(
      Array.from({ length: Math.min(INDEX_CONCURRENCY, toRead.length) }, () => worker()),
    )
    if (this.roots !== roots) {
      this.callbacks.onChange()
      return 0
    }
    // Only now, so a file that moved finds the facts of its old path by hash while it's indexed
    if (gone.length > 0) {
      this.db.deleteByPaths(gone)
    }

    this.emitProgress(undefined)
    this.callbacks.onChange()
    return failedCount
  }

  /**
   * Puts every file in the index under the folder it has with these roots, and drops the ones that
   * aren't in any. Doesn't look at the disk, so it's done long before a scan of it would be.
   */
  private checkIndexedFolders(roots: ReadonlyArray<LocalMapRootFolder>): void {
    const removed: string[] = []
    const moved: MovedMapFile[] = []
    const folders = new Map<string, string | undefined>()
    for (const [filePath, { folder: indexedFolder }] of this.db.getExisting()) {
      const dir = path.win32.dirname(filePath)
      if (!folders.has(dir)) {
        folders.set(dir, mapFolderAt(dir, roots))
      }
      const folder = folders.get(dir)
      if (folder === undefined) {
        removed.push(filePath)
      } else if (folder !== indexedFolder) {
        moved.push({ oldPath: filePath, path: filePath, folder })
      }
    }
    if (removed.length > 0 || moved.length > 0) {
      this.db.deleteByPaths(removed)
      this.db.moveFiles(moved)
      this.callbacks.onChange()
    }
  }

  private async indexFile(file: ScannedMapFile, reader: MapFileReader): Promise<void> {
    let hash: string
    try {
      hash = await reader.hash(file.path, file.size)
    } catch (err) {
      // The file likely vanished between the scan and now; a later reconcile catches up.
      this.logger.verbose(`Skipping map file '${file.path}': ${getErrorStack(err)}`)
      return
    }

    let map: LocalMapInfo | undefined = this.db.findMapInfoByHash(hash)
    if (!map) {
      try {
        map = await reader.summarize()
      } catch (err) {
        this.logger.verbose(`Map file '${file.path}' couldn't be read: ${getErrorStack(err)}`)
      }
    }

    // Outside the catch above: a failed database write must reach the caller (which schedules a
    // retry) instead of being taken for an unreadable file.
    this.db.upsertFile({
      path: file.path,
      folder: file.folder,
      fileMtime: file.mtime,
      fileSize: file.size,
      hash,
      map,
    })
  }

  /**
   * Walks the folders each root covers for map files, by the `folderKey` of their paths. Reports
   * every folder that couldn't be read, so files indexed beneath one are kept rather than taken for
   * deleted. Gives up, returning `undefined`, if the roots are swapped meanwhile.
   */
  private async scanMapFiles(roots: ReadonlyArray<LocalMapRootFolder>): Promise<
    | {
        files: Map<string, ScannedMapFile>
        unreadableDirs: string[]
      }
    | undefined
  > {
    const files = new Map<string, ScannedMapFile>()
    const unreadableDirs: string[] = []

    const walk = async (dir: string, root: LocalMapRootFolder): Promise<void> => {
      if (this.roots !== roots) {
        return
      }
      let entries
      try {
        entries = await readdir(dir, { withFileTypes: true })
      } catch {
        unreadableDirs.push(dir)
        return
      }

      let folder: string | undefined
      for (const entry of entries) {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) {
          if (!isSystemFolder(entry.name) && rootForFolder(full, roots) === root) {
            await walk(full, root)
          }
        } else if (entry.isFile() && isMapFilename(entry.name)) {
          folder ??= mapFolderAt(dir, roots)!
          try {
            const s = await stat(full)
            // The server refuses larger files, so they could never be used
            if (s.size <= MAX_MAP_FILE_SIZE_BYTES) {
              files.set(folderKey(full), {
                path: full,
                folder,
                mtime: Math.floor(s.mtimeMs),
                size: s.size,
              })
            }
          } catch {
            // The file vanished mid-scan
          }
        }
      }
    }

    for (const root of roots) {
      if (this.folderWatchers.isDriveThere(root.path)) {
        await walk(root.path, root)
      } else {
        unreadableDirs.push(root.path)
      }
    }
    if (this.roots !== roots) {
      return undefined
    }
    if (unreadableDirs.length > 0) {
      this.logger.warning(
        `Could not read ${unreadableDirs.length} folder(s) while scanning for maps; ` +
          `their indexed maps are kept as they are: ` +
          unreadableDirs.slice(0, MAX_LOGGED_FOLDERS).join(', ') +
          (unreadableDirs.length > MAX_LOGGED_FOLDERS ? ', …' : ''),
      )
    }
    return { files, unreadableDirs }
  }
}
