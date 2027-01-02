import { describe, expect, test } from 'vitest'
import {
  distinctFolders,
  folderName,
  folderNameAmong,
  isInsideFolder,
  normalizeFolderPath,
} from './folder-paths'

describe('common/folder-paths/normalizeFolderPath', () => {
  test('converts forward slashes and drops trailing separators', () => {
    expect(normalizeFolderPath('C:/replays/2024/')).toBe('C:\\replays\\2024')
    expect(normalizeFolderPath('C:\\replays\\\\')).toBe('C:\\replays')
  })
})

describe('common/folder-paths/isInsideFolder', () => {
  test('a folder is inside itself and its ancestors', () => {
    expect(isInsideFolder('C:\\replays\\2024', 'C:\\replays\\2024')).toBe(true)
    expect(isInsideFolder('C:\\replays\\2024\\ASL', 'C:\\replays')).toBe(true)
  })

  test('rejects a sibling that only shares a name prefix', () => {
    expect(isInsideFolder('C:\\replays\\2024-old', 'C:\\replays\\2024')).toBe(false)
    expect(isInsideFolder('C:\\replays\\2024-old\\x', 'C:\\replays\\2024')).toBe(false)
  })

  test('is case-insensitive and separator-agnostic', () => {
    expect(isInsideFolder('c:/REPLAYS/2024', 'C:\\replays\\')).toBe(true)
  })
})

describe('common/folder-paths/distinctFolders', () => {
  test('drops other spellings of a folder, keeping the first', () => {
    expect(distinctFolders(['D:\\Maps', 'd:/maps/', 'E:\\Maps\\', ''])).toEqual([
      'D:\\Maps',
      'E:\\Maps',
    ])
  })
})

describe('common/folder-paths/folderNameAmong', () => {
  test('names a folder by its last segment, and a drive by its letter', () => {
    expect(folderName('D:\\Stuff\\Maps\\')).toBe('Maps')
    expect(folderName('D:\\')).toBe('D:')
    expect(folderNameAmong('D:\\Maps', ['D:\\Maps', 'E:\\UMS'])).toBe('Maps')
  })

  test('falls back to the full path when another folder has the same name', () => {
    expect(folderNameAmong('D:\\Maps', ['D:\\Maps', 'E:\\maps'])).toBe('D:\\Maps')
    expect(folderNameAmong('D:\\Maps', ['d:\\maps\\'])).toBe('Maps')
  })
})
