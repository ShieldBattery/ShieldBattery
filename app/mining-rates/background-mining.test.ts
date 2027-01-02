import { beforeEach, describe, expect, Mock, test, vi } from 'vitest'
import createDeferred, { Deferred } from '../../common/async/deferred'
import { MapMeasuring, MeasuredMiningBase } from '../../common/mining-rates'
import { BackgroundMining } from './background-mining'
import { MeasureMapOptions, MiningMeasurer, NotMeleeMapError } from './mining-measurer'
import { SharedMiningRates } from './shared-mining-rates'

const FILE = { path: 'C:\\maps\\abc.scx', hash: 'abc' }
const BASES: MeasuredMiningBase[] = [0, 1].map(n => ({
  key: `base${n}`,
  townHall: [n, n],
  minerals: [],
  geysers: [],
  races: {},
}))

describe('app/mining-rates/background-mining/BackgroundMining', () => {
  let results: Array<Deferred<MeasuredMiningBase[]>>
  let measure: Mock<MiningMeasurer['measure']>
  let forget: Mock<SharedMiningRates['forget']>
  let isAllTaken: Mock<SharedMiningRates['isAllTaken']>
  let told: MapMeasuring[]
  let errors: string[]
  let mining: BackgroundMining

  beforeEach(() => {
    results = []
    measure = vi.fn(() => {
      const result = createDeferred<MeasuredMiningBase[]>()
      results.push(result)
      return result
    })
    forget = vi.fn()
    isAllTaken = vi.fn(async () => true)
    told = []
    errors = []
    mining = new BackgroundMining({
      measurer: { measure },
      shared: { forget, isAllTaken },
      tell: (hash, measuring) => {
        if (hash === FILE.hash) {
          told.push(measuring)
        }
      },
      logger: { verbose: () => {}, error: message => errors.push(message) },
    })
  })

  function options(call = 0): MeasureMapOptions {
    return measure.mock.calls[call][1]!
  }

  const settled = () => new Promise(resolve => setImmediate(resolve))

  test('measures what is missing of a published map without telling', async () => {
    mining.measureMissing(FILE)
    expect(measure).toHaveBeenCalledExactlyOnceWith(FILE, { purpose: 'publishing' })
    expect(forget).toHaveBeenCalledWith(FILE.hash)
    results[0].resolve(BASES)
    await settled()
    expect(told).toEqual([])
  })

  test('only logs an error if a published map should have been measured', async () => {
    mining.measureMissing(FILE)
    results[0].reject(new NotMeleeMapError('UMS'))
    await settled()
    expect(errors).toEqual([])

    mining.measureMissing(FILE)
    results[1].reject(new Error('crashed'))
    await settled()
    expect(errors).toEqual([expect.stringContaining('crashed')])
    expect(told).toEqual([])
  })

  test('tells how far measuring everything is', async () => {
    mining.measureAnew(FILE)
    expect(options()).toMatchObject({ purpose: 'staff', what: 'anew' })
    expect(told).toEqual([{ state: 'measuring' }])

    options().onProgress!({ bases: BASES, measured: [], finishedBases: 1, measuring: [] })
    expect(told.at(-1)).toEqual({ state: 'measuring', finishedBases: 1, totalBases: 2 })

    const taken = createDeferred<boolean>()
    isAllTaken.mockReturnValueOnce(taken)
    results[0].resolve(BASES)
    await settled()
    expect(told).toHaveLength(2)
    taken.resolve(true)
    await settled()
    expect(told.at(-1)).toEqual({ state: 'done' })
    expect(errors).toEqual([])
  })

  test('says how far it is when asked for the same map again', async () => {
    mining.measureAnew(FILE)
    options().onProgress!({ bases: BASES, measured: [], finishedBases: 1, measuring: [] })
    mining.measureAnew(FILE)
    expect(measure).toHaveBeenCalledOnce()
    expect(told.at(-1)).toEqual({ state: 'measuring', finishedBases: 1, totalBases: 2 })

    results[0].resolve(BASES)
    await settled()
    mining.measureAnew(FILE)
    expect(measure).toHaveBeenCalledTimes(2)
  })

  test('fails if it is not measured, or the server does not take it', async () => {
    mining.measureAnew(FILE)
    results[0].reject(new Error('crashed'))
    await settled()
    expect(told.at(-1)).toEqual({ state: 'failed' })

    isAllTaken.mockResolvedValueOnce(false)
    mining.measureAnew(FILE)
    results[1].resolve(BASES)
    await settled()
    expect(told.at(-1)).toEqual({ state: 'failed' })
    expect(errors).toHaveLength(2)
  })

  test('can be stopped and started again', async () => {
    mining.measureAnew(FILE)
    const { signal } = options()
    mining.stop(FILE.hash)
    expect(signal!.aborted).toBe(true)
    expect(told).toEqual([{ state: 'measuring' }, { state: 'stopped' }])

    mining.measureAnew(FILE)
    results[0].reject(signal!.reason)
    await settled()
    // The first one's end isn't taken as the second one's
    expect(told.slice(2)).toEqual([{ state: 'measuring' }])
    expect(errors).toEqual([])

    results[1].resolve(BASES)
    await settled()
    expect(told.at(-1)).toEqual({ state: 'done' })

    mining.stop(FILE.hash)
    expect(told.at(-1)).toEqual({ state: 'done' })
  })
})
