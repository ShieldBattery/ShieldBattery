import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import log from '../logger'
import { readGameFilesAhead, stopReadingGameFilesAhead } from './read-ahead'

vi.mock('../logger', () => ({ default: { verbose: vi.fn(), warning: vi.fn() } }))

const MEGABYTE = 1024 * 1024
const LIST_OF_ONE_MEGABYTE = JSON.stringify({
  files: [{ name: 'data.000', ranges: [[0, MEGABYTE]] }],
})

describe('readGameFilesAhead', () => {
  let root: string
  let starcraft: string
  let archives: string

  beforeEach(async () => {
    vi.mocked(log.verbose).mockClear()
    vi.mocked(log.warning).mockClear()
    root = await mkdtemp(path.join(os.tmpdir(), 'sb-read-ahead-'))
    starcraft = path.join(root, 'StarCraft')
    archives = path.join(starcraft, 'Data', 'data')
    await mkdir(archives, { recursive: true })
  })

  afterEach(async () => {
    await rm(root, { recursive: true })
  })

  async function writeList(contents: string) {
    await writeFile(path.join(root, 'starcraft-read-ahead.json'), contents)
  }

  it('does nothing before a launch has left a list', async () => {
    await readGameFilesAhead(starcraft, root)
    expect(log.warning).not.toHaveBeenCalled()
  })

  it('reads the listed ranges, past missing files and up to the end of short ones', async () => {
    await writeFile(path.join(archives, 'data.001'), Buffer.alloc(3 * MEGABYTE))
    await writeList(
      JSON.stringify({
        files: [
          { name: 'data.000', ranges: [[0, MEGABYTE]] },
          {
            name: 'data.001',
            ranges: [
              [10, 10 + 1.5 * MEGABYTE],
              [2.5 * MEGABYTE, 9 * MEGABYTE],
            ],
          },
        ],
      }),
    )

    await readGameFilesAhead(starcraft, root)
    expect(log.warning).not.toHaveBeenCalled()
    expect(log.verbose).toHaveBeenLastCalledWith(
      expect.stringContaining("Read 2 MB of StarCraft's files ahead"),
    )
  })

  it.each([
    ['cut off JSON', '{"files":['],
    ['no files', '{}'],
    ['a file elsewhere', '{"files":[{"name":"../data.000","ranges":[[0,1]]}]}'],
    ['a negative range', '{"files":[{"name":"data.000","ranges":[[-1,1]]}]}'],
    ['a backwards range', '{"files":[{"name":"data.000","ranges":[[2,1]]}]}'],
    ['a range that is not numbers', '{"files":[{"name":"data.000","ranges":[["0","1"]]}]}'],
    ['the same range twice', '{"files":[{"name":"data.000","ranges":[[0,9],[0,9]]}]}'],
    ['too much to read', '{"files":[{"name":"data.000","ranges":[[0,600000000]]}]}'],
    [
      'too many ranges',
      JSON.stringify({
        files: [{ name: 'data.000', ranges: Array.from({ length: 1001 }, (_, i) => [i, i + 1]) }],
      }),
    ],
    ['too much text', LIST_OF_ONE_MEGABYTE + ' '.repeat(64 * 1024)],
  ])('reads nothing from a list with %s, and recovers', async (_, contents) => {
    await writeFile(path.join(archives, 'data.000'), Buffer.alloc(MEGABYTE))
    await writeList(contents)
    await readGameFilesAhead(starcraft, root)
    expect(log.warning).toHaveBeenCalledOnce()
    expect(log.verbose).not.toHaveBeenCalled()

    await writeList(LIST_OF_ONE_MEGABYTE)
    await readGameFilesAhead(starcraft, root)
    expect(log.warning).toHaveBeenCalledOnce()
    expect(log.verbose).toHaveBeenLastCalledWith(expect.stringContaining('Read 1 MB'))
  })

  it('joins a read of the same installation, and replaces one of another', async () => {
    await writeFile(path.join(archives, 'data.000'), Buffer.alloc(MEGABYTE))
    await writeList(LIST_OF_ONE_MEGABYTE)
    const elsewhere = readGameFilesAhead(path.join(root, 'elsewhere'), root)
    const first = readGameFilesAhead(starcraft, root)
    expect(first).not.toBe(elsewhere)
    expect(readGameFilesAhead(starcraft, root)).toBe(first)
    await Promise.all([elsewhere, first])
    expect(log.verbose).toHaveBeenCalledTimes(2)
    expect(log.verbose).toHaveBeenCalledWith(expect.stringContaining('Stopped after reading 0 MB'))
    expect(log.verbose).toHaveBeenCalledWith(expect.stringContaining('Read 1 MB'))
  })

  it('stops when told to, and can start again', async () => {
    await writeFile(path.join(archives, 'data.000'), Buffer.alloc(MEGABYTE))
    await writeList(LIST_OF_ONE_MEGABYTE)
    const stopped = readGameFilesAhead(starcraft, root)
    stopReadingGameFilesAhead()
    await stopped
    expect(log.verbose).toHaveBeenLastCalledWith(
      expect.stringContaining('Stopped after reading 0 MB'),
    )

    await readGameFilesAhead(starcraft, root)
    expect(log.verbose).toHaveBeenLastCalledWith(expect.stringContaining('Read 1 MB'))
  })
})
