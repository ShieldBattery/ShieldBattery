import { FSWatcher, statSync, watch } from 'node:fs'
import { stat } from 'node:fs/promises'
import path from 'node:path'
import swallowNonBuiltins from '../common/async/swallow-non-builtins'
import { timeoutPromise } from '../common/async/timeout-promise'
import { getErrorStack } from '../common/errors'

/**
 * How often the drives of folders with nothing left to watch are looked for. Nothing reports a drive
 * being plugged in.
 */
const MISSING_CHECK_INTERVAL_MS = 10_000
/**
 * How long a drive is given to say it's there before it counts as gone. A network drive that's
 * offline can take half a minute to say so.
 */
const DRIVE_ANSWER_TIMEOUT_MS = 1000
/** How many times a folder's watch can fail, with its drive there, before it's left unwatched. */
const MAX_WATCH_ERRORS = 5

interface WatchEntry {
  watcher: FSWatcher
  /** The folder this entry watches: the watched folder itself, or the closest one above it. */
  watchedPath: string
  recursive: boolean
}

/** The drive or network share that `folder` is on. */
function driveOf(folder: string): string {
  return path.parse(folder).root
}

function isDirectory(folder: string): boolean {
  try {
    return statSync(folder).isDirectory()
  } catch {
    return false
  }
}

/** The closest folder above `folder` that exists, or `undefined` if none does (a missing drive). */
function closestExistingAncestor(folder: string): string | undefined {
  let current = folder
  for (;;) {
    const parent = path.win32.dirname(current)
    if (parent === current) {
      return undefined
    }
    if (isDirectory(parent)) {
      return parent
    }
    current = parent
  }
}

/**
 * Recursive watches on a set of folders that keep working while the folders are missing, deleted
 * and recreated. A folder that exists is watched recursively. One that doesn't is waited for by
 * watching the closest folder above it that does, which notices it (or a folder on the way to it)
 * being created. With no folder above it either (its drive isn't plugged in, or is a network drive
 * that's offline), its drive is looked for every so often.
 *
 * Deleting a recursively watched folder doesn't end its watch. On Windows the watch then reports
 * the folder itself, by its absolute path, as renamed, tens of thousands of times a second, until
 * it's closed; on Linux it reports the folder once, with no file name, and then goes quiet. Either
 * event closes the watch and goes back to waiting for the folder.
 */
export class FolderWatchers {
  private folders: ReadonlyArray<string> = []
  private closed = false
  private readonly entries = new Map<string, WatchEntry>()
  /** The folders whose drive was gone, or whose watch failed, when they were last looked at. */
  private readonly missing = new Set<string>()
  private missingCheckTimer: ReturnType<typeof setTimeout> | undefined
  /** Whether each drive was there when it was last looked for. */
  private readonly drives = new Map<string, boolean>()
  private readonly driveChecks = new Map<string, Promise<void>>()
  private readonly watchErrors = new Map<string, number>()

  /**
   * `onChange` is called for every change inside a watched folder, with the path below that folder
   * of what changed. It's called without one when a watched folder itself goes away, or starts being
   * watched after it was missing.
   */
  constructor(
    private readonly onChange: (fileName?: string) => void,
    private readonly logger: { warning(message: string): void },
    private readonly missingCheckIntervalMs = MISSING_CHECK_INTERVAL_MS,
  ) {}

  /** Replaces the watched folders. */
  setFolders(folders: ReadonlyArray<string>): void {
    this.close()
    this.closed = false
    this.missing.clear()
    this.drives.clear()
    this.watchErrors.clear()
    this.folders = folders
    this.refresh({ notify: false }).catch(swallowNonBuiltins)
  }

  /**
   * Whether the drive `folder` is on was there when it was last looked for. Looking inside a folder
   * whose drive isn't can block for a long time.
   */
  isDriveThere(folder: string): boolean {
    return this.drives.get(driveOf(folder)) ?? true
  }

  close(): void {
    this.closed = true
    clearTimeout(this.missingCheckTimer)
    this.missingCheckTimer = undefined
    for (const entry of this.entries.values()) {
      entry.watcher.close()
    }
    this.entries.clear()
  }

  /**
   * Brings each folder's watch in line with whether it exists now. `notify` calls `onChange` if a
   * folder starts being watched recursively, so its contents get looked at.
   */
  async refresh({ notify }: { notify: boolean }): Promise<void> {
    const { folders } = this
    // Drives that are gone are only looked for by the missing check, so they don't hold this up
    await this.checkDrives(folders.filter(f => this.isDriveThere(f)))
    if (this.folders !== folders || this.closed) {
      return
    }

    let started = false
    this.missing.clear()
    for (const folder of folders) {
      if (!this.isDriveThere(folder)) {
        this.closeEntry(folder)
        this.missing.add(folder)
        continue
      }
      // Repeats when the folder, or a folder closer to it, appears while a watch is being set up,
      // since the watch would miss that
      for (;;) {
        const entry = this.entries.get(folder)
        if (isDirectory(folder)) {
          if (!entry?.recursive) {
            this.closeEntry(folder)
            started = this.watchFolder(folder) || started
          }
          break
        }
        const ancestor = closestExistingAncestor(folder)
        if (entry && !entry.recursive && entry.watchedPath === ancestor) {
          break
        }
        this.closeEntry(folder)
        if (!ancestor) {
          this.missing.add(folder)
          break
        }
        if (!this.watchAncestor(folder, ancestor)) {
          break
        }
      }
    }
    this.scheduleMissingCheck()
    if (started && notify) {
      this.onChange()
    }
  }

