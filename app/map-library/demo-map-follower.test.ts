import { beforeEach, describe, expect, test, vi } from 'vitest'
import { LocalMapFileRead } from '../../common/map-library'
import { DemoMapChanged, DemoMapFollower } from './demo-map-follower'
import { MapChanges } from './map-changes'

const PATH = 'C:\\Maps\\Plain Title.scx'
const FILE = { path: PATH, hash: 'v1', format: 'scx' } as const
const UNITS: MapChanges['units'] = { removedUnits: [], addedUnits: [] }
const LIVE: MapChanges = { needsRestart: false, units: UNITS }
const RESTART: MapChanges = { needsRestart: true, units: UNITS }

describe('app/map-library/demo-map-follower/DemoMapFollower', () => {
  let saved: string | undefined
  /** What the comparison of two versions finds, by `before>after`. */
  let changes: Record<string, MapChanges | undefined>
  let watching: Map<string, () => void>
  let kept: string[]
  let told: Array<[gameId: string, change: DemoMapChanged]>
  const copy = vi.fn(async (path: string): Promise<LocalMapFileRead> =>
    saved === undefined
      ? { status: 'unreadable' }
      : { status: 'read', file: { path, hash: saved, format: 'scx' } as any },
  )
  let follower: DemoMapFollower

  beforeEach(() => {
    saved = 'v1'
    changes = {}
    watching = new Map()
    kept = []
    told = []
    copy.mockClear()
    follower = new DemoMapFollower({
      copy,
      keepCopies: hashes => {
        kept = [...new Set(hashes)]
      },
      compare: async (before, after) => {
        const versions = `${before.hash}>${after.hash}`
        if (!(versions in changes)) {
          throw new Error(`${versions} can't be compared`)
        }
        return changes[versions]
      },
      watch: (path, onChanged) => {
        watching.set(path, onChanged)
        return () => watching.delete(path)
      },
      onChanged: (gameId, change) => told.push([gameId, change]),
      logger: { verbose: () => {} },
    })
  })

  async function settle() {
    await new Promise(resolve => setTimeout(resolve, 0))
  }

  async function save(version: string | undefined) {
    saved = version
    watching.get(PATH)!()
    await settle()
  }

  async function start(gameId = 'demo') {
    follower.start(gameId, FILE)
    await settle()
  }

  test('says nothing while the file is what the demo started with', async () => {
    await start()
    await save('v1')
    expect(told).toEqual([])
    expect(kept).toEqual(['v1'])
  })

  test('notices a save made while the demo was loading', async () => {
    saved = 'v2'
    changes['v1>v2'] = LIVE
    await start()
    expect(told).toEqual([['demo', { needsRestart: false, units: UNITS }]])
  })

  test('compares each save with what the demo has by then', async () => {
    changes = { 'v1>v2': LIVE, 'v2>v3': LIVE }
    await start()
    await save('v2')
    expect(kept).toEqual(['v1', 'v2'])
    await save('v3')
    expect(told).toHaveLength(2)
    expect(kept).toEqual(['v1', 'v3'])
  })

  test('asks for a restart again for every save until one fits the demo', async () => {
    changes = { 'v1>v2': RESTART, 'v1>v3': RESTART, 'v1>v4': LIVE }
    await start()
    await save('v2')
    await save('v3')
    expect(told).toEqual([
      ['demo', { needsRestart: true }],
      ['demo', { needsRestart: true }],
    ])
    await save('v4')
    expect(told.at(-1)).toEqual(['demo', { needsRestart: false, units: UNITS }])
  })

  test('takes a restart back when the change is undone', async () => {
    changes['v1>v2'] = RESTART
    await start()
    await save('v2')
    await save('v1')
    expect(told.at(-1)).toEqual(['demo', { needsRestart: false, units: undefined }])
  })

  test('passes over a file that is still being written, or cannot be compared', async () => {
    changes['v1>v3'] = LIVE
    await start()
    await save(undefined)
    await save('v2')
    expect(told).toEqual([])
    await save('v3')
    expect(told).toEqual([['demo', { needsRestart: false, units: UNITS }]])
  })

  test('follows one demo at a time', async () => {
    changes['v1>v2'] = LIVE
    await start('first')
    await start('second')
    expect(watching.size).toBe(1)
    await save('v2')
    expect(told.map(([gameId]) => gameId)).toEqual(['second'])

    follower.stop('first')
    expect(watching.size).toBe(1)
    follower.stop('second')
    expect(watching.size).toBe(0)
  })

  test('says nothing about a save read after the demo ended', async () => {
    changes['v1>v2'] = LIVE
    await start()
    saved = 'v2'
    watching.get(PATH)!()
    follower.stop()
    await settle()
    expect(told).toEqual([])
  })

  test('goes on as it was when told of the same demo again', async () => {
    await start()
    await start()
    expect(copy).toHaveBeenCalledOnce()
  })
})
