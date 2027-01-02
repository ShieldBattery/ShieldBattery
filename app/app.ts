import { ZipArchive } from 'archiver'
import crypto from 'crypto'
import {
  app,
  BrowserWindow,
  clipboard,
  desktopCapturer,
  dialog,
  Menu,
  nativeImage,
  powerMonitor,
  protocol,
  screen,
  Session,
  shell,
} from 'electron'
import isDev from 'electron-is-dev'
import localShortcut from 'electron-localshortcut'
import { autoUpdater, NsisUpdater } from 'electron-updater'
import { readFile } from 'fs/promises'
import { createReadStream } from 'node:fs'
import fsPromises, { copyFile, mkdtemp } from 'node:fs/promises'
import http from 'node:http'
import type { Socket } from 'node:net'
import { availableParallelism, tmpdir } from 'node:os'
import path from 'node:path'
import { buffer } from 'node:stream/consumers'
import { container } from 'tsyringe'
import { URL } from 'url'
import swallowNonBuiltins from '../common/async/swallow-non-builtins'
import { DEEP_LINK_SCHEMES } from '../common/deep-links'
import { DISCORD_APPLICATION_IDS } from '../common/discord-presence'
import { getErrorStack } from '../common/errors'
import { GameStatus, stringToStatus } from '../common/games/game-status'
import { TwitchOauthFlowResult, TypedIpcMain, TypedIpcSender } from '../common/ipc'
import {
  LOCAL_MAP_IMAGE_PATH_PREFIX,
  LOCAL_MAP_LARGE_IMAGE_SUFFIX,
  LocalMapRootFolder,
} from '../common/map-library'
import { MAP_TILE_PATH_PREFIX, parseMapTilePath } from '../common/map-tiles'
import { LocalSettings } from '../common/settings/local-settings'
import { setAppId } from './app-id'
import { APP_ROOT } from './app-paths'
import { checkShieldBatteryFiles } from './check-shieldbattery-files'
import { getClientShellTemplate, renderClientShell } from './client-shell'
import currentSession from './current-session'
import { findNewestDesyncTables } from './desync-evidence-tables'
import { logCrashDumps, logMachineInfo, startLocalCrashReporter } from './diagnostics'
import { DiscordPresence, isDiscordRunning } from './discord-presence'
import { logElevationStatus } from './elevation'
import { registerCurrentProgram } from './file-association'
import { findInstallPath } from './find-install-path'
import { RegionLatencyManager } from './game-server-regions/region-latency-manager'
import { GameServerRegionList } from './game-server-regions/region-list'
import { ActiveGameManager } from './game/active-game-manager'
import { findBattleNetExe } from './game/battle-net-launch'
import { checkStarcraftPath } from './game/check-starcraft-path'
import createGameServer, { GameServer } from './game/game-server'
import { GameWindowMinimizer } from './game/game-window-minimizer'
import { logGpuResets } from './game/gpu-resets'
import { MapStore } from './game/map-store'
import { ReplayStore } from './game/replay-store'
import { classifyLaunchArgs, DeepLink } from './launch-args'
import { appLogBaseName, gameLogBaseName } from './log-paths'
import logger from './logger'
import { LocalMapLibraryService, setupLocalMapLibrary } from './map-library'
import { DemoMapCopies } from './map-library/demo-map-copies'
import { DemoMapFollower } from './map-library/demo-map-follower'
import { watchFile } from './map-library/file-watch'
import { LocalMapFiles } from './map-library/local-map-files'
import { resolveMapRoots, starcraftMapRoots } from './map-library/map-folders'
import { LOCAL_MAP_JPEG_QUALITY, LocalMapImages } from './map-library/map-images'
import { LocalMapTiles, MAP_TILE_JPEG_QUALITY } from './map-library/map-tiles'
import { WorkerMapFileReader } from './map-library/worker/map-reader-client'
import { RenderedMapImage, WorkerMapImageRenderer } from './map-library/worker/map-renderer-client'
import { BackgroundMining } from './mining-rates/background-mining'
import { DemoMining } from './mining-rates/demo-mining'
import { MiningMeasurer } from './mining-rates/mining-measurer'
import { PageMiningRatesServer } from './mining-rates/page-mining-rates-server'
import { SharedMiningRates } from './mining-rates/shared-mining-rates'
import { ReplayLibraryService, setupReplayLibrary } from './replay-library'
import { parseReplayChat, parseReplayMetadata } from './replay-library/replay-parser'
import { findNewestGameLog, findPreviousAppLogForShortCurrent } from './report-logs'
import { readScrInstallFile } from './scr-install-files'
import { LocalSettingsManager, ScrSettingsManager } from './settings'
import type { NewInstanceNotification } from './single-instance'
import SystemTray from './system-tray'
import { hideToTray, showWindow } from './tray-window'
import { getUserDataPath } from './user-data-path'
import { DEFAULT_IDLE_THRESHOLD_MS, UserIdleWatcher } from './user-idle-watcher'
import { isRunningUnderWine } from './wine'

const collectPromise = import('./security/client').then(m => m.collect)
/** Resolves to `undefined` unless the build configured an implementation to prefer. */
const collect2Promise = import('virtual:sb-security-impl').then(m => m.collect)

process
  .on('uncaughtException', function (err) {
    // NOTE(tec27): Electron seems to emit null errors sometimes? Not much we can do about logging
    // them. (One I have definitely seen this for is 'ResizeObserver loop limit exceeded', which
    // is an error that can be safely ignored anyway)
    if (!err) return

    console.error(err.stack ?? err)
    logger.error(err.stack ?? String(err))
    // TODO(tec27): We used to exit here, what's the right thing now? Close window? Show error
    // dialog to user?
  })
  .on('unhandledRejection', function (err) {
    logger.error((err as any).stack ?? String(err))
    if (err instanceof TypeError || err instanceof SyntaxError || err instanceof ReferenceError) {
      // TODO(tec27): We used to exit here, what's the right thing now? Close window? Show error
      // dialog to user?
    }
    // Other promise rejections are likely less severe, leave the process up but log it
  })

const ipcMain = new TypedIpcMain()

getUserDataPath()
startLocalCrashReporter()

/** Why the app is quitting, if the code that started the quit said so. */
let quitReason: string | undefined
let quitLogged = false

/** Quits the app, recording why so the log can tell a deliberate quit from any other exit. */
function quitApp(reason: string) {
  quitReason ??= reason
  app.quit()
}

app
  .on('before-quit', () => {
    if (quitLogged) return
    quitLogged = true
    logger.info(`Quitting: ${quitReason ?? 'no reason recorded'}`)
  })
  .on('child-process-gone', (_event, details) => {
    logger.error(
      `Child process gone: type=${details.type} reason=${details.reason} ` +
        `exitCode=${details.exitCode} name=${details.name ?? ''} ` +
        `serviceName=${details.serviceName ?? ''}`,
    )
    if (details.type === 'GPU') {
      logGpuResets().catch(swallowNonBuiltins)
    }
  })

let modelId: string
// We override the default auto-updater URL so that we can use our Spaces CDN instead, should be
// faster for people not in US East
let updateUrl: string
/**
 * The custom URL scheme this channel's build registers as an OS-level protocol handler
 * (`setAsDefaultProtocolClient`, below). The prod value reuses the "shieldbattery" name that also
 * serves as the renderer's in-app origin scheme (`protocol.registerSchemesAsPrivileged` and the
 * `will-navigate` handler): the two never interact, since an OS-launched link arrives as an argv
 * string parsed in `handleLaunchArgs`, never as a URL loaded into a webContents.
 */
let deepLinkScheme: string
/** The Discord application this channel publishes Rich Presence as. */
let discordApplicationId: string
switch ((app.name.split('-')[1] ?? '').toLowerCase()) {
  case 'local':
    modelId = 'net.shieldbattery.client.local'
    // We don't auto-update on this client so this doesn't really matter
    updateUrl = 'https://example.org/'
    deepLinkScheme = DEEP_LINK_SCHEMES.local
    discordApplicationId = DISCORD_APPLICATION_IDS.local
    break
  case 'staging':
    modelId = 'net.shieldbattery.client.staging'
    updateUrl = 'https://staging-cdn.shieldbattery.net/app/'
    deepLinkScheme = DEEP_LINK_SCHEMES.staging
    discordApplicationId = DISCORD_APPLICATION_IDS.staging
    break
  default:
    modelId = 'net.shieldbattery.client'
    updateUrl = 'https://cdn.shieldbattery.net/app/'
    deepLinkScheme = DEEP_LINK_SCHEMES.production
    discordApplicationId = DISCORD_APPLICATION_IDS.production
    break
}
setAppId(modelId)
app.setAppUserModelId(modelId)

autoUpdater.logger = logger
// We control the download ourselves to avoid problems with double-downloading that this library
// sometimes has
autoUpdater.autoDownload = false
autoUpdater.disableWebInstaller = true
// The default check that an update was signed by us shells out to PowerShell, which Wine can't
// run, so every update failed there. Under Wine the downloaded installer is still checked against
// the SHA-512 the update feed lists.
const nsisUpdater = autoUpdater as NsisUpdater
const verifyUpdatePublisher = nsisUpdater.verifyUpdateCodeSignature
nsisUpdater.verifyUpdateCodeSignature = async (publisherNames, updateFile) => {
  if (await isRunningUnderWine()) {
    logger.warn('Skipping the update publisher check under Wine')
    return null
  }
  return verifyUpdatePublisher(publisherNames, updateFile)
}
let downloadingUpdate = false

logger.info('Setting auto-updater url to: ' + updateUrl)
autoUpdater.setFeedURL({
  provider: 'generic',
  url: updateUrl,
  // NOTE(tec27): This is false for S3 because it doesn't support it, but I think Spaces will?
  useMultipleRangeRequest: true,
})

// Set up our main file's protocol to enable the necessary features
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'shieldbattery',
    privileges: {
      // Ensure we have localStorage/cookies available
      standard: true,
      // Act like https
      secure: true,
      bypassCSP: false,
      allowServiceWorkers: true,
      supportFetchAPI: true,
      corsEnabled: true,
    },
  },
])

