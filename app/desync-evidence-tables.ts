import fsPromises from 'node:fs/promises'
import path from 'node:path'

/**
 * Prefixes of the evidence tables the game DLL writes to the logs directory when the relay evicts
 * it for a desync: the units (`desync-units-<game id>.csv`) and the bullets
 * (`desync-bullets-<game id>.csv`). The DLL keeps only the newest few of each.
 */
const DESYNC_TABLE_PREFIXES = ['desync-units-', 'desync-bullets-']

/** How old an evidence table can be and still be considered part of a recent problem. */
const MAX_TABLE_AGE_MS = 7 * 24 * 60 * 60 * 1000

/**
 * Finds the newest desync evidence table of each kind in `logsDir` written within the last week,
 * returning their paths (at most one per kind, in prefix order).
 */
export async function findNewestDesyncTables(logsDir: string, now = Date.now()): Promise<string[]> {
  const names = await fsPromises.readdir(logsDir)
  const found: string[] = []
  for (const prefix of DESYNC_TABLE_PREFIXES) {
    let newest: { filePath: string; mtimeMs: number } | undefined
    for (const name of names) {
      if (!name.startsWith(prefix) || !name.endsWith('.csv')) {
        continue
      }
      const filePath = path.join(logsDir, name)
      try {
        const stats = await fsPromises.stat(filePath)
        if (
          stats.isFile() &&
          now - stats.mtimeMs <= MAX_TABLE_AGE_MS &&
          (!newest || stats.mtimeMs > newest.mtimeMs)
        ) {
          newest = { filePath, mtimeMs: stats.mtimeMs }
        }
      } catch {
        // Deleted between listing and stat, most likely by the DLL pruning old tables.
      }
    }
    if (newest) {
      found.push(newest.filePath)
    }
  }
  return found
}
