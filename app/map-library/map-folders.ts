import path from 'node:path'
import { normalizeFolderPath } from '../../common/folder-paths'
import { LocalMapFolder, LocalMapRoot, LocalMapRootFolder } from '../../common/map-library'
import { isPathUnderRoot } from '../replay-library/replay-watcher-paths'

/**
 * Which map folder an indexed file belongs to, factored out as pure functions so they can be
 * unit-tested. A file's folder is its root's key followed by the folders below that root,
 * `/`-separated (`documents/Download/UMS`). Like the replay watcher's paths these are always Windows
 * paths, so `path.win32` is used regardless of the platform the code runs on.
 */

/**
 * Folders directly inside StarCraft's own map folders that hold things other than maps the user
 * would pick: SC:R saves its replays and saved games under `Documents\StarCraft\maps`. Compared
 * case-insensitively.
 */
const SKIPPED_STARCRAFT_FOLDERS: ReadonlySet<string> = new Set(['replays', 'save'])

/**
 * Folders Windows keeps at the top of a drive: deleted files under made-up names, and its own data.
 * Compared case-insensitively.
 */
const SYSTEM_FOLDERS: ReadonlySet<string> = new Set(['$recycle.bin', 'system volume information'])

/** The extensions of map files, lowercase. */
const MAP_EXTENSIONS: ReadonlySet<string> = new Set(['.scm', '.scx'])

/** Whether a file with this name is a map file to index. */
export function isMapFilename(fileName: string): boolean {
  return MAP_EXTENSIONS.has(path.win32.extname(fileName).toLowerCase())
}

/** Whether a folder with this name is one of Windows' own, which never holds the user's maps. */
export function isSystemFolder(name: string): boolean {
  return SYSTEM_FOLDERS.has(name.toLowerCase())
}

function isStarcraftRoot(root: LocalMapRootFolder): boolean {
  return root.key === LocalMapRoot.Install || root.key === LocalMapRoot.Documents
}

function segmentsBelow(root: LocalMapRootFolder, folderPath: string): string[] {
  return path.win32
    .relative(root.path, folderPath)
    .split(path.win32.sep)
    .filter(s => s && s !== '.')
}

/**
 * The one of `roots` that the folder at `folderPath` belongs to, or `undefined` if none covers it.
 * However the roots overlap, a folder only ever belongs to one of them:
 * - StarCraft's own folders come first, apart from the replays and saved games inside them.
 * - Any other folder belongs to the outermost added folder it's in. An added folder around one of
 *   StarCraft's doesn't cover the replays and saved games in there, but one inside those does.
 */
export function rootForFolder(
  folderPath: string,
  roots: ReadonlyArray<LocalMapRootFolder>,
): LocalMapRootFolder | undefined {
  let starcraftRoot: LocalMapRootFolder | undefined
  for (const root of roots) {
    if (
      isStarcraftRoot(root) &&
      isPathUnderRoot(folderPath, root.path) &&
      (!starcraftRoot || root.path.length > starcraftRoot.path.length)
    ) {
      starcraftRoot = root
    }
  }
  if (starcraftRoot) {
    const topFolder = segmentsBelow(starcraftRoot, folderPath)[0]
    if (topFolder === undefined || !SKIPPED_STARCRAFT_FOLDERS.has(topFolder.toLowerCase())) {
      return starcraftRoot
    }
  }

  let addedRoot: LocalMapRootFolder | undefined
  for (const root of roots) {
    if (
      !isStarcraftRoot(root) &&
      isPathUnderRoot(folderPath, root.path) &&
      (!starcraftRoot || isPathUnderRoot(root.path, starcraftRoot.path)) &&
      (!addedRoot || root.path.length < addedRoot.path.length)
    ) {
      addedRoot = root
    }
  }
  return addedRoot
}

/** The folder (see `LocalMapFile.folder`) of the files directly inside the one at `folderPath`. */
export function mapFolderAt(
  folderPath: string,
  roots: ReadonlyArray<LocalMapRootFolder>,
): string | undefined {
  const root = rootForFolder(folderPath, roots)
  return root ? [root.key, ...segmentsBelow(root, folderPath)].join('/') : undefined
}

/**
 * The folders to index: StarCraft's own and the ones the user added, without those whose files all
 * belong to another of them.
 */
export function resolveMapRoots({
  starcraftPath,
  documentsPath,
  addedFolders,
}: {
  starcraftPath: string | undefined
  documentsPath: string
  addedFolders: ReadonlyArray<string>
}): LocalMapRootFolder[] {
  const roots = starcraftMapRoots({ starcraftPath, documentsPath })
  for (const folder of addedFolders) {
    if (!path.win32.isAbsolute(folder)) {
      continue
    }
    const key = normalizeFolderPath(path.win32.normalize(folder))
    // On its own, a drive letter means the current folder on that drive instead of its top one
    roots.push({ key, path: key.endsWith(':') ? key + path.win32.sep : key })
  }
  return roots.filter(root => rootForFolder(root.path, roots) === root)
}

