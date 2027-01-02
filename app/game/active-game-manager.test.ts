import { EventEmitter } from 'node:events'
import { promises as fsPromises } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GameLaunchConfig } from '../../common/games/game-launch-config'
import { GameStatus } from '../../common/games/game-status'
import { NetcodeV2ServerSetup } from '../../common/games/netcode-v2'
import { resolveScrHotkeys } from '../../common/hotkeys/scr-hotkeys'
import { InGameReportRequest } from '../../common/ipc'
import { MapDownloadOutcome } from '../../common/maps'
import { DemoGasSpotsRequest, DemoMiningRequest } from '../../common/mining-rates'
import { makeSbUserId, SbUserId } from '../../common/users/sb-user-id'
import { ActiveGameManager } from './active-game-manager'
import { checkStarcraftPath } from './check-starcraft-path'
import { UNFINISHED_IMPORT_TABLE_EXIT_CODE } from './crash-exit-code'
import { logGpuResets } from './gpu-resets'
import { readGameFilesAhead, stopReadingGameFilesAhead } from './read-ahead'

const { verifyGame, electronApp } = vi.hoisted(() => ({
  verifyGame: vi.fn<() => Promise<void>>(),
  electronApp: {
    getAppPath: () => 'C:\\fake-app',
    getPath: () => 'C:\\fake-user-data',
    isPackaged: true,
  },
}))
vi.mock('virtual:sb-security-impl', () => ({ verifyGame }))

// ActiveGameManager pulls in Electron (and modules that initialize against a real Electron
// process) at module scope; these are irrelevant to the keypair-lifecycle behavior under test, so
// they're stubbed just far enough for the module to load. The launch path is pinned mid-flight
// (`checkStarcraftPath` never resolves) so no game process is ever spawned and no
// launch-error/exit handler can clear the active game out from under the test.
vi.mock('electron', () => ({
  app: electronApp,
  screen: {},
}))
vi.mock('electron-is-dev', () => ({ default: false }))
vi.mock('@shieldbattery/windows-registry', () => ({
  DEFAULT_VALUE: '',
  HKCR: 'HKCR',
  HKCU: 'HKCU',
  HKLM: 'HKLM',
  REG_SZ: 'REG_SZ',
  WindowsRegistry: class {},
}))
vi.mock('../logger', () => ({
  default: { verbose: () => {}, warning: () => {}, error: () => {} },
}))
vi.mock('../log-paths', () => ({ gameLogBaseName: () => 'game' }))
vi.mock('../settings', () => ({
  LocalSettingsManager: class {},
  ScrSettingsManager: class {},
}))
vi.mock('./read-ahead', () => ({
  readGameFilesAhead: vi.fn(async () => {}),
  stopReadingGameFilesAhead: vi.fn(),
}))
vi.mock('./map-store', () => ({ MapStore: class {} }))
vi.mock('../wine', () => ({ isRunningUnderWine: async () => false }))
vi.mock('./gpu-resets', () => ({ logGpuResets: vi.fn(async () => {}) }))
vi.mock('./windows-crash-events', () => ({ findRecentGameCrashEvents: async () => [] }))
vi.mock('./check-starcraft-path', () => ({
  checkStarcraftPath: vi.fn(() => new Promise(() => {})),
}))

function makeManager(): ActiveGameManager {
  return makeManagerWithSettings().manager
}

function makeManagerWithSettings() {
  // The launch path's very first step awaits the local settings; pinning that await keeps the
  // launch permanently in flight (see the `checkStarcraftPath` mock note above), so the launch
  // outcome handlers never race the assertions. Settings changes still reach the manager through
  // `change` events.
  const localSettings = Object.assign(new EventEmitter(), { get: () => new Promise(() => {}) })
  const scrSettings = {
    get: () => new Promise(() => {}),
    syncWithGameSettingsFile: vi.fn(async () => {}),
  }
  const manager = new ActiveGameManager(
    {} as any,
    {} as any,
    localSettings as any,
    scrSettings as any,
  )
  manager.setServerPort(1234)
  return { manager, localSettings, scrSettings }
}

/**
 * A manager whose settings reads resolve, so a game process can connect and be configured
 * ({@link ActiveGameManager.handleGameConnected}). Its launches still never spawn a process (see
 * the `checkStarcraftPath` mock note above).
 */
function makeConnectableManager(mapStore: object = {}): ActiveGameManager {
  const localSettings = Object.assign(new EventEmitter(), {
    get: async () => ({ starcraftPath: 'StarCraft' }),
  })
  const scrSettings = {
    get: async () => ({}),
    getHotkeys: async () => resolveScrHotkeys({ STR_RETURN: 'q' }),
    syncWithGameSettingsFile: vi.fn(async () => {}),
  }
  const manager = new ActiveGameManager(
    { getPath: () => 'map.scx', ...mapStore } as any,
    { getPath: () => 'copy.scx' } as any,
    localSettings as any,
    scrSettings as any,
  )
  manager.setServerPort(1234)
  return manager
}

function configFor(gameId: string): GameLaunchConfig {
  // `map` must exist for the replay-config checks status reporting runs through, and the rest for
  // configuring a connected game process.
  return {
    localUser: { id: 1 },
    setup: { gameId, useNetcodeV2: true, map: { mapData: { format: 'scx' } }, slots: [] },
  } as unknown as GameLaunchConfig
}