// Keep a reference to the window and system tray objects so they don't get GC'd and closed
let mainWindow: BrowserWindow | null
let systemTray: SystemTray
// eslint-disable-next-line @typescript-eslint/no-unused-vars
let gameServer: GameServer
let replayLibrary: ReplayLibraryService | undefined
let localMapLibrary: LocalMapLibraryService | undefined
let localMapImages: LocalMapImages | undefined
let localMapTiles: LocalMapTiles | undefined
// The replay folders last handed to the library service, so a settings change is only forwarded
// when the resolved list actually differs. Seeded when the service is created.
let lastReplayFolders: string[] | undefined
let lastMapRoots: LocalMapRootFolder[] | undefined
// Whether the renderer has reported itself fully bootstrapped (see `rendererReady` in
// common/ipc.ts). Until then, `replaysOpen` sends are queued rather than sent: on a cold start the
// launch args are handled before the renderer's IPC listeners exist, and messages sent with no
// listener attached are silently dropped.
let rendererReady = false
let pendingReplaysToOpen: string[] = []
// The most recently seen deep link, held until the renderer reports ready. A newer link always
// replaces an older pending one: clicking several links in a row should open the last one clicked,
// not queue up every click.
let pendingDeepLink: DeepLink | undefined
let discordPresence: DiscordPresence | undefined
// Only one Twitch OAuth flow can run at a time (it binds a fixed loopback port).
let twitchOauthFlowActive = false
// Settles the in-flight Twitch OAuth flow early (set while one is running).
let cancelActiveTwitchOauthFlow: (() => void) | undefined

export function notifyNewInstance(data: NewInstanceNotification) {
  logger.info(
    `Another instance was launched, handing off to this one` +
      (data.foregroundGranted !== undefined
        ? ` (foregroundGranted=${data.foregroundGranted})`
        : ''),
  )
  bringWindowForward()

  if (data.args.length > 1) {
    handleLaunchArgs(data.args.slice(1))
  }
}

function bringWindowForward() {
  if (mainWindow) {
    if (!mainWindow.isVisible()) {
      showWindow(mainWindow)
    } else {
      if (mainWindow.isMinimized()) {
        mainWindow.restore()
      }
      mainWindow.focus()
    }
  }
}

function handleLaunchArgs(args: string[]) {
  logger.info(`Handling launch args: ${JSON.stringify(args)}`)

  const { replayPaths, deepLink } = classifyLaunchArgs(args, deepLinkScheme)

  if (replayPaths.length) {
    const replays = replayPaths.map(p => path.resolve('.', p))
    if (rendererReady) {
      TypedIpcSender.from(mainWindow?.webContents).send('replaysOpen', replays)
    } else {
      pendingReplaysToOpen.push(...replays)
    }
    if (mainWindow) showWindow(mainWindow)
  }

  if (deepLink) {
    openDeepLink(deepLink)
    if (mainWindow) showWindow(mainWindow)
  }
}

/** Opens a deep link in the renderer, holding it until the renderer is ready if it isn't yet. */
function openDeepLink(deepLink: DeepLink) {
  if (rendererReady) {
    sendDeepLink(deepLink)
  } else {
    pendingDeepLink = deepLink
  }
}

function sendDeepLink(deepLink: DeepLink) {
  const sender = TypedIpcSender.from(mainWindow?.webContents)
  switch (deepLink.type) {
    case 'lobby':
      sender.send('lobbyDeepLink', deepLink.lobbyId)
      break
    case 'game':
      sender.send('gameDeepLink', {
        gameId: deepLink.gameId,
        timestampSeconds: deepLink.timestampSeconds,
      })
      break
    default:
      deepLink satisfies never
  }
}

/**
 * Returns the path of a file from the Discord Social SDK, which release builds ship beside the app
 * and which goes in the checkout's `discord-sdk` folder during development.
 */
function discordSdkPath(fileName: string): string {
  return path.resolve(app.getAppPath(), '../discord-sdk', fileName)
}

/** Reads a text file that ships beside the app, or returns `undefined` if this build lacks it. */
async function readShippedFile(filePath: string): Promise<string | undefined> {
  try {
    return await readFile(filePath, 'utf8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw err
  }
}

/** The default replay folder, indexed when the user hasn't configured their own. */
function defaultReplayFolder(): string {
  return path.join(app.getPath('documents'), 'Starcraft', 'maps', 'replays')
}

/**
 * The absolute folders the replay library should index for the given settings: the user's
 * configured list, normalized with empty entries dropped. `undefined` (the folders were never
 * configured) falls back to the default folder; an explicit empty array (the user removed every
 * configured folder) resolves to `[]`, indexing nothing. Both are ordinary durable states.
 */
function resolveReplayFolders(settings: Readonly<Partial<LocalSettings>>): string[] {
  const configured = settings.replayLibraryFolders
  if (configured === undefined) {
    return [defaultReplayFolder()]
  }
  return configured.map(folder => path.normalize(folder)).filter(folder => folder.length > 0)
}

/** The folders the local map index covers for the given settings. */
function mapRootsForSettings(settings: Readonly<Partial<LocalSettings>>): LocalMapRootFolder[] {
  return resolveMapRoots({
    starcraftPath: settings.starcraftPath,
    documentsPath: app.getPath('documents'),
    addedFolders: settings.mapLibraryFolders ?? [],
  })
}

let cachedIds: [number, string][] = []
let cachedIdPath: string | undefined

async function cacheIdsIfNeeded(newPath?: string, force?: boolean) {
  if (force || newPath !== cachedIdPath || !cachedIds.length) {
    const collect = (await collect2Promise) ?? (await collectPromise)
    cachedIds = await collect(msg => logger.error(msg), modelId, newPath)
    cachedIdPath = newPath
  }
}

async function createLocalSettings() {
  const sbSessionName = process.env.SB_SESSION
  const fileName = sbSessionName ? `settings-${sbSessionName}.json` : 'settings.json'
  const settings = new LocalSettingsManager(path.join(getUserDataPath(), fileName))
  await settings.untilInitialized()
  await cacheIdsIfNeeded((await settings.get()).starcraftPath, true /* force */)
  return settings
}

async function createScrSettings() {
  const sbSessionName = process.env.SB_SESSION
  const fileName = sbSessionName ? `scr-settings-${sbSessionName}.json` : 'scr-settings.json'
  const settings = new ScrSettingsManager(
    path.join(getUserDataPath(), fileName),
    path.join(app.getPath('documents'), 'StarCraft', 'CSettings.json'),
    path.join(
      getUserDataPath(),
      sbSessionName ? `CSettings-${sbSessionName}.json` : 'CSettings.json',
    ),
  )
  await settings.untilInitialized()
  return settings
}

/** How long we'll wait for the user to complete the Twitch authorization in their browser. */
const TWITCH_OAUTH_TIMEOUT_MS = 5 * 60 * 1000

/** The page shown in the user's browser once the flow finishes and they can return to the app. */
const TWITCH_OAUTH_RESULT_PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>ShieldBattery</title>
<style>
  html, body { margin: 0; height: 100%; }
  body { display: flex; align-items: center; justify-content: center;
    font-family: system-ui, -apple-system, sans-serif; background: #10151e; color: #e0e7f0; }
  .card { text-align: center; padding: 32px; }
  h1 { font-size: 20px; font-weight: 600; margin: 0 0 8px; }
  p { margin: 0; color: #abbeda; }
</style>
</head>
<body>
  <div class="card">
    <h1>Return to ShieldBattery</h1>
    <p>You can close this browser tab now.</p>
  </div>
</body>
</html>`

/**
 * Runs the Twitch OAuth authorization flow for the desktop app. Rather than an in-app window (which
 * would force users to sign into Twitch again), we open the authorize URL in the user's real browser
 * -- reusing their existing Twitch session -- and capture the redirect with a temporary loopback
 * HTTP server. The server binds the `localhost` port taken from the authorize URL's `redirect_uri`
 * (a fixed port registered with Twitch; see `DESKTOP_REDIRECT_URI` in server-rs `twitch.rs`) and
 * resolves with the `code`/`state` -- or an error -- from the first redirect whose `state` matches
 * the one we started with.
 */
function runTwitchOauthFlow(authorizeUrl: string): Promise<TwitchOauthFlowResult> {
  let redirect: URL
  let expectedState: string
  try {
    // authorizeUrl arrives from the renderer over IPC and is handed to shell.openExternal below --
    // treat it as untrusted (a compromised renderer could otherwise use this to open arbitrary
    // external URL schemes) and pin it to Twitch's authorize endpoint with our exact loopback
    // redirect before acting on any of it.
    const parsed = new URL(authorizeUrl)
    if (parsed.origin !== 'https://id.twitch.tv' || parsed.pathname !== '/oauth2/authorize') {
      return Promise.resolve({
        error: 'invalid_request',
        errorDescription: `Authorize URL was not a Twitch authorize URL: ${parsed.href}`,
      })
    }

    const state = parsed.searchParams.get('state')
    if (!state) {
      return Promise.resolve({
        error: 'invalid_request',
        errorDescription: 'Authorize URL was missing a state param',
      })
    }
    expectedState = state

    const redirectUri = parsed.searchParams.get('redirect_uri')
    if (!redirectUri) {
      return Promise.resolve({
        error: 'invalid_request',
        errorDescription: 'Authorize URL was missing a redirect_uri',
      })
    }
    redirect = new URL(redirectUri)
    if (
      redirect.protocol !== 'http:' ||
      redirect.hostname !== 'localhost' ||
      redirect.pathname !== '/twitch/callback'
    ) {
      return Promise.resolve({
        error: 'invalid_request',
        errorDescription: `Authorize URL redirect_uri was not the expected loopback redirect: ${redirect.href}`,
      })
    }
  } catch (err) {
    return Promise.resolve({ error: 'invalid_request', errorDescription: getErrorStack(err) })
  }

  const port = Number(redirect.port)
  if (!port) {
    return Promise.resolve({
      error: 'invalid_request',
      errorDescription: `Authorize URL redirect_uri had no port: ${redirect.href}`,
    })
  }

  return new Promise<TwitchOauthFlowResult>(resolve => {
    let settled = false
    let timeout: ReturnType<typeof setTimeout> | undefined
    // Track live connections so we can forcibly tear them down when the flow finishes. Shared by
    // both servers below, since either one might accept the browser's callback connection.
    const sockets = new Set<Socket>()

    const finish = (result: TwitchOauthFlowResult) => {
      if (settled) {
        return
      }
      settled = true
      // Cancellation settles like a decline; once settled the loopback port and single-flight
      // lock are released, so there's nothing left to cancel.
      cancelActiveTwitchOauthFlow = undefined
      if (timeout) {
        clearTimeout(timeout)
      }
      server.close()
      // serverV6 may never have started listening at all (IPv6 unavailable, port already held,
      // etc.), and closing a server that never listened reports an ERR_SERVER_NOT_RUNNING error
      // through its close callback. Pass a no-op callback so that's swallowed here instead of
      // going anywhere it could crash or spam logs.
      serverV6.close(() => {})
      // server.close() stops accepting new connections but leaves already-open ones intact -- the
      // external browser holds its callback connection open with keep-alive (and may open a stray
      // favicon connection too). While any socket is still bound to the fixed loopback port, a
      // second link attempt can't re-bind it and fails with EADDRINUSE (particularly on Windows).
      // resetAndDestroy() sends an RST so the port is released immediately, with no lingering
      // TIME_WAIT socket to block the rebind.
      for (const socket of sockets) {
        socket.resetAndDestroy()
      }
      resolve(result)
    }

    // Lets the caller settle this flow early (e.g. the user abandoned the browser tab) instead of
    // waiting out the full timeout.
    cancelActiveTwitchOauthFlow = () =>
      finish({ error: 'access_denied', errorDescription: 'The link attempt was canceled.' })

    // Handles the redirect request on whichever loopback server (IPv4 or IPv6) receives it.
    // Factored out so both servers below run the exact same logic.
    const handleCallbackRequest = (req: http.IncomingMessage, res: http.ServerResponse) => {
      const requestUrl = new URL(req.url ?? '/', `http://127.0.0.1:${port}`)
      const state = requestUrl.searchParams.get('state')
      // Ignore stray hits (favicon fetches, port scans, an unrelated tab); only the redirect
      // carrying the state we issued should settle the flow.
      if (state !== expectedState) {
        res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
        res.end('Not found')
        return
      }

      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      // Settle only once the result page has flushed to the browser, since finish() resets the
      // connection out from under it.
      res.end(TWITCH_OAUTH_RESULT_PAGE, () => {
        finish({
          code: requestUrl.searchParams.get('code') ?? undefined,
          state: state ?? undefined,
          error: requestUrl.searchParams.get('error') ?? undefined,
          errorDescription: requestUrl.searchParams.get('error_description') ?? undefined,
        })
      })
    }

    // Adds a connection's socket to the shared set above so finish() can tear it down. Attached to
    // both servers so a connection accepted by either one is tracked.
    const onConnection = (socket: Socket) => {
      sockets.add(socket)
      socket.on('close', () => {
        sockets.delete(socket)
      })
    }

    // The primary server: IPv4 loopback. This one drives the flow -- its listen callback starts
    // the timeout and opens the browser, and its error handler fails the whole flow.
    const server = http.createServer(handleCallbackRequest)
    server.on('connection', onConnection)
    server.on('error', err => {
      finish({ error: 'server_failed', errorDescription: getErrorStack(err) })
    })

    // A second, best-effort server on the IPv6 loopback address (see the comment at the `listen`
    // calls below for why). Nothing about the flow waits on or is gated by this server: it's not
    // involved in settling the promise except via the shared `handleCallbackRequest`/`sockets`
    // above, should the browser happen to connect to it instead of the IPv4 one.
    const serverV6 = http.createServer(handleCallbackRequest)
    serverV6.on('connection', onConnection)
    serverV6.on('error', err => {
      // Non-fatal: this server is a nice-to-have, not a requirement. Bind failures here are
      // expected on systems where IPv6 is disabled or unavailable (EAFNOSUPPORT, EADDRNOTAVAIL),
      // and can also happen if a lingering socket from a previous run is still holding the port
      // (EADDRINUSE). Either way, the flow continues IPv4-only.
      logger.warning(
        `Failed to bind the IPv6 loopback for the Twitch OAuth callback, continuing ` +
          `IPv4-only: ${getErrorStack(err)}`,
      )
    })

    // Bind loopback-only so the callback isn't reachable from the network. We bind both loopback
    // stacks because the redirect_uri's host is `localhost` (Twitch only allows plain-http
    // redirect URLs for the literal `localhost` host, so we can't pin this to 127.0.0.1 instead),
    // and on some systems -- e.g. a hosts file that maps `localhost` only to `::1` -- that resolves
    // to the IPv6 loopback address rather than the IPv4 one. Binding both means the browser reaches
    // us whichever address it resolves `localhost` to and picks. The IPv6 bind is strictly
    // best-effort (see its `error` handler above): only the IPv4 server's listen callback below
    // starts the timeout and opens the browser, so systems without IPv6 work exactly as before.
    server.listen(port, '127.0.0.1', () => {
      timeout = setTimeout(() => {
        finish({
          error: 'timeout',
          errorDescription: 'Timed out waiting for Twitch authorization.',
        })
      }, TWITCH_OAUTH_TIMEOUT_MS)

      shell.openExternal(authorizeUrl).catch(err => {
        finish({ error: 'open_failed', errorDescription: getErrorStack(err) })
      })
    })
    serverV6.listen(port, '::1')
  })
}

