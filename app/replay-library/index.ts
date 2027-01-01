import { shell } from 'electron'
import path from 'node:path'
import { Worker } from 'node:worker_threads'
import createDeferred, { Deferred } from '../../common/async/deferred'
import { getErrorStack } from '../../common/errors'
import { TypedIpcMain, TypedIpcSender } from '../../common/ipc'
import log from '../logger'
import { removeSavedReplay, trashReplays } from './replay-remove'
import { saveReplayToLibrary } from './replay-save'
import {
  CallRequest,
  FromWorkerMessage,
  ReplayDbCalls,
  ReplayDbWorkerData,
} from './worker/messages'

/**
 * How many times in a row the worker may crash-and-restart before we give up. A persistent failure
 * (e.g. a corrupt DB file or a native module that won't load) would otherwise busy-loop; a healthy
 * worker resets this the moment it reports `ready`.
 */
const MAX_CONSECUTIVE_RESTARTS = 5

export interface ReplayLibraryOptions {
  /** Absolute path to the SQLite index file. */
  dbPath: string
  /** Absolute paths of the replay folders to index (each watched recursively). */
  watchedFolders: ReadonlyArray<string>
  /** Returns the sender for the current renderer window, so change events reach it even after the
   * window is recreated. */
  getSender: () => TypedIpcSender
}

/**
 * Owns the local replay index. The actual SQLite DB, folder watcher, and replay parsing all live in
 * a worker thread (`./worker/db-worker`) so their synchronous file I/O never blocks Electron's main
 * thread; this class is the main-thread half — it spawns/supervises the worker, exposes the index to
 * the renderer over IPC by forwarding requests to the worker, and relays the worker's index-change
 * events (and log lines) back out.
 */
export class ReplayLibraryService {
  private worker: Worker | undefined
  private nextRequestId = 0
  private consecutiveRestarts = 0
  private readonly pending = new Map<number, Deferred<any>>()
  /**
   * The folders currently being indexed. Kept as service state (rather than reading `options` each
   * time) so a crashed worker respawns with the latest set, not the one it was first created with.
   */
  private watchedFolders: ReadonlyArray<string>
  /** The game processes that are running, during which no replays' results are worked out. */
  private readonly runningGames = new Set<string>()

