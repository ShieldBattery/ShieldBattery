import { beforeEach, describe, expect, test } from 'vitest'
import createDeferred, { Deferred } from '../../common/async/deferred'
import {
  DemoGasSpotsRequest,
  DemoGasSpotsUpdate,
  DemoMiningRequest,
  DemoMiningUpdate,
  GasSpots,
  MeasuredMiningBase,
  RaceMining,
} from '../../common/mining-rates'
import {
  DemoedFile,
  DemoMining,
  readDemoGasSpotsRequest,
  readDemoMiningRequest,
} from './demo-mining'
import {
  FindGasSpotsOptions,
  MeasureMapOptions,
  MeasureProgress,
  NotMeleeMapError,
} from './mining-measurer'

const MAP_PATH = 'C:\\demo-maps\\abc\\map.scx'
const FILE: DemoedFile = { path: MAP_PATH, hash: 'abc', source: 'C:\\Maps\\map.scx' }
const SAVED_FILE: DemoedFile = { ...FILE, path: 'C:\\demo-maps\\def\\map.scx', hash: 'def' }
const RATES: RaceMining = { patches: [], geysers: [] }
const ALL_RACES = { p: RATES, t: RATES, z: RATES }

function base(n: number, races: MeasuredMiningBase['races'] = {}): MeasuredMiningBase {
  return { key: `base${n}`, townHall: [n * 100, 50], minerals: [], geysers: [], races }
}

interface Call {
  kind: 'measure' | 'lookUp'
  file: DemoedFile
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
  let searches: Array<{ options: FindGasSpotsOptions; result: Deferred<GasSpots> }>
  let toldGasSpots: Array<[gameId: string, update: DemoGasSpotsUpdate]>
  let errors: string[]
  let mining: DemoMining
  let lastId: number

  beforeEach(() => {
    calls = []
    told = []
    searches = []
    toldGasSpots = []
    errors = []
    lastId = 0
    const call = (kind: Call['kind'], file: DemoedFile, options: MeasureMapOptions = {}) => {
      const result = createDeferred<MeasuredMiningBase[]>()
      options.signal?.addEventListener('abort', () => result.reject(options.signal!.reason))
      calls.push({ kind, file, options, result })
      return result
    }
    mining = new DemoMining({
      measurer: {
        measure: (file, options) => call('measure', file, options),
        lookUp: (file, options) => call('lookUp', file, options),
        findGasSpots: (_, options) => {
          const result = createDeferred<GasSpots>()
          options.signal!.addEventListener('abort', () => result.reject(options.signal!.reason))
          searches.push({ options, result })
          return result
        },
      },
      tell: (gameId, update) => told.push([gameId, update]),
      tellGasSpots: (gameId, update) => toldGasSpots.push([gameId, update]),
      logger: { verbose: () => {}, error: message => errors.push(message) },
    })
  })

  function ask(
    want: DemoMiningRequest['want'],
    rest: Partial<DemoMiningRequest> = {},
    { gameId = 'demo', file = FILE }: { gameId?: string; file?: DemoedFile } = {},
  ): Call {
    lastId += 1
    mining.handle(gameId, file, { id: lastId, mapPath: file.path, want, ...rest })
    return calls.at(-1)!
  }

  function progress(
    call: Call,
    bases: MeasuredMiningBase[],
    finishedBases: number,
    rest: Partial<MeasureProgress> = {},
  ) {
    call.options.onProgress!({ bases, finishedBases, measured: [], measuring: [], ...rest })
  }

  test('tells what was measured before, and whether anything is missing', () => {
    const bases = [base(0, ALL_RACES), base(1, { t: RATES })]
    const call = ask('saved', { race: 't' })
    expect(call).toMatchObject({ kind: 'measure', options: { what: 'again', race: 't' } })
    progress(call, bases, 1)
    expect(told).toEqual([
      [
        'demo',
        {
          request: 1,
          state: 'incomplete',
          finishedBases: 1,
          totalBases: 2,
          measuring: [],
          bases,
          areAllBases: true,
        },
      ],
    ])

    progress(ask('saved', { race: 'z' }), [bases[0]], 1)
    expect(told[1][1]).toMatchObject({ request: 2, state: 'complete' })
  })