function setupIpc(localSettings: LocalSettingsManager, scrSettings: ScrSettingsManager) {
  ipcMain.on('rendererReady', () => {
    logger.verbose('Renderer reported ready')
    rendererReady = true
    if (pendingReplaysToOpen.length) {
      TypedIpcSender.from(mainWindow?.webContents).send('replaysOpen', pendingReplaysToOpen)
      pendingReplaysToOpen = []
    }
    if (pendingDeepLink) {
      sendDeepLink(pendingDeepLink)
      pendingDeepLink = undefined
    }
  })

  ipcMain.handle('logMessage', (event, level, message) => {
    logger.log(level, message)
  })

  ipcMain.handle('settingsOverwriteBlizzardFile', async () => {
    await scrSettings.writeGameSettingsFile()
  })

  ipcMain.handle('settingsLocalGet', async () => {
    try {
      return await localSettings.get()
    } catch (err: unknown) {
      logger.error('Error getting local settings: ' + err)
      throw err
    }
  })
  ipcMain.handle('settingsScrGet', async () => {
    try {
      return await scrSettings.get()
    } catch (err: unknown) {
      logger.error('Error getting SC:R settings: ' + err)
      throw err
    }
  })
  ipcMain.handle('settingsLocalMerge', (event, settings) => {
    // This will trigger a change if things changed, which will then emit a `settingsLocalChanged`
    localSettings.merge(settings).catch(err => {
      logger.error('Error merging local settings: ' + err)
    })
  })
  ipcMain.handle('settingsScrMerge', (event, settings) => {
    // This will trigger a change if things changed, which will then emit a `settingsScrChanged`
    scrSettings.merge(settings).catch(err => {
      logger.error('Error merging SC:R settings: ' + err)
    })
  })
  ipcMain.handle('settingsScrGetBlizzard', () => scrSettings.getBlizzardSettings())
  ipcMain.handle('settingsScrCopyFromBlizzard', () => scrSettings.copyFromBlizzard())
  ipcMain.handle('windowGetStatus', async () => {
    if (!mainWindow) {
      return {
        focused: false,
        maximized: false,
      }
    }

    return {
      focused: mainWindow.isFocused(),
      maximized: mainWindow.isMaximized(),
    }
  })

  ipcMain.handle('twitchOauthFlow', async (event, authorizeUrl) => {
    if (twitchOauthFlowActive) {
      return {
        error: 'flow_in_progress',
        errorDescription: 'A Twitch account linking attempt is already in progress.',
      } satisfies TwitchOauthFlowResult
    }

    twitchOauthFlowActive = true
    try {
      const result = await runTwitchOauthFlow(authorizeUrl)
      // Bring the app back to the foreground now that the browser detour is done.
      if (mainWindow) {
        showWindow(mainWindow)
      }
      return result
    } finally {
      twitchOauthFlowActive = false
    }
  })
  ipcMain.handle('twitchOauthFlowCancel', () => {
    cancelActiveTwitchOauthFlow?.()
  })

  let lastRunAppAtSystemStart: boolean | undefined
  let lastRunAppAtSystemStartMinimized: boolean | undefined

  localSettings.on('change', settings => {
    if (
      lastRunAppAtSystemStart !== settings.runAppAtSystemStart ||
      lastRunAppAtSystemStartMinimized !== settings.runAppAtSystemStartMinimized
    ) {
      app.setLoginItemSettings({
        openAtLogin: settings.runAppAtSystemStart,
        args: [settings.runAppAtSystemStartMinimized ? '--hidden' : ''],
      })
      lastRunAppAtSystemStart = settings.runAppAtSystemStart
      lastRunAppAtSystemStartMinimized = settings.runAppAtSystemStartMinimized
    }

    if (localMapLibrary) {
      const roots = mapRootsForSettings(settings)
      if (
        !lastMapRoots ||
        roots.length !== lastMapRoots.length ||
        roots.some(
          (root, i) => root.key !== lastMapRoots![i].key || root.path !== lastMapRoots![i].path,
        )
      ) {
        lastMapRoots = roots
        localMapLibrary.setRoots(roots)
      }
    }

    if (replayLibrary) {
      const folders = resolveReplayFolders(settings)
      if (
        !lastReplayFolders ||
        folders.length !== lastReplayFolders.length ||
        folders.some((folder, i) => folder !== lastReplayFolders![i])
      ) {
        lastReplayFolders = folders
        replayLibrary.setWatchedFolders(folders)
      }
    }

    TypedIpcSender.from(mainWindow?.webContents).send('settingsLocalChanged', settings)
  })
  scrSettings.on('change', settings => {
    TypedIpcSender.from(mainWindow?.webContents).send('settingsScrChanged', settings)
  })

  ipcMain
    .on('windowClose', (_, shouldDisplayCloseHint) => {
      localSettings
        .get()
        .then(({ quitOnClose }) => {
          if (!mainWindow) {
            return
          }
          if (quitOnClose) {
            quitApp('window close button (quit on close)')
          } else if (systemTray) {
            hideToTray(mainWindow)
            if (shouldDisplayCloseHint) systemTray.displayHowToCloseHint()
          } else {
            mainWindow.close()
          }
        })
        .catch(err => {
          logger.error(`Error closing window: ${getErrorStack(err)}`)
        })
    })
    .on('windowMaximize', () => {
      if (!mainWindow) {
        return
      }
      if (mainWindow.isMaximized()) {
        mainWindow.unmaximize()
      } else {
        mainWindow.maximize()
      }
    })
    .on('windowMinimize', () => {
      if (!mainWindow) {
        return
      }
      mainWindow.minimize()
    })

  let updateState:
    | 'updaterUpToDate'
    | 'updaterNewVersionFound'
    | 'updaterNewVersionDownloaded'
    | 'updaterDownloadError' = 'updaterUpToDate'
  const sendUpdateState = () => {
    if (mainWindow) {
      mainWindow.webContents.send(updateState)
    }
  }
  autoUpdater
    .on('update-available', () => {
      updateState = 'updaterNewVersionFound'
      if (!downloadingUpdate) {
        downloadingUpdate = true
        autoUpdater.downloadUpdate().catch(err => {
          logger.error(`Error downloading update: ${err?.stack ?? err}`)
        })
      }
      sendUpdateState()
    })
    .on('update-not-available', () => {
      updateState = 'updaterUpToDate'
      sendUpdateState()
    })
    .on('update-downloaded', () => {
      updateState = 'updaterNewVersionDownloaded'
      downloadingUpdate = false
      sendUpdateState()
    })
    .on(
      'download-progress',
      (progressInfo: {
        total: number
        delta: number
        transferred: number
        percent: number
        bytesPerSecond: number
      }) => {
        mainWindow?.webContents.send('updaterDownloadProgress', {
          bytesTransferred: progressInfo.transferred,
          totalBytes: progressInfo.total,
          bytesPerSecond: progressInfo.bytesPerSecond,
        })
      },
    )
    .on('error', () => {
      if (updateState === 'updaterNewVersionFound') {
        updateState = 'updaterDownloadError'
        downloadingUpdate = false
        sendUpdateState()
      }
    })

  ipcMain
    .on('updaterQuitAndInstall', () => {
      quitReason ??= 'installing update'
      autoUpdater.quitAndInstall()
    })
    .on('updaterGetState', event => {
      TypedIpcSender.from(event.sender).send(updateState)
    })

  if (!isDev) {
    ipcMain.on('networkSiteConnected', () => {
      autoUpdater.checkForUpdates().catch(err => {
        logger.error(`Error checking for updates: ${err?.stack ?? err}`)
      })
    })
  }

  ipcMain.on('chatNewMessage', (event, data) => {
    if (mainWindow && !mainWindow.isFocused()) {
      if (systemTray) {
        systemTray.showTransientUnreadIcon(data.urgent)
      }

      if (data.urgent && data.flashTaskbar) {
        mainWindow.flashFrame(true)
      }
    }
  })

  ipcMain.on('chatUnreadState', (event, data) => {
    if (systemTray) {
      systemTray.setTrackedUnread(data)
    }
  })

  ipcMain.on('userAttentionRequired', event => {
    if (mainWindow && !mainWindow.isFocused()) {
      mainWindow.flashFrame(true)
    }
  })

  ipcMain.handle(
    'discordCanShowActivity',
    async () => !!discordPresence?.isLoaded && (await isDiscordRunning()),
  )
  ipcMain.on('discordSetActivity', (event, activity) => {
    discordPresence?.setActivity(activity)
  })

  ipcMain.handle('pathsGetDocumentsPath', async event => {
    return app.getPath('documents')
  })

  ipcMain.handle('licensesGetGameNotices', () =>
    readShippedFile(path.resolve(app.getAppPath(), '../game/dist/THIRD_PARTY_NOTICES.txt')),
  )
  ipcMain.handle('licensesGetDiscordSdkNotices', () =>
    readShippedFile(discordSdkPath('License-Notices.txt')),
  )

  ipcMain.handle('pathsShowItemInFolder', async (event, path) => {
    shell.showItemInFolder(path)
  })

  ipcMain.handle('securityGetClientIds', async event => {
    await cacheIdsIfNeeded((await localSettings.get()).starcraftPath)
    return cachedIds
  })

  ipcMain.handle('securityCollectRequest', async (_event, nonce, requestHash) => {
    const { collectRequest } = await import('virtual:sb-security-impl')
    return collectRequest?.(nonce, requestHash, (await localSettings.get()).starcraftPath)
  })

  ipcMain.handle('settingsAutoPickStarcraftPath', async event => {
    let starcraftPath = await findInstallPath()
    const found = !!starcraftPath
    if (!starcraftPath) {
      starcraftPath = process.env['ProgramFiles(x86)']
        ? `${process.env['ProgramFiles(x86)']}\\Starcraft`
        : `${process.env.ProgramFiles}\\Starcraft`
    }
    localSettings.merge({ starcraftPath }).catch(swallowNonBuiltins)

    return found
  })

  ipcMain.handle('settingsCheckStarcraftPath', async (event, path) => {
    cacheIdsIfNeeded(path).catch(swallowNonBuiltins)
    return checkStarcraftPath(path)
  })

  ipcMain.handle('settingsBrowseForStarcraft', async (event, defaultPath) => {
    const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow!, {
      title: 'Select StarCraft folder',
      defaultPath,
      properties: ['openDirectory'],
    })

    return { canceled, filePaths }
  })

  ipcMain.handle('settingsFindBattleNetPath', async () => {
    return findBattleNetExe()
  })

  ipcMain.handle('settingsBrowseForBattleNet', async (event, defaultPath) => {
    const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow!, {
      title: 'Select Battle.net.exe',
      defaultPath,
      properties: ['openFile'],
      filters: [{ name: 'Battle.net', extensions: ['exe'] }],
    })

    return { canceled, filePaths }
  })

  ipcMain.handle('settingsBrowseForFolder', async (event, options) => {
    const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow!, {
      title: options.title,
      defaultPath: options.defaultPath,
      properties: ['openDirectory'],
    })

    return { canceled, filePaths }
  })

  ipcMain.handle('settingsGetDefaultReplayFolder', async () => defaultReplayFolder())

  ipcMain.handle('settingsGetStarcraftMapFolders', async () =>
    starcraftMapRoots({
      starcraftPath: (await localSettings.get()).starcraftPath,
      documentsPath: app.getPath('documents'),
    }),
  )

  ipcMain.handle('settingsGetPrimaryResolution', async event => {
    const primaryDisplay = screen.getPrimaryDisplay()
    return primaryDisplay.size
  })

  ipcMain.handle('settingsGetMonitorInfo', async event => {
    const primary = screen.getPrimaryDisplay()
    const monitors = screen.getAllDisplays()
    return { primary, monitors }
  })

  const activeGameManager = container.resolve(ActiveGameManager)
  const gameWindowMinimizer = new GameWindowMinimizer(() => mainWindow)

  activeGameManager
    .on('gameProcessLaunching', gameId => {
      gameWindowMinimizer.gameLaunching(gameId)
    })
    .on('gameWindowShown', () => {
      // Waiting for the game's window keeps the app on screen (and in the foreground, so the game
      // can take the foreground from it) for as long as the game is waiting on a game server.
      // A background test instance is already behind the user's windows, and bringing it back
      // after the game would take their focus.
      if (process.env.SB_APP_BACKGROUND === '1') {
        return
      }
      localSettings
        .get()
        .then(({ minimizeWhilePlaying }) => {
          if (minimizeWhilePlaying) {
            gameWindowMinimizer.minimizeForGames()
          }
        })
        .catch(err => {
          logger.error(`Error reading settings to minimize for a game: ${getErrorStack(err)}`)
        })
    })
    .on('gameProcessEnded', gameId => {
      gameWindowMinimizer.gameEnded(gameId)
    })
    .on('gameStatus', status => {
      TypedIpcSender.from(mainWindow?.webContents).send('activeGameStatus', status)
    })
    .on('battleNetLaunchFailed', (gameId, reason) => {
      TypedIpcSender.from(mainWindow?.webContents).send(
        'activeGameBattleNetLaunchFailed',
        gameId,
        reason,
      )
    })
    .on('graphicsDeviceLost', (gameId, info) => {
      TypedIpcSender.from(mainWindow?.webContents).send(
        'activeGameGraphicsDeviceLost',
        gameId,
        info,
      )
    })
    .on('gameResult', info => {
      TypedIpcSender.from(mainWindow?.webContents).send('activeGameResult', info)
    })
    .on('replaySaved', (gameId, replayPath) => {
      TypedIpcSender.from(mainWindow?.webContents).send('activeGameReplaySaved', gameId, replayPath)
    })
    .on('resendReplay', request => {
      // Pass to renderer process since its network stack is more reliable
      TypedIpcSender.from(mainWindow?.webContents).send('activeGameResendReplay', request)
    })
    .on('replayDiagnosticsRequested', request => {
      TypedIpcSender.from(mainWindow?.webContents).send(
        'activeGameReplayDiagnosticsRequested',
        request,
      )
    })
    .on('setUserBlocked', (gameId, userId, blocked) => {
      TypedIpcSender.from(mainWindow?.webContents).send(
        'activeGameSetUserBlocked',
        gameId,
        userId,
        blocked,
      )
    })
    .on('reportPlayer', (gameId, request) => {
      TypedIpcSender.from(mainWindow?.webContents).send('activeGameReportPlayer', gameId, request)
    })
    .on('sandboxRestart', (gameId, mapPath, request) => {
      TypedIpcSender.from(mainWindow?.webContents).send(
        'activeGameSandboxRestart',
        gameId,
        mapPath,
        request,
      )
    })

  app.on('will-quit', () => activeGameManager.quitWatchOnlyGamesOnAppExit())

  ipcMain.handle('activeGameClearConfig', (event, gameId) =>
    activeGameManager.clearGameConfig(gameId),
  )
  ipcMain.handle('activeGameSetConfig', (event, config) => {
    try {
      return activeGameManager.setGameConfig(config)
    } catch (err: any) {
      logger.error(`Error setting game config: ${getErrorStack(err)}`)
      return null
    }
  })
  ipcMain.on('activeGameReadFilesAhead', () => activeGameManager.readGameFilesAhead())
  ipcMain.handle('activeGameGenNetcodeV2SessionKeys', () =>
    activeGameManager.generateNetcodeV2SessionKeys(),
  )
  ipcMain.handle('activeGameSetNetcodeV2Setup', (event, gameId, setup) =>
    activeGameManager.setNetcodeV2Setup(gameId, setup),
  )
  ipcMain.handle('activeGameSetBlockedUsers', (event, blockedUsers) =>
    activeGameManager.setBlockedUsers(blockedUsers),
  )
  ipcMain.handle('activeGameBlockRequestFailed', (event, gameId, failure) =>
    activeGameManager.blockRequestFailed(gameId, failure),
  )
  ipcMain.handle('activeGameReportResult', (event, gameId, result) =>
    activeGameManager.reportResult(gameId, result),
  )
  if (isDev) {
    // Dev-only handlers: a release game build doesn't implement the underlying commands anyway,
    // but there's no reason to expose these outside of development.
    ipcMain.handle('activeGameDebugQueryState', (event, gameId) =>
      activeGameManager.debugQueryState(gameId),
    )
    ipcMain.handle('activeGameDebugScreenshot', (event, gameId) =>
      activeGameManager.debugScreenshot(gameId),
    )
    ipcMain.handle('activeGameForceUnsyncedLeave', (event, gameId, slot) =>
      activeGameManager.forceGameLeave(gameId, slot),
    )
    ipcMain.handle('activeGameForceDesync', (event, gameId) =>
      activeGameManager.forceGameDesync(gameId),
    )
    ipcMain.handle('activeGameDebugCrash', (event, gameId, kind) =>
      activeGameManager.debugCrashGame(gameId, kind),
    )
    ipcMain.handle('activeGameSendChat', (event, gameId, text) =>
      activeGameManager.sendGameChat(gameId, text),
    )
    ipcMain.handle('activeGameRequestDrop', (event, gameId, slot) =>
      activeGameManager.requestGameDrop(gameId, slot),
    )
    ipcMain.handle('activeGameToggleNetStats', (event, gameId) =>
      activeGameManager.toggleGameNetStats(gameId),
    )
    ipcMain.handle('activeGameDebugInput', (event, gameId, events) =>
      activeGameManager.debugInput(gameId, events),
    )
    ipcMain.handle('activeGameDebugSandbox', (event, gameId, action) =>
      activeGameManager.debugSandbox(gameId, action),
    )
    ipcMain.handle('activeGameSetRollback', (event, gameId, depth, delays) =>
      activeGameManager.setGameRollback(gameId, depth, delays),
    )
    ipcMain.handle('activeGameForceQuit', (event, gameId) =>
      activeGameManager.forceQuitGame(gameId),
    )
  }
  ipcMain.handle('bugReportCollectFiles', async (_, options) => {
    const tempDir = await mkdtemp(path.join(tmpdir(), 'sbat-'))
    const logsDir = path.join(getUserDataPath(), 'logs')
    const collectedFiles: Array<{ name: string; filePath: string }> = []
    try {
      const filePath = path.join(tempDir, 'app.log')
      // Read this instance's (SB_SESSION-namespaced) log; the uploaded name stays `app.log`.
      await copyFile(path.join(logsDir, `${appLogBaseName()}.0.log`), filePath)
      collectedFiles.push({ name: 'app.log', filePath })
    } catch (err) {
      logger.warning('Error copying app log: ' + getErrorStack(err))
    }

    try {
      const previousAppLog = await findPreviousAppLogForShortCurrent(logsDir, appLogBaseName())
      if (previousAppLog) {
        const filePath = path.join(tempDir, 'app-previous.log')
        await copyFile(previousAppLog, filePath)
        collectedFiles.push({ name: 'app-previous.log', filePath })
      }
    } catch (err) {
      logger.warning('Error copying previous app log: ' + getErrorStack(err))
    }

    try {
      // The game DLL log is `game[-<session>].<slot>.log`; the uploaded name stays
      // `shieldbattery.log`.
      const gameLog = await findNewestGameLog(logsDir, gameLogBaseName())
      if (gameLog) {
        const filePath = path.join(tempDir, 'shieldbattery.log')
        await copyFile(gameLog, filePath)
        collectedFiles.push({ name: 'shieldbattery.log', filePath })
      }
    } catch (err) {
      logger.warning('Error copying game log: ' + getErrorStack(err))
    }

    try {
      const filePath = path.join(tempDir, 'SCR-NGDP-DiagnosticLog.txt')
      await copyFile(path.join(logsDir, 'SCR-NGDP-DiagnosticLog.txt'), filePath)
      collectedFiles.push({ name: 'SCR-NGDP-DiagnosticLog.txt', filePath })
    } catch (err) {
      logger.warning('Error copying CASC log: ' + getErrorStack(err))
    }

    for (const crashdumpFile of ['latest_crash.dmp', 'crash_stack.bin', 'latest_hang.dmp']) {
      try {
        const dumpPath = path.join(logsDir, crashdumpFile)
        const stats = await fsPromises.stat(dumpPath)
        const dayAgo = Number(Date.now() - 24 * 60 * 60 * 1000)
        if (stats.mtimeMs >= dayAgo) {
          const filePath = path.join(tempDir, crashdumpFile)
          await copyFile(path.join(logsDir, crashdumpFile), filePath)
          collectedFiles.push({ name: crashdumpFile, filePath })
        }
      } catch (err) {
        if (!('code' in (err as any)) || (err as any).code !== 'ENOENT') {
          logger.warning('Error copying crash dump: ' + getErrorStack(err))
        }
      }
    }

    try {
      for (const table of await findNewestDesyncTables(logsDir)) {
        const name = path.basename(table)
        const filePath = path.join(tempDir, name)
        await copyFile(table, filePath)
        collectedFiles.push({ name, filePath })
      }
    } catch (err) {
      logger.warning('Error copying desync evidence tables: ' + getErrorStack(err))
    }

    if (options?.replayPath) {
      try {
        const filePath = path.join(tempDir, 'replay.rep')
        await copyFile(options.replayPath, filePath)
        collectedFiles.push({ name: 'replay.rep', filePath })
      } catch (err) {
        logger.warning('Error copying replay: ' + getErrorStack(err))
      }
    }

    if (!collectedFiles.length) {
      throw new Error('No log files could be collected')
    }

    const zip = new ZipArchive()
    const result = buffer(zip).then(data => new Uint8Array(data))

    for (const { name, filePath } of collectedFiles) {
      zip.append(createReadStream(filePath), { name })
    }

    await zip.finalize()

    try {
      await fsPromises.rm(tempDir, { recursive: true, force: true, maxRetries: 1 })
    } catch (err) {
      logger.warning(`Error removing temp logs directory: ${(err as any).stack ?? err}`)
    }

    return await result
  })

  ipcMain.handle('clipboardWriteText', async (_, text) => clipboard.writeText(text))
  ipcMain.handle('fsReadFile', async (_, filePath) => {
    // NOTE(tec27): We can guarantee this is an ArrayBuffer and not a SharedArrayBuffer, and if it
    // were, it wouldn't be transferable anyway (thus it'd cause an error)
    return (await fsPromises.readFile(filePath)).buffer as ArrayBuffer
  })
  ipcMain.handle('fsUnlink', async (_, filePath) => {
    await fsPromises.unlink(filePath)
  })

  const mapStore = container.resolve(MapStore)
  const replayStore = container.resolve(ReplayStore)

  ipcMain.handle('mapStoreDownloadMap', (event, mapHash, mapFormat, mapUrl) =>
    mapStore.downloadMap(mapHash, mapFormat, mapUrl),
  )

  ipcMain.handle('replayStoreGetPath', (event, id, expectedHash) =>
    replayStore.getPathIfExists(id, expectedHash),
  )
  ipcMain.handle('replayStoreStoreReplay', (event, id, expectedHash, data) =>
    replayStore.storeReplay(id, expectedHash, data),
  )

  ipcMain.handle('replayParseMetadata', async (event, replayPath) => {
    return parseReplayMetadata(replayPath)
  })
  ipcMain.handle('replayParseChat', (event, replayPath) => parseReplayChat(replayPath))

  ipcMain.handle('shieldbatteryCheckFiles', () => checkShieldBatteryFiles())
  ipcMain.handle('shieldbatteryCheckGameConnection', () =>
    Promise.resolve(activeGameManager.isGameServerAvailable()),
  )

  const gameServerRegionList = container.resolve(GameServerRegionList)
  const regionLatencyManager = container.resolve(RegionLatencyManager)

  ipcMain.on('gameServerRegionsSetList', (event, regions) => {
    gameServerRegionList.setRegions(regions)
    // Every settled delivery -- including a reconnect's re-delivery of an unchanged list, which
    // `setRegions` deliberately doesn't treat as a change -- doubles as a freshness-gated refresh
    // signal: a reconnect often means the network path changed even when the interface
    // fingerprint did not.
    regionLatencyManager.noteListDelivered()
  })
  regionLatencyManager.start().catch(() => {})

  ipcMain.handle('gameServerRegionsGetLatencies', () => regionLatencyManager.getLatencies())
  ipcMain.handle('gameServerRegionsEnsureSweep', () => regionLatencyManager.ensureSweepNow())
  regionLatencyManager.on('updated', latencies => {
    TypedIpcSender.from(mainWindow?.webContents).send(
      'gameServerRegionsLatenciesUpdated',
      latencies,
    )
  })

  const userIdleWatcher = new UserIdleWatcher(powerMonitor, getIdleThresholdMs())
  ipcMain.handle('userIdleGetState', () => userIdleWatcher.isIdle())
  userIdleWatcher.on('change', idle => {
    TypedIpcSender.from(mainWindow?.webContents).send('userIdleChanged', idle)
  })
  userIdleWatcher.start()
}

