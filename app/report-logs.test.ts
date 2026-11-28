import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { APP_LOG_ROLLOVER_BYTES } from './log-paths'
import { findNewestGameLog, findPreviousAppLogForShortCurrent } from './report-logs'

const MINUTE_MS = 60 * 1000

describe('app/report-logs', () => {
  let logsDir: string
  const now = Date.now()

  beforeEach(() => {
    logsDir = mkdtempSync(path.join(tmpdir(), 'sb-report-logs-'))
  })

  afterEach(() => {
    rmSync(logsDir, { recursive: true, force: true, maxRetries: 5 })
  })

  function write(name: string, { ageMs = 0, bytes = 1 } = {}) {
    const filePath = path.join(logsDir, name)
    writeFileSync(filePath, 'x'.repeat(bytes))
    const time = new Date(now - ageMs)
    utimesSync(filePath, time, time)
    return filePath
  }

  describe('findNewestGameLog', () => {
    test('finds nothing when no game has logged', async () => {
      write('app.0.log')
      expect(await findNewestGameLog(logsDir, 'game')).toBeUndefined()
    })

    test('picks the first slot when it is the only one', async () => {
      const log = write('game.0.log')
      expect(await findNewestGameLog(logsDir, 'game')).toBe(log)
    })

    test('picks a later slot that was written more recently', async () => {
      write('game.0.log', { ageMs: 10 * MINUTE_MS })
      const newest = write('game.1.log')
      write('game.2.log', { ageMs: 20 * MINUTE_MS })
      expect(await findNewestGameLog(logsDir, 'game')).toBe(newest)
    })

    test("ignores other sessions' logs and files that aren't log slots", async () => {
      const log = write('game.0.log', { ageMs: 10 * MINUTE_MS })
      write('game-session1.0.log')
      write('game-session10.0.log')
      write('game.backup.log')
      write('game.0.log.txt')
      expect(await findNewestGameLog(logsDir, 'game')).toBe(log)
      expect(await findNewestGameLog(logsDir, 'game-session1')).toBe(
        path.join(logsDir, 'game-session1.0.log'),
      )
    })
  })

  describe('findPreviousAppLogForShortCurrent', () => {
    test('finds the previous log when the current one is short', async () => {
      write('app.0.log', { bytes: 1000 })
      const previous = write('app.1.log')
      expect(await findPreviousAppLogForShortCurrent(logsDir, 'app')).toBe(previous)
    })

    test('finds nothing when the current log already has plenty in it', async () => {
      write('app.0.log', { bytes: APP_LOG_ROLLOVER_BYTES / 2 })
      write('app.1.log')
      expect(await findPreviousAppLogForShortCurrent(logsDir, 'app')).toBeUndefined()
    })

    test('finds nothing when there is no previous log', async () => {
      write('app.0.log', { bytes: 1000 })
      expect(await findPreviousAppLogForShortCurrent(logsDir, 'app')).toBeUndefined()
    })

    test("leaves another session's previous log alone", async () => {
      write('app.0.log', { bytes: 1000 })
      write('app-session1.1.log')
      expect(await findPreviousAppLogForShortCurrent(logsDir, 'app')).toBeUndefined()
    })
  })
})
