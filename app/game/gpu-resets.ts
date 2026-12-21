import { getErrorStack } from '../../common/errors'
import log from '../logger'
import { isRunningUnderWine } from '../wine'
import { queryWindowsEvents, WindowsEvent } from './windows-event-log'

/**
 * Event log sources of the graphics drivers and of Windows' own display driver recovery. Not every
 * driver leads to a "Display" entry when it's reset, so the drivers' own entries are needed too.
 */
const DRIVER_EVENT_PROVIDERS = [
  'Display',
  'nvlddmkm',
  'amdwddmg',
  'amdkmdag',
  'igfx',
  'igfxn',
  'igfxnd',
]
const DRIVER_EVENT_LOOKBACK_DAYS = 30
const MAX_DRIVER_EVENTS = 200
/**
 * Windows logs a GPU timeout's dump again every time it retries sending the report, so there can be
 * dozens of entries per timeout.
 */
const MAX_TIMEOUT_REPORT_EVENTS = 500
const MAX_LOGGED_TIMES = 10
const MAX_LOGGED_DRIVER_EVENT_KINDS = 10
/** One GPU reset usually takes down both the game and our GPU process, moments apart. */
const MIN_LOG_INTERVAL_MS = 60 * 1000

/** A GPU timeout Windows kept a kernel dump of. */
export interface GpuTimeout {
  /** The bug check code in hex, e.g. `117` (whole GPU reset) or `141` (one engine reset). */
  code: string
  /** ISO timestamp of the timeout, to the minute. */
  time: string
}

/**
 * Finds the GPU timeouts in "LiveKernelEvent" entries of the Application log, newest first. An
 * entry's own time only says when its report was last retried, which can be months later, so the
 * time comes from the dump's name (`WATCHDOG\WATCHDOG-20261217-2356.dmp`, in local time).
 */
export function findGpuTimeouts(events: ReadonlyArray<WindowsEvent>): GpuTimeout[] {
  const timeouts = new Map<string, GpuTimeout>()
  for (const { data } of events) {
    const code = data.find(d => d.name === 'P1')?.value
    const dump =
      /\\LiveKernelReports\\(WATCHDOG[^\\\r\n]*\\[^\\\r\n]*-(\d{4})(\d\d)(\d\d)-(\d\d)(\d\d)[^\\\r\n]*\.dmp)/i.exec(
        data.find(d => d.name === 'AttachedFiles')?.value ?? '',
      )
    if (!code || !dump) {
      continue
    }
    const [year, month, day, hour, minute] = dump.slice(2).map(Number)
    const time = new Date(year, month - 1, day, hour, minute)
    timeouts.set(dump[1].toLowerCase(), { code, time: time.toISOString() })
  }
  return Array.from(timeouts.values()).sort((a, b) => b.time.localeCompare(a.time))
}

/** Graphics driver entries of the System log that say the same thing. */
export interface DriverEventGroup {
  /** What the entries say, e.g. `nvlddmkm 153 "Error occurred on GPUID: 100"`. */
  description: string
  /** ISO timestamps of the entries, in the order given. */
  times: string[]
}

export function groupDriverEvents(events: ReadonlyArray<WindowsEvent>): DriverEventGroup[] {
  const groups = new Map<string, DriverEventGroup>()
  for (const { provider, id, timeCreated, data } of events) {
    const text = data
      .map(d => d.value)
      // The device object's name, which is different every boot
      .filter(value => value && !value.startsWith('\\Device\\'))
      .join(', ')
    const description = `${provider} ${id}` + (text ? ` "${text}"` : '')
    const group = groups.get(description)
    if (group) {
      group.times.push(timeCreated)
    } else {
      groups.set(description, { description, times: [timeCreated] })
    }
  }
  return Array.from(groups.values())
}

function describeTimes(times: ReadonlyArray<string>): string {
  const shown = times.slice(0, MAX_LOGGED_TIMES).join(', ')
  return times.length > MAX_LOGGED_TIMES
    ? `${shown}, and ${times.length - MAX_LOGGED_TIMES} earlier`
    : shown
}

let lastLoggedAt: number | undefined

/**
 * Logs the GPU timeouts and graphics driver errors Windows has recorded on this machine. A game
 * that lost its graphics device can't say why, but resets from while no game was running show a
 * problem with the GPU or its driver rather than with the game.
 */
export async function logGpuResets(): Promise<void> {
  const now = performance.now()
  if (lastLoggedAt !== undefined && now - lastLoggedAt < MIN_LOG_INTERVAL_MS) {
    return
  }
  lastLoggedAt = now
  if (await isRunningUnderWine()) {
    return
  }

  try {
    const timeouts = findGpuTimeouts(
      await queryWindowsEvents(
        'Application',
        `*[System[Provider[@Name='Windows Error Reporting'] and (EventID=1001)] ` +
          `and EventData[Data='LiveKernelEvent']]`,
        MAX_TIMEOUT_REPORT_EVENTS,
      ),
    )
    log.info(
      `GPU timeouts Windows kept dumps of: ` +
        (timeouts.length
          ? `${timeouts.length} (${describeTimes(timeouts.map(t => `${t.time} code ${t.code}`))})`
          : 'none'),
    )

    const providers = DRIVER_EVENT_PROVIDERS.map(name => `@Name='${name}'`).join(' or ')
    const lookbackMs = DRIVER_EVENT_LOOKBACK_DAYS * 24 * 60 * 60 * 1000
    const groups = groupDriverEvents(
      await queryWindowsEvents(
        'System',
        `*[System[Provider[${providers}] and TimeCreated[timediff(@SystemTime) <= ${lookbackMs}]]]`,
        MAX_DRIVER_EVENTS,
      ),
    )
    if (!groups.length) {
      log.info(`Graphics driver events in the last ${DRIVER_EVENT_LOOKBACK_DAYS} days: none`)
    }
    for (const { description, times } of groups.slice(0, MAX_LOGGED_DRIVER_EVENT_KINDS)) {
      log.info(
        `Graphics driver events in the last ${DRIVER_EVENT_LOOKBACK_DAYS} days: ` +
          `${times.length}x ${description} (${describeTimes(times)})`,
      )
    }
  } catch (err) {
    log.warning(`Error reading GPU resets from the Windows event log: ${getErrorStack(err)}`)
  }
}