/**
 * How long the system has to go without input before the user counts as idle. Development builds
 * take an override in seconds from `SB_IDLE_THRESHOLD_SECONDS`, so going idle can be tested without
 * waiting out the full threshold.
 */
function getIdleThresholdMs(): number {
  const overrideSeconds = isDev ? Number(process.env.SB_IDLE_THRESHOLD_SECONDS) : NaN
  return overrideSeconds > 0 ? overrideSeconds * 1000 : DEFAULT_IDLE_THRESHOLD_MS
}

/** Origin the renderer's modules are served from while hot-reloading. */
const DEV_SERVER_ORIGIN = 'http://localhost:5566'
/**
 * Where the dev server serves the shell, with its client and the React Refresh preamble already
 * injected. The path is the shell's location relative to the Vite root, which is the repo root.
 */
const DEV_SHELL_URL = `${DEV_SERVER_ORIGIN}/app/index.html`

/**
 * Content types for everything served over `shieldbattery://`. Chromium enforces JavaScript MIME
 * types on module scripts, so an unlabelled (or mislabelled) `.js` fails to load outright rather
 * than being sniffed -- which is what the entire renderer is delivered as.
 */
const CONTENT_TYPES = new Map([
  ['.css', 'text/css'],
  ['.html', 'text/html'],
  ['.js', 'text/javascript'],
  ['.json', 'application/json'],
  ['.opus', 'audio/ogg'],
  ['.png', 'image/png'],
  ['.svg', 'image/svg+xml'],
  ['.webp', 'image/webp'],
  ['.woff2', 'font/woff2'],
])