function replayConfigFor(gameId: string): GameLaunchConfig {
  return {
    setup: { gameId, map: { isReplay: true, path: `C:\\replays\\${gameId}.rep` } },
  } as unknown as GameLaunchConfig
}

function setupFor(clientPubkey: string | undefined): NetcodeV2ServerSetup {
  return { clientPubkey } as NetcodeV2ServerSetup
}

describe('ActiveGameManager packaged launch checks', () => {
  beforeEach(() => {
    vi.spyOn(fsPromises, 'access').mockResolvedValue(undefined)
    vi.mocked(checkStarcraftPath).mockClear()
    verifyGame.mockReset().mockResolvedValue(undefined)
  })

  afterEach(() => {
    electronApp.isPackaged = true
    vi.restoreAllMocks()
  })

  function launch(serverPort: number | null = 1234) {
    const localSettings = Object.assign(new EventEmitter(), {
      get: async () => ({ starcraftPath: 'C:\\StarCraft', launch32Bit: false }),
    })
    const manager = new ActiveGameManager({} as any, {} as any, localSettings as any, {} as any)
    manager.setServerPort(serverPort ?? undefined)
    const statuses: Array<{ state: string; extra?: unknown }> = []
    manager.on('gameStatus', status => statuses.push(status))
    manager.setGameConfig(configFor('launch-check'))
    return { manager, statuses }
  }

  it('checks packaged game files after validating the StarCraft path', async () => {
    electronApp.isPackaged = true
    vi.mocked(checkStarcraftPath).mockResolvedValueOnce({ path: true, version: true })
    launch()
    await vi.waitFor(() =>
      expect(verifyGame).toHaveBeenCalledExactlyOnceWith(
        expect.stringMatching(/shieldbattery_64\.dll$/),
        path.join('C:\\StarCraft', 'x86_64', 'StarCraft.exe'),
        expect.any(Function),
      ),
    )
    expect(checkStarcraftPath).toHaveBeenCalledWith('C:\\StarCraft')
    expect(vi.mocked(checkStarcraftPath).mock.invocationCallOrder[0]).toBeLessThan(
      verifyGame.mock.invocationCallOrder[0],
    )
  })

  it("reads StarCraft's files ahead for each launch, until the game starts", async () => {
    vi.mocked(readGameFilesAhead).mockClear()
    vi.mocked(stopReadingGameFilesAhead).mockClear()
    const { manager } = launch()
    await vi.waitFor(() =>
      expect(readGameFilesAhead).toHaveBeenCalledExactlyOnceWith(
        'C:\\StarCraft',
        'C:\\fake-user-data',
      ),
    )
    expect(stopReadingGameFilesAhead).not.toHaveBeenCalled()
    manager.handleGameStart('launch-check')
    expect(stopReadingGameFilesAhead).toHaveBeenCalledOnce()
  })

  it('fails a packaged launch when the DLL check rejects', async () => {
    electronApp.isPackaged = true
    vi.mocked(checkStarcraftPath).mockResolvedValueOnce({ path: true, version: true })
    verifyGame.mockRejectedValue(new Error('DLL check failed'))
    const { manager, statuses } = launch()
    await vi.waitFor(() =>
      expect(statuses).toContainEqual(
        expect.objectContaining({
          state: 'error',
          extra: expect.objectContaining({ message: 'DLL check failed' }),
          launchErrorKind: 'verification',
        }),
      ),
    )
    expect(manager.getStatus()).toBeNull()
    expect(checkStarcraftPath).toHaveBeenCalledOnce()
  })

  it('fails a launch immediately when the game server has no port', async () => {
    const { manager, statuses } = launch(null)
    expect(manager.isGameServerAvailable()).toBe(false)
    await vi.waitFor(() =>
      expect(statuses).toContainEqual(
        expect.objectContaining({ state: 'error', launchErrorKind: 'gameConnection' }),
      ),
    )
    expect(manager.getStatus()).toBeNull()
    expect(checkStarcraftPath).not.toHaveBeenCalled()
    expect(verifyGame).not.toHaveBeenCalled()
  })

  it('allows unpackaged DLLs even when electron-is-dev is false', async () => {
    electronApp.isPackaged = false
    verifyGame.mockRejectedValue(new Error('development DLL'))
    launch()
    await vi.waitFor(() => expect(checkStarcraftPath).toHaveBeenCalledWith('C:\\StarCraft'))
    expect(verifyGame).not.toHaveBeenCalled()
  })
})

