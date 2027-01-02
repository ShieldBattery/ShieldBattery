import {
  distinctFolders,
  folderName,
  folderNameAmong,
  folderPathKey,
  isInsideFolder,
  normalizeFolderPath,
  FOLDER_SEPARATOR as SEPARATOR,
} from './folder-paths'
import { ReplayLibraryFolder, ReplayLibraryFolderListing } from './replays-library'

/**
 * Path logic for browsing the replay library by its folders on disk, derived purely from the
 * indexed replays' paths (nothing here touches the filesystem). Plain string operations only, since
 * the renderer uses this too and has no `node:path`.
 */

/** How many indexed replays sit directly in one folder (not counting its subfolders). */
export interface ReplayFolderCount {
  folder: string
  count: number
}

/** A folder from a watched folder down to some folder inside it, as a breadcrumb shows it. */
export interface ReplayFolderSegment {
  path: string
  name: string
}

function compareNames(a: string, b: string): number {
  return a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true })
}

/** Tallies `paths` (replay file paths) by the folder each sits directly in. */
export function countByFolder(paths: Iterable<string>): ReplayFolderCount[] {
  const counts = new Map<string, number>()
  for (const path of paths) {
    const normalized = normalizeFolderPath(path)
    const separatorIndex = normalized.lastIndexOf(SEPARATOR)
    if (separatorIndex < 0) {
      continue
    }
    const folder = normalized.slice(0, separatorIndex)
    counts.set(folder, (counts.get(folder) ?? 0) + 1)
  }
  return Array.from(counts, ([folder, count]) => ({ folder, count }))
}

/**
 * The outermost watched folder containing `folder`, so a folder inside nested watched folders is
 * always reached from the same one.
 */
function findRoot(folder: string, roots: ReadonlyArray<string>): string | undefined {
  let found: string | undefined
  for (const root of roots) {
    if (isInsideFolder(folder, root) && (found === undefined || root.length < found.length)) {
      found = root
    }
  }
  return found
}

/**
 * The folders from the watched folder containing `folder` down to `folder` itself, or `undefined`
 * when no watched folder contains it. The watched folder is named per `folderNameAmong`; the folders
 * below it take their spelling from `folder`.
 */
export function folderSegments(
  folder: string,
  watchedFolders: ReadonlyArray<string>,
): ReplayFolderSegment[] | undefined {
  const roots = distinctFolders(watchedFolders)
  const root = findRoot(folder, roots)
  if (root === undefined) {
    return undefined
  }

  const segments: ReplayFolderSegment[] = [{ path: root, name: folderNameAmong(root, roots) }]
  const normalized = normalizeFolderPath(folder)
  if (normalized.length > root.length) {
    let path = root
    for (const name of normalized.slice(root.length + 1).split(SEPARATOR)) {
      path = path + SEPARATOR + name
      segments.push({ path, name })
    }
  }
  return segments
}

function countInside(counts: ReadonlyArray<ReplayFolderCount>, folder: string): number {
  let total = 0
  for (const { folder: countFolder, count } of counts) {
    if (isInsideFolder(countFolder, folder)) {
      total += count
    }
  }
  return total
}

/**
 * How many replays sit directly in `folder`, not in its subfolders. Spellings of one folder that
 * differ only in case are the same folder.
 */
function countDirect(counts: ReadonlyArray<ReplayFolderCount>, folder: string): number {
  const key = folderPathKey(folder)
  let total = 0
  for (const { folder: countFolder, count } of counts) {
    if (folderPathKey(countFolder) === key) {
      total += count
    }
  }
  return total
}

/**
 * The folders directly inside `folder` that hold replays at any depth, sorted by name. Spellings of
 * one folder that differ only in case merge into a single entry spelled the way it was first seen.
 */
function childFolders(
  counts: ReadonlyArray<ReplayFolderCount>,
  folder: string,
): ReplayLibraryFolder[] {
  const key = folderPathKey(folder)
  const prefixLength = key.length + SEPARATOR.length
  const children = new Map<string, ReplayLibraryFolder>()
  for (const { folder: countFolder, count } of counts) {
    const normalized = normalizeFolderPath(countFolder)
    const countKey = normalized.toLowerCase()
    if (!countKey.startsWith(key + SEPARATOR)) {
      continue
    }
    const separatorIndex = normalized.indexOf(SEPARATOR, prefixLength)
    const childPath = separatorIndex < 0 ? normalized : normalized.slice(0, separatorIndex)
    const childKey = childPath.toLowerCase()
    const existing = children.get(childKey)
    if (existing) {
      existing.replayCount += count
    } else {
      children.set(childKey, { path: childPath, name: folderName(childPath), replayCount: count })
    }
  }

  return Array.from(children.values()).sort((a, b) => compareNames(a.name, b.name))
}

/** How a list of folders is ordered. */
export enum ReplayFolderSort {
  NameAscending = 'nameAscending',
  NameDescending = 'nameDescending',
  MostReplays = 'mostReplays',
}

export const ALL_REPLAY_FOLDER_SORTS: ReadonlyArray<ReplayFolderSort> = [
  ReplayFolderSort.NameAscending,
  ReplayFolderSort.NameDescending,
  ReplayFolderSort.MostReplays,
]

/** Returns a copy of `folders` ordered by `sort`; most replays first breaks ties by name A-Z. */
export function sortReplayFolders(
  folders: ReadonlyArray<ReplayLibraryFolder>,
  sort: ReplayFolderSort,
): ReplayLibraryFolder[] {
  const sorted = [...folders]
  switch (sort) {
    case ReplayFolderSort.NameAscending:
      return sorted.sort((a, b) => compareNames(a.name, b.name))
    case ReplayFolderSort.NameDescending:
      return sorted.sort((a, b) => compareNames(b.name, a.name))
    case ReplayFolderSort.MostReplays:
      return sorted.sort((a, b) => b.replayCount - a.replayCount || compareNames(a.name, b.name))
    default:
      return sort satisfies never
  }
}

/**
 * Lists the contents of `parent` from the per-folder replay `counts`: the watched folders holding
 * replays when `parent` is omitted, otherwise the folders inside `parent` that hold replays. A
 * `parent` that holds no replays (renamed, deleted, or outside every watched folder) resolves to its
 * nearest ancestor within a watched folder that still does, or to the top level when none does.
 */
export function listReplayFolders(
  counts: ReadonlyArray<ReplayFolderCount>,
  watchedFolders: ReadonlyArray<string>,
  parent?: string,
): ReplayLibraryFolderListing {
  const roots = distinctFolders(watchedFolders)

  const root = parent !== undefined ? findRoot(parent, roots) : undefined
  if (parent !== undefined && root !== undefined) {
    let candidate = normalizeFolderPath(parent)
    while (candidate.length >= root.length) {
      if (countInside(counts, candidate) > 0) {
        return {
          folder: candidate.length === normalizeFolderPath(parent).length ? parent : candidate,
          folders: childFolders(counts, candidate),
          directReplayCount: countDirect(counts, candidate),
        }
      }
      candidate = candidate.slice(0, Math.max(candidate.lastIndexOf(SEPARATOR), 0))
    }
  }

  const folders: ReplayLibraryFolder[] = []
  for (const watched of roots) {
    const replayCount = countInside(counts, watched)
    if (replayCount > 0) {
      folders.push({ path: watched, name: folderNameAmong(watched, roots), replayCount })
    }
  }
  return { folder: undefined, folders, directReplayCount: 0 }
}