function contentTypeFor(pathname: string): string {
  return CONTENT_TYPES.get(path.posix.extname(pathname).toLowerCase()) ?? 'application/octet-stream'
}

/**
 * Where the images of SC:R's own web UI are in its install. They're the only files of the install
 * that the renderer can request, since they're the ones a page can show as they are.
 */
const SCR_WEB_IMAGES = 'webui/dist/lib/images/'

function setupCspProtocol(curSession: Session, localSettings: LocalSettingsManager) {
  // Register a protocol that will perform three functions:
  // - Return our shell HTML and the assets it references
  // - Return images from the user's StarCraft install
  // - Add fake headers to the response such that we set up CSP with a nonce (necessary for
  //   styled-components to work properly), and unfortunately not really possible to do without
  //   HTTP headers
  curSession.protocol.handle('shieldbattery', async req => {
    const url = new URL(req.url)

    const pathname = path.posix.normalize(url.pathname)

    try {
      if (pathname.startsWith(LOCAL_MAP_IMAGE_PATH_PREFIX)) {
        const imagePath = pathname.slice(LOCAL_MAP_IMAGE_PATH_PREFIX.length)
        const image = await (imagePath.endsWith(LOCAL_MAP_LARGE_IMAGE_SUFFIX)
          ? localMapImages?.getLargeImage(imagePath.slice(0, -LOCAL_MAP_LARGE_IMAGE_SUFFIX.length))
          : localMapImages?.getImage(imagePath))
        return image
          ? new Response(new Uint8Array(image), { headers: { 'content-type': 'image/jpeg' } })
          : new Response('Not Found', { status: 404, statusText: 'Not Found' })
      } else if (pathname.startsWith(MAP_TILE_PATH_PREFIX)) {
        const tile = parseMapTilePath(pathname.slice(MAP_TILE_PATH_PREFIX.length))
        const image = tile ? await localMapTiles?.getTile(tile) : undefined
        return image
          ? new Response(new Uint8Array(image), { headers: { 'content-type': 'image/jpeg' } })
          : new Response('Not Found', { status: 404, statusText: 'Not Found' })
      } else if (pathname.match(/^\/(assets|dist)\/.+$/)) {
        const contents = await readFile(path.join(APP_ROOT, pathname))
        // TODO(tec27): Unsure if this is the best way to convert this to something that TS 5.9 is
        // happy with to pass to Response?
        const data = new Uint8Array(contents)
        return new Response(data, { headers: { 'content-type': contentTypeFor(pathname) } })
      } else if (pathname.startsWith(`/scr/${SCR_WEB_IMAGES}`)) {
        const { starcraftPath } = await localSettings.get()
        const contents = starcraftPath
          ? await readScrInstallFile(starcraftPath, pathname.slice('/scr/'.length))
          : undefined
        return contents
          ? new Response(contents, { headers: { 'content-type': contentTypeFor(pathname) } })
          : new Response('Not Found', { status: 404, statusText: 'Not Found' })
      } else {
        const nonce = crypto.randomBytes(16).toString('base64')
        const isHot = !!process.env.SB_HOT

        const template = await getClientShellTemplate(
          isHot ? { shellUrl: DEV_SHELL_URL, origin: DEV_SERVER_ORIGIN } : undefined,
        )
        const result = renderClientShell(template, {
          cspNonce: nonce,
          reactDevToolsUrl: process.env.SB_REACT_DEV ? 'http://localhost:8097' : undefined,
        })

        // While hot-reloading the renderer's modules come from the dev server, which is a
        // different origin than the document. No 'unsafe-eval' is needed alongside it: the dev
        // server serves real modules rather than eval'd bundles.
        const devServerPolicy = isHot ? ` ${DEV_SERVER_ORIGIN}` : ''
        const allowedFonts = "'self'" + (isDev ? ' data:' : '')

        return new Response(result, {
          headers: {
            'content-type': 'text/html',
            'content-security-policy':
              `script-src 'self' 'nonce-${nonce}'${devServerPolicy};` +
              `style-src 'self' 'nonce-${nonce}';` +
              `font-src ${allowedFonts};` +
              "object-src 'none';" +
              "form-action 'none';",
          },
        })
      }
    } catch (err) {
      logger.error(
        `Error reading file for shieldbattery:// protocol: ${(err as any)?.stack ?? err}`,
      )
      return new Response('Internal Server Error', {
        status: 500,
        statusText: 'Internal Server Error',
      })
    }
  })
}

