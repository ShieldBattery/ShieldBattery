import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { GameProcessReaper, QUIT_GRACE_MS } from './game-process-reaper'

vi.mock('../logger', () => ({
  default: { verbose: vi.fn(), warning: vi.fn(), error: vi.fn() },
}))

function makeProcess() {
  return { terminate: vi.fn() }
}

/** Starts a launch of `gameId` that has produced a process. */
function launchWithProcess(reaper: GameProcessReaper, gameId: string) {
  const launchId = reaper.launchStarting(gameId)
  const process = makeProcess()
  reaper.processStarted(gameId, launchId, process)
  return { launchId, process }
}

describe('GameProcessReaper', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  describe('a game told to quit', () => {
    test('has its process ended at once when that had not connected', () => {
      const reaper = new GameProcessReaper()
      const { process } = launchWithProcess(reaper, 'game')

      reaper.quitRequested('game', false)

      expect(process.terminate).toHaveBeenCalledTimes(1)
    })

    test('gets time to exit on its own when its process had connected', () => {
      const reaper = new GameProcessReaper()
      const { process } = launchWithProcess(reaper, 'game')

      reaper.quitRequested('game', true)
      vi.advanceTimersByTime(QUIT_GRACE_MS - 1)
      expect(process.terminate).not.toHaveBeenCalled()

      vi.advanceTimersByTime(1)
      expect(process.terminate).toHaveBeenCalledTimes(1)
    })

    test('is left alone once its process has exited', () => {
      const reaper = new GameProcessReaper()
      const { launchId, process } = launchWithProcess(reaper, 'game')

      reaper.quitRequested('game', true)
      reaper.launchEnded('game', launchId)
      vi.advanceTimersByTime(QUIT_GRACE_MS * 2)
      reaper.quitRequested('game', false)

      expect(process.terminate).not.toHaveBeenCalled()
    })

    test('does not get more time by being told to quit again', () => {
      const reaper = new GameProcessReaper()
      const { process } = launchWithProcess(reaper, 'game')

      reaper.quitRequested('game', true)
      vi.advanceTimersByTime(QUIT_GRACE_MS - 1)
      reaper.quitRequested('game', true)
      vi.advanceTimersByTime(1)

      expect(process.terminate).toHaveBeenCalledTimes(1)
      vi.advanceTimersByTime(QUIT_GRACE_MS * 2)
      expect(process.terminate).toHaveBeenCalledTimes(1)
    })

    test('is ignored when it has no process', () => {
      const reaper = new GameProcessReaper()
      reaper.launchStarting('launching')

      expect(() => reaper.quitRequested('unknown', false)).not.toThrow()
      expect(() => reaper.quitRequested('launching', false)).not.toThrow()
      expect(() => reaper.quitRequested('launching', true)).not.toThrow()
    })

    test("doesn't affect another game's process", () => {
      const reaper = new GameProcessReaper()
      const quit = launchWithProcess(reaper, 'quit')
      const other = launchWithProcess(reaper, 'other')

      reaper.quitRequested('quit', false)

      expect(quit.process.terminate).toHaveBeenCalledTimes(1)
      expect(other.process.terminate).not.toHaveBeenCalled()
    })

    test('contains a failure to end its process', () => {
      const reaper = new GameProcessReaper()
      const launchId = reaper.launchStarting('game')
      reaper.processStarted('game', launchId, {
        terminate: () => {
          throw new Error('TerminateProcess failed')
        },
      })

      expect(() => reaper.quitRequested('game', false)).not.toThrow()
    })
  })

  describe('a game launched again', () => {
    test('has its running process ended before the new launch', () => {
      const reaper = new GameProcessReaper()
      const first = launchWithProcess(reaper, 'game')

      const secondLaunchId = reaper.launchStarting('game')

      expect(first.process.terminate).toHaveBeenCalledTimes(1)
      expect(reaper.isLatestLaunch('game', first.launchId)).toBe(false)
      expect(reaper.isLatestLaunch('game', secondLaunchId)).toBe(true)
    })

    test('has an earlier launch ended as soon as that produces its process', () => {
      const reaper = new GameProcessReaper()
      const firstLaunchId = reaper.launchStarting('game')
      const second = launchWithProcess(reaper, 'game')

      const late = makeProcess()
      reaper.processStarted('game', firstLaunchId, late)

      expect(late.terminate).toHaveBeenCalledTimes(1)
      expect(second.process.terminate).not.toHaveBeenCalled()
    })

    test('keeps its new process when the earlier one exits', () => {
      const reaper = new GameProcessReaper()
      const first = launchWithProcess(reaper, 'game')
      const second = launchWithProcess(reaper, 'game')

      reaper.launchEnded('game', first.launchId)

      expect(reaper.isLatestLaunch('game', second.launchId)).toBe(true)
      reaper.quitRequested('game', false)
      expect(second.process.terminate).toHaveBeenCalledTimes(1)
    })

    test("drops the earlier process's wait for a quit, which no longer applies to it", () => {
      const reaper = new GameProcessReaper()
      const first = launchWithProcess(reaper, 'game')
      reaper.quitRequested('game', true)

      const second = launchWithProcess(reaper, 'game')
      expect(first.process.terminate).toHaveBeenCalledTimes(1)
      vi.advanceTimersByTime(QUIT_GRACE_MS * 2)

      expect(first.process.terminate).toHaveBeenCalledTimes(1)
      expect(second.process.terminate).not.toHaveBeenCalled()
    })

    test('is launched normally after its earlier launch is over', () => {
      const reaper = new GameProcessReaper()
      const first = launchWithProcess(reaper, 'game')
      reaper.launchEnded('game', first.launchId)

      const second = launchWithProcess(reaper, 'game')

      expect(first.process.terminate).not.toHaveBeenCalled()
      expect(second.process.terminate).not.toHaveBeenCalled()
      expect(reaper.isLatestLaunch('game', second.launchId)).toBe(true)
    })
  })

  test('a launch that is over is no longer the latest of its game', () => {
    const reaper = new GameProcessReaper()
    const launchId = reaper.launchStarting('game')
    expect(reaper.isLatestLaunch('game', launchId)).toBe(true)

    reaper.launchEnded('game', launchId)

    expect(reaper.isLatestLaunch('game', launchId)).toBe(false)
  })
})
