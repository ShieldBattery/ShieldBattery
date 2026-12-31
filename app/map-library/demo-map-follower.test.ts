import { beforeEach, describe, expect, test, vi } from 'vitest'
import { LocalMapFileRead } from '../../common/map-library'
import { DemoMapFollower } from './demo-map-follower'

const PATH = 'C:\\Maps\\Plain Title.scx'
const FILE = { path: PATH, hash: 'v1', format: 'scx' } as const

describe('app/map-library/demo-map-follower/DemoMapFollower', () => {
  let saved: string | undefined
  let watching: Map<string, () => void>
  let kept: string | undefined
  let told: Array<[gameId: string, hash: string]>
  const copy = vi.fn(async (path: string): Promise<LocalMapFileRead> =>
    saved === undefined
      ? { status: 'unreadable' }
      : { status: 'read', file: { path, hash: saved, format: 'scx' } as any },
  )
  let follower: DemoMapFollower

  beforeEach(() => {
    saved = 'v1'
    watching = new Map()
    kept = undefined
    told = []
    copy.mockClear()
    follower = new DemoMapFollower({
      copy,
      keepCopy: hash => {
        kept = hash
      },
      watch: (path, onChanged) => {
        watching.set(path, onChanged)
        return () => watching.delete(path)
      },
      onSaved: (gameId, hash) => told.push([gameId, hash]),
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

  test('tells of a save made while the demo was loading', async () => {
    saved = 'v2'
    await start()
    expect(told).toEqual([['demo', 'v2']])
  })

  test('says nothing of a file that is as it was when the demo was started', async () => {
    await start()
    expect(told).toEqual([])
  })

  test('tells of every save, also of one that takes the last one back', async () => {
    await start()
    await save('v1')
    await save('v2')
    await save('v2')
    await save('v1')
    expect(told).toEqual([
      ['demo', 'v1'],
      ['demo', 'v2'],
      ['demo', 'v2'],
      ['demo', 'v1'],
    ])
  })

  test('keeps the copy the demo started with', async () => {
    await start()
    await save('v2')
    await save('v3')
    expect(kept).toBe('v1')
  })

  test('passes over a file that is still being written', async () => {
    await start()
    await save(undefined)
    expect(told).toEqual([])
    await save('v2')
    expect(told).toEqual([['demo', 'v2']])
  })

  test('goes on after a copy that failed', async () => {
    await start()
    copy.mockRejectedValueOnce(new Error('disk full'))
    await save('v2')
    await save('v3')
    expect(told).toEqual([['demo', 'v3']])
  })

  test('follows one demo at a time', async () => {
    await start('first')
    await start('second')
    expect(watching.size).toBe(1)
    await save('v2')
    expect(told).toEqual([['second', 'v2']])

    follower.stop('first')
    expect(watching.size).toBe(1)
    follower.stop('second')
    expect(watching.size).toBe(0)
  })

  test('says nothing about a save read after the demo ended', async () => {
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