  constructor(private readonly options: ReplayLibraryOptions) {
    this.watchedFolders = options.watchedFolders

    const ipcMain = new TypedIpcMain()
    ipcMain.handle('replayLibraryQuery', async (_event, filters) => this.call('query', filters))
    ipcMain.handle('replayLibraryStatus', async () => this.call('status'))
    ipcMain.handle('replayLibraryFolders', async (_event, parent) => this.call('folders', parent))

    ipcMain.handle('replayLibrarySetBookmarked', async (_event, replayIds, bookmarked) => {
      const changed = await this.call('setBookmarked', replayIds, bookmarked)
      this.notifyChanged()
      return changed
    })
    ipcMain.handle('replayLibraryListPlaylists', async () => this.call('listPlaylists'))
    ipcMain.handle('replayLibraryCreatePlaylist', async (_event, name) => {
      const id = await this.call('createPlaylist', name)
      this.notifyChanged()
      return id
    })
    ipcMain.handle('replayLibraryRenamePlaylist', async (_event, id, name) => {
      await this.call('renamePlaylist', id, name)
      this.notifyChanged()
    })
    ipcMain.handle('replayLibraryDeletePlaylist', async (_event, id) => {
      await this.call('deletePlaylist', id)
      this.notifyChanged()
    })
    ipcMain.handle('replayLibraryAddToPlaylist', async (_event, playlistId, replayIds) => {
      const added = await this.call('addToPlaylist', playlistId, replayIds)
      this.notifyChanged()
      return added
    })
    ipcMain.handle('replayLibraryRemoveFromPlaylist', async (_event, playlistId, replayIds) => {
      await this.call('removeFromPlaylist', playlistId, replayIds)
      this.notifyChanged()
    })
    ipcMain.handle(
      'replayLibraryMovePlaylistEntry',
      async (_event, playlistId, replayId, toIndex) => {
        await this.call('movePlaylistEntry', playlistId, replayId, toIndex)
        this.notifyChanged()
      },
    )
    ipcMain.handle('replayLibraryGetPlaylistsForReplay', async (_event, replayId) =>
      this.call('getPlaylistsForReplay', replayId),
    )
    ipcMain.handle('replayLibraryFindByGameId', async (_event, gameId) =>
      this.call('findReplayIdByGameId', gameId),
    )
    ipcMain.handle(
      'replayLibrarySaveReplay',
      async (_event, gameId, filename, expectedHash, data, organize) => {
        // Saved replays go into the first configured folder; the watcher then indexes them from
        // there. With no folders configured there's nowhere to save to, so reject clearly rather
        // than crashing on an undefined path.
        const destFolder = this.watchedFolders[0]
        if (destFolder === undefined) {
          throw new Error('No replay folder is configured')
        }
        const { path: savedPath, alreadyExists } = await saveReplayToLibrary(
          destFolder,
          gameId,
          filename,
          expectedHash,
          data,
        )

        // Index the file directly (rather than waiting on the watcher's own debounced reconcile)
        // so the id needed to apply `organize`'s flags -- and to hand back to the renderer for
        // undo -- is available immediately, whether the file was just written or already existed
        // on disk unindexed.
        let replayId: number | undefined
        try {
          replayId = await this.call('indexFile', savedPath)
        } catch (err) {
          log.error(`Error indexing saved replay '${savedPath}': ${getErrorStack(err)}`)
        }

        let organized = false
        let organizeChanged = false
        if (replayId !== undefined && organize) {
          try {
            if (organize.bookmark) {
              const changed = await this.call('setBookmarked', [replayId], true)
              organizeChanged = organizeChanged || changed.length > 0
            }
            if (organize.playlistId !== undefined) {
              const added = await this.call('addToPlaylist', organize.playlistId, [replayId])
              organizeChanged = organizeChanged || added.length > 0
            }
            organized = true
          } catch (err) {
            log.error(`Error organizing saved replay '${savedPath}': ${getErrorStack(err)}`)
          }
        }

        this.notifyChanged()
        return { path: savedPath, alreadyExists, replayId, organized, organizeChanged }
      },
    )
    ipcMain.handle('replayLibraryRemoveSavedReplay', async (_event, filePath, expectedHash) =>
      removeSavedReplay(filePath, expectedHash, this.watchedFolders),
    )
    ipcMain.handle('replayLibraryTrashReplays', async (_event, filePaths) =>
      trashReplays(
        filePaths,
        this.watchedFolders,
        filePath => shell.trashItem(filePath),
        (filePath, err) => {
          log.error(`Error moving replay '${filePath}' to Recycle Bin: ${getErrorStack(err)}`)
        },
      ),
    )

    ipcMain.handle('replayLibraryPrioritizeResults', async (_event, replayIds) =>
      this.call('prioritizeResults', replayIds),
    )
    ipcMain.handle('replayLibrarySetGameResults', async (_event, games) =>
      this.call('setGameResults', games),
    )

    this.startWorker()
  }

  /** Leaves the computer to the game while one is running. */
  gameLaunching(gameId: string): void {
    this.runningGames.add(gameId)
    this.updateResultsPaused()
  }

  gameEnded(gameId: string): void {
    this.runningGames.delete(gameId)
    this.updateResultsPaused()
  }

  private updateResultsPaused(): void {
    this.call('setResultsPaused', this.runningGames.size > 0).catch(err => {
      log.error(`Error pausing or resuming replay results: ${getErrorStack(err)}`)
    })
  }

  /**
   * Swaps the folders being indexed: updates the stored set (so a worker respawn uses it) and
   * forwards it to the running worker's watcher. Also notifies the renderer, since the folder set is
   * surfaced in the library status and a folder change may not itself produce a reconcile event.
   */
  setWatchedFolders(folders: ReadonlyArray<string>): void {
    this.watchedFolders = folders
    this.call('setWatchedFolders', [...folders]).catch(err => {
      log.error(`Error updating replay library folders: ${getErrorStack(err)}`)
    })
    this.notifyChanged()
  }

