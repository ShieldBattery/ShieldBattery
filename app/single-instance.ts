import { app, dialog } from 'electron'
import fs from 'fs'
import net from 'net'
import os from 'os'
import path from 'path'
import sanitize from 'sanitize-filename'
import { allowSetForegroundWindow } from 'windows-foreground-love'

export interface NewInstanceNotification {
  /** The command-line arguments for the new instance. */
  args: string[]
  /**
   * Whether the second instance succeeded in granting this process foreground activation rights on
   * Windows. Included so the primary instance can log failures without loading the logger in the
   * short-lived second process.
   */
  foregroundGranted?: boolean
}

interface PrimaryInstanceHandshake {
  /** PID of the running primary instance, so a second instance can grant it foreground rights. */
  pid: number
}

const MAX_NOTIFICATION_BYTES = 64 * 1024
const MAX_HANDSHAKE_BYTES = 1024
const HANDSHAKE_TIMEOUT_MS = 250
const QUIT_TIMEOUT_MS = 2000

export interface SingleInstanceOptions {
  socketPath: string
  args: string[]
  pid: number
  platform: NodeJS.Platform
  loadNotifier: () => Promise<(data: NewInstanceNotification) => void>
  grantForegroundPermission: (pid?: number) => boolean
  onQuit: () => void
  onElevatedError: () => void
  onServerListening?: (server: net.Server) => void
  handshakeTimeoutMs?: number
  quitTimeoutMs?: number
}

/**
 * Connects to an existing single-instance socket if one is listening, or starts listening on it as
 * the primary instance. Exported for testing with custom sockets and dependencies.
 */
