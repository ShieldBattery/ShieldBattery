import { DEFAULT_VALUE, HKCR, HKLM, WindowsRegistry } from '@shieldbattery/windows-registry'
import { spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { promises as fsPromises } from 'node:fs'
import path from 'node:path'
import { BattleNetLaunchFailure } from '../../common/games/battle-net-launch'
import log from '../logger'

/**
 * How a run of `battlenet-launch-catcher.exe` ended, which is its exit code. See
 * `game/battlenet-launch-catcher/src/main.rs`.
 */
enum CatchOutcome {
  Caught = 0,
  Usage = 1,
  StarCraftRunning = 2,
  TimedOut = 3,
  BattleNetFailed = 4,
  SetupFailed = 5,
}

/**
 * How long Battle.net gets to launch StarCraft. A running, signed-in Battle.net launches it within
 * a couple of seconds; one that isn't running yet has to start up and sign in first, and rarely
 * launches the game at all. Everyone else in the game waits in the loading screen for as long as
 * this takes, and all of it comes out of the time the server allows for loading.
 */
const CATCH_TIMEOUT_MS = 20_000
/**
 * How long the catcher may spend closing copies of StarCraft that are running when it starts,
 * before it waits for Battle.net to notice they're gone.
 */
const CLOSE_STARCRAFT_ALLOWANCE_MS = 15_000
/** Extra time, after everything the catcher may wait for, before it is killed as hung. */
const CATCHER_KILL_GRACE_MS = 10_000
/**
 * How long the catcher's output may keep arriving after its process has exited. What it wrote is
 * already in the pipe by then, so this only covers the reads still in flight.
 */
const CATCHER_OUTPUT_DRAIN_MS = 1_000
/**
 * How long Battle.net may keep treating StarCraft as running after its process exits. Battle.net
 * notices exits on a poll (seen taking up to about 7 seconds), and silently refuses to launch the
 * game until it has.
 */
const BATTLE_NET_SEES_EXIT_MS = 8_000

const UNINSTALL_KEYS = [
  'SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Battle.net',
  'SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Battle.net',
]
/** The handler for `battlenet://` links, which Battle.net registers as `"<exe>" --uri="%1"`. */
const PROTOCOL_COMMAND_KEY = 'battlenet\\shell\\open\\command'

let lastStarCraftExit = 0

/** Records that a StarCraft process this app launched has exited. */
export function noteStarCraftExited(now = Date.now()) {
  lastStarCraftExit = now
}

/**
 * How long to wait from `now` before Battle.net will have noticed a StarCraft that exited at
 * `lastExit` (0 for none) is no longer running.
 */
export function delayUntilBattleNetSeesExit(now: number, lastExit: number): number {
  return lastExit > 0 ? Math.max(0, lastExit + BATTLE_NET_SEES_EXIT_MS - now) : 0
}

/** Returns the executable path at the start of a shell command line, quoted or not. */
export function executableFromCommand(command: string): string | undefined {
  const trimmed = command.trim()
  const match = trimmed.startsWith('"') ? /^"([^"]+)"/.exec(trimmed) : /^(\S+)/.exec(trimmed)
  return match?.[1]
}

/**
 * Looks for the Battle.net app's executable: where its uninstall entry says it's installed, then
 * the program registered for `battlenet://` links, then the default install folder.
 */
export async function findBattleNetExe(): Promise<string | undefined> {
  const candidates: string[] = []
  const registry = new WindowsRegistry()
  try {
    for (const key of UNINSTALL_KEYS) {
      try {
        const location = await registry.read(HKLM, key, 'InstallLocation')
        if (typeof location === 'string' && location) {
          candidates.push(path.join(location, 'Battle.net.exe'))
        }
      } catch {
        // No uninstall entry at this key
      }
    }
    try {
      const command = await registry.read(HKCR, PROTOCOL_COMMAND_KEY, DEFAULT_VALUE)
      const exe = typeof command === 'string' ? executableFromCommand(command) : undefined
      if (exe) {
        candidates.push(exe)
      }
    } catch {
      // No handler registered for battlenet:// links
    }
  } finally {
    registry.close()
  }
  candidates.push(
    path.join(
      process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)',
      'Battle.net',
      'Battle.net.exe',
    ),
  )

  for (const candidate of candidates) {
    try {
      await fsPromises.access(candidate)
      return candidate
    } catch {
      // Not installed here
    }
  }
  return undefined
}

/** The parts of a spawned catcher process that `waitForCatcher` uses. */
export interface CatcherProcess extends EventEmitter {
  stdout: EventEmitter
  kill(): boolean
}