  /** Notifies the renderer that the index changed, for mutations outside the watcher's own path. */
  private notifyChanged(): void {
    this.options.getSender().send('replayLibraryChanged')
  }

  private startWorker(): void {
    const workerData: ReplayDbWorkerData = {
      dbPath: this.options.dbPath,
      watchedFolders: [...this.watchedFolders],
      resultsPaused: this.runningGames.size > 0,
    }
    // Its own entry in the same build output as this module, so the path holds wherever the app
    // runs from.
    const worker = new Worker(path.join(__dirname, 'db-worker.js'), {
      workerData,
      name: 'replay-db-worker',
    })

    worker
      .on('message', (message: FromWorkerMessage) => this.onWorkerMessage(message))
      .on('error', err => {
        // `exit` fires after this, which handles the restart.
        log.error(`Replay DB worker error: ${getErrorStack(err)}`)
      })
      .on('exit', code => {
        this.worker = undefined
        this.rejectAllPending(new Error('replay DB worker exited before responding'))

        this.consecutiveRestarts += 1
        if (this.consecutiveRestarts > MAX_CONSECUTIVE_RESTARTS) {
          log.error(
            `Replay DB worker exited with code ${code} and has failed ` +
              `${this.consecutiveRestarts} times in a row; giving up on the replay index`,
          )
          return
        }

        log.error(`Replay DB worker exited with code ${code}; restarting`)
        this.startWorker()
      })

    this.worker = worker
  }

  /**
   * Invokes one of the worker's `ReplayDbCalls` operations as a correlated request/response. The
   * worker already awaits a `Promise`-returning method (e.g. `indexFile`) before posting its
   * result, so what comes back over the message channel is the awaited value -- `Awaited<...>`
   * here matches that instead of double-wrapping it in another `Promise`.
   */
  private call<M extends keyof ReplayDbCalls>(
    method: M,
    ...args: Parameters<ReplayDbCalls[M]>
  ): Promise<Awaited<ReturnType<ReplayDbCalls[M]>>> {
    if (!this.worker) {
      return Promise.reject(new Error('replay DB worker is not running'))
    }

    const id = this.nextRequestId++
    const deferred = createDeferred<Awaited<ReturnType<ReplayDbCalls[M]>>>()
    this.pending.set(id, deferred)
    const message: CallRequest<M> = { type: 'call', id, method, args }
    this.worker.postMessage(message)
    return deferred
  }

  private onWorkerMessage(message: FromWorkerMessage): void {
    switch (message.type) {
      case 'ready':
        this.consecutiveRestarts = 0
        log.verbose('Replay DB worker ready')
        break
      case 'callResult': {
        const deferred = this.pending.get(message.id)
        if (!deferred) {
          log.warning(`Received a result for unknown replay request ${message.id}`)
          break
        }
        this.pending.delete(message.id)
        if ('error' in message) {
          deferred.reject(message.error)
        } else {
          deferred.resolve(message.result)
        }
        break
      }
      case 'backfillProgress':
        this.options.getSender().send('replayLibraryBackfillProgress', message.progress)
        break
      case 'changed':
        this.options.getSender().send('replayLibraryChanged')
        break
      case 'results':
        this.options.getSender().send('replayLibraryResults', message.results)
        break
      case 'log':
        log[message.level](message.message)
        break
      default:
        message satisfies never
    }
  }

  private rejectAllPending(err: Error): void {
    for (const deferred of this.pending.values()) {
      deferred.reject(err)
    }
    this.pending.clear()
  }
}

/** Creates the replay library service, registering its IPC handlers and starting the index worker. */
export function setupReplayLibrary(options: ReplayLibraryOptions): ReplayLibraryService {
  return new ReplayLibraryService(options)
}
