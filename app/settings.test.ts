import { promises as fsPromises } from 'fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { ScrSettingsManager } from './settings'

vi.mock('./logger', () => ({
  default: {
    log: () => {},
    verbose: () => {},
    info: () => {},
    debug: () => {},
    warning: () => {},
    error: () => {},
  },
}))
vi.mock('./find-install-path', () => ({ findInstallPath: async () => undefined }))
// Watching a file in a directory that's then removed fails on Windows, and no test needs a watcher.
vi.mock('fs', async importOriginal => {
  const actual = await importOriginal<typeof import('fs')>()
  const watch = () => ({ close: () => {} })
  return { ...actual, default: { ...actual, watch }, watch }
})

/** SC:R's name for the mouse scroll speed setting in its settings file. */
const MOUSE_SCROLL_SPEED = 'm_mscroll'
/** SC:R's name for the HD graphics setting in its settings file. */
const HD_GRAPHICS = 'HDPreferences'

/** The SC:R settings version the app writes now. */
const SCR_VERSION = 8

let dir: string
let sbPath: string
let blizzardPath: string
let gamePath: string

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'sb-scr-settings-'))
  sbPath = path.join(dir, 'sb.json')
  blizzardPath = path.join(dir, 'CSettings.json')
  gamePath = path.join(dir, 'game.json')
})

afterEach(async () => {
  vi.restoreAllMocks()
  await rm(dir, { recursive: true, force: true })
})

async function createManager(
  sbSettings: Record<string, unknown>,
  blizzardSettings?: Record<string, unknown>,
  version = SCR_VERSION,
) {
  await writeFile(sbPath, JSON.stringify({ version, ...sbSettings }))
  if (blizzardSettings) {
    await writeFile(blizzardPath, JSON.stringify(blizzardSettings))
  }
  const manager = new ScrSettingsManager(sbPath, blizzardPath, gamePath)
  await manager.untilInitialized()
  return manager
}

/** Stands in for SC:R changing its own settings file while a game runs. */
async function editGameFile(changes: Record<string, unknown>) {
  const contents = JSON.parse(await readFile(gamePath, { encoding: 'utf8' }))
  await writeFile(gamePath, JSON.stringify({ ...contents, ...changes }))
}

