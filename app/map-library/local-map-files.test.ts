import { mkdir, mkdtemp, rename, rm, truncate, unlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { LocalMapDetails, LocalMapKind } from '../../common/map-library'
import { MAX_MAP_FILE_SIZE_BYTES } from '../../common/maps'
import { LocalMapFiles, MapDetailsReader } from './local-map-files'

const WAIT = { timeout: 5000, interval: 20 }

const DETAILS: LocalMapDetails = {
  name: '(2)Test',
  width: 128,
  height: 96,
  tileset: 4,
  kind: LocalMapKind.Melee,
  playerCount: 2,
  isEud: false,
  description: 'A map.',
  slots: 2,
  umsSlots: 2,
  umsForces: [],
  umsContent: false,
  startLocations: [],
}

describe('app/map-library/local-map-files/LocalMapFiles', () => {
  let tempDir: string
  let hash: ReturnType<typeof vi.fn<MapDetailsReader['hash']>>
  let describeMap: ReturnType<typeof vi.fn<MapDetailsReader['describe']>>
  let close: ReturnType<typeof vi.fn<MapDetailsReader['close']>>
  let onFollowedFileChanged: ReturnType<typeof vi.fn<(filePath: string) => void>>
  let files: LocalMapFiles

  beforeEach(async () => {
    tempDir = await mkdtemp(path.join(tmpdir(), 'sb-local-map-files-'))
    hash = vi.fn<MapDetailsReader['hash']>().mockResolvedValue('a'.repeat(64))
    describeMap = vi.fn<MapDetailsReader['describe']>().mockResolvedValue(DETAILS)
    close = vi.fn<MapDetailsReader['close']>().mockResolvedValue(undefined)
    onFollowedFileChanged = vi.fn()
    files = new LocalMapFiles({
      createReader: () => ({ hash, describe: describeMap, close }),
      onFollowedFileChanged,
      logger: { warning: () => {}, verbose: () => {} },
    })
  })

  afterEach(async () => {
    files.follow([])
    await rm(tempDir, { recursive: true, force: true, maxRetries: 5 })
  })

  async function writeMap(name: string, contents = 'map'): Promise<string> {
    const filePath = path.join(tempDir, name)
    await writeFile(filePath, contents)
    return filePath
  }

  test('reads a map file from any folder, which can then be found by its hash', async () => {
    const filePath = await writeMap('Test.SCX')
    await utimes(filePath, 1000, 1000)

    expect(await files.read(filePath)).toEqual({
      status: 'read',
      file: {
        path: filePath,
        folder: tempDir,
        fileName: 'Test.SCX',
        format: 'scx',
        fileMtime: 1_000_000,
        hash: 'a'.repeat(64),
        map: DETAILS,
      },
    })
    expect(hash).toHaveBeenCalledWith(filePath, 3)
    expect(close).toHaveBeenCalledTimes(1)
    expect(files.findPathByHash('a'.repeat(64))).toBe(filePath)
    expect(files.findPathByHash('b'.repeat(64))).toBeUndefined()
  })

  test('only finds a file by the hash of its last save', async () => {
    const filePath = await writeMap('test.scx')
    await files.read(filePath)
    hash.mockResolvedValue('b'.repeat(64))
    await files.read(filePath)

    expect(files.findPathByHash('a'.repeat(64))).toBeUndefined()
    expect(files.findPathByHash('b'.repeat(64))).toBe(filePath)
  })

  test('refuses files that are not maps without reading them', async () => {
    const filePath = await writeMap('notes.txt')
    expect(await files.read(filePath)).toEqual({ status: 'unreadable' })
    expect(await files.read('test.scx')).toEqual({ status: 'unreadable' })
    expect(hash).not.toHaveBeenCalled()
  })

  test('says a file that cannot be parsed as a map is unreadable', async () => {
    const filePath = await writeMap('broken.scx')
    describeMap.mockRejectedValue(new Error('not a map'))
    expect(await files.read(filePath)).toEqual({ status: 'unreadable' })
    expect(files.findPathByHash('a'.repeat(64))).toBeUndefined()
    expect(close).toHaveBeenCalledTimes(1)
  })

  test('tries again when a file is still being saved', async () => {
    const filePath = await writeMap('test.scx')
    hash.mockRejectedValueOnce(new Error('EBUSY'))
    expect(await files.read(filePath)).toMatchObject({ status: 'read' })
    expect(hash).toHaveBeenCalledTimes(2)
  })

  test('says when there is no file, and forgets the one that was there', async () => {
    const filePath = await writeMap('test.scx')
    await files.read(filePath)
    await unlink(filePath)
    expect(await files.read(filePath)).toEqual({ status: 'missing' })
    expect(files.findPathByHash('a'.repeat(64))).toBeUndefined()
  })

  test('reports the followed file being saved in place, replaced and deleted', async () => {
    const filePath = await writeMap('test.scx')
    files.follow([filePath])

    await writeFile(filePath, 'saved')
    await vi.waitFor(() => expect(onFollowedFileChanged).toHaveBeenCalledTimes(1), WAIT)
    expect(onFollowedFileChanged).toHaveBeenCalledWith(filePath)

    await rename(await writeMap('test.tmp', 'replaced'), filePath)
    await vi.waitFor(() => expect(onFollowedFileChanged).toHaveBeenCalledTimes(2), WAIT)

    await unlink(filePath)
    await vi.waitFor(() => expect(onFollowedFileChanged).toHaveBeenCalledTimes(3), WAIT)
  })

  test('does not report other files, or a file that is no longer followed', async () => {
    const filePath = await writeMap('test.scx')
    const otherPath = await writeMap('other.scx')
    files.follow([filePath])
    await writeFile(otherPath, 'saved')
    files.follow([otherPath])
    await writeFile(filePath, 'saved')
    await new Promise(resolve => setTimeout(resolve, 800))
    expect(onFollowedFileChanged.mock.calls.filter(([p]) => p === filePath)).toEqual([])

    files.follow([])
    onFollowedFileChanged.mockClear()
    await writeFile(otherPath, 'saved again')
    await new Promise(resolve => setTimeout(resolve, 800))
    expect(onFollowedFileChanged).not.toHaveBeenCalled()
  })

  test('says a file that is too large to use is too large, without reading it', async () => {
    const filePath = await writeMap('huge.scx')
    await truncate(filePath, MAX_MAP_FILE_SIZE_BYTES + 1)
    expect(await files.read(filePath)).toEqual({ status: 'tooLarge' })
    expect(hash).not.toHaveBeenCalled()
  })

  test('follows several files, and keeps following the ones that stay', async () => {
    const [first, second, third] = [
      await writeMap('first.scx'),
      await writeMap('second.scx'),
      await writeMap('third.scx'),
    ]
    files.follow([first, second])
    await writeFile(first, 'saved')
    await writeFile(second, 'saved')
    // The pending report of the first file has to survive the change of what's followed
    await new Promise(resolve => setTimeout(resolve, 100))
    files.follow([first, third])
    await writeFile(third, 'saved')

    await vi.waitFor(() => expect(onFollowedFileChanged).toHaveBeenCalledTimes(2), WAIT)
    await new Promise(resolve => setTimeout(resolve, 700))
    expect(onFollowedFileChanged.mock.calls.map(([p]) => p).sort()).toEqual([first, third].sort())
  })

  test('reports the folder of the followed file being deleted, once', async () => {
    const folder = path.join(tempDir, 'maps')
    await mkdir(folder)
    const filePath = await writeMap(path.join('maps', 'test.scx'))
    files.follow([filePath])

    await rm(folder, { recursive: true, force: true, maxRetries: 5 })
    await vi.waitFor(() => expect(onFollowedFileChanged).toHaveBeenCalled(), WAIT)
    await new Promise(resolve => setTimeout(resolve, 1200))
    expect(onFollowedFileChanged.mock.calls.length).toBeLessThan(3)
  })
})
