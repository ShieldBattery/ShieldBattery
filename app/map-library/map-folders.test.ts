import { describe, expect, test } from 'vitest'
import { LocalMapRoot, LocalMapRootFolder } from '../../common/map-library'
import {
  childFolders,
  compareIndexToScan,
  folderKey,
  IndexedMapFileState,
  isMapFilename,
  mapFolderAt,
  resolveMapRoots,
  ScannedMapFile,
} from './map-folders'

const STARCRAFT_PATH = 'C:\\Program Files (x86)\\StarCraft'
const DOCUMENTS_PATH = 'C:\\Users\\Me\\Documents'
const DOCUMENTS_MAPS = 'C:\\Users\\Me\\Documents\\Starcraft\\maps'

function rootsWith(...addedFolders: string[]): LocalMapRootFolder[] {
  return resolveMapRoots({
    starcraftPath: STARCRAFT_PATH,
    documentsPath: DOCUMENTS_PATH,
    addedFolders,
  })
}

/** The keys of the added folders that are indexed on their own. */
function addedKeys(...addedFolders: string[]): string[] {
  return rootsWith(...addedFolders)
    .slice(2)
    .map(r => r.key)
}

describe('app/map-library/map-folders', () => {
  test('recognizes map files by extension, ignoring case', () => {
    expect(isMapFilename('Bound.scx')).toBe(true)
    expect(isMapFilename('(2)Boxer.SCM')).toBe(true)
    expect(isMapFilename('LastReplay.rep')).toBe(false)
    expect(isMapFilename('scm')).toBe(false)
  })

  describe('resolveMapRoots', () => {
    test("always has StarCraft's own folders, the install's only when its path is set", () => {
      expect(rootsWith()).toEqual([
        { key: LocalMapRoot.Install, path: 'C:\\Program Files (x86)\\StarCraft\\Maps' },
        { key: LocalMapRoot.Documents, path: DOCUMENTS_MAPS },
      ])
      expect(
        resolveMapRoots({
          starcraftPath: undefined,
          documentsPath: DOCUMENTS_PATH,
          addedFolders: [],
        }),
      ).toEqual([{ key: LocalMapRoot.Documents, path: DOCUMENTS_MAPS }])
    })

    test('gives added folders their own path as a key, however it is spelled', () => {
      expect(rootsWith('D:/Maps/UMS/', '\\\\nas\\maps\\').slice(2)).toEqual([
        { key: 'D:\\Maps\\UMS', path: 'D:\\Maps\\UMS' },
        { key: '\\\\nas\\maps', path: '\\\\nas\\maps' },
      ])
    })

    test('indexes a whole drive from its top folder', () => {
      expect(rootsWith('D:\\').slice(2)).toEqual([{ key: 'D:', path: 'D:\\' }])
    })

    test('ignores folders without an absolute path', () => {
      expect(addedKeys('', 'Maps')).toEqual([])
    })

    test('leaves out folders that another one covers', () => {
      expect(addedKeys('D:\\Maps\\UMS', 'D:\\Maps', 'd:\\maps\\')).toEqual(['D:\\Maps'])
      expect(addedKeys(DOCUMENTS_MAPS.toLowerCase(), `${DOCUMENTS_MAPS}\\Download`)).toEqual([])
      expect(addedKeys('D:\\Maps', 'D:\\Maps2')).toEqual(['D:\\Maps', 'D:\\Maps2'])
    })

    test("indexes an added folder inside StarCraft's skipped ones", () => {
      expect(addedKeys(`${DOCUMENTS_MAPS}\\save\\Mine`)).toEqual([`${DOCUMENTS_MAPS}\\save\\Mine`])
    })

    test("leaves out StarCraft's folder in the documents if the game is installed there", () => {
      expect(
        resolveMapRoots({
          starcraftPath: 'C:\\Users\\Me\\Documents\\StarCraft',
          documentsPath: DOCUMENTS_PATH,
          addedFolders: [],
        }).map(r => r.key),
      ).toEqual([LocalMapRoot.Install])
    })
  })

  describe('mapFolderAt', () => {
    test('builds folders from the root key and the folders below the root', () => {
      const roots = rootsWith('D:\\Maps', 'E:\\')
      expect(mapFolderAt('C:\\Program Files (x86)\\StarCraft\\Maps', roots)).toBe('install')
      expect(mapFolderAt(`${DOCUMENTS_MAPS}\\Download\\UMS`, roots)).toBe('documents/Download/UMS')
      expect(mapFolderAt('c:\\users\\me\\documents\\starcraft\\MAPS\\Ladder', roots)).toBe(
        'documents/Ladder',
      )
      expect(mapFolderAt('D:\\Maps\\UMS', roots)).toBe('D:\\Maps/UMS')
      expect(mapFolderAt('E:\\', roots)).toBe('E:')
      expect(mapFolderAt('E:\\Old\\2004', roots)).toBe('E:/Old/2004')
      expect(mapFolderAt('D:\\elsewhere', roots)).toBeUndefined()
      expect(mapFolderAt(`${DOCUMENTS_MAPS}2`, roots)).toBeUndefined()
    })

    test('does not mix up added folders with the names of the keys of StarCraft', () => {
      const roots = rootsWith('D:\\install', 'D:\\documents')
      expect(mapFolderAt('D:\\install\\a', roots)).toBe('D:\\install/a')
      expect(mapFolderAt('D:\\documents', roots)).toBe('D:\\documents')
    })

    test('puts a folder under the outermost added folder, whichever was added first', () => {
      for (const added of [
        ['D:\\Maps', 'D:\\Maps\\UMS'],
        ['D:\\Maps\\UMS', 'D:\\Maps'],
      ]) {
        expect(mapFolderAt('D:\\Maps\\UMS\\RPG', rootsWith(...added))).toBe('D:\\Maps/UMS/RPG')
      }
      expect(mapFolderAt('D:\\Maps\\UMS\\RPG', rootsWith('D:\\Maps\\UMS'))).toBe(
        'D:\\Maps\\UMS/RPG',
      )
    })

    test("keeps StarCraft's folders whole inside an added one", () => {
      const roots = rootsWith('C:\\Users\\Me\\Documents')
      expect(mapFolderAt(`${DOCUMENTS_MAPS}\\Download`, roots)).toBe('documents/Download')
      expect(mapFolderAt('C:\\Users\\Me\\Documents\\Starcraft', roots)).toBe(
        'C:\\Users\\Me\\Documents/Starcraft',
      )
    })

    test("skips the replays and saved games only in StarCraft's folders", () => {
      const roots = rootsWith('C:\\Users\\Me\\Documents', 'D:\\Maps')
      expect(mapFolderAt(`${DOCUMENTS_MAPS}\\Replays`, roots)).toBeUndefined()
      expect(mapFolderAt(`${DOCUMENTS_MAPS}\\save\\2024`, roots)).toBeUndefined()
      expect(mapFolderAt(`${DOCUMENTS_MAPS}\\Download\\save`, roots)).toBe(
        'documents/Download/save',
      )
      expect(mapFolderAt('D:\\Maps\\replays', roots)).toBe('D:\\Maps/replays')
      expect(mapFolderAt('D:\\Maps\\save', roots)).toBe('D:\\Maps/save')
    })
  })

  describe('compareIndexToScan', () => {
    const UNCHANGED = { mtime: 1, size: 10 }

    function indexed(...files: Array<[path: string, folder: string]>) {
      return new Map<string, IndexedMapFileState>(
        files.map(([path, folder]) => [path, { folder, fileMtime: 1, fileSize: 10 }]),
      )
    }

    function scanned(...files: ScannedMapFile[]) {
      return new Map(files.map(file => [folderKey(file.path), file]))
    }

    test('only reads new files and ones that changed', () => {
      const added = { path: 'D:\\Maps\\new.scx', folder: 'D:\\Maps', ...UNCHANGED }
      const saved = { path: 'D:\\Maps\\saved.scx', folder: 'D:\\Maps', mtime: 2, size: 10 }
      const resized = { path: 'D:\\Maps\\resized.scx', folder: 'D:\\Maps', mtime: 1, size: 11 }
      const same = { path: 'D:\\Maps\\same.scx', folder: 'D:\\Maps', ...UNCHANGED }
      expect(
        compareIndexToScan(
          indexed(
            [saved.path, 'D:\\Maps'],
            [resized.path, 'D:\\Maps'],
            [same.path, 'D:\\Maps'],
            ['D:\\Maps\\deleted.scx', 'D:\\Maps'],
          ),
          scanned(added, saved, resized, same),
          [],
        ),
      ).toEqual({
        duplicates: [],
        moved: [],
        gone: ['D:\\Maps\\deleted.scx'],
        toRead: [added, saved, resized],
      })
    })

    test('moves an unchanged file to its new folder without reading it', () => {
      const file = { path: 'D:\\Maps\\UMS\\a.scx', folder: 'D:\\Maps/UMS', ...UNCHANGED }
      expect(compareIndexToScan(indexed([file.path, 'D:\\Maps\\UMS']), scanned(file), [])).toEqual({
        duplicates: [],
        moved: [{ oldPath: file.path, path: file.path, folder: 'D:\\Maps/UMS' }],
        gone: [],
        toRead: [],
      })
    })

    test('takes differently spelled paths for the same file', () => {
      const file = { path: 'D:\\Maps\\a.scx', folder: 'D:\\Maps', ...UNCHANGED }
      expect(
        compareIndexToScan(indexed(['d:\\maps\\A.scx', 'd:\\maps']), scanned(file), []),
      ).toEqual({
        duplicates: [],
        moved: [{ oldPath: 'd:\\maps\\A.scx', path: file.path, folder: 'D:\\Maps' }],
        gone: [],
        toRead: [],
      })
    })

    test('keeps one entry of a file listed under several spellings', () => {
      const file = { path: 'D:\\Maps\\a.scx', folder: 'D:\\Maps', ...UNCHANGED }
      expect(
        compareIndexToScan(
          indexed(
            ['d:\\maps\\a.scx', 'd:\\maps'],
            [file.path, 'D:\\Maps'],
            ['D:\\MAPS\\a.scx', 'D:\\MAPS'],
          ),
          scanned(file),
          [],
        ),
      ).toEqual({
        duplicates: ['d:\\maps\\a.scx', 'D:\\MAPS\\a.scx'],
        moved: [],
        gone: [],
        toRead: [],
      })
    })

    test("keeps files in folders that can't be read", () => {
      expect(
        compareIndexToScan(
          indexed(['E:\\Maps\\a.scx', 'E:\\Maps'], ['D:\\Maps\\b.scx', 'D:\\Maps']),
          scanned(),
          ['E:\\Maps'],
        ).gone,
      ).toEqual(['D:\\Maps\\b.scx'])
    })
  })

  const COUNTS = [
    { folder: 'install', count: 300 },
    { folder: 'install/Ladder', count: 20 },
    { folder: 'documents', count: 5 },
    { folder: 'documents/Download', count: 7 },
    { folder: 'documents/Download/UMS', count: 3 },
    { folder: 'documents/download/Melee', count: 2 },
    { folder: 'documents/UMS_old', count: 4 },
    { folder: 'D:\\Maps', count: 1 },
    { folder: 'D:\\Maps/UMS', count: 2 },
  ]

  test('lists the roots with every file below them', () => {
    expect(childFolders(COUNTS)).toEqual([
      { path: 'D:\\Maps', name: 'D:\\Maps', fileCount: 3 },
      { path: 'documents', name: 'documents', fileCount: 21 },
      { path: 'install', name: 'install', fileCount: 320 },
    ])
  })

  test('lists child folders with recursive counts, merging differently cased spellings', () => {
    expect(childFolders(COUNTS, 'documents')).toEqual([
      { path: 'documents/Download', name: 'Download', fileCount: 12 },
      { path: 'documents/UMS_old', name: 'UMS_old', fileCount: 4 },
    ])
    expect(childFolders(COUNTS, 'DOCUMENTS/download')).toEqual([
      { path: 'DOCUMENTS/download/Melee', name: 'Melee', fileCount: 2 },
      { path: 'DOCUMENTS/download/UMS', name: 'UMS', fileCount: 3 },
    ])
  })

  test('does not treat a sibling sharing a prefix as a child', () => {
    expect(childFolders(COUNTS, 'documents/UMS')).toEqual([])
  })
})
