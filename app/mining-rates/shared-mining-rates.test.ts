import { afterEach, beforeEach, describe, expect, Mock, test, vi } from 'vitest'
import createDeferred from '../../common/async/deferred'
import {
  LookUpMiningRatesResponse,
  MeasuredMiningBase,
  RaceMining,
  SendMiningRatesResponse,
} from '../../common/mining-rates'
import { LOOK_UP_TIMEOUT_MS, MiningRatesServer, SharedMiningRates } from './shared-mining-rates'

const HASH = 'abc'
const OURS: RaceMining = { patches: [], geysers: [] }
const THEIRS: RaceMining = { patches: [{ position: [600, 200] }], geysers: [] }

function base(n: number, races: MeasuredMiningBase['races'] = {}): MeasuredMiningBase {
  return { key: `base${n}`, townHall: [n * 100, 50], minerals: [], geysers: [], races }
}

function known(
  n: number,
  races: LookUpMiningRatesResponse['bases'][number]['races'],
  rates: MeasuredMiningBase['races'] = {},
) {
  return { key: `base${n}`, races, rates }
}

const KEPT: SendMiningRatesResponse = { outcomes: { t: 'kept', p: 'kept', z: 'kept' } }

describe('app/mining-rates/shared-mining-rates/SharedMiningRates', () => {
  let server: {
    lookUp: Mock<MiningRatesServer['lookUp']>
    send: Mock<MiningRatesServer['send']>
  }
  let errors: string[]
  let shared: SharedMiningRates

  beforeEach(() => {
    vi.useFakeTimers()
    server = { lookUp: vi.fn(), send: vi.fn(async () => KEPT) }
    errors = []
    shared = new SharedMiningRates({
      server,
      logger: { verbose: () => {}, warning: () => {}, error: message => errors.push(message) },
    })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  /** What was sent, as the place of each base's town hall with the races. */
  function sent() {
    return server.send.mock.calls.map(
      ([{ townHall, races }]) => `${townHall[0]} ${Object.keys(races).join('')}`,
    )
  }

  test('gets what others measured, and sends what they did not', async () => {
    server.lookUp.mockResolvedValue({
      takesRates: true,
      bases: [known(0, ['t', 'p'], { p: THEIRS }), known(1, [])],
    })
    await shared.exchange(HASH, 1, [base(0, { t: OURS, z: OURS }), base(1)])
    expect(server.lookUp).toHaveBeenCalledExactlyOnceWith({
      mapHash: HASH,
      resultsVersion: 1,
      bases: [
        { key: 'base0', have: expect.toSatisfy((x: string[]) => x.toSorted().join('') === 'tz') },
        { key: 'base1', have: [] },
      ],
    })
    expect(shared.get('base0')).toEqual({ p: THEIRS })
    expect(shared.get('base1')).toEqual({})

    await vi.advanceTimersByTimeAsync(0)
    expect(server.send).toHaveBeenCalledExactlyOnceWith({
      mapHash: HASH,
      resultsVersion: 1,
      townHall: [0, 50],
      races: { z: OURS },
    })
  })

  test('asks about a file once', async () => {
    server.lookUp.mockResolvedValue({ takesRates: false, bases: [] })
    const first = shared.exchange(HASH, 1, [base(0)])
    // Whoever asks in the meantime has to wait for the same answer
    expect(shared.exchange(HASH, 1, [base(0)])).toBe(first)
    await first
    expect(shared.exchange(HASH, 1, [base(0)])).toBeUndefined()
    await shared.exchange('another', 1, [base(0)])
    expect(server.lookUp).toHaveBeenCalledTimes(2)
  })

  test('sends nothing of a file the server does not have, until it does', async () => {
    server.lookUp.mockResolvedValue({ takesRates: false, bases: [known(0, [])] })
    await shared.exchange(HASH, 1, [base(0, { t: OURS })])
    shared.add(HASH, base(0), { p: OURS })
    await vi.advanceTimersByTimeAsync(0)
    expect(server.send).not.toHaveBeenCalled()

    server.lookUp.mockResolvedValue({ takesRates: true, bases: [known(0, [])] })
    shared.forget(HASH)
    await shared.exchange(HASH, 1, [base(0, { t: OURS, p: OURS })])
    await vi.advanceTimersByTimeAsync(0)
    expect(server.send).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ townHall: [0, 50], races: { t: OURS, p: OURS } }),
    )
  })

  test('sends one base at a time, with what was measured of it by then', async () => {
    server.lookUp.mockResolvedValue({ takesRates: true, bases: [] })
    await shared.exchange(HASH, 1, [])
    let answer = (_: SendMiningRatesResponse) => {}
    server.send.mockImplementation(() => new Promise(resolve => (answer = resolve)))

    shared.add(HASH, base(0), { t: OURS })
    shared.add(HASH, base(1), { t: OURS })
    shared.add(HASH, base(0), { p: OURS })
    shared.add(HASH, base(1), { p: OURS })
    expect(sent()).toEqual(['0 t'])
    answer(KEPT)
    await vi.advanceTimersByTimeAsync(0)
    expect(sent()).toEqual(['0 t', '100 tp'])
    answer(KEPT)
    await vi.advanceTimersByTimeAsync(0)
    expect(sent()).toEqual(['0 t', '100 tp', '0 p'])
  })

  test('waits for as long as the server wants it to', async () => {
    server.lookUp.mockResolvedValue({ takesRates: true, bases: [] })
    await shared.exchange(HASH, 1, [])
    server.send.mockResolvedValueOnce({ retryAfterMs: 1000 })
    shared.add(HASH, base(0), { t: OURS })
    await vi.advanceTimersByTimeAsync(999)
    expect(sent()).toEqual(['0 t'])
    shared.add(HASH, base(0), { p: OURS })
    await vi.advanceTimersByTimeAsync(1)
    expect(sent()).toEqual(['0 t', '0 tp'])
  })

  test('goes on without a server that does not answer, and asks it again next time', async () => {
    server.lookUp.mockRejectedValueOnce(new Error('offline'))
    await shared.exchange(HASH, 1, [base(0)])
    expect(shared.get('base0')).toBeUndefined()

    server.lookUp.mockReturnValueOnce(new Promise(() => {}))
    let isDone = false
    const slow = shared.exchange(HASH, 1, [base(0)])!.then(() => (isDone = true))
    await vi.advanceTimersByTimeAsync(LOOK_UP_TIMEOUT_MS - 1)
    expect(isDone).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    await slow
    expect(server.lookUp).toHaveBeenCalledTimes(2)
  })

  test('finds what is missing again after something could not be sent', async () => {
    server.lookUp.mockResolvedValue({ takesRates: true, bases: [known(0, []), known(1, [])] })
    server.send.mockRejectedValueOnce(new Error('offline'))
    const bases = [base(0, { t: OURS }), base(1, { t: OURS })]
    await shared.exchange(HASH, 1, bases)
    await vi.advanceTimersByTimeAsync(0)
    expect(sent()).toEqual(['0 t'])

    await shared.exchange(HASH, 1, bases)
    await vi.advanceTimersByTimeAsync(0)
    expect(sent()).toEqual(['0 t', '0 t', '100 t'])
  })

  test('says when the server finds something else', async () => {
    server.lookUp.mockResolvedValue({ takesRates: true, bases: [] })
    await shared.exchange(HASH, 1, [])
    server.send.mockResolvedValue({ outcomes: { t: 'refused', p: 'known' } })
    shared.add(HASH, base(3), { t: OURS, p: OURS })
    await vi.advanceTimersByTimeAsync(0)
    expect(errors).toEqual([expect.stringContaining("'t' at 300, 50 of abc")])
    await expect(shared.isAllTaken(HASH)).resolves.toBe(false)
  })

  describe('isAllTaken', () => {
    async function isAllTaken() {
      const result = shared.isAllTaken(HASH)
      await vi.advanceTimersByTimeAsync(0)
      return result
    }

    test('waits until everything is sent', async () => {
      server.lookUp.mockResolvedValue({ takesRates: true, bases: [] })
      await shared.exchange(HASH, 1, [])
      await expect(isAllTaken()).resolves.toBe(true)

      const sending = createDeferred<SendMiningRatesResponse>()
      server.send.mockReturnValueOnce(sending)
      shared.add(HASH, base(0), { t: OURS })
      let isDone = false
      const result = shared.isAllTaken(HASH).finally(() => (isDone = true))
      await vi.advanceTimersByTimeAsync(0)
      expect(isDone).toBe(false)
      sending.resolve(KEPT)
      await expect(result).resolves.toBe(true)
    })

    test('is false if the server could not be reached', async () => {
      server.lookUp.mockRejectedValueOnce(new Error('offline'))
      await shared.exchange(HASH, 1, [])
      await expect(isAllTaken()).resolves.toBe(false)

      server.lookUp.mockResolvedValue({ takesRates: true, bases: [] })
      await shared.exchange(HASH, 1, [])
      server.send.mockRejectedValueOnce(new Error('offline'))
      shared.add(HASH, base(0), { t: OURS })
      await expect(isAllTaken()).resolves.toBe(false)
    })

    test('is false if the server takes nothing of the map', async () => {
      server.lookUp.mockResolvedValue({ takesRates: false, bases: [] })
      await shared.exchange(HASH, 1, [])
      await expect(isAllTaken()).resolves.toBe(false)
    })
  })
})