/**
 * Third-party requests that refuse to work without a referer, which Chromium never sends from our
 * custom scheme (it treats the scheme as insecure for referrer purposes), mapped to the referer to
 * add for them.
 */
const REFERER_OVERRIDES: ReadonlyArray<[urlPrefix: string, referer: string]> = [
  // YouTube's embedded player refuses to play without one, and requires it to be an http(s) URL
  // identifying the embedder.
  ['https://www.youtube-nocookie.com/embed/', 'https://shieldbattery.net/'],
]

function setupRefererOverrides(curSession: Session) {
  // A session only keeps a single `onBeforeSendHeaders` listener (registering another replaces it),
  // so every override has to be handled by this one.
  const filter = { urls: REFERER_OVERRIDES.map(([urlPrefix]) => `${urlPrefix}*`) }
  curSession.webRequest.onBeforeSendHeaders(filter, (details, cb) => {
    const override = REFERER_OVERRIDES.find(([urlPrefix]) => details.url.startsWith(urlPrefix))
    if (override) {
      details.requestHeaders.referer = override[1]
    }
    cb({ requestHeaders: details.requestHeaders })
  })
}

function registerHotkeys() {
  const isMac = process.platform === 'darwin'
  localShortcut.register(mainWindow!, isMac ? 'Cmd+Alt+I' : 'Ctrl+Shift+I', () =>
    mainWindow?.webContents.toggleDevTools(),
  )
  localShortcut.register(mainWindow!, 'F12', () => mainWindow?.webContents.toggleDevTools())

  localShortcut.register(mainWindow!, 'CmdOrCtrl+R', () => {
    // TODO(tec27): Also allow for this if the user has the debug privilege
    if (isDev) {
      mainWindow?.webContents.reloadIgnoringCache()
    }
  })
  localShortcut.register(mainWindow!, 'CmdOrCtrl+Shift+R', () => {
    // TODO(tec27): Also allow for this if the user has the debug privilege
    if (isDev) {
      mainWindow?.webContents.reloadIgnoringCache()
    }
  })
  localShortcut.register(mainWindow!, 'F5', () => {
    // TODO(tec27): Also allow for this if the user has the debug privilege
    if (isDev) {
      mainWindow?.webContents.reloadIgnoringCache()
    }
  })

  localShortcut.register(mainWindow!, 'F11', () => {
    mainWindow?.setFullScreen(!mainWindow?.isFullScreen())
  })
}

/**
 * Has demos get how their maps mine, measured on this PC or by others, and maps measured without a
 * demo when the page asks for that.
 */
function setupMiningRates(activeGameManager: ActiveGameManager, mapStore: MapStore) {
  // Namespaced by SB_SESSION like the map index, so dev instances don't share one file
  const dbFileName = process.env.SB_SESSION
    ? `mining-rates-${process.env.SB_SESSION}.sqlite`
    : 'mining-rates.sqlite'
  const dbPath = path.join(app.getPath('userData'), dbFileName)
  const shared = new SharedMiningRates({
    server: new PageMiningRatesServer(ipcMain, () => TypedIpcSender.from(mainWindow?.webContents)),
    logger,
  })
  const measurer = new MiningMeasurer({
    dbPath,
    cpuThreads: availableParallelism(),
    isGameRunning: () => activeGameManager.isGameRunning,
    shared,
    logger,
  })
  ipcMain.on('miningRatesMapUploaded', (_event, mapPath, hash) => {
    // Without the file nothing was ever measured here
    fsPromises
      .access(dbPath)
      .then(() => measurer.shareKept({ path: mapPath, hash }))
      .catch(err => {
        logger.verbose(`Not sending the mining rates of ${hash}: ${getErrorStack(err)}`)
      })
  })

  const backgroundMining = new BackgroundMining({
    measurer,
    shared,
    tell: (hash, measuring) =>
      TypedIpcSender.from(mainWindow?.webContents).send('miningRatesMeasuring', hash, measuring),
    logger,
  })
  ipcMain.on('miningRatesMeasure', (_event, hash, format, what) => {
    const file = { path: mapStore.getPath(hash, format), hash }
    if (what === 'anew') {
      backgroundMining.measureAnew(file)
    } else {
      backgroundMining.measureMissing(file)
    }
  })
  ipcMain.on('miningRatesStopMeasuring', (_event, hash) => backgroundMining.stop(hash))

  const demoMining = new DemoMining({
    measurer,
    tell: (gameId, update) => activeGameManager.sendSandboxMining(gameId, update),
    tellGasSpots: (gameId, update) => activeGameManager.sendSandboxGasSpots(gameId, update),
    logger,
  })
  activeGameManager
    .on('sandboxMining', (gameId, file, request) => demoMining.handle(gameId, file, request))
    .on('sandboxGasSpots', (gameId, file, request) =>
      demoMining.handleGasSpots(gameId, file, request),
    )
    .on('sandboxRestart', gameId => demoMining.willBeReplaced(gameId))
    .on('gameStatus', ({ id, state }) => {
      // A demo can ask before the app is told that it's being played
      if (stringToStatus(state) > GameStatus.Playing || state === 'unknown') {
        demoMining.stop(id)
      }
    })
}

