import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import createDeferred, { Deferred } from '../../common/async/deferred'
import { ReplayPlayerResult, ReplayResults } from '../../common/replays-library'
import { PendingReplay, ResultReader, ResultScheduler, ResultStore } from './result-scheduler'
import { ResultResponse } from './worker/messages'

const WON: ReplayPlayerResult[] = [{ slot: 0, result: 'win' }]

class FakeStore implements ResultStore {
  readonly saved = new Map<number, ReplayPlayerResult[]>()
  /** Replays that count as changed on disk since they were indexed. */
  readonly changed = new Set<number>()
  constructor(public replays: PendingReplay[]) {}

  getReplaysPendingResults() {
    return this.replays.filter(r => !this.saved.has(r.id))
  }

  setPlayerResults(replay: PendingReplay, playerResults: ReplayPlayerResult[]) {
    if (this.changed.delete(replay.id)) {
      return false
    }
    this.saved.set(replay.id, playerResults)
    return true
  }
}

class FakeReader implements ResultReader {
  /** What was asked for, as the path, with a `!` if the game was to be played. */
  readonly requests: string[] = []
  closeCount = 0
  private pending: Deferred<ResultResponse> | undefined

  read(path: string, play: boolean) {
    this.requests.push(play ? `${path}!` : path)
    this.pending = createDeferred<ResultResponse>()
    return this.pending
  }

  close() {
    this.closeCount += 1
    this.pending?.reject(new Error('closed'))
    this.pending = undefined
  }

  async respond(
    response:
      | { type: 'result'; playerResults: ReplayPlayerResult[] }
      | { type: 'needsPlaying' }
      | { type: 'unreadable'; error: string }
      | { type: 'failed'; error: string; fatal: boolean },
  ) {
    const pending = this.pending
    this.pending = undefined
    pending!.resolve({ id: 0, ...response })
    await vi.advanceTimersByTimeAsync(0)
  }

  async breakDown() {
    const pending = this.pending
    this.pending = undefined
    pending!.reject(new Error('worker exited'))
    await vi.advanceTimersByTimeAsync(0)
  }

  get isBusy() {
    return !!this.pending
  }
}

const replay = (id: number): PendingReplay => ({
  id,
  path: `r${id}`,
  contentHash: `hash${id}`,
  fileSize: 100,
})

describe('app/replay-library/result-scheduler', () => {
  let store: FakeStore
  let reader: FakeReader
  let reported: ReplayResults[][]
  let scheduler: ResultScheduler

  beforeEach(() => {
    vi.useFakeTimers()
    store = new FakeStore([replay(1), replay(2), replay(3)])
    reader = new FakeReader()
    reported = []
    const logger = { error: vi.fn(), warning: vi.fn(), verbose: vi.fn() }
    scheduler = new ResultScheduler(store, reader, logger, results => reported.push(results))
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  test('reads every replay before playing any, and reports the results together', async () => {
    scheduler.refresh()
    await reader.respond({ type: 'needsPlaying' })
    await reader.respond({ type: 'result', playerResults: WON })
    await reader.respond({ type: 'result', playerResults: [] })
    await reader.respond({ type: 'result', playerResults: WON })

    expect(reader.requests).toEqual(['r1', 'r2', 'r3', 'r1!'])
    expect(reported).toEqual([])
    await vi.runAllTimersAsync()
    expect(reported).toEqual([
      [
        { replayId: 2, playerResults: WON },
        { replayId: 3, playerResults: [] },
        { replayId: 1, playerResults: WON },
      ],
    ])
    // With nothing left to do, the worker and its memory are let go
    expect(reader.closeCount).toBe(1)

    scheduler.refresh()
    expect(reader.requests).toHaveLength(4)
  })

  test('replays asked for are finished ahead of the rest', async () => {
    scheduler.refresh()
    scheduler.prioritize([3])
    await reader.respond({ type: 'result', playerResults: WON })
    await reader.respond({ type: 'needsPlaying' })
    await reader.respond({ type: 'result', playerResults: WON })
    await reader.respond({ type: 'result', playerResults: WON })
    expect(reader.requests).toEqual(['r1', 'r3', 'r3!', 'r2'])
    expect(reader.isBusy).toBe(false)
  })

  test('a replay asked for before it was up for working out still goes first', async () => {
    store.replays = [replay(1)]
    scheduler.refresh()
    scheduler.prioritize([3])
    scheduler.prioritize([9])
    store.replays = [replay(1), replay(2), replay(3)]
    scheduler.refresh()
    await reader.respond({ type: 'result', playerResults: WON })
    await reader.respond({ type: 'result', playerResults: WON })
    expect(reader.requests).toEqual(['r1', 'r3', 'r2'])
  })

  test('pausing abandons the replay being worked on, which is picked up again', async () => {
    scheduler.refresh()
    scheduler.setPaused(true)
    await vi.runAllTimersAsync()
    scheduler.refresh()
    expect(reader.requests).toEqual(['r1'])

    scheduler.setPaused(false)
    await vi.runAllTimersAsync()
    expect(reader.requests).toEqual(['r1', 'r1'])
    expect(store.saved.size).toBe(0)
  })

  test('resuming before the abandoned replay is dealt with saves nothing for it', async () => {
    scheduler.refresh()
    scheduler.setPaused(true)
    scheduler.setPaused(false)
    await vi.runAllTimersAsync()
    expect(reader.requests).toEqual(['r1', 'r1'])
    expect(store.saved.size).toBe(0)
  })

  test('a replay that fails is saved as having no winner, and an unreadable one is not', async () => {
    scheduler.refresh()
    await reader.respond({ type: 'failed', error: 'trap', fatal: true })
    await reader.respond({ type: 'unreadable', error: 'ENOENT' })
    await reader.respond({ type: 'result', playerResults: WON })
    expect([...store.saved]).toEqual([
      [1, []],
      [3, WON],
    ])

    // The unreadable one isn't tried over and over
    scheduler.refresh()
    expect(reader.requests).toEqual(['r1', 'r2', 'r3'])
  })

  test('a file that changed in the meantime is looked at again', async () => {
    store.changed.add(1)
    scheduler.refresh()
    await reader.respond({ type: 'result', playerResults: WON })
    expect(store.saved.size).toBe(0)
    expect(reader.requests).toEqual(['r1', 'r1'])
  })

  test('gives up when the worker keeps breaking down, without saving anything', async () => {
    store.replays = Array.from({ length: 10 }, (_, i) => replay(i))
    scheduler.refresh()
    for (let i = 0; i < 5; i++) {
      await reader.breakDown()
    }
    scheduler.refresh()
    await vi.runAllTimersAsync()
    expect(reader.requests).toHaveLength(5)
    expect(store.saved.size).toBe(0)
  })
})