describe('ActiveGameManager netcode v2 keypair lifecycle', () => {
  let manager: ActiveGameManager
  let commands: Array<[string, string, ...any[]]>

  beforeEach(() => {
    manager = makeConnectableManager()
    commands = []
    manager.on('gameCommand', (gameId, command, ...args) => {
      commands.push([gameId, command, ...args])
    })
  })

  function deliveredSetups(
    gameId: string,
  ): Array<NetcodeV2ServerSetup & { clientPrivateKey: string }> {
    return commands
      .filter(([id, command]) => id === gameId && command === 'netcodeV2Setup')
      .map(([, , setup]) => setup)
  }

  function deliveredSetup(gameId: string): NetcodeV2ServerSetup & { clientPrivateKey: string } {
    const delivered = deliveredSetups(gameId)
    expect(delivered.length, `netcodeV2Setup was delivered for ${gameId}`).toBeGreaterThan(0)
    return delivered[delivered.length - 1]
  }

  it('resolves the echoed pubkey again for a requeued match under a new game id', async () => {
    // The failed-load requeue flow: the player queues once (one generated keypair), the first
    // match adopts it, loading fails, and the server requeues the player with the SAME pubkey
    // (its queue entry survives) -- so the next match's handoff echoes that pubkey under a brand
    // new game id, which deliberately carries nothing over from the failed game.
    const pubkey = manager.generateNetcodeV2SessionKeys()

    manager.setGameConfig(configFor('game-1'))
    await manager.handleGameConnected('game-1')
    manager.setNetcodeV2Setup('game-1', setupFor(pubkey))
    expect(deliveredSetup('game-1').clientPrivateKey).toBeDefined()

    // Loading fails; the server cancels the game client-side.
    manager.clearGameConfig('game-1')

    manager.setGameConfig(configFor('game-2'))
    await manager.handleGameConnected('game-2')
    manager.setNetcodeV2Setup('game-2', setupFor(pubkey))

    const second = deliveredSetup('game-2')
    expect(second.clientPrivateKey).toBe(deliveredSetup('game-1').clientPrivateKey)
    expect(manager.getStatus()?.state).not.toBe('error')
  })

  it('a relaunch of the same game id reuses the adopted keypair without a fresh handoff lookup', async () => {
    const pubkey = manager.generateNetcodeV2SessionKeys()

    manager.setGameConfig(configFor('game-1'))
    await manager.handleGameConnected('game-1')
    manager.setNetcodeV2Setup('game-1', setupFor(pubkey))
    const first = deliveredSetup('game-1')

    // The same game id relaunches (e.g. the process died before init); the adopted keypair and
    // handoff carry forward on the game itself, no ring lookup involved. Assert on a genuinely
    // second delivery -- a single delivery re-read would vacuously "match" itself.
    manager.setGameConfig(configFor('game-1'))
    manager.setNetcodeV2Setup('game-1', setupFor(pubkey))
    expect(deliveredSetups('game-1').length, 'the relaunched process has yet to connect').toBe(1)
    await manager.handleGameConnected('game-1')
    const setups = deliveredSetups('game-1')
    expect(setups.length).toBe(2)
    expect(setups[1].clientPrivateKey).toBe(first.clientPrivateKey)
  })

  it('quits the game with an explicit error when no keypair can be adopted', () => {
    const statuses: Array<{ state: string; extra?: unknown }> = []
    manager.on('gameStatus', status => statuses.push(status))

    manager.setGameConfig(configFor('game-1'))
    manager.setNetcodeV2Setup('game-1', setupFor('pubkey-nobody-generated'))

    expect(commands).toContainEqual(['game-1', 'quit'])
    expect(manager.getStatus()).toBeNull()
    const errorStatus = statuses.find(status => status.state === 'error')
    expect(errorStatus, 'an error status was emitted').toBeDefined()
    expect(String(errorStatus!.extra)).toContain('no adoptable keypair (noKeysGenerated)')
  })
})

describe('ActiveGameManager game setup', () => {
  let commands: Array<[string, string, ...any[]]>

  function managerWithMapDownload(download: Promise<MapDownloadOutcome>) {
    const downloadMap = vi.fn(() => download)
    const manager = makeConnectableManager({ downloadMap })
    commands = []
    manager.on('gameCommand', (gameId, command, ...args) => {
      commands.push([gameId, command, ...args])
    })
    return { manager, downloadMap }
  }

  function configWithMap(gameId: string): GameLaunchConfig {
    return {
      localUser: { id: 1 },
      setup: {
        gameId,
        slots: [],
        useNetcodeV2: false,
        map: { hash: 'abcd', mapData: { format: 'scx' }, mapUrl: 'https://maps/abcd' },
      },
    } as unknown as GameLaunchConfig
  }

  const setupsSent = () => commands.filter(([, command]) => command === 'setupGame')

  it('waits for both the map download and the connected process', async () => {
    let finishDownload!: (outcome: MapDownloadOutcome) => void
    const { manager, downloadMap } = managerWithMapDownload(
      new Promise(resolve => (finishDownload = resolve)),
    )

    manager.setGameConfig(configWithMap('game-1'))
    expect(downloadMap).toHaveBeenCalledWith('abcd', 'scx', 'https://maps/abcd')
    await manager.handleGameConnected('game-1')
    expect(setupsSent(), 'the map is still downloading').toEqual([])

    finishDownload('downloaded')
    await vi.waitFor(() => expect(setupsSent()).toHaveLength(1))
  })

  it('sends the setup only after everything it depends on', async () => {
    const { manager } = managerWithMapDownload(Promise.resolve('downloaded'))
    manager.setGameConfig(configWithMap('game-1'))
    // Lets the finished download be taken in.
    await Promise.resolve()
    await Promise.resolve()
    expect(setupsSent(), 'the process has yet to connect').toEqual([])

    await manager.handleGameConnected('game-1')
    const order = commands.map(([, command]) => command)
    expect(order.indexOf('settings')).toBeLessThan(order.indexOf('setupGame'))
    expect(setupsSent()).toHaveLength(1)
  })

  it('fails the game when its map download fails', async () => {
    const { manager } = managerWithMapDownload(Promise.reject(new Error('stalled')))
    const statuses: Array<{ state: string; extra?: unknown }> = []
    manager.on('gameStatus', status => statuses.push(status))

    manager.setGameConfig(configWithMap('game-1'))
    await vi.waitFor(() => expect(manager.getStatus()).toBeNull())
    expect(commands).toContainEqual(['game-1', 'quit'])
    expect(statuses.at(-1)?.state).toBe('error')
    expect(setupsSent()).toEqual([])
  })

  it('fails the game when its map download URL is rejected', async () => {
    const { manager } = managerWithMapDownload(Promise.resolve('urlRejected'))
    const statuses: Array<{ state: string; extra?: unknown }> = []
    manager.on('gameStatus', status => statuses.push(status))

    manager.setGameConfig(configWithMap('game-1'))
    await vi.waitFor(() => expect(manager.getStatus()).toBeNull())
    expect(commands).toContainEqual(['game-1', 'quit'])
    expect(statuses.at(-1)?.state).toBe('error')
    expect(setupsSent()).toEqual([])
  })
})

