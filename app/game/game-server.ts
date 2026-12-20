import { app, screen } from 'electron'
import http from 'http'
import { container } from 'tsyringe'
import { WebSocket, WebSocketServer } from 'ws'
import { IN_GAME_REPORT_REASONS } from '../../common/ipc'
import { ALL_MINIMAP_COLOR_MODES, LocalSettings } from '../../common/settings/local-settings'
import { makeSbUserId } from '../../common/users/sb-user-id'
import log from '../logger'
import { LocalSettingsManager, ScrSettingsManager } from '../settings'
import { ActiveGameManager, gameDirectory } from './active-game-manager'
import { readInGameSettingsChange } from './in-game-settings'
import { listenWithRetry } from './listen-with-retry'
import { watchGameConnection } from './watch-game-connection'

interface AuthorizeInfo {
  origin: string
  secure: boolean
  req: http.IncomingMessage
}

let lastLog = -1
const logThrottle = 30000
function authorize(info: AuthorizeInfo): boolean {
  const origin = info.origin
  // We only accept connections from the game (or at the very least, things that can control their
  // origin, i.e. not browsers)
  if (origin !== 'BROODWARS') {
    if (Date.now() - lastLog > logThrottle) {
      lastLog = Date.now()
      log.warning('Blocked a connection from an untrusted origin: ' + origin)
    }
    return false
  }
  return true
}

export class GameServer {
  private idToSocket = new Map<string, WebSocket>()
  private activeGameManager = container.resolve(ActiveGameManager)

  constructor(
    private server: WebSocketServer,
    private localSettings: LocalSettingsManager,
    private scrSettings: ScrSettingsManager,
  ) {
    this.activeGameManager.on('gameCommand', (id, command, payload) => {
      log.verbose(`Sending game command to ${id}: ${command}`)
      const socket = this.idToSocket.get(id)
      if (socket && socket.readyState === socket.OPEN) {
        this.sendCommand(socket, command, payload)
      } else {
        // Is this a bad error or something that commonly occurs? Guessing that it's common.
        log.verbose(`No game connection for ${id}`)
      }
    })

    this.server.on('connection', (socket, request) => {
      const gameId = request.headers['x-game-id']
      if (gameId && !Array.isArray(gameId)) {
        log.verbose('game websocket connected')
        const serverPort = request.socket.localPort
        const clientPort = request.socket.remotePort
        const pingInterval = setInterval(() => {
          if (socket.readyState === socket.OPEN) socket.ping()
        }, 20000)
        const stopWatching = app.isPackaged
          ? watchGameConnection(
              async () => {
                if (serverPort === undefined || clientPort === undefined) return undefined
                const { verifyGameConnection } = await import('virtual:sb-security-impl')
                if (typeof verifyGameConnection !== 'function') return undefined
                return verifyGameConnection(gameDirectory, serverPort, clientPort, msg =>
                  log.error(msg),
                )
              },
              () => log.warning('Game connection check unavailable'),
              () => {
                log.error('Game connection check failed')
                if (socket.readyState === socket.OPEN) this.sendCommand(socket, 'quit', null)
                socket.close()
              },
            )
          : undefined
        socket.on('close', () => {
          log.verbose('game websocket disconnected')
          clearInterval(pingInterval)
          stopWatching?.()
          if (this.idToSocket.get(gameId) === socket) this.idToSocket.delete(gameId)
        })
        socket.on('message', data => {
          this.onMessage(gameId, data.toString())
        })
        socket.on('error', e => {
          log.error(`Game socket error ${String(e.stack ?? e)}`)
        })
        this.idToSocket.set(gameId, socket)
        this.activeGameManager.handleGameConnected(gameId).catch(err => {
          log.error(`error handling game connection: ${err.stack ?? err}`)
        })
      }
    })
    this.server.on('error', e => {
      log.error(`Game server error ${String(e.stack ?? e)}`)
    })
  }

  private sendCommand(socket: WebSocket, command: string, payload: any) {
    socket.send(
      JSON.stringify({
        command,
        payload,
      }),
    )
  }

