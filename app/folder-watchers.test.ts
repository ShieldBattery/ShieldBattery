import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { asMockedFunction } from '../common/testing/mocks'
import { FolderWatchers } from './folder-watchers'

vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return { ...actual, stat: vi.fn(actual.stat) }
})

const statMock = asMockedFunction(stat)

const WAIT = { timeout: 5000, interval: 20 }

describe('app/folder-watchers', () => {
  let base: string
  let watchers: FolderWatchers
  let changes: number

  beforeEach(() => {
    base = mkdtempSync(path.join(tmpdir(), 'sb-folder-watchers-'))
    changes = 0
    watchers = new FolderWatchers(() => changes++, { warning: () => {} })
  })

  afterEach(() => {
    watchers.close()
    rmSync(base, { recursive: true, force: true, maxRetries: 5 })
  })

  /** Watches `folder`, resolving once its watch is set up. */
  async function watchFolder(folder: string): Promise<void> {
    watchers.setFolders([folder])
    await watchers.refresh({ notify: false })
  }

  async function expectChangeAfter(action: () => void): Promise<void> {
    // Lets events from earlier steps land first, so they aren't taken for this action's
    await new Promise(resolve => setTimeout(resolve, 100))
    const before = changes
    action()
    await vi.waitFor(() => expect(changes).toBeGreaterThan(before), WAIT)
  }

  test('reports changes inside a watched folder', async () => {
    const folder = path.join(base, 'maps')
    mkdirSync(folder)
    await watchFolder(folder)

    await expectChangeAfter(() => writeFileSync(path.join(folder, 'a.scx'), 'x'))
  })

  test('starts watching a folder once it is created', async () => {
    const folder = path.join(base, 'StarCraft', 'maps')
    await watchFolder(folder)

    await expectChangeAfter(() => mkdirSync(folder, { recursive: true }))
    await expectChangeAfter(() => writeFileSync(path.join(folder, 'a.scx'), 'x'))
  })

  test('watches a folder again after it is deleted and recreated', async () => {
    const folder = path.join(base, 'maps')
    mkdirSync(folder)
    await watchFolder(folder)

    rmSync(folder, { recursive: true, force: true, maxRetries: 5 })
    await vi.waitFor(() => expect(changes).toBeGreaterThan(0), WAIT)
    // Deleting a watched folder makes Windows report it changed over and over until its watch is
    // closed; once that's handled, the count stops climbing.
    await new Promise(resolve => setTimeout(resolve, 200))
    const settled = changes
    await new Promise(resolve => setTimeout(resolve, 200))
    expect(changes - settled).toBeLessThan(10)

    await expectChangeAfter(() => mkdirSync(folder))
    await expectChangeAfter(() => writeFileSync(path.join(folder, 'a.scx'), 'x'))
  })

  test('says what changed, or that it was the watched folder itself', async () => {
    const changed: Array<string | undefined> = []
    const folder = path.join(base, 'maps')
    mkdirSync(folder)
    const named = new FolderWatchers(fileName => changed.push(fileName), { warning: () => {} })
    try {
      named.setFolders([folder])
      await named.refresh({ notify: false })
      writeFileSync(path.join(folder, 'a.scx'), 'x')
      await vi.waitFor(() => expect(changed).toContain('a.scx'), WAIT)

      rmSync(folder, { recursive: true, force: true, maxRetries: 5 })
      await vi.waitFor(() => expect(changed).toContain(undefined), WAIT)
    } finally {
      named.close()
    }
  })

  describe('with the drive of a folder gone', () => {
    let folder: string

    beforeEach(() => {
      folder = path.join(base, 'maps')
      mkdirSync(folder)
      watchers = new FolderWatchers(() => changes++, { warning: () => {} }, 20)
    })

    afterEach(() => {
      statMock.mockReset()
    })

    test('watches the folder once the drive is back', async () => {
      statMock.mockRejectedValue(new Error('no such drive'))
      watchers.setFolders([folder])
      await vi.waitFor(() => expect(watchers.isDriveThere(folder)).toBe(false), WAIT)
      writeFileSync(path.join(folder, 'a.scx'), 'x')
      await new Promise(resolve => setTimeout(resolve, 100))
      expect(changes).toBe(0)

      await expectChangeAfter(() => statMock.mockResolvedValue({} as any))
      expect(watchers.isDriveThere(folder)).toBe(true)
      await expectChangeAfter(() => writeFileSync(path.join(folder, 'b.scx'), 'x'))
    })

    test("doesn't wait for a drive that doesn't answer", async () => {
      statMock.mockReturnValue(new Promise(() => {}))
      watchers.setFolders([folder])
      await watchers.refresh({ notify: false })
      expect(watchers.isDriveThere(folder)).toBe(false)
    })
  })
})