function calculateOptimalWindowSize() {
  const primaryDisplay = screen.getPrimaryDisplay()
  const { width: screenWidth, height: screenHeight } = primaryDisplay.workAreaSize

  const targetAspectRatio = 16 / 9

  const padding = 40
  const maxWidth = screenWidth - padding
  const maxHeight = screenHeight - padding

  let optimalWidth: number
  let optimalHeight: number

  if (maxWidth >= 1920 && maxHeight >= 1080) {
    optimalWidth = 1920
    optimalHeight = 1080
  } else if (maxWidth >= 1600 && maxHeight >= 900) {
    optimalWidth = 1600
    optimalHeight = 900
  } else if (maxWidth >= 1280 && maxHeight >= 720) {
    optimalWidth = 1280
    optimalHeight = 720
  } else {
    // Smaller displays: calculate based on available space with 16:9 ratio
    const widthBasedHeight = Math.round(maxWidth / targetAspectRatio)
    const heightBasedWidth = Math.round(maxHeight * targetAspectRatio)

    if (widthBasedHeight <= maxHeight) {
      optimalWidth = maxWidth
      optimalHeight = widthBasedHeight
    } else {
      optimalWidth = heightBasedWidth
      optimalHeight = maxHeight
    }
  }

  // Ensure the calculated size fits within the available space
  optimalWidth = Math.min(optimalWidth, maxWidth)
  optimalHeight = Math.min(optimalHeight, maxHeight)

  // Ensure minimum size requirements are met
  optimalWidth = Math.max(optimalWidth, 1024)
  optimalHeight = Math.max(optimalHeight, 640)

  return { width: optimalWidth, height: optimalHeight }
}

/**
 * Moves `window` behind the other windows on the desktop without activating it. A window shown
 * without focus still lands on top of the window being used, covering it.
 */
async function sendBehindOtherWindows(window: BrowserWindow) {
  // Window sources are listed in z-order, topmost first. Electron has no way to send a window to the
  // back, so this places it just above the bottom-most window instead.
  const sources = await desktopCapturer.getSources({
    types: ['window'],
    thumbnailSize: { width: 0, height: 0 },
  })
  const ownId = window.getMediaSourceId()
  const bottom = sources.findLast(s => s.id !== ownId)
  if (bottom && !window.isDestroyed()) {
    window.moveAbove(bottom.id)
  }
}

async function createWindow() {
  const localSettings = container.resolve(LocalSettingsManager)
  const curSession = currentSession()

  // TODO(tec27): verify that window positioning is still valid on current monitor setup
  const { winX, winY, winWidth, winHeight, winMaximized } = await localSettings.get()

  const optimalSize = calculateOptimalWindowSize()

  mainWindow = new BrowserWindow({
    width: winWidth && winWidth > 0 ? winWidth : optimalSize.width,
    height: winHeight && winHeight > 0 ? winHeight : optimalSize.height,
    x: winX && winX !== -1 ? winX : undefined,
    y: winY && winY !== -1 ? winY : undefined,
    minWidth: 1024,
    minHeight: 640,

    acceptFirstMouse: true,
    accentColor: '#123a86', // This is used for the border of the window on Win 11
    backgroundColor: '#10151e', // NOTE(tec27): This should always match the background in root CSS
    frame: false,
    transparent: false,
    show: false,
    title: 'ShieldBattery',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      additionalArguments: app.isPackaged ? [] : ['--sb-development-client'],
      session: curSession,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
    },
  })

  // Lets test instances open without taking focus from whoever is using the machine. Maximizing
  // always activates the window, so a background launch skips restoring the maximized state.
  const showInBackground = process.env.SB_APP_BACKGROUND === '1'
  let needsMaximize = false

  if (winMaximized && !showInBackground) {
    // BrowserWindow#maximize() causes the window to show, and our content might not be ready yet
    // (or we might be set to start minimized), so we don't want to show things yet. Instead we just
    // mark this as needing to happen, and handle doing it in the `show` event.
    needsMaximize = true
  }

  let debounceTimer: ReturnType<typeof setTimeout> | null = null
  const handleResizeOrMove = () => {
    debounceTimer = null
    if (!mainWindow || mainWindow.isMaximized()) {
      return
    }
    const { x: winX, y: winY, width: winWidth, height: winHeight } = mainWindow.getBounds()
    localSettings.merge({ winX, winY, winWidth, winHeight }).catch(err => {
      logger.error('Error saving new window bounds: ' + err)
    })
  }

  mainWindow
    .on('maximize', () => {
      localSettings.merge({ winMaximized: true }).catch(err => {
        logger.error('Error saving new window maximized state: ' + err)
      })
      TypedIpcSender.from(mainWindow?.webContents).send('windowMaximizedState', true)
    })
    .on('unmaximize', () => {
      localSettings.merge({ winMaximized: false }).catch(err => {
        logger.error('Error saving new window maximized state: ' + err)
      })
      TypedIpcSender.from(mainWindow?.webContents).send('windowMaximizedState', false)
    })
    .on('resize', () => {
      if (debounceTimer) {
        clearTimeout(debounceTimer)
      }
      debounceTimer = setTimeout(handleResizeOrMove, 100)
    })
    .on('move', () => {
      if (debounceTimer) {
        clearTimeout(debounceTimer)
      }
      debounceTimer = setTimeout(handleResizeOrMove, 100)
    })
    .on('focus', () => {
      if (systemTray) {
        systemTray.clearTransientUnreadIcon()
      }
      mainWindow?.flashFrame(false)
      TypedIpcSender.from(mainWindow?.webContents).send('windowFocusChanged', true)
    })
    .on('blur', () => {
      TypedIpcSender.from(mainWindow?.webContents).send('windowFocusChanged', false)
    })
    .on('show', () => {
      if (systemTray) {
        systemTray.clearTransientUnreadIcon()
      }
      if (needsMaximize && mainWindow) {
        mainWindow.maximize()
        TypedIpcSender.from(mainWindow.webContents).send('windowMaximizedState', true)
        needsMaximize = false
      }
    })

  // Readiness is per-document: a committed main-frame navigation tears down the renderer that
  // reported ready, and the fresh document has to bootstrap and report in again before sends can
  // be delivered. This watches the commit (`did-navigate`) rather than load start deliberately:
  // navigation attempts that never commit (e.g. a file dropped onto the window, which
  // `will-navigate` rejects) fire `did-start-loading` but leave the current, still-ready renderer
  // in place, and marking it unready then would queue sends forever since no new bootstrap ever
  // follows. In-page routing fires `did-navigate-in-page` and doesn't affect readiness.
  mainWindow.webContents.on('did-navigate', () => {
    rendererReady = false
  })
  // A crashed renderer's listeners are gone with it, so sends must queue rather than drop.
  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    logger.error(`Renderer process gone: reason=${details.reason} exitCode=${details.exitCode}`)
    rendererReady = false
    // Without a renderer nothing keeps the activity current (a lobby's Join button would stay up
    // after the user's connection to it is gone). A new renderer sends its own once it loads.
    discordPresence?.setActivity(null)
  })
  mainWindow.on('unresponsive', () => {
    logger.warning('Main window became unresponsive')
  })
  mainWindow.on('responsive', () => {
    logger.info('Main window became responsive again')
  })

  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (url !== 'shieldbattery://app' && !url.startsWith('shieldbattery://app/')) {
      event.preventDefault()
    }
  })

  // A download of a blob URL (e.g. an archive the renderer built) opens the native save dialog
  // titled with the raw `blob:` URL unless it's given a title, so use the file name instead.
  mainWindow.webContents.session.on('will-download', (_event, item) => {
    item.setSaveDialogOptions({ title: item.getFilename() })
  })

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const parsedUrl = new URL(url)
      const protocol = parsedUrl.protocol.toLowerCase()

      // Whitelist safe protocols to prevent someone from e.g. linking to a local file and causing
      // users to launch it
      if (protocol === 'http:' || protocol === 'https:') {
        shell.openExternal(url).catch(err => {
          logger.error('Error opening external URL: ' + err)
        })
      }
    } catch (err) {
      logger.error('Error while parsing window.open URL: ' + err)
    }

    return { action: 'deny' }
  })

  registerHotkeys()

  if (!process.argv.includes('--hidden')) {
    mainWindow.once('ready-to-show', () => {
      if (showInBackground) {
        logger.info('Showing the window behind other windows (SB_APP_BACKGROUND=1)')
        // Moving it back has to wait for the window list, during which a shown window sits on top
        // of the one being used, so it stays fully transparent until it's behind.
        mainWindow!.setOpacity(0)
        mainWindow!.showInactive()
        sendBehindOtherWindows(mainWindow!)
          .catch(err => {
            logger.warning(`Couldn't move the window behind other windows: ${getErrorStack(err)}`)
          })
          .finally(() => {
            if (!mainWindow!.isDestroyed()) {
              mainWindow!.setOpacity(1)
            }
          })
      } else {
        mainWindow!.show()
      }
    })
  }

  if (!isDev) {
    mainWindow.once('ready-to-show', () => {
      ipcMain.on('networkSiteConnected', () => {
        autoUpdater.checkForUpdates().catch(err => {
          logger.error(`Error checking for updates: ${err?.stack ?? err}`)
        })
      })
    })
  }

  mainWindow.on('closed', () => {
    mainWindow = null
  })

  return mainWindow.loadURL('shieldbattery://app')
}

