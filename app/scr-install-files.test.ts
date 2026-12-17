import { openInstall } from '@shieldbattery/broodcasc/node'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { asMockedFunction } from '../common/testing/mocks'
import { IDLE_CLOSE_MS, readScrInstallFile } from './scr-install-files'

vi.mock('./logger', () => ({ default: { error: () => {} } }))
vi.mock('@shieldbattery/broodcasc/node', () => ({ openInstall: vi.fn() }))

const openInstallMock = asMockedFunction(openInstall)

function fakeStorage(readFile: (file: string) => Promise<Uint8Array>) {
  const storage = { readFile: vi.fn(readFile), close: vi.fn(async () => {}) }
  openInstallMock.mockResolvedValueOnce(storage as any)
  return storage
}

const BYTES = new Uint8Array([1, 2, 3])

describe('app/scr-install-files', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    openInstallMock.mockReset()
  })

  afterEach(async () => {
    await vi.advanceTimersByTimeAsync(IDLE_CLOSE_MS)
    vi.useRealTimers()
  })

  test('opens the install once for reads in a row, and closes it once idle', async () => {
    const storage = fakeStorage(async () => BYTES)

    await Promise.all([readScrInstallFile('C:/sc', 'a'), readScrInstallFile('C:/sc', 'b')])
    await vi.advanceTimersByTimeAsync(IDLE_CLOSE_MS - 1)
    expect(await readScrInstallFile('C:/sc', 'c')).toBe(BYTES)
    await vi.advanceTimersByTimeAsync(IDLE_CLOSE_MS - 1)

    expect(openInstallMock).toHaveBeenCalledTimes(1)
    expect(storage.close).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(1)
    expect(storage.close).toHaveBeenCalledTimes(1)

    fakeStorage(async () => BYTES)
    await readScrInstallFile('C:/sc', 'a')
    expect(openInstallMock).toHaveBeenCalledTimes(2)
  })

  test('returns nothing for files the install does not have', async () => {
    fakeStorage(async () => {
      throw Object.assign(new Error('missing'), { code: 'NotFound' })
    })
    expect(await readScrInstallFile('C:/sc', 'a')).toBeUndefined()
  })

  test('tries an install that could not be opened again on the next read', async () => {
    openInstallMock.mockRejectedValueOnce(new Error('not an install'))
    expect(await readScrInstallFile('C:/sc', 'a')).toBeUndefined()

    fakeStorage(async () => BYTES)
    expect(await readScrInstallFile('C:/sc', 'a')).toBe(BYTES)
  })

  test('closes the old install when the path changes', async () => {
    const old = fakeStorage(async () => BYTES)
    await readScrInstallFile('C:/old', 'a')
    fakeStorage(async () => BYTES)
    await readScrInstallFile('C:/new', 'a')

    expect(openInstallMock).toHaveBeenLastCalledWith('C:/new')
    expect(old.close).toHaveBeenCalledTimes(1)
  })

  test('replaces a storage that stopped working, but not one with an unreadable file', async () => {
    const storage = fakeStorage(async file => {
      throw file === 'damaged'
        ? Object.assign(new Error('damaged'), { code: 'ChecksumMismatch' })
        : new Error('the thread exited')
    })
    await expect(readScrInstallFile('C:/sc', 'damaged')).rejects.toThrow('damaged')
    expect(storage.close).not.toHaveBeenCalled()
    await expect(readScrInstallFile('C:/sc', 'a')).rejects.toThrow('the thread exited')

    fakeStorage(async () => BYTES)
    expect(await readScrInstallFile('C:/sc', 'a')).toBe(BYTES)
  })
})
