import log from '../logger'

/** How long a game process that received a quit command gets to exit on its own. */
export const QUIT_GRACE_MS = 15_000

export interface TerminableProcess {
  /** Forcibly ends the process. Throws if that fails. */
  terminate(): void
}

interface Launch {
  /** Which launch this is, unique across games. */
  id: number
  /** The launched process, once there is one. */
  process?: TerminableProcess
  graceTimer?: ReturnType<typeof setTimeout>
}

/**
 * Ends game processes that have to go but can't be asked to, or don't listen:
 *
 * - A process that was told to quit before it connected to the app never receives the command, and
 *   one that has hung never acts on it. Either would otherwise keep running with nothing left to
 *   close it, holding StarCraft's files open.
 * - A game runs in one process. Commands and reports are addressed by game ID, so an earlier
 *   process of a game that is launched again can't be told apart from the new one, and is ended
 *   instead.
 */
export class GameProcessReaper {
  /** The latest launch of each game that has one starting or running. */
  private readonly launches = new Map<string, Launch>()
  private nextLaunchId = 1

  /**
   * Notes that a game is about to be launched, and returns an ID for that launch to pass to the
   * other methods. An earlier launch of the same game is superseded: its process is ended at once,
   * or as soon as it starts.
   */
  launchStarting(gameId: string): number {
    const earlier = this.launches.get(gameId)
    if (earlier) {
      clearTimeout(earlier.graceTimer)
      if (earlier.process) {
        terminate(gameId, earlier.process, 'its game is being launched again')
      }
    }
    const id = this.nextLaunchId++
    this.launches.set(gameId, { id })
    return id
  }

  /** Registers the process a launch produced. One from a superseded launch is ended at once. */
  processStarted(gameId: string, launchId: number, process: TerminableProcess) {
    const launch = this.launches.get(gameId)
    if (launch?.id !== launchId) {
      terminate(gameId, process, 'its game was launched again while it was starting')
      return
    }
    launch.process = process
  }

  /**
   * Whether a launch is still its game's latest. The exit of a superseded launch's process says
   * nothing about the game, which by then runs in another process.
   */
  isLatestLaunch(gameId: string, launchId: number): boolean {
    return this.launches.get(gameId)?.id === launchId
  }

  /** Notes that a launch is over: its process has exited, or it failed to produce one. */
  launchEnded(gameId: string, launchId: number) {
    const launch = this.launches.get(gameId)
    if (launch?.id === launchId) {
      clearTimeout(launch.graceTimer)
      this.launches.delete(gameId)
    }
  }

  /**
   * Notes that a game was told to quit. `connected` is whether its process had connected to the
   * app by then: one that hadn't can't have received the command and is ended at once, one that
   * had is ended if it is still running after {@link QUIT_GRACE_MS}.
   */
  quitRequested(gameId: string, connected: boolean) {
    const launch = this.launches.get(gameId)
    const process = launch?.process
    if (!launch || !process) {
      return
    }
    if (!connected) {
      terminate(gameId, process, 'it was told to quit before it had connected to the app')
      return
    }
    if (launch.graceTimer !== undefined) {
      return
    }
    launch.graceTimer = setTimeout(() => {
      launch.graceTimer = undefined
      terminate(
        gameId,
        process,
        `it was still running ${QUIT_GRACE_MS / 1000} s after being told to quit`,
      )
    }, QUIT_GRACE_MS)
  }
}

function terminate(gameId: string, process: TerminableProcess, why: string) {
  log.warning(`Ending the process of game ${gameId}: ${why}`)
  try {
    process.terminate()
  } catch (err) {
    log.error(`Couldn't end the process of game ${gameId}: ${String((err as Error)?.stack ?? err)}`)
  }
}
