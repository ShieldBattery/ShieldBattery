import log from '../logger'

/** How long a game process that received a quit command gets to exit on its own. */
export const QUIT_GRACE_MS = 15_000

export interface TerminableProcess {
  /** Forcibly ends the process. Throws if that fails. */
  terminate(): void
}

/**
 * Ends game processes that were told to quit but can't or won't: a process that hasn't connected
 * to the app never receives the command, and one that has hung never acts on it. Either would
 * otherwise keep running with nothing left to close it, holding StarCraft's files open.
 */
export class GameProcessReaper {
  private readonly processes = new Map<string, TerminableProcess>()
  private readonly graceTimers = new Map<TerminableProcess, ReturnType<typeof setTimeout>>()

  /**
   * Registers the running process of a game. Launching a game again replaces the process
   * registered for it.
   */
  processStarted(gameId: string, process: TerminableProcess) {
    this.processes.set(gameId, process)
  }

  /** Notes that a game's process has exited, so there is nothing left to end. */
  processExited(gameId: string, process: TerminableProcess) {
    if (this.processes.get(gameId) === process) {
      this.processes.delete(gameId)
    }
    const timer = this.graceTimers.get(process)
    if (timer !== undefined) {
      clearTimeout(timer)
      this.graceTimers.delete(process)
    }
  }

  /**
   * Notes that a game was told to quit. `connected` is whether its process had connected to the
   * app by then: one that hadn't can't have received the command and is ended at once, one that
   * had is ended if it is still running after {@link QUIT_GRACE_MS}.
   */
  quitRequested(gameId: string, connected: boolean) {
    const process = this.processes.get(gameId)
    if (!process) {
      return
    }
    if (!connected) {
      this.terminate(gameId, process, 'it had not connected to the app')
      return
    }
    if (this.graceTimers.has(process)) {
      return
    }
    const timer = setTimeout(() => {
      this.graceTimers.delete(process)
      this.terminate(gameId, process, `it was still running ${QUIT_GRACE_MS / 1000} s later`)
    }, QUIT_GRACE_MS)
    this.graceTimers.set(process, timer)
  }

  private terminate(gameId: string, process: TerminableProcess, why: string) {
    log.warning(`Ending the process of game ${gameId}, which was told to quit: ${why}`)
    try {
      process.terminate()
    } catch (err) {
      log.error(
        `Couldn't end the process of game ${gameId}: ${String((err as Error)?.stack ?? err)}`,
      )
    }
  }
}
