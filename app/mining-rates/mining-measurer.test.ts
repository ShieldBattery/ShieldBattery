import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { MeasuredMiningBase, MiningMeasureProgress, RaceMining } from '../../common/mining-rates'
import {
  MeasureMapOptions,
  MinedFileUnavailableError,
  MiningMeasurer,
  NotMeleeMapError,
  RESPONSE_TIMEOUT_MS,
} from './mining-measurer'
import { MeasureRequest, MiningWorkerData, MiningWorkerMessage } from './worker/messages'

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

  postMessage({ base, race }: MeasureRequest) {
    this.given.push({ worker: this, job: `${base}${race}` })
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

describe('app/mining-rates/mining-measurer/MiningMeasurer', () => {
  let workers: FakeWorker[]
  /** The jobs no worker has answered yet, in the order they were given. */
  let given: GivenJob[]
  let isGameRunning: boolean
  let warnings: string[]
  let finished: string[]
  let progress: MiningMeasureProgress[]
  let measurer: MiningMeasurer

  beforeEach(() => {
    vi.useFakeTimers()
    workers = []
    given = []
    isGameRunning = false
    warnings = []
    finished = []
    progress = []
    measurer = new MiningMeasurer({
      dbPath: 'C:\\data\\mining-rates.sqlite',
      cpuThreads: 8,
      isGameRunning: () => isGameRunning,
      logger: { verbose: () => {}, warning: message => warnings.push(message) },
      createWorker: data => {
        const worker = new FakeWorker(data, given)
        workers.push(worker)
        return worker
      },
    })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  async function measure(options: MeasureMapOptions = {}) {
    const result = measurer.measure(FILE, {
      onBase: measured => finished.push(measured.key),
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

  function open(bases: MeasuredMiningBase[]) {
    // Opening the first starts the others
    for (let i = 0; i < workers.length; i++) {
      workers[i].send({ type: 'opened', bases })
    }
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
    expect(workers.map(w => w.data)).toEqual([{ ...FILE, dbPath: 'C:\\data\\mining-rates.sqlite' }])

    open([base(0), base(1)])
    expect(workers).toHaveLength(4)
    expect(answerAll().sort()).toEqual(['0p', '0t', '0z', '1p', '1t', '1z'])

    const races = { p: RATES, t: RATES, z: RATES }
    await expect(result).resolves.toEqual([base(0, races), base(1, races)])
    expect(finished).toEqual(['base0', 'base1'])
    expect(running()).toEqual([])
    expect(progress.map(p => [p.finishedBases, p.totalBases, p.current?.key])).toEqual([
      [0, 2, 'base0'],
      [1, 2, 'base1'],
      [2, 2, undefined],
    ])
  })

  test('starts with the base and race asked for', async () => {
    isGameRunning = true
    await measure({ first: { townHall: [200, 50], race: 'z' } })
    open([base(0), base(1), base(2)])
    expect(answerAll()).toEqual(['2z', '2p', '2t', '0z', '0p', '0t', '1z', '1p', '1t'])
    expect(finished).toEqual(['base2', 'base0', 'base1'])
  })

  test('only measures what is missing', async () => {
    const races = { p: RATES, t: RATES, z: RATES }
    const { result } = await measure()
    open([base(0, races), base(1, { p: RATES, z: RATES })])
    expect(finished).toEqual(['base0'])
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

  test('goes on without a race that a base cannot be measured for', async () => {
    isGameRunning = true
    const { result } = await measure()
    open([base(0)])
    given.shift()!.worker.send({ type: 'unmeasurable', error: 'no room for the town hall' })
    answerAll()
    const [measured] = await result
    expect(Object.keys(measured.races).sort()).toEqual(['t', 'z'])
    expect(finished).toEqual(['base0'])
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
