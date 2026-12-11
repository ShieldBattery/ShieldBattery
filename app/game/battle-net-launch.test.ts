import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  CatcherProcess,
  delayUntilBattleNetSeesExit,
  executableFromCommand,
  failureForOutcome,
  waitForCatcher,
} from './battle-net-launch'

vi.mock('@shieldbattery/windows-registry', () => ({
  DEFAULT_VALUE: '',
  HKCR: 'HKCR',
  HKLM: 'HKLM',
  WindowsRegistry: class {},
}))
vi.mock('../logger', () => ({
  default: { verbose: () => {}, info: () => {}, warning: () => {}, error: () => {} },
}))

describe('app/game/battle-net-launch/executableFromCommand', () => {
  it('reads a quoted executable', () => {
    expect(
      executableFromCommand('"C:\\Program Files (x86)\\Battle.net\\Battle.net.exe" --uri="%1"'),
    ).toBe('C:\\Program Files (x86)\\Battle.net\\Battle.net.exe')
  })

  it('reads an unquoted executable', () => {
    expect(executableFromCommand('D:\\Games\\Battle.net\\Battle.net.exe --uri="%1"')).toBe(
      'D:\\Games\\Battle.net\\Battle.net.exe',
    )
  })

  it('handles surrounding whitespace and empty commands', () => {
    expect(executableFromCommand('  "D:\\B\\Battle.net.exe"  ')).toBe('D:\\B\\Battle.net.exe')
    expect(executableFromCommand('')).toBeUndefined()
    expect(executableFromCommand('"unterminated')).toBeUndefined()
  })
})

describe('app/game/battle-net-launch/delayUntilBattleNetSeesExit', () => {
  it("doesn't wait when no game has exited", () => {
    expect(delayUntilBattleNetSeesExit(1_000_000, 0)).toBe(0)
  })

  it('waits out the rest of the window after a recent exit', () => {
    expect(delayUntilBattleNetSeesExit(1_003_000, 1_000_000)).toBe(5_000)
  })

  it("doesn't wait once the window has passed", () => {
    expect(delayUntilBattleNetSeesExit(1_020_000, 1_000_000)).toBe(0)
  })
})

describe('app/game/battle-net-launch/failureForOutcome', () => {
  it('tells a copy of StarCraft that stayed open apart from a slow Battle.net', () => {
    expect(failureForOutcome(2)).toBe('starcraftRunning')
    expect(failureForOutcome(3)).toBe('timedOut')
  })

  it('treats every other ending as Battle.net failing to start the game', () => {
    expect(failureForOutcome(1)).toBe('failed')
    expect(failureForOutcome(4)).toBe('failed')
    expect(failureForOutcome(5)).toBe('failed')
    // No exit code: the catcher couldn't be run, or was killed as hung.
    expect(failureForOutcome(undefined)).toBe('failed')
  })
})

describe('app/game/battle-net-launch/waitForCatcher', () => {
  class FakeCatcher extends EventEmitter implements CatcherProcess {
    stdout = new EventEmitter()
    kill = vi.fn(() => true)
  }

  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('resolves once the process has exited and its output has closed', async () => {
    const child = new FakeCatcher()
    const result = waitForCatcher(child, 60_000)
    child.stdout.emit('data', Buffer.from('caught: reached the decoy 900 ms after the launch\n'))
    child.emit('exit', 0)
    child.stdout.emit('close')

    await expect(result).resolves.toEqual({
      code: 0,
      output: 'caught: reached the decoy 900 ms after the launch',
    })
    expect(child.kill).not.toHaveBeenCalled()
  })

  it('resolves at once on exit when the output closed first', async () => {
    const child = new FakeCatcher()
    const result = waitForCatcher(child, 60_000)
    child.stdout.emit('data', 'timed-out: nothing reached the decoy')
    child.stdout.emit('close')
    child.emit('exit', 3)

    await expect(result).resolves.toEqual({
      code: 3,
      output: 'timed-out: nothing reached the decoy',
    })
  })

  it("doesn't wait for an output pipe that another process keeps open", async () => {
    const child = new FakeCatcher()
    let resolved = false
    const result = waitForCatcher(child, 60_000).then(r => {
      resolved = true
      return r
    })
    child.stdout.emit('data', 'timed-out: nothing reached the decoy')
    child.emit('exit', 3)

    await vi.advanceTimersByTimeAsync(999)
    expect(resolved).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    await expect(result).resolves.toEqual({
      code: 3,
      output: 'timed-out: nothing reached the decoy',
    })
    expect(child.kill).not.toHaveBeenCalled()
  })

  it('keeps output that arrives between the exit and the close', async () => {
    const child = new FakeCatcher()
    const result = waitForCatcher(child, 60_000)
    child.emit('exit', 0)
    child.stdout.emit('data', 'caught: late read')
    child.stdout.emit('close')

    await expect(result).resolves.toEqual({ code: 0, output: 'caught: late read' })
  })

  it('kills a catcher that outlasts the timeout and reports no exit code', async () => {
    const child = new FakeCatcher()
    const result = waitForCatcher(child, 60_000)
    child.stdout.emit('data', 'closed: 1 running StarCraft.exe (pids 42)\n')

    await vi.advanceTimersByTimeAsync(60_000)
    await expect(result).resolves.toEqual({
      code: undefined,
      output: 'closed: 1 running StarCraft.exe (pids 42)',
    })
    expect(child.kill).toHaveBeenCalledTimes(1)
  })

  it('reports a catcher that could not be started', async () => {
    const child = new FakeCatcher()
    const result = waitForCatcher(child, 60_000)
    child.emit('error', new Error('spawn ENOENT'))

    await expect(result).resolves.toEqual({ code: undefined, output: 'spawn ENOENT' })
  })
})
