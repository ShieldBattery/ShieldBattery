import { TFunction } from 'i18next'
import { folderName, folderNameAmong } from '../../common/folder-paths'
import { LocalMapRoot, LocalMapRootFolder } from '../../common/map-library'

/**
 * Names for the folders of the maps on this PC, whose paths start with the key of the map folder
 * they're in (see `LocalMapFile.folder`).
 */

/** The names of the map folders, by their lowercase keys. */
export type MapRootLabels = ReadonlyMap<string, string>

/** The name of one of StarCraft's own map folders, or `undefined` for any other. */
export function starcraftMapFolderLabel(key: string, t: TFunction): string | undefined {
  switch (key) {
    case LocalMapRoot.Install:
      return t('maps.local.installFolder', 'StarCraft folder')
    case LocalMapRoot.Documents:
      return t('maps.local.documentsFolder', 'Documents')
    default:
      return undefined
  }
}

/**
 * Names every map folder. The ones the user added go by their own names, or by their full paths when
 * that name is taken by another map folder.
 */
export function labelMapRoots(
  roots: ReadonlyArray<LocalMapRootFolder>,
  t: TFunction,
): MapRootLabels {
  const labels = new Map<string, string>()
  const addedFolders: string[] = []
  for (const { key } of roots) {
    const label = starcraftMapFolderLabel(key, t)
    if (label !== undefined) {
      labels.set(key, label)
    } else {
      addedFolders.push(key)
    }
  }

  const starcraftNames = new Set(Array.from(labels.values(), label => label.toLowerCase()))
  for (const folder of addedFolders) {
    const name = folderNameAmong(folder, addedFolders)
    labels.set(folder.toLowerCase(), starcraftNames.has(name.toLowerCase()) ? folder : name)
  }
  return labels
}

function labelRoot(key: string, labels: MapRootLabels): string {
  return labels.get(key.toLowerCase()) ?? folderName(key)
}

/** Whether `folder` is in one of the map folders. */
export function isInMapRoots(folder: string, labels: MapRootLabels): boolean {
  return labels.has(folder.split('/')[0].toLowerCase())
}

/** The name of the folder at `path`, whose last segment is `name`. */
export function labelMapFolder(path: string, name: string, labels: MapRootLabels): string {
  return path.includes('/') ? name : labelRoot(path, labels)
}

/** Where a file is, for listings that span folders: `Documents › Download › UMS`. */
export function labelMapFolderPath(folder: string, labels: MapRootLabels): string {
  const [root, ...segments] = folder.split('/')
  return [labelRoot(root, labels), ...segments].join(' › ')
}

/** Orders the map folders themselves: StarCraft's own first, then the added ones by name. */
export function sortMapRoots<T extends { path: string }>(
  folders: ReadonlyArray<T>,
  labels: MapRootLabels,
): T[] {
  const isStarcraft = (folder: T) =>
    folder.path === LocalMapRoot.Install || folder.path === LocalMapRoot.Documents
  return folders.toSorted(
    (a, b) =>
      Number(isStarcraft(b)) - Number(isStarcraft(a)) ||
      labelRoot(a.path, labels).localeCompare(labelRoot(b.path, labels), undefined, {
        sensitivity: 'base',
        numeric: true,
      }),
  )
}
