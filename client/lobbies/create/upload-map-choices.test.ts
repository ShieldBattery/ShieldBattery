import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { GameType } from '../../../common/games/game-type'
import { LocalMapFileDetails, LocalMapKind } from '../../../common/map-library'
import { makeSbMapId, MapInfoJson, Tileset } from '../../../common/maps'
import { UploadedMap } from '../../maps/actions'
import { uploadRetryDelay } from '../../maps/map-uploads'
import {
  MapChoiceUploadError,
  MapChoiceUploadProgress,
  toUploadedSetup,
  uploadedMapId,
  uploadMapChoices,
} from './upload-map-choices'

vi.mock('../../maps/map-uploads', () => ({ uploadRetryDelay: vi.fn() }))

const SERVER_MAP = makeSbMapId('server-map')

function localFile(
  name: string,
  { hash = `hash of ${name}`, slots = 4 }: { hash?: string; slots?: number } = {},
): LocalMapFileDetails {
  return {
    path: `C:\\maps\\${name}.scx`,
    fileName: `${name}.scx`,
    hash,
    map: { name, kind: LocalMapKind.Melee, slots, umsSlots: slots, tileset: Tileset.Jungle },
  } as LocalMapFileDetails
}

function uploadedMap(
  path: string,
  map: { hash?: string; kind?: 'ums' | 'melee'; slots?: number } = {},
): UploadedMap {
  const { hash, kind = 'melee', slots = 4 } = map
  return {
    map: {
      id: makeSbMapId(`id of ${path}`),
      hash,
      kind,
      mapData: { slots, umsSlots: slots },
    } as MapInfoJson,
    libraryMapIds: [],
    users: [],
  }
}

describe('client/lobbies/create/upload-map-choices/uploadMapChoices', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.mocked(uploadRetryDelay).mockReturnValue(undefined)
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  const { signal } = new AbortController()
  const onProgress = () => {}

  test('uploads nothing when the server has every map', async () => {
    const upload = vi.fn()

    const uploaded = await uploadMapChoices([SERVER_MAP, SERVER_MAP], {
      upload,
      onProgress,
      signal,
    })

    expect(uploaded.size).toBe(0)
    expect(upload).not.toHaveBeenCalled()
  })

  test('uploads each file once, one after the other in the order of the maps', async () => {
    const [a, b] = [localFile('a'), localFile('b')]
    const events: string[] = []
    const upload = async (path: string) => {
      events.push(`start ${path}`)
      await Promise.resolve()
      events.push(`end ${path}`)
      return uploadedMap(path)
    }

    const uploaded = await uploadMapChoices([b, SERVER_MAP, a, b], { upload, onProgress, signal })

    expect(events).toEqual([`start ${b.path}`, `end ${b.path}`, `start ${a.path}`, `end ${a.path}`])
    expect(uploadedMapId(a, uploaded)).toBe(`id of ${a.path}`)
    expect(uploadedMapId(b, uploaded)).toBe(`id of ${b.path}`)
    expect(uploadedMapId(SERVER_MAP, uploaded)).toBe(SERVER_MAP)
  })

  test('says how far it is', async () => {
    const [a, b] = [localFile('a'), localFile('b')]
    const progress: MapChoiceUploadProgress[] = []

    await uploadMapChoices([a, b], {
      upload: async (path, onUploadProgress) => {
        onUploadProgress(0.5)
        return uploadedMap(path)
      },
      onProgress: p => progress.push(p),
      signal,
    })

    expect(progress).toEqual([
      { file: a, number: 1, total: 2 },
      { file: a, number: 1, total: 2, fraction: 0.5 },
      { file: b, number: 2, total: 2 },
      { file: b, number: 2, total: 2, fraction: 0.5 },
    ])
  })

  test('stops at the first file that fails, naming it', async () => {
    const [a, b, c] = [localFile('a'), localFile('b'), localFile('c')]
    const cause = new Error('no such file')
    const upload = vi.fn(async (path: string) => {
      if (path === b.path) {
        throw cause
      }
      return uploadedMap(path)
    })

    const err = await uploadMapChoices([a, b, c], { upload, onProgress, signal }).catch(e => e)

    expect(err).toBeInstanceOf(MapChoiceUploadError)
    expect(err.fileName).toBe('b.scx')
    expect(err.cause).toBe(cause)
    expect(upload.mock.calls.map(([path]) => path)).toEqual([a.path, b.path])
  })

  test('waits as long as the server asks when it limits uploads, then tries again', async () => {
    const a = localFile('a')
    vi.mocked(uploadRetryDelay).mockReturnValueOnce(5000)
    const upload = vi
      .fn()
      .mockRejectedValueOnce(new Error('too many uploads'))
      .mockResolvedValueOnce(uploadedMap(a.path))

    const result = uploadMapChoices([a], { upload, onProgress, signal })
    await vi.advanceTimersByTimeAsync(4999)
    expect(upload).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)

    expect((await result).size).toBe(1)
    expect(upload).toHaveBeenCalledTimes(2)
  })

  test('starts no more uploads once aborted, and never says it is done', async () => {
    const [a, b] = [localFile('a'), localFile('b')]
    const controller = new AbortController()
    const upload = vi.fn(async (path: string) => {
      controller.abort()
      return uploadedMap(path)
    })
    const options = { upload, onProgress, signal: controller.signal }

    await expect(uploadMapChoices([a, b], options)).rejects.toBe(controller.signal.reason)
    expect(upload).toHaveBeenCalledTimes(1)

    const lastFileController = new AbortController()
    await expect(
      uploadMapChoices([a], {
        upload: async path => {
          lastFileController.abort()
          return uploadedMap(path)
        },
        onProgress,
        signal: lastFileController.signal,
      }),
    ).rejects.toBe(lastFileController.signal.reason)
  })
})

describe('client/lobbies/create/upload-map-choices/toUploadedSetup', () => {
  test('keeps the setup of a map the server had', () => {
    const setup = { map: SERVER_MAP, gameType: GameType.TopVsBottom, gameSubType: 2 }
    expect(toUploadedSetup(setup, new Map())).toEqual(setup)
  })

  test('keeps the setup when the uploaded file is the one it was made for', () => {
    const file = localFile('a')
    expect(
      toUploadedSetup(
        { map: file, gameType: GameType.TopVsBottom, gameSubType: 1 },
        new Map([[file.path, uploadedMap(file.path, { hash: file.hash })]]),
      ),
    ).toEqual({ map: `id of ${file.path}`, gameType: GameType.TopVsBottom, gameSubType: 1 })
  })

  test('fits the setup to a newer save with fewer slots', () => {
    const file = localFile('a', { slots: 8 })
    expect(
      toUploadedSetup(
        { map: file, gameType: GameType.TopVsBottom, gameSubType: 4 },
        new Map([[file.path, uploadedMap(file.path, { hash: 'newer', slots: 4 })]]),
      ),
    ).toEqual({ map: `id of ${file.path}`, gameType: GameType.TopVsBottom, gameSubType: 2 })
  })

  test('plays a newer save that became a UMS map with its own settings', () => {
    const file = localFile('a')
    expect(
      toUploadedSetup(
        { map: file, gameType: GameType.Melee, gameSubType: 0 },
        new Map([[file.path, uploadedMap(file.path, { hash: 'newer', kind: 'ums' })]]),
      ).gameType,
    ).toBe(GameType.UseMapSettings)
  })
})
