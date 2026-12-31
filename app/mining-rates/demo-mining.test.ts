import { beforeEach, describe, expect, test } from 'vitest'
import createDeferred, { Deferred } from '../../common/async/deferred'
import { DemoMiningUpdate, MeasuredMiningBase, RaceMining } from '../../common/mining-rates'
import { DemoMining, readDemoMiningRequest } from './demo-mining'
import { MeasureMapOptions, NotMeleeMapError } from './mining-measurer'

const FILE = { path: 'C:\\Maps\\map.scx', hash: 'abc' }
const RATES: RaceMining = { patches: [], geysers: [] }
const ALL_RACES = { p: RATES, t: RATES, z: RATES }

function base(n: number, races: MeasuredMiningBase['races'] = {}): MeasuredMiningBase {
  return { key: `base${n}`, townHall: [n * 100, 50], minerals: [], geysers: [], races }
}

interface Call {
  kind: 'measure' | 'lookUp'
  options: MeasureMapOptions
  result: Deferred<MeasuredMiningBase[]>
}

async function settle() {
  await new Promise<void>(resolve => {
    setImmediate(resolve)
  })
}

describe('app/mining-rates/demo-mining/DemoMining', () => {
  let calls: Call[]
  let told: Array<[gameId: string, update: DemoMiningUpdate]>
  let errors: string[]
  let mining: DemoMining

  beforeEach(() => {
    calls = []
    told = []
    errors = []
    const call = (kind: Call['kind'], options: MeasureMapOptions = {}) => {
      const result = createDeferred<MeasuredMiningBase[]>()
      options.signal?.addEventListener('abort', () => result.reject(options.signal!.reason))
      calls.push({ kind, options, result })
      return result
    }
    mining = new DemoMining({
      measurer: {
        measure: (_, options) => call('measure', options),
        lookUp: (_, options) => call('lookUp', options),
      },
      tell: (gameId, update) => told.push([gameId, update]),
      logger: { verbose: () => {}, error: message => errors.push(message) },
    })
  })

  test('tells what was measured before, and whether anything is missing', async () => {
    mining.handle('demo', FILE, { want: 'saved' })
    const bases = [base(0, ALL_RACES), base(1, { t: RATES })]
    calls[0].result.resolve(bases)
    await settle()
    expect(calls.map(c => c.kind)).toEqual(['lookUp'])
    expect(told).toEqual([
      ['demo', { state: 'incomplete', finishedBases: 1, totalBases: 2, bases }],
    ])

    mining.handle('demo', FILE, { want: 'saved' })
    calls[1].result.resolve([bases[0]])
    await settle()
    expect(told[1][1].state).toBe('complete')
  })

  test('tells of each base as it is measured', async () => {
    const first = { townHall: [100, 50], race: 'z' } as const
    mining.handle('demo', FILE, { want: 'measured', first })
    const { kind, options, result } = calls[0]
    expect(kind).toBe('measure')
    expect(options.first).toEqual(first)

    const bases = [base(0, ALL_RACES), base(1, ALL_RACES)]
    options.onProgress!({ finishedBases: 0, totalBases: 2, current: base(1) })
    options.onBase!(bases[1])
    options.onProgress!({ finishedBases: 1, totalBases: 2, current: base(0) })
    options.onBase!(bases[0])
    options.onProgress!({ finishedBases: 2, totalBases: 2, current: undefined })
    result.resolve(bases)
    await settle()
    const totalBases = 2
    expect(told.map(([, update]) => update)).toEqual([
      { state: 'measuring', finishedBases: 0, totalBases, current: base(1), bases: [] },
      { state: 'measuring', finishedBases: 1, totalBases, current: base(0), bases: [bases[1]] },
      { state: 'measuring', finishedBases: 2, totalBases, current: undefined, bases: [bases[0]] },
      { state: 'complete', finishedBases: 2, totalBases, bases: [] },
    ])
  })

  test('stops measuring once the demo wants no more, and says what there is', async () => {
    mining.handle('demo', FILE, { want: 'measured' })
    mining.handle('demo', FILE, { want: 'nothing' })
    expect(calls[0].options.signal!.aborted).toBe(true)
    calls[0].options.onProgress!({ finishedBases: 1, totalBases: 2, current: undefined })
    calls[1].result.resolve([base(0, ALL_RACES), base(1)])
    await settle()
    expect(told.map(([, update]) => [update.state, update.finishedBases])).toEqual([
      ['incomplete', 1],
    ])
    expect(errors).toEqual([])
  })

  test('stops with the demo, but not with another game', async () => {
    mining.handle('demo', FILE, { want: 'measured' })
    mining.stop('another game')
    expect(calls[0].options.signal!.aborted).toBe(false)
    mining.stop('demo')
    expect(calls[0].options.signal!.aborted).toBe(true)
    await settle()
    expect(told).toEqual([])
    expect(errors).toEqual([])
  })

  test('tells the demo when its map cannot be measured', async () => {
    mining.handle('demo', FILE, { want: 'measured' })
    calls[0].result.reject(new NotMeleeMapError('only melee maps'))
    await settle()
    expect(told.map(([, update]) => update.state)).toEqual(['failed'])
    expect(errors).toEqual([])

    mining.handle('demo', FILE, { want: 'measured' })
    calls[1].result.reject(new Error('crashed'))
    await settle()
    expect(told.map(([, update]) => update.state)).toEqual(['failed', 'failed'])
    expect(errors).toHaveLength(1)
  })
})

describe('app/mining-rates/demo-mining/readDemoMiningRequest', () => {
  test('reads what a demo can ask', () => {
    const first = { townHall: [3808, 208], race: 't' }
    expect(readDemoMiningRequest({ want: 'saved' })).toEqual({ want: 'saved' })
    expect(readDemoMiningRequest({ want: 'nothing' })).toEqual({ want: 'nothing' })
    expect(readDemoMiningRequest({ want: 'measured', first })).toEqual({ want: 'measured', first })
  })

  test('measures in any order if where to start is not valid', () => {
    for (const first of [undefined, null, { townHall: [1], race: 't' }, { townHall: [1, 2] }]) {
      expect(readDemoMiningRequest({ want: 'measured', first })).toEqual({ want: 'measured' })
    }
  })

  test('refuses anything else', () => {
    for (const payload of [undefined, null, {}, { want: 'everything' }]) {
      expect(readDemoMiningRequest(payload)).toBeUndefined()
    }
  })
})
