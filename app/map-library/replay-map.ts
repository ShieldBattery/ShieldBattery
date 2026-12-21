import { init, parseReplay } from '@shieldbattery/broodrep'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { Readable } from 'node:stream'
import createScmExtractor from 'scm-extractor'
import { filterColorCodes } from '../../common/maps'
import type { SizedMapFile } from './map-db'

init()

/**
 * The most map files of the replay's size and tileset whose `scenario.chk` is read to find its map.
 * The files named as the replay names its map are read first.
 */
const MAX_FILES_READ = 64

/** A map file on this PC, by its path and its hash (as `LocalMapFile.hash`). */
export interface ReplayMapFile {
  path: string
  hash: string
}

/**
 * Finds the file in the local map index of the map the replay at `replayPath` was played on: a
 * replay holds its map's `scenario.chk` as the map file has it, so the file is the one whose
 * `scenario.chk` is the same. Only files of the replay's map size and tileset are read, those
 * named as the replay names its map first. `undefined` if none is.
 */
export async function findReplayMapFile(
  replayPath: string,
  findBySize: (width: number, height: number, tileset: number) => Promise<SizedMapFile[]>,
): Promise<ReplayMapFile | undefined> {
  const replay = parseReplay(new Uint8Array(await readFile(replayPath)))
  try {
    const chk = replay.getRawSection('mapData')
    if (!chk) {
      return undefined
    }
    const size = chkSize(chk)
    if (!size) {
      return undefined
    }
    const name = filterColorCodes(replay.header.mapName).trim().toLowerCase()
    const files = await findBySize(size.width, size.height, size.tileset)
    const wanted = sha256(chk)
    const byHash = new Map<string, SizedMapFile>()
    for (const file of files) {
      if (!byHash.has(file.hash) || file.name.trim().toLowerCase() === name) {
        byHash.set(file.hash, file)
      }
    }
    const candidates = [...byHash.values()]
      .sort(
        (a, b) =>
          Number(b.name.trim().toLowerCase() === name) -
          Number(a.name.trim().toLowerCase() === name),
      )
      .slice(0, MAX_FILES_READ)
    for (const file of candidates) {
      try {
        if (sha256(await extractChk(await readFile(file.path))) === wanted) {
          return { path: file.path, hash: file.hash }
        }
      } catch {
        // A file that can't be read (moved since it was indexed, or protected past what the
        // extractor reads) isn't the replay's map as far as can be told.
      }
    }
    return undefined
  } finally {
    replay.free()
  }
}

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

/**
 * The map size and tileset a `scenario.chk` gives in its `DIM ` and `ERA ` sections, the last of
 * each as the game reads them, or `undefined` if it lacks either.
 */
export function chkSize(
  chk: Uint8Array,
): { width: number; height: number; tileset: number } | undefined {
  const view = new DataView(chk.buffer, chk.byteOffset, chk.byteLength)
  let dims: { width: number; height: number } | undefined
  let tileset: number | undefined
  let offset = 0
  while (offset + 8 <= chk.length) {
    const name = String.fromCharCode(...chk.subarray(offset, offset + 4))
    const length = view.getInt32(offset + 4, true)
    const start = offset + 8
    if (name === 'DIM ' && length >= 4 && start + 4 <= chk.length) {
      dims = { width: view.getUint16(start, true), height: view.getUint16(start + 2, true) }
    } else if (name === 'ERA ' && length >= 2 && start + 2 <= chk.length) {
      // The game takes the tileset modulo 8.
      tileset = view.getUint16(start, true) % 8
    }
    // A negative length steps back, as the game reads it; one that would loop forever ends it.
    if (start + length <= offset) {
      break
    }
    offset = start + length
  }
  return dims && tileset !== undefined ? { ...dims, tileset } : undefined
}

/** The `scenario.chk` of the map file `bytes`. */
function extractChk(bytes: Uint8Array): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const extractor = createScmExtractor()
    const chunks: Buffer[] = []
    extractor
      .on('data', (chunk: Buffer) => chunks.push(chunk))
      .on('end', () => resolve(Buffer.concat(chunks)))
      .on('error', reject)
    Readable.from([bytes]).on('error', reject).pipe(extractor)
  })
}