  test('tells of each base as it is measured', () => {
    const call = ask('measured', { first: [100, 50], race: 'z' })
    expect(call.options).toMatchObject({ what: 'everything', first: [100, 50], race: 'z' })

    const unmeasured = [base(0), base(1)]
    const bases = [base(0, ALL_RACES), base(1, ALL_RACES)]
    progress(call, unmeasured, 0, { measuring: [unmeasured[1]] })
    progress(call, [unmeasured[0], bases[1]], 1, {
      measured: [bases[1]],
      measuring: [unmeasured[0]],
    })
    progress(call, bases, 2, { measured: [bases[0]] })
    const common = { request: 1, totalBases: 2 }
    expect(told.map(([, update]) => update)).toEqual([
      {
        ...common,
        state: 'measuring',
        finishedBases: 0,
        measuring: [[100, 50]],
        bases: unmeasured,
        areAllBases: true,
      },
      {
        ...common,
        state: 'measuring',
        finishedBases: 1,
        measuring: [[0, 50]],
        bases: [bases[1]],
        areAllBases: false,
      },
      {
        ...common,
        state: 'complete',
        finishedBases: 2,
        measuring: [],
        bases: [bases[0]],
        areAllBases: false,
      },
    ])
  })

  test('stops measuring once the demo wants no more', async () => {
    const call = ask('measured')
    ask('nothing')
    expect(call.options.signal!.aborted).toBe(true)
    progress(call, [base(0)], 1)
    await settle()
    expect(calls).toHaveLength(1)
    expect(told).toEqual([])
    expect(errors).toEqual([])
  })

  describe('when something on the map changed', () => {
    const standing = { gone: [], added: [[109, 400, 400]], townHalls: [] } as const
    const bases = [base(0, ALL_RACES), base(1)]

    test('goes on with what it measures if that made no difference to a base', async () => {
      const call = ask('measured')
      progress(call, bases, 1, { measuring: [bases[1]] })
      const compare = ask('measured', { standing })
      expect(compare).toMatchObject({ kind: 'lookUp', options: { demoed: { standing } } })
      progress(call, bases, 1, { measuring: [bases[1]] })
      compare.result.resolve([base(0), base(1)])
      await settle()
      expect(call.options.signal!.aborted).toBe(false)
      expect(calls).toHaveLength(2)
      expect(told.map(([, u]) => [u.request, u.areAllBases, u.bases.length])).toEqual([
        [1, true, 2],
        [1, false, 0],
        [2, true, 2],
      ])
    })

    test('starts over if it did', async () => {
      const call = ask('measured')
      progress(call, bases, 1)
      ask('measured', { standing }).result.resolve([base(0), { ...base(1), key: 'changed' }])
      await settle()
      expect(call.options.signal!.aborted).toBe(true)
      expect(calls).toHaveLength(3)
      expect(calls[2]).toMatchObject({ kind: 'measure', options: { demoed: { standing } } })
      // It has what the demo's changed bases were measured with before
      expect(calls[2].options.demoed!.known).toBe(call.options.demoed!.known)
    })

    test('only goes by the last change', async () => {
      const call = ask('measured')
      progress(call, bases, 1)
      const first = ask('measured', { standing })
      const second = ask('measured')
      expect(first.options.signal!.aborted).toBe(true)
      second.result.resolve(bases)
      await settle()
      expect(calls).toHaveLength(3)
      expect(told.at(-1)![1].request).toBe(3)
    })

    test('starts over for another race, or if it could not measure', async () => {
      progress(ask('saved', { race: 't' }), bases, 1)
      expect(ask('saved', { race: 'z' }).kind).toBe('measure')
      calls[1].result.reject(new Error('crashed'))
      await settle()
      expect(ask('saved', { race: 'z', standing }).kind).toBe('measure')
    })
  })

  test('knows what a demo had before its map file was saved', () => {
    const measured = base(0, ALL_RACES)
    const first = ask('saved')
    progress(first, [measured, { ...base(1, ALL_RACES), isChanged: true }], 2)
    expect(first.options.demoed!.known.earlier).toEqual([])

    const saved = ask('saved', {}, { file: SAVED_FILE })
    expect(saved).toMatchObject({ kind: 'measure', file: SAVED_FILE })
    expect(saved.options.demoed!.known.earlier).toEqual([measured])
  })

  test('hands what a demo knew to the one that replaces it, and to no other', () => {
    const replacement = { gameId: 'replacement', file: SAVED_FILE }
    const isHandedOn = (isReplaced: boolean, next: { gameId: string; file: DemoedFile }) => {
      const call = ask('saved')
      progress(call, [base(0, ALL_RACES)], 1)
      if (isReplaced) {
        mining.willBeReplaced('demo')
      }
      mining.stop('demo')
      const { known } = ask('saved', {}, next).options.demoed!
      mining.stop(next.gameId)
      return known === call.options.demoed!.known
    }
    expect(isHandedOn(true, replacement)).toBe(true)
    expect(isHandedOn(false, replacement)).toBe(false)
    const otherFile = { ...SAVED_FILE, source: 'C:\\Maps\\other.scx' }
    expect(isHandedOn(true, { ...replacement, file: otherFile })).toBe(false)
  })

  test('stops with the demo, but not with another game', async () => {
    const call = ask('measured')
    mining.stop('another game')
    expect(call.options.signal!.aborted).toBe(false)
    mining.stop('demo')
    expect(call.options.signal!.aborted).toBe(true)
    await settle()
    expect(told).toEqual([])
    expect(errors).toEqual([])
  })