  private scheduleMissingCheck(): void {
    if (this.missingCheckTimer || this.missing.size === 0) {
      return
    }
    const timer = setTimeout(() => {
      this.checkMissing(timer).catch(swallowNonBuiltins)
    }, this.missingCheckIntervalMs)
    this.missingCheckTimer = timer
  }

  /**
   * Watches the missing folders again if any of their drives are back. Looks for those without
   * blocking, since a network drive that's gone can take many seconds to say so.
   */
  private async checkMissing(timer: ReturnType<typeof setTimeout>): Promise<void> {
    const missing = Array.from(this.missing)
    await this.checkDrives(missing)
    if (this.missingCheckTimer !== timer) {
      // Closed, or given other folders, meanwhile
      return
    }
    this.missingCheckTimer = undefined

    const found = missing.filter(f => this.isDriveThere(f))
    for (const folder of missing) {
      if (!found.includes(folder)) {
        this.watchErrors.delete(folder)
      }
    }
    if (found.length > 0) {
      await this.refresh({ notify: true })
    } else {
      this.scheduleMissingCheck()
    }
  }

  /** Looks for the drives of `folders`, without waiting long for ones that don't answer. */
  private async checkDrives(folders: ReadonlyArray<string>): Promise<void> {
    const unanswered = new Set(folders.map(driveOf))
    const checks = Array.from(unanswered, async drive => {
      await this.checkDrive(drive)
      unanswered.delete(drive)
    })
    const [timeout, clearAnswerTimeout] = timeoutPromise(DRIVE_ANSWER_TIMEOUT_MS)
    await Promise.race([Promise.all(checks), timeout])
    clearAnswerTimeout()
    for (const drive of unanswered) {
      this.drives.set(drive, false)
    }
  }

  private checkDrive(drive: string): Promise<void> {
    let check = this.driveChecks.get(drive)
    if (!check) {
      check = stat(drive)
        .then(
          () => true,
          () => false,
        )
        .then(isThere => {
          this.drives.set(drive, isThere)
          this.driveChecks.delete(drive)
        })
      this.driveChecks.set(drive, check)
    }
    return check
  }

  private watchFolder(folder: string): boolean {
    let watcher: FSWatcher
    try {
      watcher = watch(folder, { recursive: true }, (_event, fileName) => {
        if (this.entries.get(folder)?.watcher !== watcher) {
          return
        }
        if (!fileName || path.win32.isAbsolute(fileName)) {
          // An event about the folder itself: it was deleted or replaced, so this watch is dead
          this.closeEntry(folder)
          this.refresh({ notify: true }).catch(swallowNonBuiltins)
          this.onChange()
        } else {
          this.onChange(fileName)
        }
      })
    } catch (err) {
      this.logger.warning(`Could not watch folder '${folder}': ${getErrorStack(err)}`)
      return false
    }
    this.track(folder, { watcher, watchedPath: folder, recursive: true })
    return true
  }

  private watchAncestor(folder: string, ancestor: string): boolean {
    let watcher: FSWatcher
    try {
      watcher = watch(ancestor, () => {
        if (this.entries.get(folder)?.watcher === watcher) {
          this.refresh({ notify: true }).catch(swallowNonBuiltins)
        }
      })
    } catch (err) {
      this.logger.warning(`Could not watch folder '${ancestor}': ${getErrorStack(err)}`)
      return false
    }
    this.track(folder, { watcher, watchedPath: ancestor, recursive: false })
    return true
  }

  private track(folder: string, entry: WatchEntry): void {
    entry.watcher.on('error', err => {
      this.logger.warning(`Error watching folder '${entry.watchedPath}': ${getErrorStack(err)}`)
      if (this.entries.get(folder) !== entry) {
        return
      }
      // Left closed rather than retried at once, so a watch that keeps failing can't spin. The
      // owner's next `refresh` watches the folder again too.
      this.closeEntry(folder)
      const errors = (this.watchErrors.get(folder) ?? 0) + 1
      this.watchErrors.set(folder, errors)
      if (errors <= MAX_WATCH_ERRORS) {
        this.missing.add(folder)
        this.scheduleMissingCheck()
      }
    })
    this.entries.set(folder, entry)
  }

  private closeEntry(folder: string): void {
    this.entries.get(folder)?.watcher.close()
    this.entries.delete(folder)
  }
}