/**
 * StarCraft's own map folders: the `Maps` folder of the install (when its path is set) and
 * `Documents\StarCraft\maps`.
 */
export function starcraftMapRoots({
  starcraftPath,
  documentsPath,
}: {
  starcraftPath: string | undefined
  documentsPath: string
}): LocalMapRootFolder[] {
  const roots: LocalMapRootFolder[] = []
  if (starcraftPath) {
    roots.push({ key: LocalMapRoot.Install, path: path.win32.join(starcraftPath, 'Maps') })
  }
  roots.push({
    key: LocalMapRoot.Documents,
    path: path.win32.join(documentsPath, 'Starcraft', 'maps'),
  })
  return roots
}

/** The form of a folder or file path that matching compares, so it ignores case. */
export function folderKey(folder: string): string {
  return folder.toLowerCase()
}

/**
 * The folders directly beneath `parent` (or the roots, when `parent` is unset) that hold map files,
 * with how many files each holds at any depth. `folderCounts` is how many files sit directly in
 * each folder. Folders compare case-insensitively; a folder's name comes from the first file path
 * that spells it.
 */
export function childFolders(
  folderCounts: ReadonlyArray<{ folder: string; count: number }>,
  parent?: string,
): LocalMapFolder[] {
  const parentSegments = parent === undefined ? [] : parent.split('/')
  const parentKey = parent === undefined ? undefined : folderKey(parent)
  const children = new Map<string, LocalMapFolder>()

  for (const { folder, count } of folderCounts) {
    const key = folderKey(folder)
    if (parentKey !== undefined && !key.startsWith(parentKey + '/')) {
      continue
    }
    const segments = folder.split('/')
    const name = segments[parentSegments.length]
    if (name === undefined) {
      continue
    }
    const childPath = [...parentSegments, name].join('/')
    const childKey = folderKey(childPath)
    const existing = children.get(childKey)
    if (existing) {
      existing.fileCount += count
    } else {
      children.set(childKey, { path: childPath, name, fileCount: count })
    }
  }

  return Array.from(children.values()).sort((a, b) =>
    a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }),
  )
}

/** A map file found while scanning the map folders. */
export interface ScannedMapFile {
  path: string
  /** See `LocalMapFile.folder`. */
  folder: string
  mtime: number
  size: number
}

/** What the index has for a file, by the file's path. */
export interface IndexedMapFileState {
  folder: string
  fileMtime: number
  fileSize: number
}

/** A file in the index that's now listed under another folder, or whose path is spelled anew. */
export interface MovedMapFile {
  oldPath: string
  path: string
  folder: string
}

/** What has to change in the index for it to match a scan of the map folders. */
export interface MapIndexChanges {
  /** Entries for a file that has another entry, under a different spelling of its path. */
  duplicates: string[]
  moved: MovedMapFile[]
  /** Entries for files that no longer exist. */
  gone: string[]
  /** The files whose contents have to be read. */
  toRead: ScannedMapFile[]
}

/**
 * Compares the index with a scan of the map folders. `scanned` is by `folderKey` of the path, so
 * that a file is the same one however its path is spelled. Entries below one of `unreadableFolders`
 * are kept: an unplugged drive says nothing about the files on it.
 */
export function compareIndexToScan(
  indexed: ReadonlyMap<string, IndexedMapFileState>,
  scanned: ReadonlyMap<string, ScannedMapFile>,
  unreadableFolders: ReadonlyArray<string>,
): MapIndexChanges {
  const changes: MapIndexChanges = { duplicates: [], moved: [], gone: [], toRead: [] }

  /** The path in the index of each scanned file, by its key. */
  const indexedPaths = new Map<string, string>()
  for (const indexedPath of indexed.keys()) {
    const key = folderKey(indexedPath)
    const file = scanned.get(key)
    if (!file) {
      if (!unreadableFolders.some(folder => isPathUnderRoot(indexedPath, folder))) {
        changes.gone.push(indexedPath)
      }
      continue
    }
    const other = indexedPaths.get(key)
    if (other === undefined) {
      indexedPaths.set(key, indexedPath)
    } else if (indexedPath === file.path) {
      changes.duplicates.push(other)
      indexedPaths.set(key, indexedPath)
    } else {
      changes.duplicates.push(indexedPath)
    }
  }

  for (const [key, file] of scanned) {
    const oldPath = indexedPaths.get(key)
    const state = oldPath !== undefined ? indexed.get(oldPath) : undefined
    if (oldPath === undefined || !state) {
      changes.toRead.push(file)
      continue
    }
    if (oldPath !== file.path || state.folder !== file.folder) {
      changes.moved.push({ oldPath, path: file.path, folder: file.folder })
    }
    if (state.fileMtime !== file.mtime || state.fileSize !== file.size) {
      changes.toRead.push(file)
    }
  }
  return changes
}