describe('ActiveGameManager relaunch after a crash before connecting', () => {
  let commands: Array<[string, string, ...any[]]>
  let statuses: Array<{ id: string; state: string; extra?: unknown }>

  function watch(manager: ActiveGameManager) {
    commands = []
    statuses = []
    manager.on('gameCommand', (gameId, command, ...args) => {
      commands.push([gameId, command, ...args])
    })
    manager.on('gameStatus', status => statuses.push(status))
    return manager
  }

  it('keeps the game launching, with nothing reported, when its first process crashes', () => {
    const manager = watch(makeManager())
    manager.setGameConfig(configFor('game-1'))
    statuses.length = 0

    manager.handleGameExit('game-1', UNFINISHED_IMPORT_TABLE_EXIT_CODE)

    expect(statuses).toEqual([])
    expect(commands).toEqual([])
    expect(manager.getStatus()).toMatchObject({ id: 'game-1', state: 'launching' })
  })

  it('keeps the game launching when its first process dies with an access violation', () => {
    const manager = watch(makeManager())
    manager.setGameConfig(configFor('game-1'))
    statuses.length = 0

    manager.handleGameExit('game-1', 0xc0000005, 300)

    expect(statuses).toEqual([])
    expect(manager.getStatus()).toMatchObject({ id: 'game-1', state: 'launching' })
  })

  it('keeps a replay launching when its first process crashes', () => {
    const manager = watch(makeManager())
    manager.setGameConfig(replayConfigFor('replay-1'))
    statuses.length = 0

    manager.handleGameExit('replay-1', UNFINISHED_IMPORT_TABLE_EXIT_CODE)

    expect(statuses).toEqual([])
    expect(manager.getStatus('replay-1')).toMatchObject({ state: 'launching', isReplay: true })
  })

  it('fails the game as usual when the relaunched process crashes the same way', () => {
    const manager = watch(makeManager())
    manager.setGameConfig(configFor('game-1'))
    manager.handleGameExit('game-1', UNFINISHED_IMPORT_TABLE_EXIT_CODE)
    statuses.length = 0

    manager.handleGameExit('game-1', UNFINISHED_IMPORT_TABLE_EXIT_CODE)

    expect(statuses).toEqual([
      expect.objectContaining({
        id: 'game-1',
        state: 'error',
        extra: expect.objectContaining({ message: expect.stringContaining('0x2bad1a7e') }),
      }),
    ])
    expect(manager.getStatus()).toBeNull()
  })

  it('fails the game as usual when the relaunched process exits any other way', () => {
    const manager = watch(makeManager())
    manager.setGameConfig(configFor('game-1'))
    manager.handleGameExit('game-1', UNFINISHED_IMPORT_TABLE_EXIT_CODE)

    manager.handleGameExit('game-1', 0xc0000005)

    expect(statuses.at(-1)).toMatchObject({ id: 'game-1', state: 'error' })
    expect(manager.getStatus()).toBeNull()
  })

  it('sends the relaunched process everything the first one would have been sent', async () => {
    const manager = watch(makeConnectableManager())
    const pubkey = manager.generateNetcodeV2SessionKeys()
    manager.setGameConfig(configFor('game-1'))
    // The server's handoff can arrive while the first process is still starting.
    manager.setNetcodeV2Setup('game-1', setupFor(pubkey))
    manager.handleGameExit('game-1', UNFINISHED_IMPORT_TABLE_EXIT_CODE)
    expect(commands).toEqual([])

    await manager.handleGameConnected('game-1')

    expect(commands.map(([, command]) => command)).toEqual([
      'localUser',
      'blockedUsers',
      'serverConfig',
      'settings',
      'netcodeV2Setup',
      'setupGame',
    ])
    expect(commands.find(([, command]) => command === 'netcodeV2Setup')?.[2]).toMatchObject({
      clientPrivateKey: expect.any(String),
    })
    expect(commands.find(([, command]) => command === 'settings')?.[2]).toMatchObject({
      returnCargoKey: 'q',
    })
    expect(manager.getStatus()?.state).toBe('configuring')
  })

  it('does not relaunch a game whose process had connected and then crashed', async () => {
    const manager = watch(makeConnectableManager())
    manager.setGameConfig(configFor('game-1'))
    await manager.handleGameConnected('game-1')

    manager.handleGameExit('game-1', 0xc0000005)

    expect(statuses.at(-1)).toMatchObject({ id: 'game-1', state: 'error' })
    expect(manager.getStatus()).toBeNull()
  })

  it('does not relaunch a game whose process had connected', async () => {
    const manager = watch(makeConnectableManager())
    manager.setGameConfig(configFor('game-1'))
    await manager.handleGameConnected('game-1')

    manager.handleGameExit('game-1', UNFINISHED_IMPORT_TABLE_EXIT_CODE)

    expect(statuses.at(-1)).toMatchObject({ id: 'game-1', state: 'error' })
    expect(manager.getStatus()).toBeNull()
  })
})

