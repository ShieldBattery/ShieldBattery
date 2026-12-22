import { beforeEach, expect, test, vi } from 'vitest'
import { makeSbMapId } from '../../common/maps'
import { fetchBatchMapInfo } from './action-creators'
import { downloadMapFile } from './map-tile-source'

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock('../../common/ipc', () => ({
  TypedIpcRenderer: class {
    invoke = invoke
  },
}))
vi.mock('./action-creators', () => ({ batchGetMapInfo: vi.fn(), fetchBatchMapInfo: vi.fn() }))

const MAP = makeSbMapId('map')

beforeEach(() => {
  invoke.mockReset()
  vi.mocked(fetchBatchMapInfo)
    .mockReset()
    .mockResolvedValue({ maps: [{ id: MAP, mapUrl: 'fresh' }] } as any)
})

test('maps/map-tile-source/downloadMapFile uses the URL it was given while that works', async () => {
  invoke.mockResolvedValue('downloaded')
  await downloadMapFile(MAP, 'hash', 'scx', 'stored')
  expect(invoke.mock.calls).toEqual([['mapStoreDownloadMap', 'hash', 'scx', 'stored']])
  expect(fetchBatchMapInfo).not.toHaveBeenCalled()
})

test('maps/map-tile-source/downloadMapFile gets a new URL once the stored one expired', async () => {
  invoke.mockResolvedValueOnce('urlRejected').mockResolvedValueOnce('downloaded')
  await downloadMapFile(MAP, 'hash', 'scx', 'stored')
  expect(invoke).toHaveBeenLastCalledWith('mapStoreDownloadMap', 'hash', 'scx', 'fresh')
})

test('maps/map-tile-source/downloadMapFile fails if the new URL is rejected too', async () => {
  invoke.mockResolvedValue('urlRejected')
  await expect(downloadMapFile(MAP, 'hash', 'scx', 'stored')).rejects.toThrow('rejected')
  expect(invoke).toHaveBeenCalledTimes(2)
})
