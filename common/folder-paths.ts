/**
 * Comparing and naming absolute Windows folder paths. These compare case-insensitively and on `\`
 * boundaries: `C:\replays\2024` contains `C:\replays\2024\ASL` but not `C:\replays\2024-old`. Plain
 * string operations only, since the renderer uses this too and has no `node:path`.
 */

export const FOLDER_SEPARATOR = '\\'

/** Converts `/` to `\` and drops trailing separators, so equal folders compare equal. */
export function normalizeFolderPath(folder: string): string {
  return folder.replaceAll('/', FOLDER_SEPARATOR).replace(/\\+$/, '')
}

/** What a folder's path is compared by: equal for every spelling of the same path. */
export function folderPathKey(folder: string): string {
  return normalizeFolderPath(folder).toLowerCase()
}

/** Whether `path` is `folder` itself or anywhere beneath it. */
export function isInsideFolder(path: string, folder: string): boolean {
  const pathKey = folderPathKey(path)
  const key = folderPathKey(folder)
  return pathKey === key || pathKey.startsWith(key + FOLDER_SEPARATOR)
}

/** The folders, normalized, with differently-spelled duplicates of one folder dropped. */
export function distinctFolders(folders: ReadonlyArray<string>): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const folder of folders) {
    const normalized = normalizeFolderPath(folder)
    const key = normalized.toLowerCase()
    if (normalized && !seen.has(key)) {
      seen.add(key)
      result.push(normalized)
    }
  }
  return result
}

/** A folder's own name: the last segment of its path. */
export function folderName(folder: string): string {
  const normalized = normalizeFolderPath(folder)
  return normalized.slice(normalized.lastIndexOf(FOLDER_SEPARATOR) + 1)
}

/**
 * The name a folder goes by in a list of `folders`: its own name, or its full path when another of
 * them has the same name (so the two stay distinguishable).
 */
export function folderNameAmong(folder: string, folders: ReadonlyArray<string>): string {
  const normalized = normalizeFolderPath(folder)
  const key = normalized.toLowerCase()
  const name = folderName(normalized)
  const nameKey = name.toLowerCase()
  const isShared = folders.some(
    other => folderPathKey(other) !== key && folderName(other).toLowerCase() === nameKey,
  )
  return isShared ? normalized : name
}
