import { beforeEach, describe, expect, test, vi } from 'vitest'
import { LocalMapFileDetails, LocalMapFileRead, LocalMapKind } from '../../common/map-library'
import { copyLocalDemoMap, localDemoMap, LocalDemoMapError } from './local-demo-map'

const invoke = vi.hoisted(() => vi.fn())
vi.mock('../../common/ipc', () => ({
  TypedIpcRenderer: class {
    invoke = invoke
  },
}))

const PATH = 'C:\\maps\\(2)Test.scx'

const FILE: LocalMapFileDetails = {
  path: PATH,
  folder: 'C:\\maps',
  fileName: '(2)Test.scx',
  format: 'scx',
  fileMtime: 1000,
  hash: 'a'.repeat(64),
  map: {
    name: '',
    description: 'A map.',
    width: 128,
    height: 96,
    tileset: 4,
    kind: LocalMapKind.Ums,
    playerCount: 1,
    isEud: true,
    slots: 2,
    umsSlots: 1,
    umsForces: [
      { name: 'Force', teamId: 1, players: [{ id: 0, race: 'z', typeId: 6, computer: false }] },
    ],
    umsContent: true,
    startLocations: [{ slot: 0, x: 288, y: 2864 }],
  },
}

describe('client/sandbox/local-demo-map', () => {
  beforeEach(() => {
    invoke.mockReset()
  })

  test('describes the file as the server would, except for its id', () => {
    const map = localDemoMap(FILE)
    expect(map).toMatchObject({
      id: PATH,
      hash: FILE.hash,
      name: '(2)Test',
      kind: 'ums',
      mapData: {
        format: 'scx',
        slots: 2,
        umsSlots: 1,
        umsForces: FILE.map.umsForces,
        umsContent: true,
        isEud: true,
        startLocations: FILE.map.startLocations,
      },
    })
    // Without one, the app doesn't try to download the map
    expect(map.mapUrl).toBeUndefined()
  })

  test('keeps the id of a file that was saved', () => {
    expect(localDemoMap({ ...FILE, hash: 'b'.repeat(64) }).id).toBe(localDemoMap(FILE).id)
  })

  test.each<[string, LocalMapFileRead | undefined, string]>([
    ['is gone', { status: 'missing' }, 'missing'],
    ["can't be read", { status: 'unreadable' }, 'unreadable'],
    ['is too large', { status: 'tooLarge' }, 'tooLarge'],
    ["couldn't be asked for", undefined, 'unreadable'],
    [
      'has no slots',
      { status: 'read', file: { ...FILE, map: { ...FILE.map, slots: 0, umsSlots: 0 } } },
      'noSlots',
    ],
  ])('says so when the file %s', async (_, read, problem) => {
    invoke.mockResolvedValue(read)
    const err = await copyLocalDemoMap(PATH).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(LocalDemoMapError)
    expect((err as LocalDemoMapError).problem).toBe(problem)
  })
})
