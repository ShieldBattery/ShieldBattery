import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { findNewestDesyncTables } from './desync-evidence-tables'

const DAY_MS = 24 * 60 * 60 * 1000

describe('app/desync-evidence-tables', () => {
  let logsDir: string
  const now = Date.now()

  beforeEach(() => {
    logsDir = mkdtempSync(path.join(tmpdir(), 'sb-desync-evidence-tables-'))
  })

  afterEach(() => {
    rmSync(logsDir, { recursive: true, force: true, maxRetries: 5 })
  })

  function writeAged(name: string, ageMs: number) {
    const filePath = path.join(logsDir, name)
    writeFileSync(filePath, 'x')
    const time = new Date(now - ageMs)
    utimesSync(filePath, time, time)
    return filePath
  }

  test('finds nothing when no table was written', async () => {
    writeAged('game.0.log', 0)
    expect(await findNewestDesyncTables(logsDir, now)).toEqual([])
  })

  test('picks the newest table of each kind independently', async () => {
    writeAged('desync-units-older.csv', 2 * DAY_MS)
    const units = writeAged('desync-units-newer.csv', DAY_MS)
    const bullets = writeAged('desync-bullets-newer.csv', 3 * DAY_MS)
    writeAged('desync-bullets-older.csv', 5 * DAY_MS)
    writeAged('rollback-probe-1-2.csv', 0)
    expect(await findNewestDesyncTables(logsDir, now)).toEqual([units, bullets])
  })

  test('finds a kind that has no sibling of the other kind', async () => {
    const bullets = writeAged('desync-bullets-only-frames-1-2.csv', DAY_MS)
    expect(await findNewestDesyncTables(logsDir, now)).toEqual([bullets])
  })

  test('ignores tables older than a week', async () => {
    writeAged('desync-units-stale.csv', 8 * DAY_MS)
    const bullets = writeAged('desync-bullets-fresh.csv', DAY_MS)
    writeAged('desync-bullets-stale.csv', 9 * DAY_MS)
    expect(await findNewestDesyncTables(logsDir, now)).toEqual([bullets])
  })
})