  onMessage(gameId: string, message: string) {
    const { command, payload } = JSON.parse(message)
    switch (command) {
      case '/game/setupProgress':
        this.activeGameManager.handleSetupProgress(gameId, payload.status)
        break
      case '/game/windowShown':
        this.activeGameManager.handleGameWindowShown(gameId)
        break
      case '/game/start':
        this.activeGameManager.handleGameStart(gameId)
        break
      case '/game/result':
        this.activeGameManager.handleGameResult(
          gameId,
          payload.results,
          payload.time,
          payload.tempReplayPath,
        )
        break
      case '/game/finished':
        this.activeGameManager.handleGameFinished(gameId)
        break
      case '/game/replaySaved':
        this.activeGameManager.handleReplaySaved(gameId, payload.path)
        break
      case '/game/setUserBlocked':
        {
          const { userId, blocked } = payload
          // Validate before acting: this is a local websocket command boundary, and the request
          // is forwarded to the server as the logged-in user.
          if (Number.isSafeInteger(userId) && userId > 0 && typeof blocked === 'boolean') {
            this.activeGameManager.handleSetUserBlocked(gameId, makeSbUserId(userId), blocked)
          } else {
            log.error(`Invalid setUserBlocked payload from game ${gameId}`)
          }
        }
        break
      case '/game/reportPlayer':
        {
          const { userId, reason, gameSeconds } = payload
          // Validate before acting: the report is filed with the server as the logged-in user.
          if (
            Number.isSafeInteger(userId) &&
            userId > 0 &&
            IN_GAME_REPORT_REASONS.includes(reason) &&
            Number.isSafeInteger(gameSeconds) &&
            gameSeconds >= 0
          ) {
            this.activeGameManager.handleReportPlayer(gameId, {
              userId: makeSbUserId(userId),
              reason,
              gameSeconds,
            })
          } else {
            log.error(`Invalid reportPlayer payload from game ${gameId}`)
          }
        }
        break
      case '/game/sandboxScenarioSave':
        {
          const { requestId, overwrite, scenario } = payload ?? {}
          // The scenario itself is checked against the format where it is saved.
          if (
            Number.isSafeInteger(requestId) &&
            typeof overwrite === 'boolean' &&
            typeof scenario === 'object' &&
            scenario !== null
          ) {
            this.activeGameManager.handleSandboxScenarioSave(gameId, requestId, scenario, {
              overwrite,
            })
          } else {
            log.error(`Invalid sandboxScenarioSave payload from game ${gameId}`)
          }
        }
        break
      case '/game/sandboxPractise':
        {
          const { scenario } = payload ?? {}
          // The scenario itself is checked against the format as its game launches.
          if (typeof scenario === 'object' && scenario !== null) {
            this.activeGameManager.handleSandboxPractise(gameId, scenario)
          } else {
            log.error(`Invalid sandboxPractise payload from game ${gameId}`)
          }
        }
        break
      case '/game/sandboxAttempt':
        {
          const { scenarioId, scenarioUpdatedAt, attempt } = payload ?? {}
          // The attempt itself is checked against its scenario where it is stored.
          if (
            typeof scenarioId === 'string' &&
            typeof scenarioUpdatedAt === 'string' &&
            typeof attempt === 'object' &&
            attempt !== null
          ) {
            this.activeGameManager.handleSandboxAttempt(
              gameId,
              scenarioId,
              scenarioUpdatedAt,
              attempt,
            )
          } else {
            log.error(`Invalid sandboxAttempt payload from game ${gameId}`)
          }
        }
        break
      case '/game/replayUploaded':
        this.activeGameManager.handleReplayUploaded(gameId)
        break
      case '/game/replayRejected':
        if (typeof payload?.code === 'string') {
          this.activeGameManager.handleReplayRejected(gameId, payload.code)
        } else {
          log.error(`Invalid replayRejected payload from game ${gameId}`)
        }
        break
      case '/game/graphicsDeviceLost':
        this.activeGameManager.handleGraphicsDeviceLost(gameId, {
          lowMemory: payload?.lowMemory === true,
          gpus: Array.isArray(payload?.gpus)
            ? payload.gpus.filter((gpu: unknown) => typeof gpu === 'string')
            : [],
        })
        break
      case '/game/networkStatus':
        this.activeGameManager.handleNetworkStatus(gameId, payload)
        break
      case '/game/debug/state':
        this.activeGameManager.handleDebugState(gameId, payload)
        break
      case '/game/debug/screenshot':
        this.activeGameManager.handleDebugScreenshot(gameId, payload)
        break
      case '/game/windowMove':
        {
          const { x, y, w, h } = payload

          const toMerge: Partial<LocalSettings> = { gameWinX: x, gameWinY: y }
          if (w !== -1) {
            toMerge.gameWinWidth = w
          }
          if (h !== -1) {
            toMerge.gameWinHeight = h
          }

          this.localSettings.merge(toMerge).catch(err => {
            log.error(`Error saving game window position: ${err.stack ?? err}`)
          })
        }
        break
      case '/game/minimapSettings':
        {
          const { colorMode, terrainHidden } = payload

          // Validate before persisting: this is a local websocket command boundary, and corrupt
          // values would flow back into the UI and future game launches.
          const toMerge: Partial<LocalSettings> = {}
          if (ALL_MINIMAP_COLOR_MODES.includes(colorMode)) {
            toMerge.minimapColorMode = colorMode
          }
          if (typeof terrainHidden === 'boolean') {
            toMerge.minimapTerrainHidden = terrainHidden
          }

          if (Object.keys(toMerge).length > 0) {
            this.localSettings.merge(toMerge).catch(err => {
              log.error(`Error saving minimap settings: ${err.stack ?? err}`)
            })
          }
        }
        break
      case '/game/settingsChanged':
        {
          const { change, rejected } = readInGameSettingsChange(payload)
          if (rejected.length) {
            log.error(`Ignored invalid in-game settings from ${gameId}: ${rejected.join(', ')}`)
          }
          const local = { ...change.local }
          if (change.monitor !== undefined) {
            const bounds = change.monitor
            // The game names a display by where it sits in physical pixels; the app keeps the id
            // Electron gives it, and Electron places displays in DIPs.
            local.monitorId =
              bounds === null
                ? undefined
                : screen.getDisplayMatching(screen.screenToDipRect(null, bounds)).id
          }
          if (Object.keys(local).length > 0) {
            this.localSettings.merge(local).catch(err => {
              log.error(`Error saving in-game local settings: ${err.stack ?? err}`)
            })
          }
          if (Object.keys(change.scr).length > 0) {
            this.scrSettings.merge(change.scr).catch(err => {
              log.error(`Error saving in-game SC:R settings: ${err.stack ?? err}`)
            })
          }
        }
        break
      default:
        log.error(`Received an unknown command '${command}' from ${gameId}`)
    }
  }
}

/**
 * The port ClientSdk sends Battle.net Agent requests to when it can't find the Agent. The game DLL
 * refuses every loopback connection to it, so the game server can't use it.
 */
const AGENT_FALLBACK_PORT = 1120

export default function createGameServer(
  localSettings: LocalSettingsManager,
  scrSettings: ScrSettingsManager,
) {
  const httpServer = http.createServer((req, res) => {
    res.writeHead(418)
    res.end('life of lively 2 live 2 life of full life thx 2 shieldbattery\n')
  })

  const wsServer = new WebSocketServer({
    server: httpServer,
    verifyClient: authorize,
  })

  const gameServer = new GameServer(wsServer, localSettings, scrSettings)

  const activeGameManager = container.resolve(ActiveGameManager)
  listenWithRetry(httpServer, {
    host: '127.0.0.1',
    unusablePort: AGENT_FALLBACK_PORT,
    onListening: port => activeGameManager.setServerPort(port),
    onStopped: () => activeGameManager.setServerPort(undefined),
  })

  return gameServer
}