  test('tells the demo when its map cannot be measured', async () => {
    ask('measured').result.reject(new NotMeleeMapError('only melee maps'))
    await settle()
    expect(told.map(([, update]) => update.state)).toEqual(['failed'])
    expect(errors).toEqual([])

    ask('measured').result.reject(new Error('crashed'))
    await settle()
    expect(told.map(([, update]) => update.state)).toEqual(['failed', 'failed'])
    expect(errors).toHaveLength(1)
  })

  describe('when asked about a geyser', () => {
    const FOUND: GasSpots = { building: 156, spots: [{ position: [80, 64], perMinute: 306 }] }

    function askAbout(geyser: DemoGasSpotsRequest['geyser']) {
      lastId += 1
      mining.handleGasSpots('demo', FILE, { id: lastId, mapPath: MAP_PATH, geyser, race: 'p' })
      return searches.at(-1)!
    }

    test('tells what it found, without stopping what is measured', async () => {
      const call = ask('measured')
      const { options, result } = askAbout([64, 32])
      expect(options).toMatchObject({ geyser: [64, 32], race: 'p' })
      result.resolve(FOUND)
      await settle()
      expect(toldGasSpots).toEqual([['demo', { request: 2, ...FOUND }]])
      expect(call.options.signal!.aborted).toBe(false)
    })

    test('only goes on with the last geyser, and stops with the mining or the demo', async () => {
      const first = askAbout([64, 32])
      const second = askAbout([640, 32])
      expect(first.options.signal!.aborted).toBe(true)
      expect(second.options.signal!.aborted).toBe(false)
      mining.stop('another game')
      expect(second.options.signal!.aborted).toBe(false)
      ask('nothing')
      expect(second.options.signal!.aborted).toBe(true)

      const third = askAbout([64, 32])
      mining.stop('demo')
      expect(third.options.signal!.aborted).toBe(true)
      await settle()
      expect(toldGasSpots).toEqual([])
      expect(errors).toEqual([])
    })

    test('tells nothing if it cannot find out', async () => {
      askAbout([64, 32]).result.reject(new Error('no such geyser'))
      await settle()
      expect(toldGasSpots).toEqual([])
      expect(errors).toHaveLength(1)
    })
  })
})

describe('app/mining-rates/demo-mining/readDemoGasSpotsRequest', () => {
  const request = { id: 3, mapPath: MAP_PATH, geyser: [3904, 1888], race: 'p' }
  const standing = { gone: [], added: [[156, 3808, 1824]], townHalls: [] }

  test('reads what a demo can ask', () => {
    expect(readDemoGasSpotsRequest(request)).toEqual(request)
    expect(readDemoGasSpotsRequest({ ...request, standing })).toEqual({ ...request, standing })
  })

  test('refuses anything else', () => {
    for (const payload of [
      undefined,
      null,
      {},
      { ...request, id: 'a' },
      { ...request, mapPath: undefined },
      { ...request, geyser: [1, -2] },
      { ...request, race: 'r' },
      { ...request, standing: { gone: [] } },
    ]) {
      expect(readDemoGasSpotsRequest(payload)).toBeUndefined()
    }
  })
})

describe('app/mining-rates/demo-mining/readDemoMiningRequest', () => {
  const ASKED = { id: 3, mapPath: MAP_PATH }

  test('reads what a demo can ask', () => {
    const standing = { gone: [[176, 64, 80]], added: [], townHalls: [[106, 288, 208]] }
    for (const request of [
      { ...ASKED, want: 'saved' },
      { ...ASKED, want: 'nothing' },
      { ...ASKED, want: 'measured', first: [3808, 208], race: 't', standing },
    ]) {
      expect(readDemoMiningRequest(request)).toEqual(request)
    }
  })

  test('measures in any order if where to start is not valid', () => {
    const request = { ...ASKED, want: 'measured' }
    for (const first of [undefined, null, [1], [1, -2], ['1', 2]]) {
      expect(readDemoMiningRequest({ ...request, first, race: 'r' })).toEqual(request)
    }
  })

  test('refuses anything else', () => {
    const request = { ...ASKED, want: 'saved' }
    const empty = { gone: [], added: [], townHalls: [] }
    for (const payload of [
      undefined,
      null,
      {},
      { want: 'saved' },
      { ...request, want: 'everything' },
      { ...request, mapPath: undefined },
      { ...request, standing: { gone: [] } },
      { ...request, standing: { ...empty, added: [[1, 2]] } },
      { ...request, standing: { ...empty, added: [[228, 2, 3]] } },
      { ...request, standing: { ...empty, added: [[1, 2, 70000]] } },
    ]) {
      expect(readDemoMiningRequest(payload)).toBeUndefined()
    }
  })
})
