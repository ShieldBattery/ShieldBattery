import { TFunction } from 'i18next'
import { describe, expect, test } from 'vitest'
import { LocalMapRoot, LocalMapRootFolder } from '../../common/map-library'
import {
  isInMapRoots,
  labelMapFolder,
  labelMapFolderPath,
  labelMapRoots,
  sortMapRoots,
} from './local-map-folders'

const t = ((_key: string, defaultValue: string) => defaultValue) as unknown as TFunction

const STARCRAFT_ROOTS: LocalMapRootFolder[] = [
  { key: LocalMapRoot.Install, path: 'C:\\StarCraft\\Maps' },
  { key: LocalMapRoot.Documents, path: 'C:\\Users\\Me\\Documents\\Starcraft\\maps' },
]

function labelsWith(...addedFolders: string[]) {
  return labelMapRoots([...STARCRAFT_ROOTS, ...addedFolders.map(f => ({ key: f, path: f }))], t)
}

describe('client/maps/local-map-folders', () => {
  test('names added folders by their own names', () => {
    const labels = labelsWith('D:\\Stuff\\UMS', 'E:')
    expect(labelMapFolder('D:\\Stuff\\UMS', 'D:\\Stuff\\UMS', labels)).toBe('UMS')
    expect(labelMapFolder('D:\\Stuff\\UMS/RPG', 'RPG', labels)).toBe('RPG')
    expect(labelMapFolder('E:', 'E:', labels)).toBe('E:')
    expect(labelMapFolder('install', 'install', labels)).toBe('StarCraft folder')
    expect(labelMapFolderPath('D:\\Stuff\\UMS/RPG', labels)).toBe('UMS › RPG')
    expect(labelMapFolderPath('documents/Download', labels)).toBe('Documents › Download')
  })

  test('names added folders by their full paths when the name is taken', () => {
    const labels = labelsWith('D:\\Maps', 'E:\\maps', 'D:\\Documents', 'D:\\UMS')
    expect(labelMapFolderPath('D:\\Maps/a', labels)).toBe('D:\\Maps › a')
    expect(labelMapFolderPath('E:\\maps', labels)).toBe('E:\\maps')
    expect(labelMapFolderPath('D:\\Documents', labels)).toBe('D:\\Documents')
    expect(labelMapFolderPath('D:\\UMS', labels)).toBe('UMS')
  })

  test('tells whether a folder is still in one of the map folders', () => {
    const labels = labelsWith('D:\\Maps')
    expect(isInMapRoots('d:\\maps/UMS', labels)).toBe(true)
    expect(isInMapRoots('documents', labels)).toBe(true)
    expect(isInMapRoots('E:\\Maps/UMS', labels)).toBe(false)
  })

  test("lists StarCraft's folders before the added ones, which are by name", () => {
    const labels = labelsWith('D:\\Zerg', 'E:\\Arena')
    const folders = ['D:\\Zerg', 'documents', 'E:\\Arena', 'install'].map(path => ({ path }))
    expect(sortMapRoots(folders, labels).map(f => f.path)).toEqual([
      'documents',
      'install',
      'E:\\Arena',
      'D:\\Zerg',
    ])
  })
})
