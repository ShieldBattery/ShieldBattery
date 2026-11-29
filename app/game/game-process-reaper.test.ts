import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { GameProcessReaper, QUIT_GRACE_MS } from './game-process-reaper'

vi.mock('../logger', () => ({
  default: { verbose: vi.fn(), warning: vi.fn(), error: vi.fn() },
}))

function makeProcess() {
  return { terminate: vi.fn() }
}

describe('GameProcessReaper', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  test('ends a process at once when it was told to quit before connecting', () => {
    const reaper = new GameProcessReaper()
    const process = makeProcess()
    reaper.processStarted('game', process)

    reaper.quitRequested('game', false)

    expect(process.terminate).toHaveBeenCalledTimes(1)
  })

  test('gives a connected process time to exit on its own', () => {
    const reaper = new GameProcessReaper()
    const process = makeProcess()
    reaper.processStarted('game', process)

    reaper.quitRequested('game', true)
    vi.advanceTimersByTime(QUIT_GRACE_MS - 1)
    expect(process.terminate).not.toHaveBeenCalled()

    vi.advanceTimersByTime(1)
    expect(process.terminate).toHaveBeenCalledTimes(1)
  })

  test('leaves a process alone once it has exited', () => {
    const reaper = new GameProcessReaper()
    const process = makeProcess()
    reaper.processStarted('game', process)

    reaper.quitRequested('game', true)
    reaper.processExited('game', process)
    vi.advanceTimersByTime(QUIT_GRACE_MS * 2)
    reaper.quitRequested('game', false)

    expect(process.terminate).not.toHaveBeenCalled()
  })

  test('does not restart the wait when a connected process is told to quit again', () => {
    const reaper = new GameProcessReaper()
    const process = makeProcess()
    reaper.processStarted('game', process)

    reaper.quitRequested('game', true)
    vi.advanceTimersByTime(QUIT_GRACE_MS - 1)
    reaper.quitRequested('game', true)
    vi.advanceTimersByTime(1)

    expect(process.terminate).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(QUIT_GRACE_MS * 2)
    expect(process.terminate).toHaveBeenCalledTimes(1)
  })

  test('ignores a quit for a game with no running process', () => {
    const reaper = new GameProcessReaper()

    expect(() => reaper.quitRequested('game', false)).not.toThrow()
    expect(() => reaper.quitRequested('game', true)).not.toThrow()
  })

  test("ends only the quit game's process", () => {
    const reaper = new GameProcessReaper()
    const quit = makeProcess()
    const other = makeProcess()
    reaper.processStarted('quit', quit)
    reaper.processStarted('other', other)

    reaper.quitRequested('quit', false)

    expect(quit.terminate).toHaveBeenCalledTimes(1)
    expect(other.terminate).not.toHaveBeenCalled()
  })

  test("a launch of the same game again takes over the game's registration", () => {
    const reaper = new GameProcessReaper()
    const first = makeProcess()
    const second = makeProcess()
    reaper.processStarted('game', first)
    reaper.processStarted('game', second)

    // The first process exiting late must not unregister the second.
    reaper.processExited('game', first)
    reaper.quitRequested('game', false)

    expect(first.terminate).not.toHaveBeenCalled()
    expect(second.terminate).toHaveBeenCalledTimes(1)
  })

  test('a failure to end a process is contained', () => {
    const reaper = new GameProcessReaper()
    const process = {
      terminate: vi.fn(() => {
        throw new Error('TerminateProcess failed')
      }),
    }
    reaper.processStarted('game', process)

    expect(() => reaper.quitRequested('game', false)).not.toThrow()
  })
})
