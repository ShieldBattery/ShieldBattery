import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { LocalMapFileRead } from '../../common/map-library'
import { DemoMapCopies } from './demo-map-copies'
import { hashMapBytes } from './map-summary'

describe('app/map-library/demo-map-copies/DemoMapCopies', () => {
  let tempDir: string
  let copiesDir: string
  let filePath: string
  let copies: DemoMapCopies

  beforeEach(async () => {
    tempDir = await mkdtemp(path.join(tmpdir(), 'sb-demo-map-copies-'))
    copiesDir = path.join(tempDir, 'copies')
    filePath = path.join(tempDir, '(4)이름이 아주 긴 지도 파일입니다 정말로 길어요 그렇죠.SCX')
    copies = new DemoMapCopies(copiesDir, { verbose: () => {} })
    await writeFile(filePath, 'first save')
  })

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true, maxRetries: 5 })
  })

  async function readMap(readPath: string): Promise<LocalMapFileRead> {
    const hash = hashMapBytes(readPath, await readFile(readPath))
    return { status: 'read', file: { path: readPath, hash, format: 'scx' } as any }
  }

  async function copy(readMapFile = readMap) {
    const read = await copies.copy(filePath, readMapFile)
    if (read.status !== 'read') {
      throw new Error(`the file was ${read.status}`)
    }
    return copies.getPath(read.file.hash, read.file.format)
  }

  test('copies the file under a short name, which later saves leave alone', async () => {
    const copyPath = await copy()
    expect(path.basename(copyPath)).toBe('map.scx')

    await writeFile(filePath, 'second save')
    expect(await readFile(copyPath, 'utf8')).toBe('first save')
  })

  test('keeps only the last copy', async () => {
    for (let i = 0; i < 10; i++) {
      await writeFile(filePath, `save ${i}`)
      await copy()
    }
    expect(await readdir(copiesDir)).toHaveLength(1)
    expect(await readFile(await copy(), 'utf8')).toBe('save 9')
  })

  test('keeps the copy a running demo needs as well, until another one is needed', async () => {
    const first = await copy()
    copies.keep(path.basename(path.dirname(first)))
    await writeFile(filePath, 'second save')
    await copy()
    await writeFile(filePath, 'third save')
    const third = await copy()
    expect(await readdir(copiesDir)).toHaveLength(2)
    expect(await readFile(first, 'utf8')).toBe('first save')
    expect(await readFile(third, 'utf8')).toBe('third save')

    copies.keep(path.basename(path.dirname(third)))
    await copy()
    expect(await readdir(copiesDir)).toHaveLength(1)
  })

  test('replaces a copy whose contents were changed', async () => {
    const copyPath = await copy()
    await writeFile(copyPath, 'something else')
    expect(await copy()).toBe(copyPath)
    expect(await readFile(copyPath, 'utf8')).toBe('first save')
  })

  test('reads a file again that was saved before it was copied', async () => {
    const readMapFile = vi.fn(readMap).mockImplementationOnce(async readPath => {
      const read = await readMap(readPath)
      await writeFile(filePath, 'second save')
      return read
    })
    expect(await readFile(await copy(readMapFile), 'utf8')).toBe('second save')
    expect(readMapFile).toHaveBeenCalledTimes(2)
    expect(await readdir(copiesDir)).toHaveLength(1)
  })

  test('copies nothing of a file that could not be read', async () => {
    const copyPath = await copy()
    expect(await copies.copy(filePath, async () => ({ status: 'missing' }))).toEqual({
      status: 'missing',
    })
    // The game last started may still be loading it
    expect(await readFile(copyPath, 'utf8')).toBe('first save')
  })
})