describe('ActiveGameManager map path', () => {
  async function mapPathFor(setup: Partial<GameLaunchConfig['setup']>) {
    const manager = makeConnectableManager()
    const config = configFor('game-1')
    Object.assign(config.setup, setup)
    manager.setGameConfig(config)
    await manager.handleGameConnected('game-1')
    return config.setup.mapPath
  }

  it("is in the map store for one of the server's maps", async () => {
    expect(await mapPathFor({})).toBe('map.scx')
  })

  it('is the copy made for a demo for a map file on this PC', async () => {
    expect(await mapPathFor({ isSandbox: true, isLocalMap: true })).toBe('copy.scx')
  })
})

describe('ActiveGameManager demo of a map file on this PC', () => {
  const PATH = 'C:\\Maps\\Plain Title.scx'

  function managerPlaying(setup: Partial<GameLaunchConfig['setup']>) {
    const manager = makeManager()
    const config = configFor('demo')
    Object.assign(config.setup, setup)
    Object.assign(config.setup.map!, { id: PATH, hash: 'abc' })
    manager.setGameConfig(config)
    const restarts: unknown[][] = []
    manager.on('sandboxRestart', (...args) => restarts.push(args))
    return { manager, config, restarts }
  }

  const request = { slots: [], cheats: [], inFront: true, carriedOver: {} as any }

  it('knows the file it is played on', () => {
    const { manager, config, restarts } = managerPlaying({ isSandbox: true, isLocalMap: true })
    const { hash, mapData } = config.setup.map as any
    expect(manager.getLocalMapFile('demo')).toEqual({ path: PATH, hash, format: mapData.format })
    expect(manager.getLocalMapFile('another game')).toBeUndefined()

    manager.handleSandboxRestart('demo', request)
    manager.handleSandboxRestart('another game', request)
    expect(restarts).toEqual([['demo', PATH, request]])
  })

  it.each([
    ["a demo of one of the server's maps", { isSandbox: true }],
    ['a game that is not a demo', { isLocalMap: true }],
  ])('has no file for %s', (_, setup) => {
    const { manager, restarts } = managerPlaying(setup)
    expect(manager.getLocalMapFile('demo')).toBeUndefined()
    manager.handleSandboxRestart('demo', request)
    expect(restarts).toEqual([])
  })

  it("passes on what a demo asks of its map's mining, with the file it is played on", () => {
    const asked: unknown[][] = []
    const mapPath = 'C:\\demo-maps\\abc\\map.scx'
    const request: DemoMiningRequest = { id: 1, mapPath, want: 'saved' }
    const gasRequest: DemoGasSpotsRequest = { id: 1, mapPath, geyser: [64, 32], race: 'p' }
    const playing = (setup: Partial<GameLaunchConfig['setup']>) => {
      const { manager, config } = managerPlaying({ ...setup, mapPath })
      manager.on('sandboxMining', (...args) => asked.push(args))
      manager.handleSandboxMining('demo', request)
      manager.handleSandboxMining('another game', request)
      manager.on('sandboxGasSpots', (...args) => asked.push(args))
      manager.handleSandboxGasSpots('demo', gasRequest)
      return (config.setup.map as any).hash
    }
    const hash = playing({ isSandbox: true })
    const file = { path: mapPath, hash, source: undefined }
    expect(asked).toEqual([
      ['demo', file, request],
      ['demo', file, gasRequest],
    ])
    playing({})
    expect(asked).toHaveLength(2)
  })

  it('has the mining of the version of its file that a demo has on', () => {
    const mapPath = 'C:\\demo-maps\\abc\\map.scx'
    const savedPath = 'C:\\demo-maps\\def\\map.scx'
    const { manager } = managerPlaying({ isSandbox: true, isLocalMap: true, mapPath })
    const files: unknown[] = []
    manager.on('sandboxMining', (_, file) => files.push(file))
    const request: DemoMiningRequest = { id: 1, mapPath: savedPath, want: 'saved' }
    manager.handleSandboxMining('demo', request)
    expect(files).toEqual([])

    manager.sendSandboxMapSaved('demo', savedPath, 'def')
    manager.handleSandboxMining('demo', request)
    expect(files).toEqual([{ path: savedPath, hash: 'def', source: PATH }])
  })
})

