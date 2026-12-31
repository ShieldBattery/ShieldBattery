import { getErrorStack } from '../../common/errors'
import { LocalMapFileRead } from '../../common/map-library'
import { MapExtension } from '../../common/maps'

/** The map file on this PC a demo is played on, in the version the demo started with. */
export interface DemoedMapFile {
  path: string
  hash: string
  format: MapExtension
}

export interface DemoMapFollowerOptions {
  /** Copies the map file at `filePath` as it is now, and returns what was copied. */
  copy: (filePath: string) => Promise<LocalMapFileRead>
  /** Keeps the copy of this version until told otherwise, besides the last one made. */
  keepCopy: (hash: string) => void
  /** Calls `onChanged` whenever the file was saved. Returns a function that stops that. */
  watch: (filePath: string, onChanged: () => void) => () => void
  /** Called with the version of the file that was copied after a save. */
  onSaved: (gameId: string, hash: string, format: MapExtension) => void
  logger: { verbose(message: string): void }
}

interface Following {
  gameId: string
  file: DemoedMapFile
  stopWatching: () => void
  lastCopy: Promise<void>
}

/**
 * Tells a running demo of each save of the map file it's played on. The game itself finds out what
 * the save changed, and whether it can go on with that.
 */
export class DemoMapFollower {
  private following: Following | undefined

  constructor(private readonly options: DemoMapFollowerOptions) {}

  /**
   * Tells the demo `gameId`, which just started playing, of each save of `file` from now on, and of
   * one made since the demo was given its version.
   */
  start(gameId: string, file: DemoedMapFile): void {
    if (this.following?.gameId === gameId) {
      return
    }
    this.stop()
    // The game has it open, and compares the first save with it
    this.options.keepCopy(file.hash)
    const following: Following = {
      gameId,
      file,
      stopWatching: () => {},
      lastCopy: Promise.resolve(),
    }
    this.following = following
    following.stopWatching = this.options.watch(file.path, () => this.queueCopy(following))
    // The file can have been saved while the game was loading
    this.queueCopy(following, file.hash)
  }

  /** Stops following the file of the demo `gameId`, or of any demo if it's left out. */
  stop(gameId?: string): void {
    if (this.following && (gameId === undefined || this.following.gameId === gameId)) {
      this.following.stopWatching()
      this.following = undefined
    }
  }

  /** Copies the file and tells the demo of it, unless it's still the version `unlessHash`. */
  private queueCopy(following: Following, unlessHash?: string): void {
    following.lastCopy = following.lastCopy
      .then(() => this.copy(following, unlessHash))
      .catch(err => {
        // The demo stays as it is until the next save
        this.options.logger.verbose(
          `Couldn't copy '${following.file.path}' for its demo: ${getErrorStack(err)}`,
        )
      })
  }

  private async copy(following: Following, unlessHash?: string): Promise<void> {
    if (this.following !== following) {
      return
    }
    const read = await this.options.copy(following.file.path)
    if (read.status === 'read' && read.file.hash !== unlessHash && this.following === following) {
      this.options.onSaved(following.gameId, read.file.hash, read.file.format)
    }
  }
}