describe('ScrSettingsManager', () => {
  test('copying from Battle.net replaces only the settings its file holds usable values for', async () => {
    const manager = await createManager(
      { mouseSensitivityOn: true, mouseSensitivity: 15, mouseScrollSpeed: 1, soundVolume: 20 },
      {
        MouseUseSensitivity: true,
        MouseSensitivity: 50,
        [MOUSE_SCROLL_SPEED]: 9,
        Gamma: 200,
        somethingUnmapped: 1,
      },
    )

    const result = await manager.copyFromBlizzard()

    expect(result).toEqual({ found: true, changed: ['mouseSensitivity', 'gamma'] })
    expect(await manager.get()).toMatchObject({
      mouseSensitivityOn: true,
      mouseSensitivity: 50,
      mouseScrollSpeed: 1,
      soundVolume: 20,
      gamma: 140,
    })
  })

  test('copying without a Battle.net settings file changes nothing', async () => {
    const manager = await createManager({ mouseSensitivity: 15 })

    expect(await manager.copyFromBlizzard()).toEqual({ found: false })
    expect(await manager.getBlizzardSettings()).toEqual({ found: false })
    expect((await manager.get()).mouseSensitivity).toBe(15)
  })

  test('changes made while a game runs survive reading its settings file back', async () => {
    const manager = await createManager({ mouseSensitivity: 15, mouseScrollSpeed: 1 })
    await manager.writeGameSettingsFile()

    await manager.merge({ mouseSensitivity: 40 })
    await editGameFile({ [MOUSE_SCROLL_SPEED]: 4 })
    await manager.syncWithGameSettingsFile()

    expect(await manager.get()).toMatchObject({ mouseSensitivity: 40, mouseScrollSpeed: 4 })
  })

  test('loading drops stored values the app cannot show or choose', async () => {
    const manager = await createManager({
      selectedAnnouncer: '',
      consoleSkin: '',
      selectedSkin: '',
      mouseSensitivity: 15,
    })

    // An empty console skin is how the game stores the default console.
    const expected = {
      version: SCR_VERSION,
      consoleSkin: 'Default',
      selectedSkin: '',
      mouseSensitivity: 15,
    }
    expect(await manager.get()).toEqual(expected)
    expect(JSON.parse(await readFile(sbPath, { encoding: 'utf8' }))).toEqual(expected)
  })

  test('loading migrates the legacy Hey Jini announcer id', async () => {
    await writeFile(
      sbPath,
      JSON.stringify({ version: 6, selectedAnnouncer: 'Jini', mouseSensitivity: 15 }),
    )
    const manager = new ScrSettingsManager(sbPath, blizzardPath, gamePath)
    await manager.untilInitialized()

    const expected = { version: SCR_VERSION, selectedAnnouncer: 'HeyJini', mouseSensitivity: 15 }
    expect(await manager.get()).toEqual(expected)
    expect(JSON.parse(await readFile(sbPath, { encoding: 'utf8' }))).toEqual(expected)
  })

  test('reading back the game settings file ignores unusable values', async () => {
    const manager = await createManager({ selectedAnnouncer: 'HeyJini', mouseSensitivity: 15 })
    await manager.writeGameSettingsFile()

    await editGameFile({ selectedAnnouncer: '', MouseSensitivity: 30 })
    await manager.syncWithGameSettingsFile()

    expect(await manager.get()).toMatchObject({
      selectedAnnouncer: 'HeyJini',
      mouseSensitivity: 30,
    })
  })

  test('a console skin the game left unset reads back as the default console', async () => {
    const manager = await createManager({ mouseSensitivity: 15 })
    await manager.writeGameSettingsFile()

    await editGameFile({ selectedConsole: '' })
    await manager.syncWithGameSettingsFile()

    expect((await manager.get()).consoleSkin).toBe('Default')
  })

  test("a console skin the game didn't keep stays the player's choice", async () => {
    const manager = await createManager({ consoleSkin: 'KRC_Gold', mouseSensitivity: 15 })
    await manager.writeGameSettingsFile()

    await editGameFile({ selectedConsole: '' })
    await manager.syncWithGameSettingsFile()

    expect((await manager.get()).consoleSkin).toBe('KRC_Gold')
  })

  test('changes made before a game launched yield to what the game wrote', async () => {
    const manager = await createManager({ mouseSensitivity: 15 })
    await manager.merge({ mouseSensitivity: 40 })
    await manager.writeGameSettingsFile()

    await editGameFile({ MouseSensitivity: 30 })
    await manager.syncWithGameSettingsFile()

    expect((await manager.get()).mouseSensitivity).toBe(30)
  })

  test('a game launched in SD next to one in HD leaves the saved HD graphics setting alone', async () => {
    const manager = await createManager({ hdGraphicsOn: true, mouseSensitivity: 15 })
    await manager.writeGameSettingsFile(true)
    await manager.writeGameSettingsFile(false)

    // The game in SD writing out all of its settings
    await editGameFile({ [HD_GRAPHICS]: false, MouseSensitivity: 30 })
    await manager.syncWithGameSettingsFile()

    expect(await manager.get()).toMatchObject({ hdGraphicsOn: true, mouseSensitivity: 30 })
  })

  test('a launch that fails to write its settings file leaves the saved HD graphics setting alone', async () => {
    const manager = await createManager({ hdGraphicsOn: true })
    await manager.writeGameSettingsFile(true)
    vi.spyOn(fsPromises, 'writeFile').mockRejectedValueOnce(new Error('EBUSY'))
    await expect(manager.writeGameSettingsFile(false)).rejects.toThrow('EBUSY')

    await manager.syncWithGameSettingsFile()

    expect((await manager.get()).hdGraphicsOn).toBe(true)
  })

  test.each([
    { ended: 'SD', launched: 'HD' },
    { ended: 'HD', launched: 'SD' },
  ])(
    'launching in $launched while the settings of a game in $ended are read back leaves the saved HD graphics setting alone',
    async ({ ended, launched }) => {
      const manager = await createManager({ hdGraphicsOn: true })
      await manager.writeGameSettingsFile(ended === 'SD')

      const readFile = fsPromises.readFile
      vi.spyOn(fsPromises, 'readFile').mockImplementationOnce(async (...args) => {
        const contents = await readFile(...args)
        await manager.writeGameSettingsFile(launched === 'SD')
        return contents
      })
      await manager.syncWithGameSettingsFile()
      expect((await manager.get()).hdGraphicsOn).toBe(true)

      await manager.syncWithGameSettingsFile()
      expect((await manager.get()).hdGraphicsOn).toBe(true)
    },
  )

  test.each([true, false])(
    'changing HD graphics in a game is saved (started in SD: %s)',
    async alwaysStartSd => {
      const manager = await createManager({ hdGraphicsOn: true })
      await manager.writeGameSettingsFile(alwaysStartSd)

      await manager.merge({ hdGraphicsOn: false })
      await manager.syncWithGameSettingsFile()

      expect((await manager.get()).hdGraphicsOn).toBe(false)
    },
  )

  test.each([true, false])(
    "an unset HD graphics setting takes Battle.net's value after a game (started in SD: %s)",
    async alwaysStartSd => {
      const manager = await createManager({ mouseSensitivity: 15 }, { [HD_GRAPHICS]: true })
      await manager.writeGameSettingsFile(alwaysStartSd)

      await manager.syncWithGameSettingsFile()

      expect((await manager.get()).hdGraphicsOn).toBe(true)
    },
  )

  test('migrating without hotkeys from Battle.net leaves them to its settings file', async () => {
    const manager = await createManager({ mouseSensitivity: 15 }, { MouseSensitivity: 15 }, 7)
    expect((await manager.get()).customHotkeys).toBeUndefined()

    const hotkeys = ['STR_MAKE_T_MARINE=a', 'STR_MOVE=m'].join('\n')
    await writeFile(blizzardPath, JSON.stringify({ Hotkeys: hotkeys }))
    await manager.getBlizzardSettings()
    await manager.writeGameSettingsFile()
    expect(JSON.parse(await readFile(gamePath, { encoding: 'utf8' })).Hotkeys).toBe(hotkeys)
  })

  test('migrating keeps the hotkeys set up through Battle.net', async () => {
    const manager = await createManager(
      { mouseSensitivity: 15 },
      {
        Hotkeys: ['STR_MAKE_T_MARINE=a', 'STR_MOVE=m'].join('\n'),
        'General settings': { 'Starcraft-Game Custom Hotkeys': true },
      },
      7,
    )

    expect(await manager.get()).toMatchObject({
      version: SCR_VERSION,
      customHotkeys: { STR_MAKE_T_MARINE: 'a' },
    })
  })

  test('launching writes the hotkeys into the game settings file', async () => {
    const manager = await createManager(
      { customHotkeys: { STR_MAKE_T_MARINE: 'a' } },
      {
        Hotkeys: ['STR_MAKE_T_MARINE=m', 'STR_PLAYBACK_HELP_PLAY=p'].join('\n'),
        'General settings': { 'Starcraft-Game Speed': 'Fastest' },
      },
    )
    await manager.writeGameSettingsFile()

    const written = JSON.parse(await readFile(gamePath, { encoding: 'utf8' }))
    expect(written['General settings']).toEqual({ 'Starcraft-Game Speed': 'Fastest' })
    const lines: string[] = written.Hotkeys.trim().split(/\r?\n/)
    expect(lines).toContain('STR_MAKE_T_MARINE=a')
    expect(lines).toContain('STR_MOVE=m')
    expect(lines).toContain('STR_PLAYBACK_HELP_PLAY=p')

    await manager.syncWithGameSettingsFile()
    expect((await manager.get()).customHotkeys).toEqual({ STR_MAKE_T_MARINE: 'a' })
  })

  test('tells the keys a launched game has', async () => {
    const battleNet = { Hotkeys: ['STR_RETURN=q', 'STR_MOVE=n'].join('\n') }
    const own = await createManager({ customHotkeys: { STR_RETURN: 'x' } }, battleNet)
    expect(await own.getHotkeys()).toMatchObject({ STR_RETURN: 'x', STR_MOVE: 'm' })
  })

  test("tells Battle.net's keys while the player has none of their own", async () => {
    const manager = await createManager({ mouseSensitivity: 15 }, { Hotkeys: 'STR_RETURN=q' })
    expect(await manager.getHotkeys()).toMatchObject({ STR_RETURN: 'q', STR_MOVE: 'm' })
  })

  test("a game launched with Battle.net's hotkeys doesn't lose them", async () => {
    const hotkeys = ['STR_MAKE_T_MARINE=a', 'STR_MOVE=m'].join('\n')
    const manager = await createManager({ mouseSensitivity: 15 }, { Hotkeys: hotkeys })
    await manager.writeGameSettingsFile()
    await manager.syncWithGameSettingsFile()
    expect((await manager.get()).customHotkeys).toEqual({ STR_MAKE_T_MARINE: 'a' })
  })
})