export function runSingleInstance({
  socketPath,
  args,
  pid,
  platform,
  loadNotifier,
  grantForegroundPermission,
  onQuit,
  onElevatedError,
  onServerListening,
  handshakeTimeoutMs = HANDSHAKE_TIMEOUT_MS,
  quitTimeoutMs = QUIT_TIMEOUT_MS,
}: SingleInstanceOptions): void {
  let connected = false
  let finished = false
  let handshakeTimeout: ReturnType<typeof setTimeout> | undefined
  let quitTimeout: ReturnType<typeof setTimeout> | undefined

  const quit = () => {
    if (finished) {
      return
    }
    finished = true
    clearTimeout(handshakeTimeout)
    clearTimeout(quitTimeout)
    onQuit()
  }

  const client = net
    .connect(socketPath, () => {
      // Only reached by a second instance (the connect succeeded against the running primary
      // instance). Wait briefly for the primary's PID handshake so we can transfer our foreground
      // activation permission to it before sending our argv and quitting.
      connected = true
      let sent = false
      const handshakeChunks: Buffer[] = []
      let handshakeBytes = 0

      // Safety timer if the primary instance never drains the pipe or sends a handshake, since a
      // wedged receiver shouldn't leave this second instance running invisibly.
      quitTimeout = setTimeout(quit, quitTimeoutMs)

      const sendNotification = (primaryPid?: number) => {
        if (sent || finished) {
          return
        }
        sent = true
        clearTimeout(handshakeTimeout)

        // Windows blocks background processes from calling SetForegroundWindow (flashing the
        // taskbar instead). This process was just launched by the foreground app (e.g. Explorer),
        // so it holds foreground activation rights and must explicitly grant them to the primary
        // instance before the primary receives the message and focuses its window.
        const foregroundGranted = grantForegroundPermission(primaryPid)

        const notification: NewInstanceNotification = { args, foregroundGranted }
        // `end` half-closes the connection once the payload has been flushed, which is the
        // receiver's signal that the message is complete -- quitting before the flush could
        // truncate it mid-write.
        client.end(JSON.stringify(notification), quit)
      }

      // Fall back to granting foreground permission without a specific PID if the running instance
      // doesn't send a handshake promptly (e.g. a mismatched older build).
      handshakeTimeout = setTimeout(() => sendNotification(), handshakeTimeoutMs)

      client.on('data', data => {
        if (sent || finished) {
          return
        }
        handshakeBytes += data.length
        handshakeChunks.push(data)
        const text = Buffer.concat(handshakeChunks).toString()
        const newlineIndex = text.indexOf('\n')
        if (newlineIndex === -1) {
          if (handshakeBytes > MAX_HANDSHAKE_BYTES) {
            sendNotification()
          }
          return
        }

        let primaryPid: number | undefined
        try {
          const parsed = JSON.parse(
            text.slice(0, newlineIndex),
          ) as Partial<PrimaryInstanceHandshake>
          if (typeof parsed.pid === 'number' && Number.isInteger(parsed.pid) && parsed.pid > 0) {
            primaryPid = parsed.pid
          }
        } catch {
          // Malformed handshake; fall back to granting permission without a specific PID.
        }
        sendNotification(primaryPid)
      })

      client.on('end', () => sendNotification())
    })
    .on('error', err => {
      if (connected) {
        quit()
        return
      }

      const code = (err as any).code
      if (code === 'EPERM' || code === 'EACCES') {
        // The pipe exists but this process may not open it. On Windows this happens when the
        // running instance is elevated and this one isn't: the pipe's default DACL grants access
        // to the elevated token's owner (Administrators), which a filtered token only holds as a
        // deny-only group.
        onElevatedError()
        quit()
        return
      }
      if (code !== 'ENOENT') throw err
      if (platform === 'win32') {
        try {
          fs.unlinkSync(socketPath)
        } catch (e) {
          if ((e as any).code !== 'ENOENT') {
            throw e
          }
        }
      }

      // Only reached by the first instance, because no server is listening on the socket yet.
      const notifyNewInstance = loadNotifier()
      // A pipe delivers a stream, not messages: one connection carries exactly one JSON payload,
      // complete only when the sender half-closes, so chunks are buffered until `end` rather than
      // parsed as they arrive (argv can split across reads).
      const server = net
        .createServer(connection => {
          connection.on('error', () => {})
          // Announce our PID immediately so the second instance can grant us foreground rights
          // before sending its payload.
          const handshake: PrimaryInstanceHandshake = { pid }
          connection.write(`${JSON.stringify(handshake)}\n`)

          const chunks: Buffer[] = []
          let totalBytes = 0
          connection.on('data', data => {
            totalBytes += data.length
            if (totalBytes > MAX_NOTIFICATION_BYTES) {
              // No legitimate argv payload approaches this size; drop the connection rather than
              // buffering unboundedly for whatever is on the other end.
              connection.destroy()
              chunks.length = 0
              return
            }
            chunks.push(data)
          })
          connection.on('end', () => {
            if (!chunks.length) {
              return
            }
            try {
              const notification = JSON.parse(
                Buffer.concat(chunks).toString(),
              ) as NewInstanceNotification
              notifyNewInstance.then(notify => notify(notification)).catch(() => {})
            } catch {
              // Not much to do here, we must have gotten data that wasn't valid JSON?
            }
          })
        })
        .on('error', () => quit())
        .listen(socketPath, () => {
          onServerListening?.(server)
        })
    })
}

/**
 * Ensures only one instance of the app runs, focusing the existing one if a second is launched.
 *
 * `loadNotifier` is called only on the instance that wins, and is a thunk so that the loser never
 * loads the app -- it quits instead, and the app's module-scope setup must not run first.
 */
export default function (
  loadNotifier: () => Promise<(data: NewInstanceNotification) => void>,
): void {
  // OS X doesn't have a single instance issue
  if (process.platform === 'darwin') {
    return
  }

  const socketPath =
    process.platform === 'win32'
      ? `\\\\.\\pipe\\${sanitize(os.userInfo().username ?? 'username')}-${app.name}-singleInstance`
      : path.join(os.tmpdir(), app.name + '.sock')

  runSingleInstance({
    socketPath,
    args: process.argv,
    pid: process.pid,
    platform: process.platform,
    loadNotifier,
    grantForegroundPermission: primaryPid =>
      process.platform === 'win32' ? allowSetForegroundWindow(primaryPid) : false,
    onQuit: () => app.quit(),
    onElevatedError: () => {
      dialog.showErrorBox(
        'ShieldBattery is running as an administrator',
        'ShieldBattery is already open, but it was started as an administrator, so Windows ' +
          "won't let it receive requests from here (like opening a replay file).\r\n\r\n" +
          'To fix this, exit ShieldBattery (including its icon in the system tray) and start ' +
          'it again normally. If it keeps starting as an administrator, right-click ' +
          'ShieldBattery or its shortcut, choose Properties, open the Compatibility tab, and ' +
          'uncheck "Run this program as an administrator".',
      )
    },
  })
}
