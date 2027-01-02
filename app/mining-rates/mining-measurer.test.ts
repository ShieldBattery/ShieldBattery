import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, Mock, test, vi } from 'vitest'
import createDeferred, { Deferred } from '../../common/async/deferred'
import { GasSpots, MeasuredMiningBase, RaceMining } from '../../common/mining-rates'
import {
  KnownToDemo,
  MeasureMapOptions,
  MeasureProgress,
  MinedFileUnavailableError,
  MiningMeasurer,
  MiningMeasurerOptions,
  NotMeleeMapError,
  PAUSE_CHECK_MS,
  RESPONSE_TIMEOUT_MS,
} from './mining-measurer'
import { SharedMiningRates } from './shared-mining-rates'
import { MiningWorkerData, MiningWorkerMessage, MiningWorkerRequest } from './worker/messages'

const FILE = { path: 'C:\\Maps\\Plain Title.scx', hash: 'abc' }
const RATES: RaceMining = { patches: [], geysers: [] }

interface GivenJob {
  worker: FakeWorker
  job: string
}

class FakeWorker extends EventEmitter {
  isEnded = false

  constructor(
    readonly data: MiningWorkerData,
    private readonly given: GivenJob[],
  ) {
    super()
  }

  postMessage(request: MiningWorkerRequest) {
    const { race } = request
    const job =
      request.type === 'measure' ? `${request.base}${race}` : `${request.geyser.join(',')}${race}`
    this.given.push({ worker: this, job })
  }

  async terminate() {
    this.isEnded = true
    this.emit('exit')
  }

  send(message: MiningWorkerMessage) {
    this.emit('message', message)
  }
}

function base(n: number, races: MeasuredMiningBase['races'] = {}): MeasuredMiningBase {
  return { key: `base${n}`, townHall: [n * 100, 50], minerals: [], geysers: [], races }
}

/** A base that is at the place of `base(n)`, but that no map file has. */
function changedBase(n: number, key: string): MeasuredMiningBase {
  return { ...base(n), key, isChanged: true }
}

