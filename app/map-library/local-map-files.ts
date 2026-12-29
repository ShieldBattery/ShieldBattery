import { FSWatcher, watch } from 'node:fs'
import { stat } from 'node:fs/promises'
import path from 'node:path'
import { timeoutPromise } from '../../common/async/timeout-promise'
import { getErrorStack } from '../../common/errors'
import { LocalMapDetails, LocalMapFileRead } from '../../common/map-library'
import { MapExtension, MAX_MAP_FILE_SIZE_BYTES } from '../../common/maps'
import { isMapFilename } from './map-folders'

/** How long a followed file has to be left alone after a change before it's reported. */
const CHANGE_DEBOUNCE_MS = 500
/** How often a file that couldn't be opened is tried again (an editor may still be saving it). */
const READ_ATTEMPTS = 3
const READ_RETRY_DELAY_MS = 300

/** Reads a single map file at a time (see `WorkerMapFileReader`). */
export interface MapDetailsReader {
  /** Reads up to `size` bytes of the file and returns its hash (see `hashMapBytes`). */
  hash(filePath: string, size: number): Promise<string>
  /** Reads everything about the file last hashed. Rejects if it isn't a readable map. */
  describe(): Promise<LocalMapDetails>
  /** Releases what the reader holds. */
  close(): Promise<void>
}

export interface LocalMapFilesOptions {
  createReader: () => MapDetailsReader
  onFollowedFileChanged: (filePath: string) => void
  logger: { warning(message: string): void; verbose(message: string): void }
}

/**
 * Reads single map files by their path, wherever they are on this PC, and follows some of them for
 * changes. Unlike the map index, this knows nothing about the user's map folders.
 */
export class LocalMapFiles {
  /** The hash each file had when it was last read, by the file's path. */
  private readonly hashes = new Map<string, string>()
  private lastRead: Promise<unknown> = Promise.resolve()
  /** What stops following each followed file, by the file's path. */
  private readonly followed = new Map<string, () => void>()

  constructor(private readonly options: LocalMapFilesOptions) {}

  /** Reads the map file at `filePath`. Files are read one at a time, in the order they're asked for. */
  read(filePath: string): Promise<LocalMapFileRead> {
    const result = this.lastRead.then(() => this.readNow(filePath))
    this.lastRead = result.catch(() => {})
    return result
  }

  /** The path of a file that had this hash when it was last read. */
  findPathByHash(hash: string): string | undefined {
    for (const [filePath, fileHash] of this.hashes) {
      if (fileHash === hash) {
        return filePath
      }
    }
    return undefined
  }

  /** Reports changes of the files at `filePaths` from now on, and of no others. */
  follow(filePaths: ReadonlyArray<string>): void {
    for (const [filePath, stopFollowing] of this.followed) {
      if (!filePaths.includes(filePath)) {
        stopFollowing()
        this.followed.delete(filePath)
      }
    }
    for (const filePath of filePaths) {
      if (!this.followed.has(filePath)) {
        this.followed.set(filePath, this.watchFile(filePath))
      }
    }
  }

  private async readNow(filePath: string): Promise<LocalMapFileRead> {
    const read = await this.tryRead(filePath)
    if (read.status === 'read') {
      this.hashes.set(filePath, read.file.hash)
    } else {
      this.hashes.delete(filePath)
    }
    return read
  }

  private async tryRead(filePath: string): Promise<LocalMapFileRead> {
    if (!path.isAbsolute(filePath) || !isMapFilename(filePath)) {
      return { status: 'unreadable' }
    }

    const reader = this.options.createReader()
    try {
      for (let attempt = 1; ; attempt++) {
        try {
          const { mtimeMs, size } = await stat(filePath)
          // The server refuses larger files, so they could never be used
          if (size > MAX_MAP_FILE_SIZE_BYTES) {
            return { status: 'tooLarge' }
          }
          const hash = await reader.hash(filePath, size)
          const map = await reader.describe()
          return {
            status: 'read',
            file: {
              path: filePath,
              folder: path.dirname(filePath),
              fileName: path.basename(filePath),
              format: path.extname(filePath).slice(1).toLowerCase() as MapExtension,
              fileMtime: Math.floor(mtimeMs),
              hash,
              map,
            },
          }
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
            return { status: 'missing' }
          }
          if (attempt === READ_ATTEMPTS) {
            this.options.logger.verbose(`Couldn't read map '${filePath}': ${getErrorStack(err)}`)
            return { status: 'unreadable' }
          }
          await timeoutPromise(READ_RETRY_DELAY_MS)[0]
        }
      }
    } finally {
      await reader.close()
    }
  }

  /**
   * Watches the file's folder rather than the file, since editors may save by writing a new file and
   * renaming it over the old one. Returns a function that stops watching.
   */
  private watchFile(filePath: string): () => void {
    const fileName = path.basename(filePath).toLowerCase()
    let timer: NodeJS.Timeout | undefined
    let watcher: FSWatcher | undefined

    const onChange = () => {
      clearTimeout(timer)
      timer = setTimeout(() => this.options.onFollowedFileChanged(filePath), CHANGE_DEBOUNCE_MS)
    }
    const stopWatching = () => {
      watcher?.close()
      watcher = undefined
    }

    try {
      watcher = watch(path.dirname(filePath), (_event, changed) => {
        if (!watcher) {
          return
        }
        if (!changed || path.isAbsolute(changed)) {
          // The folder itself was deleted or replaced. Windows would keep reporting that endlessly.
          stopWatching()
          onChange()
        } else if (changed.toLowerCase() === fileName) {
          onChange()
        }
      })
      watcher.on('error', err => {
        this.options.logger.warning(`Error watching '${filePath}': ${getErrorStack(err)}`)
        stopWatching()
        onChange()
      })
    } catch (err) {
      this.options.logger.warning(`Couldn't watch '${filePath}': ${getErrorStack(err)}`)
    }

    return () => {
      clearTimeout(timer)
      stopWatching()
    }
  }
}