describe('ActiveGameManager replacing a game', () => {
  function sandboxConfigFor(gameId: string): GameLaunchConfig {
    const config = configFor(gameId)
    return { ...config, setup: { ...config.setup, isSandbox: true } } as GameLaunchConfig
  }

  function statusesOfReplacing(first: GameLaunchConfig, second: GameLaunchConfig) {
    const { manager } = makeManagerWithSettings()
    const statuses: Array<[id: string, state: string]> = []
    manager.on('gameStatus', ({ id, state }) => statuses.push([id, state]))
    manager.setGameConfig(first)
    manager.setGameConfig(second)
    return statuses
  }

  it.each([
    ['another sandbox game', sandboxConfigFor('game-2')],
    ['a match', configFor('game-2')],
  ])('reports a sandbox game as gone when it is replaced by %s', (_, replacement) => {
    expect(statusesOfReplacing(sandboxConfigFor('sandbox-1'), replacement)).toEqual([
      ['sandbox-1', 'launching'],
      ['sandbox-1', 'unknown'],
      ['game-2', 'launching'],
    ])
  })

  it('reports nothing more for a match that is replaced', () => {
    expect(statusesOfReplacing(configFor('game-1'), configFor('game-2'))).toEqual([
      ['game-1', 'launching'],
      ['game-2', 'launching'],
    ])
  })
})

describe('ActiveGameManager block list updates', () => {
  let manager: ActiveGameManager
  let commands: Array<[string, string, ...any[]]>
  let blockRequests: Array<[string, SbUserId, boolean]>

  beforeEach(() => {
    manager = makeManager()
    commands = []
    blockRequests = []
    manager.on('gameCommand', (gameId, command, ...args) => {
      commands.push([gameId, command, ...args])
    })
    manager.on('setUserBlocked', (gameId, userId, blocked) => {
      blockRequests.push([gameId, userId, blocked])
    })
  })

  it('forwards block list changes to the active game only', () => {
    manager.setBlockedUsers([makeSbUserId(5)])
    expect(commands).toEqual([])

    manager.setGameConfig(configFor('game-1'))
    manager.setBlockedUsers([makeSbUserId(5), makeSbUserId(6)])
    expect(commands).toContainEqual(['game-1', 'blockedUsers', [makeSbUserId(5), makeSbUserId(6)]])
  })

  it('relays in-game block requests and their failures for the active game only', () => {
    manager.setGameConfig(configFor('game-1'))

    manager.handleSetUserBlocked('game-0', makeSbUserId(5), true)
    manager.handleSetUserBlocked('game-1', makeSbUserId(6), true)
    expect(blockRequests).toEqual([['game-1', makeSbUserId(6), true]])

    const failure = { userId: makeSbUserId(6), blocked: true, reason: 'limitReached' as const }
    manager.blockRequestFailed('game-0', failure)
    manager.blockRequestFailed('game-1', failure)
    expect(commands.filter(([, command]) => command === 'blockRequestFailed')).toEqual([
      ['game-1', 'blockRequestFailed', failure],
    ])
  })

  it('relays in-game report requests and their results for the active game only', () => {
    const reportRequests: Array<[string, InGameReportRequest]> = []
    manager.on('reportPlayer', (gameId, request) => {
      reportRequests.push([gameId, request])
    })
    manager.setGameConfig(configFor('game-1'))

    const request = { userId: makeSbUserId(6), reason: 'griefing' as const, gameSeconds: 754 }
    manager.handleReportPlayer('game-0', request)
    manager.handleReportPlayer('game-1', request)
    expect(reportRequests).toEqual([['game-1', request]])

    const result = { userId: makeSbUserId(6), result: 'rateLimited' as const }
    manager.reportResult('game-0', result)
    manager.reportResult('game-1', result)
    expect(commands.filter(([, command]) => command === 'reportResult')).toEqual([
      ['game-1', 'reportResult', result],
    ])
  })
})

