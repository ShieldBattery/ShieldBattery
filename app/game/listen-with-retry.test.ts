import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { listenRetryDelayMs, listenWithRetry } from './listen-with-retry'

vi.mock('../logger', () => ({
  default: { verbose: vi.fn(), warning: vi.fn(), error: vi.fn() },
}))

class FakeServer extends EventEmitter {
  listening = false
  port = 4000
  listen = vi.fn((_port: number, _host: string) => this)
  close = vi.fn(() => {
    this.listening = false
    this.emit('close')
    return this
  })
  address() {
    return { port: this.port }
  }

  succeed(port = this.port) {
    this.port = port
    this.listening = true
    this.emit('listening')
  }

  fail() {
    this.emit('error', new Error('listen EFAULT'))
  }
}

function start() {
  const server = new FakeServer()
  const onListening = vi.fn()
  const onStopped = vi.fn()
  listenWithRetry(server as any, { host: '127.0.0.1', unusablePort: 1120, onListening, onStopped })
  return { server, onListening, onStopped }
}

describe('listenRetryDelayMs', () => {
  it('doubles up to a cap', () => {
    expect(listenRetryDelayMs(0)).toBe(1000)
    expect(listenRetryDelayMs(1)).toBe(2000)
    expect(listenRetryDelayMs(3)).toBe(8000)
    expect(listenRetryDelayMs(20)).toBe(30000)
  })
})

describe('listenWithRetry', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('reports the port once listening', () => {
    const { server, onListening } = start()
    expect(server.listen).toHaveBeenCalledExactlyOnceWith(0, '127.0.0.1')
    server.succeed(4321)
    expect(onListening).toHaveBeenCalledExactlyOnceWith(4321)
  })

  it('retries a failed listen with growing delays', () => {
    const { server, onListening, onStopped } = start()
    server.fail()
    expect(onStopped).toHaveBeenCalledTimes(1)
    expect(server.listen).toHaveBeenCalledTimes(1)

    vi.advanceTimersByTime(999)
    expect(server.listen).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(1)
    expect(server.listen).toHaveBeenCalledTimes(2)

    server.fail()
    vi.advanceTimersByTime(1999)
    expect(server.listen).toHaveBeenCalledTimes(2)
    vi.advanceTimersByTime(1)
    expect(server.listen).toHaveBeenCalledTimes(3)

    server.succeed()
    expect(onListening).toHaveBeenCalledTimes(1)
  })

  it('resets the delay after a successful listen', () => {
    const { server } = start()
    server.fail()
    vi.advanceTimersByTime(1000)
    server.fail()
    vi.advanceTimersByTime(2000)
    server.succeed()

    server.close()
    vi.advanceTimersByTime(1000)
    expect(server.listen).toHaveBeenCalledTimes(4)
  })

  it('reports stopped and retries when the server closes', () => {
    const { server, onStopped } = start()
    server.succeed()
    server.close()
    expect(onStopped).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(1000)
    expect(server.listen).toHaveBeenCalledTimes(2)
  })

  it('closes a listening server that errors, then retries once', () => {
    const { server, onStopped } = start()
    server.succeed()
    server.fail()
    expect(server.close).toHaveBeenCalledTimes(1)
    expect(onStopped).toHaveBeenCalled()
    vi.advanceTimersByTime(1000)
    expect(server.listen).toHaveBeenCalledTimes(2)
  })

  it('does not schedule overlapping retries for an error followed by a close', () => {
    const { server } = start()
    server.fail()
    server.emit('close')
    vi.advanceTimersByTime(60000)
    expect(server.listen).toHaveBeenCalledTimes(2)
  })

  it('listens again right away when given the unusable port', () => {
    const { server, onListening } = start()
    server.succeed(1120)
    expect(onListening).not.toHaveBeenCalled()
    expect(server.close).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(0)
    expect(server.listen).toHaveBeenCalledTimes(2)
    server.succeed(4000)
    expect(onListening).toHaveBeenCalledExactlyOnceWith(4000)
  })
})
