import { describe, expect, it, vi } from 'vitest'
import {
  delayUntilBattleNetSeesExit,
  executableFromCommand,
  failureForOutcome,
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
