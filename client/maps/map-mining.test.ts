import { createStore } from 'jotai'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { makeSbMapId } from '../../common/maps'
import { externalShowSnackbar } from '../snackbars/snackbar-controller-registry'
import { fetchBatchMapInfo } from './action-creators'
import {
  measurePublishedMap,
  onMapMeasuring,
  startMeasuringMap,
  stopMeasuringMap,
} from './map-mining'
import { downloadMapFile } from './map-tile-source'

const { send } = vi.hoisted(() => ({ send: vi.fn() }))
vi.mock('../../common/ipc', () => ({
  TypedIpcRenderer: class {
    send = send
  },
}))
vi.mock('../jotai-store', () => ({ jotaiStore: createStore() }))
vi.mock('../logging/logger', () => ({ default: { warning: vi.fn() } }))
vi.mock('../snackbars/snackbar-controller-registry', () => ({ externalShowSnackbar: vi.fn() }))
vi.mock('./action-creators', () => ({ fetchBatchMapInfo: vi.fn() }))
vi.mock('./map-tile-source', () => ({ downloadMapFile: vi.fn() }))

const MAP = makeSbMapId('map')
const HASH = 'abc'

describe('client/maps/map-mining', () => {
  const settled = () => new Promise(resolve => setTimeout(resolve, 0))

  function messages() {
    return vi.mocked(externalShowSnackbar).mock.calls.map(([message]) => message)
  }

  function serveMap(kind: 'melee' | 'ums') {
    vi.mocked(fetchBatchMapInfo).mockResolvedValue({
      maps: [{ id: MAP, hash: HASH, kind, mapUrl: 'url', mapData: { format: 'scx' } }],
    } as any)
  }

  beforeEach(() => {
    vi.stubGlobal('IS_ELECTRON', true)
    stopMeasuringMap(HASH)
    send.mockReset()
    vi.mocked(externalShowSnackbar).mockReset()
    vi.mocked(downloadMapFile).mockReset().mockResolvedValue(undefined)
    serveMap('melee')
  })

  test('has what is missing of a published map measured', async () => {
    measurePublishedMap(MAP)
    await settled()
    expect(downloadMapFile).toHaveBeenCalledWith(MAP, HASH, 'scx', 'url')
    expect(send.mock.calls).toEqual([['miningRatesMeasure', HASH, 'scx', 'missing']])
    expect(messages()).toEqual([])
  })

  test('does not have published UMS maps measured', async () => {
    serveMap('ums')
    measurePublishedMap(MAP)
    await settled()
    expect(downloadMapFile).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
  })

  test('does nothing with published maps outside the app', async () => {
    vi.stubGlobal('IS_ELECTRON', false)
    vi.mocked(fetchBatchMapInfo).mockClear()
    measurePublishedMap(MAP)
    await settled()
    expect(fetchBatchMapInfo).not.toHaveBeenCalled()
  })

  test('says when measuring for staff starts and ends', async () => {
    startMeasuringMap(MAP, HASH, 'Python')
    await settled()
    expect(send.mock.calls).toEqual([['miningRatesMeasure', HASH, 'scx', 'anew']])
    onMapMeasuring(HASH, { state: 'measuring', finishedBases: 1, totalBases: 12 })
    expect(messages()).toEqual(['Measuring mining on Python'])
    onMapMeasuring(HASH, { state: 'done' })
    expect(messages()).toEqual(['Measuring mining on Python', 'Measured mining on Python'])
  })

  test('says when measuring for staff fails', async () => {
    vi.mocked(downloadMapFile).mockRejectedValue(new Error('offline'))
    startMeasuringMap(MAP, HASH, 'Python')
    await settled()
    expect(send).not.toHaveBeenCalled()
    expect(messages().at(-1)).toBe("Couldn't measure mining on Python")
  })

  test('does not start once it is stopped', async () => {
    startMeasuringMap(MAP, HASH, 'Python')
    stopMeasuringMap(HASH)
    await settled()
    expect(send.mock.calls).toEqual([['miningRatesStopMeasuring', HASH]])
    onMapMeasuring(HASH, { state: 'stopped' })
    expect(messages().at(-1)).toBe('Stopped measuring mining on Python')
  })
})
