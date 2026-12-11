import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import log from '../logger'

const INITIAL_RETRY_DELAY_MS = 1000
const MAX_RETRY_DELAY_MS = 30000

/** How long to wait before the retry that follows `failures` consecutive failed listens. */
export function listenRetryDelayMs(failures: number): number {
  return Math.min(INITIAL_RETRY_DELAY_MS * 2 ** failures, MAX_RETRY_DELAY_MS)
}

export interface ListenWithRetryOptions {
  host: string
  /**
   * A port the server must not stay on. When the OS hands it out, the server closes and listens
   * again right away.
   */
  unusablePort: number
  /** Called each time the server starts listening on a usable port. */
  onListening: (port: number) => void
  /** Called whenever the server is not (or is no longer) listening on a usable port. */
  onStopped: () => void
}

/**
 * Makes `server` listen on an OS-assigned port and keeps it listening: a failed listen, a server
 * error, or a close is followed by another listen attempt, with exponentially growing delays that
 * reset once a listen succeeds. Callers learn the current state through `onListening` and
 * `onStopped`.
 */
export function listenWithRetry(
  server: Pick<Server, 'listen' | 'close' | 'address' | 'on' | 'listening'>,
  opts: ListenWithRetryOptions,
) {
  let failures = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let relistenAfterClose = false

  const listen = () => {
    timer = undefined
    if (!server.listening) {
      server.listen(0, opts.host)
    }
  }

  const scheduleRetry = (delayMs: number) => {
    if (timer !== undefined) {
      return
    }
    timer = setTimeout(listen, delayMs)
  }

  const scheduleBackoffRetry = () => {
    if (timer !== undefined) {
      return
    }
    const delayMs = listenRetryDelayMs(failures)
    failures++
    log.warning(`Game server is not listening, retrying in ${delayMs}ms`)
    scheduleRetry(delayMs)
  }

  server.on('listening', () => {
    const { port } = server.address() as AddressInfo
    if (port === opts.unusablePort) {
      log.verbose(`Game server got port ${port}, which the game refuses to connect to, retrying`)
      relistenAfterClose = true
      server.close()
      return
    }
    failures = 0
    log.verbose('Game server listening on port ' + port)
    opts.onListening(port)
  })

  server.on('error', () => {
    opts.onStopped()
    if (server.listening) {
      // The close handler schedules the retry.
      server.close()
    } else {
      scheduleBackoffRetry()
    }
  })

  server.on('close', () => {
    opts.onStopped()
    if (relistenAfterClose) {
      relistenAfterClose = false
      scheduleRetry(0)
    } else {
      scheduleBackoffRetry()
    }
  })

  listen()
}
