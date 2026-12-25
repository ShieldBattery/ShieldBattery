import { FileHandle, open, readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { getErrorStack } from '../../common/errors'
import log from '../logger'

/** The list each game launch leaves of the archive ranges it read (`game/src/archive_reads.rs`). */
const LIST_NAME = 'starcraft-read-ahead.json'
const BUFFER_BYTES = 1024 * 1024
// A list that something else wrote to, or that got damaged, must not be able to keep the disk busy
// while StarCraft loads. StarCraft's own lists are about 4 KB, with under 200 ranges that add up to
// under 300 MB. Every range can cost a hard disk a jump, so their number matters as much as their
// size.
const MAX_LIST_BYTES = 64 * 1024
const MAX_RANGES = 1000
const MAX_TOTAL_BYTES = 512 * 1024 * 1024

interface ReadAheadFile {
  /** In StarCraft's archive directory. */
  name: string
  /** The start and end of each range to read, in order. */
  ranges: Array<[start: number, end: number]>
}

interface Pass {
  starcraftPath: string
  aborter: AbortController
  done: Promise<void>
}

let running: Pass | undefined

/**
 * Reads the parts of StarCraft's archives the last launch read, so that the next one finds them in
 * Windows' file cache. They are read in the order they lie in the archives, which takes a hard disk
 * a fraction of the time StarCraft's own order does. Once they are cached, going through them again
 * takes next to nothing.
 *
 * This only ever saves time, so it never rejects, and does nothing if no launch has left a list
 * yet. A call made while another is still reading joins that one, or replaces it if that one is
 * reading a different installation.
 */
export function readGameFilesAhead(starcraftPath: string, userDataPath: string): Promise<void> {
  if (running?.starcraftPath === starcraftPath) {
    return running.done
  }
  stopReadingGameFilesAhead()

  const aborter = new AbortController()
  const pass: Pass = {
    starcraftPath,
    aborter,
    done: readListedFiles(starcraftPath, path.join(userDataPath, LIST_NAME), aborter.signal)
      .catch(err => {
        log.warning(`Couldn't read StarCraft's files ahead: ${getErrorStack(err)}`)
      })
      .finally(() => {
        if (running === pass) {
          running = undefined
        }
      }),
  }
  running = pass
  return pass.done
}

/**
 * Stops reading if {@link readGameFilesAhead} still is. To be called once a game has loaded, as it
 * has read everything itself by then.
 */
export function stopReadingGameFilesAhead() {
  running?.aborter.abort()
  running = undefined
}

function isRange(range: unknown): range is [start: number, end: number] {
  return Array.isArray(range) && range.length === 2 && range.every(x => Number.isSafeInteger(x))
}

function parseList(json: string): ReadAheadFile[] {
  const { files } = JSON.parse(json) as { files: ReadAheadFile[] }
  let total = 0
  let rangeCount = 0
  for (const { name, ranges } of files) {
    if (!/^data\.\d{3}$/.test(name)) {
      throw new Error(`Not an archive: ${name}`)
    }
    rangeCount += ranges.length
    let position = 0
    for (const range of ranges) {
      if (!isRange(range) || range[0] < position || range[1] < range[0]) {
        throw new Error(`Bad range in ${name}: ${JSON.stringify(range)}`)
      }
      position = range[1]
      total += range[1] - range[0]
    }
  }
  if (total > MAX_TOTAL_BYTES || rangeCount > MAX_RANGES) {
    throw new Error(`Too much to read ahead: ${total} bytes in ${rangeCount} ranges`)
  }
  return files
}

async function readListedFiles(
  starcraftPath: string,
  listPath: string,
  signal: AbortSignal,
): Promise<void> {
  let json: string
  try {
    const { size } = await stat(listPath)
    if (size > MAX_LIST_BYTES) {
      throw new Error(`The list of files to read ahead is too large: ${size} bytes`)
    }
    json = await readFile(listPath, 'utf8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      log.verbose('No earlier launch has listed which of its files StarCraft reads')
      return
    }
    throw err
  }
  const files = parseList(json)

  const start = performance.now()
  const buffer = Buffer.allocUnsafe(BUFFER_BYTES)
  let bytes = 0
  for (const { name, ranges } of files) {
    if (signal.aborted) {
      break
    }
    let handle: FileHandle
    try {
      handle = await open(path.join(starcraftPath, 'Data', 'data', name), 'r')
    } catch (err) {
      // The archives can be different ones since the list was made
      log.verbose(`Couldn't open ${name} to read it ahead: ${String(err)}`)
      continue
    }
    try {
      for (const [rangeStart, rangeEnd] of ranges) {
        bytes += await readRange(handle, buffer, rangeStart, rangeEnd, signal)
      }
    } finally {
      await handle.close()
    }
  }

  log.verbose(
    `${signal.aborted ? 'Stopped after reading' : 'Read'} ${Math.round(bytes / (1024 * 1024))} MB ` +
      `of StarCraft's files ahead, taking ${Math.round(performance.now() - start)}ms`,
  )
}

async function readRange(
  handle: FileHandle,
  buffer: Buffer,
  start: number,
  end: number,
  signal: AbortSignal,
): Promise<number> {
  let position = start
  while (position < end && !signal.aborted) {
    const { bytesRead } = await handle.read(
      buffer,
      0,
      Math.min(end - position, buffer.length),
      position,
    )
    if (bytesRead === 0) {
      // The file ends before the range does
      break
    }
    position += bytesRead
  }
  return position - start
}
