import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { NewInstanceNotification, runSingleInstance } from './single-instance'

vi.mock('electron', () => ({
  app: {},
  dialog: {},
}))

let socketCounter = 0
const serversToClose: net.Server[] = []
const socketsToUnlink: string[] = []

function makeTestSocketPath(): string {
  const id = `sb-single-instance-test-${process.pid}-${Date.now()}-${++socketCounter}`
  if (process.platform === 'win32') {
    return `\\\\.\\pipe\\${id}`
  }
  const socketPath = path.join(os.tmpdir(), `${id}.sock`)
  socketsToUnlink.push(socketPath)
  return socketPath
}

async function startCustomServer(
  socketPath: string,
  onConnection: (connection: net.Socket) => void,
): Promise<net.Server> {
  const server = net.createServer(onConnection)
  serversToClose.push(server)
  await new Promise<void>(resolve => server.listen(socketPath, resolve))
  return server
}

afterEach(async () => {
  while (serversToClose.length) {
    const server = serversToClose.pop()!
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
  while (socketsToUnlink.length) {
    const socketPath = socketsToUnlink.pop()!
    try {
      fs.unlinkSync(socketPath)
    } catch {
      // Already cleaned up.
    }
  }
})

describe('runSingleInstance', () => {
  test('grants foreground permission to the primary PID before delivering launch args', async () => {
    const socketPath = makeTestSocketPath()
    const events: string[] = []
    const primaryPid = 42424

    let resolveNotification!: (data: NewInstanceNotification) => void
    const notificationPromise = new Promise<NewInstanceNotification>(resolve => {
      resolveNotification = resolve
    })

    await new Promise<void>(resolve => {
      runSingleInstance({
        socketPath,
        args: ['ShieldBattery.exe'],
        pid: primaryPid,
        platform: process.platform,
        loadNotifier: async () => data => {
          events.push('notify')
          resolveNotification(data)
        },
        grantForegroundPermission: () => {
          throw new Error('primary instance should not grant foreground permission')
        },
        onQuit: () => {
          throw new Error('primary instance should not quit')
        },
        onElevatedError: () => {
          throw new Error('primary instance should not report elevated error')
        },
        onServerListening: server => {
          serversToClose.push(server)
          resolve()
        },
      })
    })

    const secondArgs = ['ShieldBattery.exe', 'C:\\replays\\game.rep']
    const grantedPids: Array<number | undefined> = []
    let secondQuit!: () => void
    const secondQuitPromise = new Promise<void>(resolve => {
      secondQuit = resolve
    })

    runSingleInstance({
      socketPath,
      args: secondArgs,
      pid: 99999,
      platform: process.platform,
      loadNotifier: () => {
        throw new Error('second instance should not load the app')
      },
      grantForegroundPermission: pid => {
        events.push(`grant:${pid}`)
        grantedPids.push(pid)
        return true
      },
      onQuit: secondQuit,
      onElevatedError: () => {
        throw new Error('second instance should not report elevated error')
      },
      handshakeTimeoutMs: 5000,
    })

    const [notification] = await Promise.all([notificationPromise, secondQuitPromise])
    expect(notification).toEqual({ args: secondArgs, foregroundGranted: true })
    expect(grantedPids).toEqual([primaryPid])
    // Foreground rights must be transferred before the primary instance handles the message and
    // attempts to focus its window.
    expect(events).toEqual([`grant:${primaryPid}`, 'notify'])
  })

  test('reassembles a handshake split across multiple chunks', async () => {
    const socketPath = makeTestSocketPath()
    let resolveReceived!: (data: NewInstanceNotification) => void
    const receivedPromise = new Promise<NewInstanceNotification>(resolve => {
      resolveReceived = resolve
    })

    await startCustomServer(socketPath, connection => {
      const chunks: Buffer[] = []
      connection.on('data', data => chunks.push(data))
      connection.on('end', () => {
        resolveReceived(JSON.parse(Buffer.concat(chunks).toString()) as NewInstanceNotification)
      })
      connection.write('{"pid":')
      setTimeout(() => connection.write('13579}\n'), 15)
    })

    const secondArgs = ['ShieldBattery.exe', 'C:\\replays\\split.rep']
    const grantedPids: Array<number | undefined> = []
    let secondQuit!: () => void
    const secondQuitPromise = new Promise<void>(resolve => {
      secondQuit = resolve
    })

    runSingleInstance({
      socketPath,
      args: secondArgs,
      pid: 88888,
      platform: process.platform,
      loadNotifier: () => {
        throw new Error('second instance should not load the app')
      },
      grantForegroundPermission: pid => {
        grantedPids.push(pid)
        return true
      },
      onQuit: secondQuit,
      onElevatedError: () => {
        throw new Error('second instance should not report elevated error')
      },
      handshakeTimeoutMs: 5000,
    })

    const [notification] = await Promise.all([receivedPromise, secondQuitPromise])
    expect(notification).toEqual({ args: secondArgs, foregroundGranted: true })
    expect(grantedPids).toEqual([13579])
  })

  test('falls back to un-scoped foreground permission when an older server sends no handshake', async () => {
    const socketPath = makeTestSocketPath()
    let resolveReceived!: (data: NewInstanceNotification) => void
    const receivedPromise = new Promise<NewInstanceNotification>(resolve => {
      resolveReceived = resolve
    })

    // Simulate a server that only reads the notification and never writes a PID handshake.
    await startCustomServer(socketPath, connection => {
      const chunks: Buffer[] = []
      connection.on('data', data => chunks.push(data))
      connection.on('end', () => {
        resolveReceived(JSON.parse(Buffer.concat(chunks).toString()) as NewInstanceNotification)
      })
    })

    const secondArgs = ['ShieldBattery.exe', 'C:\\replays\\legacy.rep']
    const grantedPids: Array<number | undefined> = []
    let secondQuit!: () => void
    const secondQuitPromise = new Promise<void>(resolve => {
      secondQuit = resolve
    })

    runSingleInstance({
      socketPath,
      args: secondArgs,
      pid: 88888,
      platform: process.platform,
      loadNotifier: () => {
        throw new Error('second instance should not load the app')
      },
      grantForegroundPermission: pid => {
        grantedPids.push(pid)
        return false
      },
      onQuit: secondQuit,
      onElevatedError: () => {
        throw new Error('second instance should not report elevated error')
      },
      handshakeTimeoutMs: 50,
    })

    const [notification] = await Promise.all([receivedPromise, secondQuitPromise])
    expect(notification).toEqual({ args: secondArgs, foregroundGranted: false })
    expect(grantedPids).toEqual([undefined])
  })

  test('falls back to un-scoped foreground permission on a malformed handshake', async () => {
    const socketPath = makeTestSocketPath()
    let resolveReceived!: (data: NewInstanceNotification) => void
    const receivedPromise = new Promise<NewInstanceNotification>(resolve => {
      resolveReceived = resolve
    })

    await startCustomServer(socketPath, connection => {
      const chunks: Buffer[] = []
      connection.on('data', data => chunks.push(data))
      connection.on('end', () => {
        resolveReceived(JSON.parse(Buffer.concat(chunks).toString()) as NewInstanceNotification)
      })
      connection.write('not-json\n')
    })

    const secondArgs = ['ShieldBattery.exe', 'C:\\replays\\bad-handshake.rep']
    const grantedPids: Array<number | undefined> = []
    let secondQuit!: () => void
    const secondQuitPromise = new Promise<void>(resolve => {
      secondQuit = resolve
    })

    runSingleInstance({
      socketPath,
      args: secondArgs,
      pid: 88888,
      platform: process.platform,
      loadNotifier: () => {
        throw new Error('second instance should not load the app')
      },
      grantForegroundPermission: pid => {
        grantedPids.push(pid)
        return true
      },
      onQuit: secondQuit,
      onElevatedError: () => {
        throw new Error('second instance should not report elevated error')
      },
      handshakeTimeoutMs: 5000,
    })

    const [notification] = await Promise.all([receivedPromise, secondQuitPromise])
    expect(notification).toEqual({ args: secondArgs, foregroundGranted: true })
    expect(grantedPids).toEqual([undefined])
  })

  test('quits cleanly if the primary disconnects immediately after accepting', async () => {
    const socketPath = makeTestSocketPath()
    await startCustomServer(socketPath, connection => {
      connection.destroy()
    })

    let quitCount = 0
    let secondQuit!: () => void
    const secondQuitPromise = new Promise<void>(resolve => {
      secondQuit = () => {
        quitCount++
        resolve()
      }
    })

    runSingleInstance({
      socketPath,
      args: ['ShieldBattery.exe'],
      pid: 77777,
      platform: process.platform,
      loadNotifier: () => {
        throw new Error('second instance should not become primary after connecting')
      },
      grantForegroundPermission: () => false,
      onQuit: secondQuit,
      onElevatedError: () => {
        throw new Error('second instance should not report elevated error')
      },
      handshakeTimeoutMs: 5000,
    })

    await secondQuitPromise
    expect(quitCount).toBe(1)
  })
})