describe('app/mining-rates/mining-measurer/MiningMeasurer', () => {
  let workers: FakeWorker[]
  /** The jobs no worker has answered yet, in the order they were given. */
  let given: GivenJob[]
  let isGameRunning: boolean
  let warnings: string[]
  let progress: MeasureProgress[]
  let measurer: MiningMeasurer

  beforeEach(() => {
    vi.useFakeTimers()
    workers = []
    given = []
    isGameRunning = false
    warnings = []
    progress = []
    measurer = createMeasurer()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  function createMeasurer(shared?: MiningMeasurerOptions['shared']) {
    return new MiningMeasurer({
      dbPath: 'C:\\data\\mining-rates.sqlite',
      cpuThreads: 8,
      isGameRunning: () => isGameRunning,
      shared,
      logger: { verbose: () => {}, warning: message => warnings.push(message) },
      createWorker: data => {
        const worker = new FakeWorker(data, given)
        workers.push(worker)
        return worker
      },
    })
  }

  async function measure(options: MeasureMapOptions = {}) {
    const result = measurer.measure(FILE, {
      onProgress: p => progress.push(p),
      ...options,
    })
    // Asserted on by the tests that expect it
    result.catch(() => {})
    await vi.advanceTimersByTimeAsync(0)
    return { result }
  }

  function running() {
    return workers.filter(w => !w.isEnded)
  }

  function open(bases: MeasuredMiningBase[], fileBases = bases) {
    // Opening the first starts the others
    for (let i = 0; i < workers.length; i++) {
      if (!workers[i].isEnded) {
        workers[i].send({ type: 'opened', bases, fileBases, resultsVersion: 1 })
      }
    }
  }

  /** The keys of the bases that are finished, in the order that was reported in. */
  function measuredKeys() {
    return progress.flatMap(p => p.measured.map(b => b.key))
  }

  /** Answers every job there is, the one given first each time, and returns them in that order. */
  function answerAll() {
    const answered: string[] = []
    for (let next = given.shift(); next; next = given.shift()) {
      answered.push(next.job)
      next.worker.send({ type: 'measured', rates: RATES })
    }
    return answered
  }

  test('looks up what was measured before without measuring anything', async () => {
    const result = measurer.lookUp(FILE)
    await vi.advanceTimersByTimeAsync(0)
    const bases = [base(0), base(1, { t: RATES })]
    open(bases)
    await expect(result).resolves.toEqual(bases)
    expect(given).toEqual([])
    expect(workers).toHaveLength(1)
    expect(running()).toEqual([])
  })

  test('measures every race at every base', async () => {
    const { result } = await measure()
    expect(workers.map(w => w.data)).toEqual([
      { ...FILE, standing: undefined, dbPath: 'C:\\data\\mining-rates.sqlite' },
    ])

    open([base(0), base(1)])
    expect(workers).toHaveLength(4)
    expect(answerAll().sort()).toEqual(['0p', '0t', '0z', '1p', '1t', '1z'])

    const races = { p: RATES, t: RATES, z: RATES }
    await expect(result).resolves.toEqual([base(0, races), base(1, races)])
    expect(measuredKeys()).toEqual(['base0', 'base1'])
    expect(running()).toEqual([])
    expect(progress.map(p => [p.finishedBases, p.measuring.map(b => b.key)])).toEqual([
      [0, ['base0']],
      [1, ['base1']],
      [2, []],
    ])
  })

  test('starts with the base and race asked for', async () => {
    isGameRunning = true
    await measure({ first: [200, 50], race: 'z' })
    open([base(0), base(1), base(2)])
    expect(answerAll()).toEqual(['2z', '2p', '2t', '0z', '0p', '0t', '1z', '1p', '1t'])
    expect(measuredKeys()).toEqual(['base2', 'base0', 'base1'])
  })

  test('only measures what is missing', async () => {
    const races = { p: RATES, t: RATES, z: RATES }
    const { result } = await measure()
    open([base(0, races), base(1, { p: RATES, z: RATES })])
    expect(progress.at(-1)?.finishedBases).toBe(1)
    expect(answerAll()).toEqual(['1t'])
    await expect(result).resolves.toEqual([base(0, races), base(1, races)])
    // One is enough for one job
    expect(workers).toHaveLength(1)
  })

  test('is done at once if nothing is missing', async () => {
    const races = { p: RATES, t: RATES, z: RATES }
    const { result } = await measure()
    open([base(0, races)])
    await expect(result).resolves.toEqual([base(0, races)])
    expect(given).toEqual([])
    expect(running()).toEqual([])
  })

  test('handles a map without bases', async () => {
    const { result } = await measure()
    open([])
    await expect(result).resolves.toEqual([])
  })

  test('uses fewer threads while a game runs', async () => {
    await measure()
    open([base(0), base(1), base(2), base(3)])
    expect(running()).toHaveLength(4)

    isGameRunning = true
    for (const worker of workers.slice(0, 3)) {
      worker.send({ type: 'measured', rates: RATES })
    }
    expect(running()).toHaveLength(2)

    isGameRunning = false
    running()[0].send({ type: 'measured', rates: RATES })
    expect(running()).toHaveLength(4)
  })

  test('stops when told to', async () => {
    const abort = new AbortController()
    const { result } = await measure({ signal: abort.signal })
    open([base(0), base(1)])
    abort.abort()
    await expect(result).rejects.toBe(abort.signal.reason)
    expect(running()).toEqual([])

    // Nothing is measured for one that was stopped while it waited for its turn
    const { result: stopped } = await measure({ signal: abort.signal })
    await expect(stopped).rejects.toBe(abort.signal.reason)
    expect(running()).toEqual([])
  })

  test('measures one map at a time', async () => {
    const { result } = await measure()
    await measure()
    expect(workers).toHaveLength(1)
    open([])
    await result
    await vi.advanceTimersByTimeAsync(0)
    expect(workers).toHaveLength(2)
  })

  test('measures everything again when asked to', async () => {
    const races = { p: RATES, t: RATES, z: RATES }
    isGameRunning = true
    const { result } = await measure({ purpose: 'staff', what: 'anew' })
    open([base(0, races), base(1, { p: RATES })])
    expect(progress.at(-1)?.finishedBases).toBe(0)
    expect(answerAll()).toEqual(['0p', '0t', '0z', '1p', '1t', '1z'])
    await expect(result).resolves.toEqual([base(0, races), base(1, races)])
    expect(progress.map(p => p.finishedBases)).toEqual([0, 1, 2])
  })

  test('pauses for a demo', async () => {
    const { result } = await measure({ purpose: 'staff' })
    open([base(0)])
    expect(given.map(({ job }) => job)).toEqual(['0p', '0t', '0z'])

    const { result: ofDemo } = await measure()
    const demoWorker = workers.at(-1)!
    // What was started is finished
    answerAll()
    await result
    expect(running()).toEqual([demoWorker])

    const { result: paused } = await measure({ purpose: 'staff' })
    await vi.advanceTimersByTimeAsync(PAUSE_CHECK_MS * 3)
    expect(running()).toEqual([demoWorker])

    open([])
    await ofDemo
    await vi.advanceTimersByTimeAsync(PAUSE_CHECK_MS)
    expect(running()).toHaveLength(1)
    open([base(1)])
    answerAll()
    await expect(paused).resolves.toHaveLength(1)
  })

  test('goes on where it was after a pause', async () => {
    const { result } = await measure({ purpose: 'publishing' })
    open([base(0), base(1)])
    expect(given).toHaveLength(4)

    isGameRunning = true
    answerAll()
    expect(running()).toEqual([])
    await vi.advanceTimersByTimeAsync(PAUSE_CHECK_MS * 3)
    expect(running()).toEqual([])

    isGameRunning = false
    await vi.advanceTimersByTimeAsync(PAUSE_CHECK_MS)
    open([base(0), base(1)])
    expect(answerAll().sort()).toEqual(['1t', '1z'])
    await expect(result).resolves.toEqual([
      base(0, { p: RATES, t: RATES, z: RATES }),
      base(1, { p: RATES, t: RATES, z: RATES }),
    ])
  })

  test('only measures a published map once no game runs', async () => {
    isGameRunning = true
    await measure({ purpose: 'publishing' })
    await vi.advanceTimersByTimeAsync(PAUSE_CHECK_MS * 3)
    expect(workers).toEqual([])

    isGameRunning = false
    await vi.advanceTimersByTimeAsync(PAUSE_CHECK_MS)
    expect(running()).toHaveLength(1)
  })

  test('can be stopped while it is paused', async () => {
    isGameRunning = true
    const abort = new AbortController()
    const { result } = await measure({ purpose: 'publishing', signal: abort.signal })
    abort.abort()
    await expect(result).rejects.toBe(abort.signal.reason)
    isGameRunning = false
    await vi.advanceTimersByTimeAsync(PAUSE_CHECK_MS * 3)
    expect(workers).toEqual([])
  })

  test('looks something up while a map is measured', async () => {
    await measure()
    const result = measurer.lookUp(FILE)
    await vi.advanceTimersByTimeAsync(0)
    expect(workers).toHaveLength(2)
    workers[1].send({ type: 'opened', bases: [base(0)], fileBases: [base(0)], resultsVersion: 1 })
    await expect(result).resolves.toEqual([base(0)])
  })

  describe('with what others measured', () => {
    const OTHERS: RaceMining = { patches: [{ position: [600, 200] }], geysers: [] }
    let found: Map<string, MeasuredMiningBase['races']>
    let answered: Deferred<void> | undefined
    let shared: {
      exchange: Mock<SharedMiningRates['exchange']>
      forget: Mock<SharedMiningRates['forget']>
      get: (key: string) => MeasuredMiningBase['races'] | undefined
      add: Mock<SharedMiningRates['add']>
    }

    beforeEach(() => {
      found = new Map()
      answered = createDeferred()
      shared = {
        exchange: vi.fn(() => answered),
        forget: vi.fn(),
        get: key => found.get(key),
        add: vi.fn(),
      }
      measurer = createMeasurer(shared)
    })

    test('waits for it, and measures the rest', async () => {
      const { result } = await measure()
      const bases = [base(0), base(1, { z: RATES })]
      open(bases)
      expect(shared.exchange).toHaveBeenCalledWith(FILE.hash, 1, bases)
      expect(given).toEqual([])
      expect(progress).toEqual([])

      found.set('base0', { p: OTHERS, t: OTHERS, z: OTHERS })
      found.set('base1', { p: OTHERS, z: OTHERS })
      answered!.resolve()
      await vi.advanceTimersByTimeAsync(0)
      expect(progress[0].finishedBases).toBe(1)
      expect(answerAll()).toEqual(['1t'])
      await expect(result).resolves.toEqual([
        base(0, { p: OTHERS, t: OTHERS, z: OTHERS }),
        // What was measured here counts over what others did
        base(1, { p: OTHERS, t: RATES, z: RATES }),
      ])
      expect(shared.add).toHaveBeenCalledExactlyOnceWith(FILE.hash, expect.anything(), { t: RATES })
    })

    test('goes on at once if it was asked for before', async () => {
      answered = undefined
      await measure()
      found.set('base0', { p: OTHERS, t: OTHERS })
      open([base(0)])
      expect(given.map(({ job }) => job)).toEqual(['0z'])
    })

    test('can be stopped while it waits', async () => {
      const abort = new AbortController()
      const { result } = await measure({ signal: abort.signal })
      open([base(0)])
      abort.abort()
      await expect(result).rejects.toBe(abort.signal.reason)
      answered!.resolve()
      await vi.advanceTimersByTimeAsync(0)
      expect(given).toEqual([])
      expect(running()).toEqual([])
    })

    test('keeps bases changed in a demo to itself', async () => {
      answered = undefined
      await measure({ race: 'p', demoed: { known: { changed: new Map(), earlier: [] } } })
      found.set('changed', { p: OTHERS })
      open([changedBase(0, 'changed')], [base(0)])
      expect(answerAll()).toEqual(['0p'])
      expect(shared.add).not.toHaveBeenCalled()
    })

    test('sends what was measured of a file once the server has it', async () => {
      const result = measurer.shareKept(FILE)
      const bases = [base(0, { t: RATES })]
      open(bases)
      answered!.resolve()
      await result
      expect(shared.forget).toHaveBeenCalledBefore(shared.exchange)
      expect(shared.exchange).toHaveBeenCalledWith(FILE.hash, 1, bases)
      expect(running()).toEqual([])
    })
  })

  describe('when looking for spots beside a geyser', () => {
    const FOUND: GasSpots = { building: 156, spots: [{ position: [80, 64], perMinute: 306 }] }

    async function findGasSpots(signal?: AbortSignal, race: 'p' | 't' = 'p') {
      const result = measurer.findGasSpots(FILE, { geyser: [64, 32], race, signal })
      // Asserted on by the tests that expect it
      result.catch(() => {})
      await vi.advanceTimersByTimeAsync(0)
      return { result, worker: workers.at(-1)! }
    }

    test('finds them while a map is measured, which leaves a thread to it', async () => {
      isGameRunning = true
      await measure()
      open([base(0), base(1)])
      expect(running()).toHaveLength(2)

      const { result, worker } = await findGasSpots()
      worker.send({ type: 'opened', bases: [], fileBases: [], resultsVersion: 1 })
      expect(given.pop()).toEqual({ worker, job: '64,32p' })
      given.shift()!.worker.send({ type: 'measured', rates: RATES })
      expect(running()).toHaveLength(2)
      expect(running()).toContain(worker)

      worker.send({ type: 'gasSpotsFound', found: FOUND })
      await expect(result).resolves.toEqual(FOUND)
      expect(running()).not.toContain(worker)
      given.shift()!.worker.send({ type: 'measured', rates: RATES })
      expect(running()).toHaveLength(2)
    })

    test('remembers them for as long as the base stays as it is', async () => {
      const withGeyser = (key: string) => [
        base(0),
        { ...base(1), key, geysers: [[64, 32]] as const },
      ]
      const openOn = (key: string, worker: FakeWorker) =>
        worker.send({ type: 'opened', bases: withGeyser(key), fileBases: [], resultsVersion: 1 })
      const first = await findGasSpots()
      openOn('a', first.worker)
      first.worker.send({ type: 'gasSpotsFound', found: FOUND })
      await first.result
      given = []

      const again = await findGasSpots()
      openOn('a', again.worker)
      await expect(again.result).resolves.toEqual(FOUND)
      expect(given).toEqual([])
      expect(running()).toEqual([])

      openOn('changed', (await findGasSpots()).worker)
      openOn('a', (await findGasSpots(undefined, 't')).worker)
      expect(given.map(({ job }) => job)).toEqual(['64,32p', '64,32t'])
    })

    test('stops when told to', async () => {
      const abort = new AbortController()
      const { result } = await findGasSpots(abort.signal)
      abort.abort()
      await expect(result).rejects.toBe(abort.signal.reason)
      expect(running()).toEqual([])
    })

    test('fails if the geyser or the file is no good, or the worker never answers', async () => {
      const noGeyser = await findGasSpots()
      noGeyser.worker.send({ type: 'opened', bases: [], fileBases: [], resultsVersion: 1 })
      noGeyser.worker.send({ type: 'unmeasurable', error: 'no such geyser' })
      await expect(noGeyser.result).rejects.toThrow('no such geyser')

      const noFile = await findGasSpots()
      noFile.worker.send({ type: 'failed', reason: 'fileUnavailable', error: 'gone' })
      await expect(noFile.result).rejects.toThrow(MinedFileUnavailableError)

      const hung = await findGasSpots()
      await vi.advanceTimersByTimeAsync(RESPONSE_TIMEOUT_MS)
      await expect(hung.result).rejects.toThrow("didn't respond")
      expect(running()).toEqual([])
    })
  })

  describe('in a demo', () => {
    const ALL = { p: RATES, t: RATES, z: RATES }
    let known: KnownToDemo

    beforeEach(() => {
      known = { changed: new Map(), earlier: [] }
    })

    async function measureAgain(options: MeasureMapOptions = {}) {
      return measure({ what: 'again', race: 't', demoed: { known }, ...options })
    }

    test('hands on what stands on the map', async () => {
      const standing = { gone: [[176, 64, 80]], added: [], townHalls: [] } as const
      await measureAgain({ demoed: { known, standing } })
      expect(workers[0].data.standing).toEqual(standing)
    })

    test('only measures a changed base again, for the race that is shown', async () => {
      const { result } = await measureAgain()
      const fileBases = [base(0), base(1, ALL), base(2, { p: RATES })]
      const changed = changedBase(1, 'changed')
      open([base(0), changed, base(2, { p: RATES })], fileBases)
      expect(progress.map(p => [p.finishedBases, p.measuring])).toEqual([[1, [changed]]])
      expect(answerAll()).toEqual(['1t'])
      await expect(result).resolves.toEqual([
        base(0),
        { ...changed, races: { t: RATES } },
        base(2, { p: RATES }),
      ])
      expect(progress.at(-1)).toMatchObject({ finishedBases: 1, measuring: [] })
    })

    test('has what it measured of a changed base before', async () => {
      const fileBases = [base(0, ALL)]
      const { result } = await measureAgain()
      open([changedBase(0, 'changed')], fileBases)
      answerAll()
      await result

      const { result: again } = await measureAgain()
      open([changedBase(0, 'changed')], fileBases)
      expect(given).toEqual([])
      await expect(again).resolves.toEqual([{ ...changedBase(0, 'changed'), races: { t: RATES } }])

      // For another race it has yet to be measured
      await measureAgain({ race: 'z' })
      open([changedBase(0, 'changed')], fileBases)
      expect(answerAll()).toEqual(['0z'])
    })

    test('leaves a changed base that was never measured until everything is', async () => {
      const fileBases = [base(0), base(1, ALL)]
      const { result } = await measureAgain()
      open([changedBase(0, 'changed'), base(1, ALL)], fileBases)
      await result
      expect(progress).toMatchObject([{ finishedBases: 1, measuring: [] }])

      await measure({ race: 't', demoed: { known } })
      open([changedBase(0, 'changed'), base(1, ALL)], fileBases)
      expect(progress.at(-1)).toMatchObject({ finishedBases: 1, measuring: [{ key: 'changed' }] })
      expect(answerAll()).toEqual(['0t'])
      expect(progress.at(-1)).toMatchObject({ finishedBases: 2, measuring: [] })
    })

    test('measures a base where the map has none once others have rates', async () => {
      const { result } = await measureAgain()
      open([base(0), changedBase(5, 'new')], [base(0)])
      await result
      expect(given).toEqual([])

      await measureAgain()
      open([base(0, { z: RATES }), changedBase(5, 'new')], [base(0, { z: RATES })])
      expect(answerAll()).toEqual(['1t'])
    })

    test('measures changed bases before the others', async () => {
      isGameRunning = true
      const fileBases = [base(0), base(1), base(2, ALL)]
      await measure({ first: [100, 50], race: 't', demoed: { known } })
      open([base(0), base(1), changedBase(2, 'changed')], fileBases)
      expect(progress[0].measuring.map(b => b.key)).toEqual(['changed', 'base1'])
      expect(progress[0].finishedBases).toBe(1)
      expect(answerAll()).toEqual(['2t', '1t', '1p', '1z', '0t', '0p', '0z'])
    })

    test('measures what a save of the map file changed for the races it had', async () => {
      known.earlier = [base(0, { t: RATES, z: RATES }), base(1)]
      const saved = { ...base(0), key: 'saved' }
      const { result } = await measureAgain({ race: 'z' })
      open([saved, base(1)])
      expect(progress[0].measuring).toEqual([saved])
      expect(answerAll()).toEqual(['0z', '0t'])
      await result
      // It's the file's, which keeps it
      expect(known.changed.size).toBe(0)
      expect(progress.at(-1)?.finishedBases).toBe(0)
    })

    test('counts a saved base as finished if it had every rate', async () => {
      known.earlier = [base(0, ALL)]
      await measure({ demoed: { known } })
      open([{ ...base(0), key: 'saved' }, base(1, ALL)])
      expect(progress[0]).toMatchObject({ finishedBases: 2, measuring: [{ key: 'saved' }] })
    })
  })

  test('goes on without a race that a base cannot be measured for', async () => {
    isGameRunning = true
    const { result } = await measure()
    open([base(0)])
    given.shift()!.worker.send({ type: 'unmeasurable', error: 'no room for the town hall' })
    answerAll()
    const [measured] = await result
    expect(Object.keys(measured.races).sort()).toEqual(['t', 'z'])
    expect(progress.at(-1)?.finishedBases).toBe(1)
    expect(warnings).toHaveLength(1)
  })

  test.each([
    ['fileUnavailable', MinedFileUnavailableError],
    ['notMelee', NotMeleeMapError],
    ['crashed', Error],
  ] as const)('fails when a worker fails: %s', async (reason, error) => {
    const { result } = await measure()
    workers[0].send({ type: 'failed', reason, error: 'what happened' })
    await expect(result).rejects.toBeInstanceOf(error)
    expect(running()).toEqual([])
  })

  test('fails when a worker dies or stops responding', async () => {
    const { result: died } = await measure()
    open([base(0), base(1)])
    workers[1].emit('error', new Error('out of memory'))
    workers[1].emit('exit')
    await expect(died).rejects.toThrow('out of memory')
    expect(running().filter(w => w !== workers[1])).toEqual([])

    workers = []
    given = []
    const { result: hung } = await measure()
    open([base(0)])
    await vi.advanceTimersByTimeAsync(RESPONSE_TIMEOUT_MS)
    await expect(hung).rejects.toThrow("didn't respond")
    expect(running()).toEqual([])
  })
})