describe('ActiveGameManager watch-only games', () => {
  let manager: ActiveGameManager
  let localSettings: EventEmitter
  let scrSettings: { syncWithGameSettingsFile: ReturnType<typeof vi.fn> }
  let commands: Array<[string, string, ...any[]]>

  beforeEach(() => {
    ;({ manager, localSettings, scrSettings } = makeManagerWithSettings())
    commands = []
    manager.on('gameCommand', (gameId, command, ...args) => {
      commands.push([gameId, command, ...args])
    })
  })

  function setKeepReplays(keepReplaysAlongsideGames: boolean) {
    localSettings.emit('change', { keepReplaysAlongsideGames })
  }

  function quitsSentTo(gameId: string) {
    return commands.filter(([id, command]) => id === gameId && command === 'quit')
  }

  async function settingsSyncCount() {
    // The sync is started from a resolved promise, so let it run before counting.
    await Promise.resolve()
    await Promise.resolve()
    return scrSettings.syncWithGameSettingsFile.mock.calls.length
  }

  describe('with replays kept alongside other games', () => {
    beforeEach(() => setKeepReplays(true))

    it('keeps a replay running when a networked game launches', () => {
      expect(manager.setGameConfig(replayConfigFor('replay-1'))).toBe('replay-1')
      expect(manager.setGameConfig(configFor('game-1'))).toBe('game-1')

      expect(quitsSentTo('replay-1')).toEqual([])
      expect(manager.getStatus('replay-1')?.state).toBe('launching')
      expect(manager.getStatus()?.id).toBe('game-1')
    })

    it('launches a replay alongside a running networked game', () => {
      manager.setGameConfig(configFor('game-1'))
      manager.handleGameStart('game-1')
      expect(manager.setGameConfig(replayConfigFor('replay-1'))).toBe('replay-1')

      expect(commands).toEqual([])
      expect(manager.getStatus()).toMatchObject({ id: 'game-1', state: 'playing' })
      expect(manager.getStatus('replay-1')).toMatchObject({ state: 'launching', isReplay: true })
    })

    it('handles a replay exiting without disturbing the networked game', async () => {
      const statuses: Array<{ id: string; state: string }> = []
      manager.on('gameStatus', status => statuses.push(status))

      manager.setGameConfig(replayConfigFor('replay-1'))
      manager.handleGameStart('replay-1')
      manager.setGameConfig(configFor('game-1'))
      manager.handleGameStart('game-1')
      statuses.length = 0

      manager.handleGameExit('replay-1', 0)

      expect(statuses).toEqual([expect.objectContaining({ id: 'replay-1', state: 'unknown' })])
      expect(manager.getStatus('replay-1')).toBeNull()
      expect(manager.getStatus()).toMatchObject({ id: 'game-1', state: 'playing' })
      expect(commands).toEqual([])
      // The networked game still runs, so the settings file isn't read back yet.
      expect(await settingsSyncCount()).toBe(0)

      manager.handleGameResult('game-1', {}, 1000)
      expect(manager.getStatus()?.state).toBe('hasResult')
      manager.handleGameExit('game-1', 0)
      expect(await settingsSyncCount()).toBe(1)
    })

    it('handles a networked game exiting while a replay keeps running', async () => {
      const resends: unknown[] = []
      manager.on('resendReplay', request => resends.push(request))

      manager.setGameConfig(replayConfigFor('replay-1'))
      manager.handleGameStart('replay-1')
      const config = configFor('game-1')
      manager.setGameConfig({
        ...config,
        localUser: { id: makeSbUserId(1) },
        setup: { ...config.setup, resultCode: 'code' },
      } as unknown as GameLaunchConfig)
      manager.handleGameStart('game-1')
      manager.handleGameResult('game-1', {}, 1000, 'C:\\temp\\game-1.rep')
      manager.handleGameFinished('game-1')

      manager.handleGameExit('game-1', 0)

      expect(manager.getStatus()).toBeNull()
      expect(resends).toEqual([expect.objectContaining({ gameId: 'game-1' })])
      expect(manager.getStatus('replay-1')?.state).toBe('playing')
      expect(quitsSentTo('replay-1')).toEqual([])
      expect(await settingsSyncCount()).toBe(0)

      manager.handleGameExit('replay-1', 0)
      expect(await settingsSyncCount()).toBe(1)
    })

    it.each(['ReplayRejected', 'ReplaySeedMissing'])(
      'sends diagnostics instead of resending a replay the server rejected (%s)',
      code => {
        const resends: unknown[] = []
        const diagnostics: unknown[] = []
        manager.on('resendReplay', request => resends.push(request))
        manager.on('replayDiagnosticsRequested', request => diagnostics.push(request))

        const config = configFor('game-1')
        manager.setGameConfig({
          ...config,
          localUser: { id: makeSbUserId(1) },
          setup: { ...config.setup, resultCode: 'code' },
        } as unknown as GameLaunchConfig)
        manager.handleGameStart('game-1')
        manager.handleGameResult('game-1', {}, 1000, 'C:\\temp\\game-1.rep')
        manager.handleReplayRejected('game-1', code)
        // Requested only once the game exits, so the report carries its complete log.
        expect(diagnostics).toEqual([])
        manager.handleGameFinished('game-1')

        manager.handleGameExit('game-1', 0)

        expect(resends).toEqual([])
        expect(diagnostics).toEqual([
          { gameId: 'game-1', replayPath: 'C:\\temp\\game-1.rep', code },
        ])
      },
    )

    it('explains a load that failed because the graphics device was lost', () => {
      const lost: unknown[] = []
      manager.on('graphicsDeviceLost', (gameId, info) => lost.push({ gameId, info }))
      const statuses: unknown[] = []
      manager.on('gameStatus', status => statuses.push(status))
      const info = { lowMemory: false, gpus: ['GPU'] }
      manager.setGameConfig(configFor('game-1'))

      manager.handleGraphicsDeviceLost('some-other-game', info)
      expect(lost).toEqual([])
      manager.handleGraphicsDeviceLost('game-1', info)
      manager.handleSetupProgress('game-1', { state: GameStatus.Error, extra: 'lost' })

      expect(lost).toEqual([{ gameId: 'game-1', info }])
      expect(statuses.at(-1)).toMatchObject({
        id: 'game-1',
        state: 'error',
        launchErrorKind: 'graphicsDeviceLost',
      })
    })

    it('logs GPU resets for a lost graphics device, even once the game is gone', () => {
      vi.useFakeTimers()
      try {
        vi.mocked(logGpuResets).mockClear()
        manager.setGameConfig(configFor('game-1'))
        manager.handleGraphicsDeviceLost('game-1', { lowMemory: false, gpus: [] })
        manager.setGameConfig({})
        manager.handleGameExit('game-1', 0)
        expect(logGpuResets).not.toHaveBeenCalled()

        vi.advanceTimersByTime(10_000)
        expect(logGpuResets).toHaveBeenCalledOnce()
      } finally {
        vi.useRealTimers()
      }
    })

    it.each([undefined, 'ReplayRejected'])(
      "never sends a replaced game's replay as the next game's (rejected with %s)",
      rejectedCode => {
        const resends: unknown[] = []
        const diagnostics: unknown[] = []
        manager.on('resendReplay', request => resends.push(request))
        manager.on('replayDiagnosticsRequested', request => diagnostics.push(request))
        const configWithResultCode = (gameId: string) => {
          const config = configFor(gameId)
          return {
            ...config,
            localUser: { id: makeSbUserId(1) },
            setup: { ...config.setup, resultCode: `code-${gameId}` },
          } as unknown as GameLaunchConfig
        }

        // The first game's process is still uploading its replay when the next match launches.
        manager.setGameConfig(configWithResultCode('game-1'))
        manager.handleGameStart('game-1')
        manager.handleGameResult('game-1', {}, 1000, 'C:\\temp\\game-1.rep')
        if (rejectedCode) {
          manager.handleReplayRejected('game-1', rejectedCode)
        }
        manager.setGameConfig(configWithResultCode('game-2'))

        // The next game's process exits without ever getting to play.
        manager.handleGameExit('game-2', 0)

        expect(resends).toEqual([])
        expect(diagnostics).toEqual([])
      },
    )

    it('runs two replays at once', () => {
      manager.setGameConfig(replayConfigFor('replay-1'))
      manager.setGameConfig(replayConfigFor('replay-2'))

      expect(commands).toEqual([])
      expect(manager.getStatus('replay-1')?.state).toBe('launching')
      expect(manager.getStatus('replay-2')?.state).toBe('launching')
    })

    it('still quits a previous networked game when another one launches', () => {
      manager.setGameConfig(replayConfigFor('replay-1'))
      manager.setGameConfig(configFor('game-1'))
      manager.setGameConfig(configFor('game-2'))

      expect(commands).toEqual([['game-1', 'quit']])
      expect(manager.getStatus()?.id).toBe('game-2')
      expect(manager.getStatus('replay-1')?.state).toBe('launching')
    })

    it('configures a connecting replay instead of quitting it', () => {
      manager.setGameConfig(replayConfigFor('replay-1'))
      manager.setGameConfig(configFor('game-1'))

      // Connecting goes on to read the local settings, which never resolve here; the status
      // update before that read is what tells a tracked game apart from an abandoned one.
      manager.handleGameConnected('replay-1').catch(() => {})

      expect(quitsSentTo('replay-1')).toEqual([])
      expect(manager.getStatus('replay-1')?.state).toBe('configuring')
    })

    it('sends block list changes to every game', () => {
      manager.setGameConfig(replayConfigFor('replay-1'))
      manager.setGameConfig(configFor('game-1'))

      manager.setBlockedUsers([makeSbUserId(5)])

      expect(commands).toEqual([
        ['game-1', 'blockedUsers', [makeSbUserId(5)]],
        ['replay-1', 'blockedUsers', [makeSbUserId(5)]],
      ])
    })

    it('quits only the replays as the app exits', () => {
      manager.setGameConfig(replayConfigFor('replay-1'))
      manager.setGameConfig(replayConfigFor('replay-2'))
      manager.setGameConfig(configFor('game-1'))

      manager.quitWatchOnlyGamesOnAppExit()

      expect(commands).toEqual([
        ['replay-1', 'quit'],
        ['replay-2', 'quit'],
      ])
    })
  })

  describe('with replays kept alongside other games but launches going through Battle.net', () => {
    beforeEach(() => {
      localSettings.emit('change', {
        keepReplaysAlongsideGames: true,
        launchThroughBattleNet: true,
      })
    })

    it('quits a running replay when a networked game launches', () => {
      manager.setGameConfig(replayConfigFor('replay-1'))
      manager.setGameConfig(configFor('game-1'))

      expect(commands).toEqual([['replay-1', 'quit']])
      expect(manager.getStatus('replay-1')).toBeNull()
      expect(manager.getStatus()?.id).toBe('game-1')
    })

    it("doesn't launch a replay while a networked game is running", () => {
      manager.setGameConfig(configFor('game-1'))
      manager.handleGameStart('game-1')

      expect(manager.setGameConfig(replayConfigFor('replay-1'))).toBeNull()
      expect(commands).toEqual([])
      expect(manager.getStatus()).toMatchObject({ id: 'game-1', state: 'playing' })
    })
  })

  describe('with one game at a time', () => {
    beforeEach(() => setKeepReplays(false))

    it('quits a running replay when a networked game launches', () => {
      manager.setGameConfig(replayConfigFor('replay-1'))
      manager.setGameConfig(configFor('game-1'))

      expect(commands).toEqual([['replay-1', 'quit']])
      expect(manager.getStatus('replay-1')).toBeNull()
      expect(manager.getStatus()?.id).toBe('game-1')
    })

    it('replaces a running replay with a new one', () => {
      manager.setGameConfig(replayConfigFor('replay-1'))
      manager.setGameConfig(replayConfigFor('replay-2'))

      expect(commands).toEqual([['replay-1', 'quit']])
      expect(manager.getStatus('replay-1')).toBeNull()
      expect(manager.getStatus('replay-2')?.state).toBe('launching')
    })

    it('refuses a replay while a networked game runs, without touching the game', () => {
      const statuses: unknown[] = []
      manager.setGameConfig(configFor('game-1'))
      manager.handleGameStart('game-1')
      manager.on('gameStatus', status => statuses.push(status))

      expect(manager.setGameConfig(replayConfigFor('replay-1'))).toBeNull()

      expect(commands).toEqual([])
      expect(statuses).toEqual([])
      expect(manager.getStatus('replay-1')).toBeNull()
      expect(manager.getStatus()).toMatchObject({ id: 'game-1', state: 'playing' })
    })
  })
})
