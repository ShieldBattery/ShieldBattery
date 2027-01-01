import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { WorkerMapImageRenderer } from './map-renderer-client'
import { RenderRequest } from './messages'

const { workers, requests, fileSizes } = vi.hoisted(() => ({
  workers: [] as Array<{ terminated: boolean }>,
  requests: [] as RenderRequest[],
  fileSizes: new Map<string, number>(),
}))

vi.mock('node:worker_threads', () => ({
  Worker: class extends EventEmitter {
    terminated = false

    constructor() {
      super()
      workers.push(this)
    }

    postMessage(request: RenderRequest) {
      requests.push(request)
      const { id, hash } = request
      queueMicrotask(() => {
        this.emit('message', {
          id,
          width: 1,
          height: 1,
          bgra: new Uint8Array(4),
          fileSize: fileSizes.get(hash),
        })
      })
    }

    async terminate() {
      this.terminated = true
    }
  },
}))

const SMALL = 'a'.repeat(64)
const OTHER_SMALL = 'd'.repeat(64)
const LARGE = 'b'.repeat(64)
const OTHER_LARGE = 'c'.repeat(64)

describe('app/map-library/worker/map-renderer-client/WorkerMapImageRenderer', () => {
  let renderer: WorkerMapImageRenderer

  beforeEach(() => {
    vi.useFakeTimers()
    workers.length = 0
    requests.length = 0
    fileSizes.set(SMALL, 100 * 1024)
    fileSizes.set(OTHER_SMALL, 100 * 1024)
    fileSizes.set(LARGE, 60 * 1024 * 1024)
    fileSizes.set(OTHER_LARGE, 60 * 1024 * 1024)
    renderer = new WorkerMapImageRenderer()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  const renderTile = (hash: string, x: number) =>
    renderer.renderTile('C:\\StarCraft', `${hash}.scx`, hash, { density: 64, x, y: 0 })
  const renderWhole = (hash: string) => renderer.render('C:\\StarCraft', `${hash}.scx`, hash, 512)

  test('replaces the worker after the whole image of a very large map', async () => {
    await renderWhole(SMALL)
    await renderWhole(LARGE)
    expect(workers.map(w => w.terminated)).toEqual([true])
    await renderWhole(SMALL)
    expect(workers.map(w => w.terminated)).toEqual([true, false])
  })

  test('keeps the worker for the tiles of a very large map until another map is rendered', async () => {
    await Promise.all([renderTile(LARGE, 0), renderTile(LARGE, 1)])
    await renderTile(LARGE, 2)
    expect(workers.map(w => w.terminated)).toEqual([false])

    await renderTile(OTHER_LARGE, 0)
    expect(workers.map(w => w.terminated)).toEqual([true, false])
    await renderWhole(SMALL)
    expect(workers.map(w => w.terminated)).toEqual([true, true, false])
  })

  test('renders the queued tiles of the loaded map before switching to another map', async () => {
    await Promise.all([
      renderTile(SMALL, 0),
      renderTile(OTHER_SMALL, 0),
      renderWhole(SMALL),
      renderTile(SMALL, 1),
      renderTile(OTHER_SMALL, 1),
      renderTile(SMALL, 2),
    ])
    expect(
      requests.map(r => ('tile' in r ? `${r.hash[0]}${r.tile.x}` : `${r.hash[0]} whole`)),
    ).toEqual(['a0', 'a1', 'a2', 'd0', 'd1', 'a whole'])
  })

  test('ends the worker once idle after the tiles of a very large map', async () => {
    await renderTile(LARGE, 0)
    await vi.advanceTimersByTimeAsync(60 * 1000)
    expect(workers.map(w => w.terminated)).toEqual([true])
  })
})