/**
 * Resolves with a catcher process's exit code and what it wrote to stdout. The code is undefined if
 * it couldn't be started or had to be killed after `timeoutMs`, and the output then says which.
 *
 * The result is ready when the process exits, not when its stdout closes: the pipe stays open for
 * as long as any process holds a copy of its handle, and the Battle.net the catcher starts can
 * outlive it by hours.
 */
export function waitForCatcher(
  child: CatcherProcess,
  timeoutMs: number,
): Promise<{ code: number | undefined; output: string }> {
  return new Promise(resolve => {
    let output = ''
    let outputEnded = false
    let settled = false
    let drainTimer: ReturnType<typeof setTimeout> | undefined
    const finish = (code: number | undefined, fallbackOutput: string) => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(killTimer)
      clearTimeout(drainTimer)
      resolve({ code, output: output.trim() || fallbackOutput })
    }
    const killTimer = setTimeout(() => {
      child.kill()
      finish(undefined, `the catcher was still running after ${timeoutMs} ms`)
    }, timeoutMs)

    child.stdout.on('data', (chunk: Buffer | string) => {
      output += chunk.toString()
    })
    child.stdout.once('close', () => {
      outputEnded = true
    })
    child.on('error', (err: Error) => {
      finish(undefined, err.message)
    })
    child.on('exit', (exitCode: number | null) => {
      const code = exitCode ?? undefined
      const fallbackOutput = 'the catcher wrote nothing'
      if (outputEnded) {
        finish(code, fallbackOutput)
        return
      }
      child.stdout.once('close', () => finish(code, fallbackOutput))
      drainTimer = setTimeout(() => finish(code, fallbackOutput), CATCHER_OUTPUT_DRAIN_MS)
    })
  })
}

function runCatcher(
  catcherPath: string,
  battleNetPath: string,
): Promise<{ code: number | undefined; output: string }> {
  const child = spawn(
    catcherPath,
    [battleNetPath, String(CATCH_TIMEOUT_MS), String(BATTLE_NET_SEES_EXIT_MS)],
    { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] },
  )
  return waitForCatcher(
    child,
    CLOSE_STARCRAFT_ALLOWANCE_MS +
      BATTLE_NET_SEES_EXIT_MS +
      CATCH_TIMEOUT_MS +
      CATCHER_KILL_GRACE_MS,
  )
}

/**
 * Has Battle.net launch StarCraft and stops that copy of the game before it signs in, so that the
 * copy launched next with `-uid s1` signs in online with the launch token Battle.net left for it.
 * That online session is what grants licenses tied to it, such as a PC bang's HD license.
 *
 * Battle.net only launches StarCraft while no copy of it is running, so every copy that is still
 * running gets closed, whoever started it.
 *
 * Resolves with why the launch token isn't ready, or undefined when it is. When it isn't, the game
 * should launch as usual.
 *
 * @param gameDirectory the folder holding the game DLLs and `battlenet-launch-catcher.exe`
 * @param battleNetPath the user's chosen Battle.net.exe, or undefined to look for it
 */
export async function prepareBattleNetLaunch(
  gameDirectory: string,
  battleNetPath: string | undefined,
): Promise<BattleNetLaunchFailure | undefined> {
  const battleNet = battleNetPath || (await findBattleNetExe())
  if (!battleNet) {
    log.warning('Battle.net.exe was not found, so the game is launching without Battle.net')
    return 'notFound'
  }

  const delay = delayUntilBattleNetSeesExit(Date.now(), lastStarCraftExit)
  if (delay > 0) {
    log.verbose(`Waiting ${delay}ms for Battle.net to notice the last game exited`)
    await new Promise(resolve => setTimeout(resolve, delay))
  }

  const catcherPath = path.join(gameDirectory, 'battlenet-launch-catcher.exe')
  log.verbose(`Asking Battle.net (${battleNet}) to launch StarCraft`)
  const { code, output } = await runCatcher(catcherPath, battleNet)
  if (code === CatchOutcome.Caught) {
    log.info(`Battle.net launch caught, launching with its token: ${output}`)
    return undefined
  }
  log.warning(
    `Battle.net launch not caught (${code === undefined ? 'no exit code' : (CatchOutcome[code] ?? code)}), ` +
      `so the game is launching without Battle.net: ${output}`,
  )
  return failureForOutcome(code)
}

/** Returns the failure a catcher run that didn't catch a launch amounts to. */
export function failureForOutcome(code: number | undefined): BattleNetLaunchFailure {
  switch (code) {
    case CatchOutcome.StarCraftRunning:
      return 'starcraftRunning'
    case CatchOutcome.TimedOut:
      return 'timedOut'
    default:
      return 'failed'
  }
}
