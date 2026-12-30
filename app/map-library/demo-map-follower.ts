import { getErrorStack } from '../../common/errors'
import { LocalMapFileRead } from '../../common/map-library'
import { MapExtension } from '../../common/maps'
import { MapChanges } from './map-changes'

/** A version of a map file. */
interface MapFileVersion {
  hash: string
  format: MapExtension
}

/** The map file on this PC a demo is played on, in the version the demo started with. */
export interface DemoedMapFile extends MapFileVersion {
  path: string
}

/** What a running demo is told when its map file was saved. */
export interface DemoMapChanged {
  /** Whether the demo has to be started again to match the file. */
  needsRestart: boolean
  /** The units to change in the running demo. Left out if it has to be started again. */
  units?: MapChanges['units']
}

export interface DemoMapFollowerOptions {
  /** Copies the map file at `filePath` as it is now, and returns what was copied. */
  copy: (filePath: string) => Promise<LocalMapFileRead>
  /** Keeps the copies of these versions until told otherwise. */
  keepCopies: (hashes: string[]) => void
  /** Compares the copies of two versions. Rejects if one of them can't be read. */
  compare: (before: MapFileVersion, after: MapFileVersion) => Promise<MapChanges | undefined>
  /** Calls `onChanged` whenever the file was saved. Returns a function that stops that. */
  watch: (filePath: string, onChanged: () => void) => () => void
  onChanged: (gameId: string, change: DemoMapChanged) => void
  logger: { verbose(message: string): void }
}

interface Following {
  gameId: string
  file: DemoedMapFile
  /** The version of the file the running demo matches. */
  current: MapFileVersion
  /** Whether the demo was told that it has to be started again. */
  needsRestart: boolean
  stopWatching: () => void
  lastCheck: Promise<void>
}

/** Keeps a running demo up with the map file it's played on. */
export class DemoMapFollower {
  private following: Following | undefined

  constructor(private readonly options: DemoMapFollowerOptions) {}

  /**
   * Tells the demo `gameId`, which just started playing, how `file` differs from what it has, now
   * and whenever the file is saved.
   */
  start(gameId: string, file: DemoedMapFile): void {
    if (this.following?.gameId === gameId) {
      return
    }
    this.stop()
    this.options.keepCopies([file.hash])
    const following: Following = {
      gameId,
      file,
      current: file,
      needsRestart: false,
      stopWatching: () => {},
      lastCheck: Promise.resolve(),
    }
    this.following = following
    following.stopWatching = this.options.watch(file.path, () => this.queueCheck(following))
    // The file can have been saved while the game was loading
    this.queueCheck(following)
  }

  /** Stops following the file of the demo `gameId`, or of any demo if it's left out. */
  stop(gameId?: string): void {
    if (this.following && (gameId === undefined || this.following.gameId === gameId)) {
      this.following.stopWatching()
      this.following = undefined
    }
  }

  private queueCheck(following: Following): void {
    following.lastCheck = following.lastCheck
      .then(() => this.check(following))
      .catch(err => {
        // The demo stays as it is, and the next save is compared with the same version
        this.options.logger.verbose(
          `Couldn't compare '${following.file.path}' with the demo's map: ${getErrorStack(err)}`,
        )
      })
  }

  private async check(following: Following): Promise<void> {
    if (this.following !== following) {
      return
    }
    const read = await this.options.copy(following.file.path)
    if (read.status !== 'read' || this.following !== following) {
      return
    }
    const { hash, format } = read.file
    const changes =
      hash === following.current.hash
        ? undefined
        : await this.options.compare(following.current, { hash, format })
    if (this.following !== following) {
      return
    }

    if (changes?.needsRestart) {
      // Told again for every save, since starting again on an earlier one can have failed
      following.needsRestart = true
      this.options.onChanged(following.gameId, { needsRestart: true })
      return
    }
    if (changes || following.needsRestart) {
      this.options.onChanged(following.gameId, { needsRestart: false, units: changes?.units })
    }
    following.needsRestart = false
    following.current = { hash, format }
    // The game still has the version it started with open
    this.options.keepCopies([following.file.hash, hash])
  }
}
