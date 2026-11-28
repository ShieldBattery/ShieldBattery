import fsPromises from 'node:fs/promises'
import path from 'node:path'
import { APP_LOG_ROLLOVER_BYTES } from './log-paths'

/**
 * Finds the log the game DLL wrote to last in `logsDir`, returning its path, or `undefined` if
 * there is none.
 *
 * The DLL writes `<baseName>.0.log` unless another game process still has that open, in which case
 * it takes the next free slot (`<baseName>.1.log` and so on). The newest game's log is whichever
 * of them was written last.
 */
export async function findNewestGameLog(
  logsDir: string,
  baseName: string,
): Promise<string | undefined> {
  const names = await fsPromises.readdir(logsDir)
  let newest: { filePath: string; mtimeMs: number } | undefined
  for (const name of names) {
    if (!name.startsWith(`${baseName}.`) || !name.endsWith('.log')) {
      continue
    }
    const slot = name.slice(baseName.length + 1, -'.log'.length)
    if (!/^\d+$/.test(slot)) {
      continue
    }
    const filePath = path.join(logsDir, name)
    try {
      const stats = await fsPromises.stat(filePath)
      if (stats.isFile() && (!newest || stats.mtimeMs > newest.mtimeMs)) {
        newest = { filePath, mtimeMs: stats.mtimeMs }
      }
    } catch {
      // Deleted between listing and stat.
    }
  }
  return newest?.filePath
}

/**
 * How small the app's current log has to be for a bug report to carry the one before it as well.
 *
 * The app starts a new log file when it launches with the current one over its size limit, so a
 * report sent soon after that has little in its current log, and what led up to the problem is in
 * the previous one.
 */
const SHORT_APP_LOG_BYTES = APP_LOG_ROLLOVER_BYTES / 2

/**
 * Finds the app log from before the current one (`<baseName>.1.log`) if the current one is short
 * enough that a bug report should carry both, returning its path.
 */
export async function findPreviousAppLogForShortCurrent(
  logsDir: string,
  baseName: string,
): Promise<string | undefined> {
  try {
    const current = await fsPromises.stat(path.join(logsDir, `${baseName}.0.log`))
    if (current.size >= SHORT_APP_LOG_BYTES) {
      return undefined
    }
  } catch {
    // No current log at all, so the previous one is the only history there is.
  }
  const previousPath = path.join(logsDir, `${baseName}.1.log`)
  try {
    const previous = await fsPromises.stat(previousPath)
    return previous.isFile() ? previousPath : undefined
  } catch {
    return undefined
  }
}