app.on('ready', () => {
  const localSettingsPromise = createLocalSettings()
  const scrSettingsPromise = createScrSettings()
  const programRegistrationPromise = registerCurrentProgram()
  logElevationStatus()
  logMachineInfo()
  logCrashDumps().catch(() => {})

  if (!isDev) {
    // Packaged builds also get this scheme from the installer (the NSIS include under tools/nsis
    // writes the registry entries; electron-builder's `protocols` option is ignored by its NSIS
    // target), so this call is a self-heal for a damaged or pre-existing registration rather than
    // the only source of truth. Local/dev builds skip it entirely: a non-packaged app registered
    // this way points the registry at whichever checkout's electron.exe happened to run last, and
    // nothing ever un-registers it.
    try {
      if (!app.setAsDefaultProtocolClient(deepLinkScheme)) {
        logger.error(`Failed to register as the protocol handler for ${deepLinkScheme}://`)
      }
    } catch (err) {
      logger.error(`Error registering the deep link protocol handler: ${getErrorStack(err)}`)
    }
  }

  // We don't display this anyway, and it registers shortcuts for things that we don't want (e.g.
  // Ctrl+W to close, Ctrl+R to refresh [which we don't want outside of dev])
  Menu.setApplicationMenu(null)

  if (!isDev) {
    autoUpdater.checkForUpdates().catch(err => {
      logger.error(`Error checking for updates: ${err?.stack ?? err}`)
    })
  }

  Promise.resolve()
    .then(async () => {
      const [localSettings, scrSettings] = await Promise.all([
        localSettingsPromise,
        scrSettingsPromise,
        programRegistrationPromise,
      ])

      container.register(LocalSettingsManager, { useValue: localSettings })
      container.register(ScrSettingsManager, { useValue: scrSettings })

      const mapDirPath = path.join(app.getPath('userData'), 'maps')
      const mapStore = new MapStore(mapDirPath)
      container.register(MapStore, { useValue: mapStore })
      // Namespaced by SB_SESSION, since a dev instance removes the copies it didn't make last
      const demoMapDirName = process.env.SB_SESSION
        ? `demo-maps-${process.env.SB_SESSION}`
        : 'demo-maps'
      const demoMapCopies = new DemoMapCopies(
        path.join(app.getPath('userData'), demoMapDirName),
        logger,
      )
      container.register(DemoMapCopies, { useValue: demoMapCopies })

      const replayDirPath = path.join(app.getPath('userData'), 'replays')
      const replayStore = new ReplayStore(replayDirPath)
      container.register(ReplayStore, { useValue: replayStore })

      setupIpc(localSettings, scrSettings)
      setupCspProtocol(currentSession(), localSettings)
      setupRefererOverrides(currentSession())
      gameServer = createGameServer(localSettings, scrSettings)
      setupMiningRates(container.resolve(ActiveGameManager), container.resolve(MapStore))
      await createWindow()

      try {
        const watchedFolders = resolveReplayFolders(await localSettings.get())
        lastReplayFolders = watchedFolders
        // Namespaced by SB_SESSION (like the settings/log files) so concurrent dev instances don't
        // contend over one index file; without it (i.e. production) the bare name is used.
        const sbSessionName = process.env.SB_SESSION
        const dbFileName = sbSessionName
          ? `replay-library-${sbSessionName}.sqlite`
          : 'replay-library.sqlite'
        replayLibrary = setupReplayLibrary({
          dbPath: path.join(app.getPath('userData'), dbFileName),
          watchedFolders,
          getSender: () => TypedIpcSender.from(mainWindow?.webContents),
        })
      } catch (err) {
        // A failure to set up the replay index shouldn't take down the whole app.
        logger.error(`Error setting up the replay library: ${getErrorStack(err)}`)
      }

      try {
        const roots = mapRootsForSettings(await localSettings.get())
        lastMapRoots = roots
        // Namespaced by SB_SESSION like the replay index, so dev instances don't share one file
        const sbSessionName = process.env.SB_SESSION
        const dbFileName = sbSessionName
          ? `map-library-${sbSessionName}.sqlite`
          : 'map-library.sqlite'
        const library = setupLocalMapLibrary({
          dbPath: path.join(app.getPath('userData'), dbFileName),
          roots,
          getSender: () => TypedIpcSender.from(mainWindow?.webContents),
        })
        localMapLibrary = library
        const localMapFiles = new LocalMapFiles({
          createReader: () => new WorkerMapFileReader(),
          onFollowedFileChanged: filePath =>
            TypedIpcSender.from(mainWindow?.webContents).send(
              'localMapsFollowedFileChanged',
              filePath,
            ),
          logger,
        })
        ipcMain.handle('localMapsReadFile', (_, filePath) => localMapFiles.read(filePath))
        ipcMain.handle('localMapsCopyForDemo', (_, filePath) =>
          demoMapCopies.copy(filePath, p => localMapFiles.read(p)),
        )
        ipcMain.on('localMapsFollowFiles', (_, filePaths) => localMapFiles.follow(filePaths))

        const activeGameManager = container.resolve(ActiveGameManager)
        const demoMapFollower = new DemoMapFollower({
          copy: filePath => demoMapCopies.copy(filePath, p => localMapFiles.read(p)),
          keepCopy: hash => demoMapCopies.keep(hash),
          watch: (filePath, onChanged) => watchFile(filePath, onChanged, logger),
          onSaved: (gameId, hash, format) =>
            activeGameManager.sendSandboxMapSaved(
              gameId,
              demoMapCopies.getPath(hash, format),
              hash,
            ),
          logger,
        })
        activeGameManager.on('gameStatus', ({ id, state }) => {
          const mapFile = state === 'playing' ? activeGameManager.getLocalMapFile(id) : undefined
          if (mapFile) {
            demoMapFollower.start(id, mapFile)
          } else {
            demoMapFollower.stop(id)
          }
        })
        // Files in the indexed folders, or ones read from anywhere else on this PC
        const findPathByHash = async (hash: string) =>
          (await library.findPathByHash(hash)) ?? localMapFiles.findPathByHash(hash)
        const getInstallPath = async () => (await localSettings.get()).starcraftPath
        // One renderer for images and tiles, so their renders share its asset cache
        const renderer = new WorkerMapImageRenderer()
        const encodeJpeg = (quality: number) => (image: RenderedMapImage) =>
          nativeImage
            .createFromBitmap(
              Buffer.from(image.bgra.buffer, image.bgra.byteOffset, image.bgra.byteLength),
              { width: image.width, height: image.height },
            )
            .toJPEG(quality)
        localMapImages = new LocalMapImages({
          // Shared by dev instances: images are keyed by file hash and game build, not by session
          cacheDir: path.join(app.getPath('userData'), 'map-images'),
          getInstallPath,
          findPathByHash,
          renderer,
          encodeJpeg: encodeJpeg(LOCAL_MAP_JPEG_QUALITY),
          logger,
        })
        localMapTiles = new LocalMapTiles({
          // Shared by dev instances, like the images
          cacheDir: path.join(app.getPath('userData'), 'map-tiles'),
          getInstallPath,
          // Maps on this PC, or ones the client downloaded to the map store (as it does for games)
          findPath: async (hash, format) => {
            const localPath = await findPathByHash(hash)
            if (localPath) {
              return localPath
            }
            const storePath = mapStore.getPath(hash, format)
            try {
              await fsPromises.stat(storePath)
              return storePath
            } catch {
              return undefined
            }
          },
          renderer,
          encodeJpeg: encodeJpeg(MAP_TILE_JPEG_QUALITY),
          logger,
        })
      } catch (err) {
        logger.error(`Error setting up the local map library: ${getErrorStack(err)}`)
      }

      systemTray = new SystemTray(mainWindow, () => quitApp('tray menu'))

      TypedIpcSender.from(mainWindow?.webContents).send(
        'windowMaximizedState',
        mainWindow?.isMaximized() ?? false,
      )
      TypedIpcSender.from(mainWindow?.webContents).send(
        'windowFocusChanged',
        mainWindow?.isFocused() ?? false,
      )

      if (!isDev && process.argv.length > 1) {
        handleLaunchArgs(process.argv.slice(1))
      }

      discordPresence = new DiscordPresence({
        sdkPath: discordSdkPath('discord_partner_sdk.dll'),
        applicationId: discordApplicationId,
        // Like the deep link scheme, only packaged builds register how Discord can start the app:
        // a dev build would point it at whichever checkout's electron.exe ran last.
        launchCommand: isDev ? undefined : `"${process.execPath}"`,
        onJoinLobby: lobbyId => {
          openDeepLink({ type: 'lobby', lobbyId })
          bringWindowForward()
        },
      })
      discordPresence.start()

      app.on('will-quit', () => {
        localSettings.saveSettingsToDiskSync()
        scrSettings.saveSettingsToDiskSync()
        discordPresence?.dispose()
      })
    })
    .catch(err => {
      logger.error(`Error initializing: ${err.stack ?? err}`)
      console.error(err)
      dialog.showErrorBox(
        'ShieldBattery Error',
        `There was an error initializing ShieldBattery: ${err.message}\n${err.stack}`,
      )
      quitApp('initialization error')
    })
})
app.on('window-all-closed', () => {
  // On OS X it is common for applications and their menu bar
  // to stay active until the user quits explicitly with Cmd + Q
  if (process.platform !== 'darwin') {
    quitApp('all windows closed')
  }
})

app.on('activate', () => {
  // On OS X it's common to re-create a window in the app when the
  // dock icon is clicked and there are no other windows open.
  if (!mainWindow) {
    createWindow().catch(err => {
      logger.error('Error creating window: ' + (err.stack ?? err))
      console.error(err)
      dialog.showErrorBox(
        'ShieldBattery Error',
        `There was an error initializing ShieldBattery: ${err.message}\n${err.stack}`,
      )
      quitApp('window creation error')
    })
  }
})
