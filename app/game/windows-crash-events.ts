import { parseWindowsEvents, queryWindowsEvents, WindowsEvent } from './windows-event-log'

const GAME_EXE_NAME = 'StarCraft.exe'
const MAX_EVENTS = 10
/** Event ID of the Application log's "Application Error" entries. */
const APPLICATION_ERROR_EVENT_ID = 1000

/** Field names of an Application Error event's data, in the order Windows lists them. */
const DATA_FIELD_NAMES = [
  'AppName',
  'AppVersion',
  'AppTimeStamp',
  'ModuleName',
  'ModuleVersion',
  'ModuleTimeStamp',
  'ExceptionCode',
  'FaultingOffset',
  'ProcessId',
  'AppStartTime',
  'AppPath',
  'ModulePath',
] as const

type DataFieldName = (typeof DATA_FIELD_NAMES)[number]

/** An "Application Error" entry from the Windows Application event log. */
export interface WindowsCrashEvent {
  /** ISO timestamp the event was written at. */
  timeCreated: string
  /** Module the faulting instruction was in. */
  moduleName: string
  /** The exception code, as Windows prints it (usually hex digits without a prefix). */
  exceptionCode: string
  /** Offset of the faulting instruction within the module, as Windows prints it. */
  faultOffset: string
  modulePath: string | undefined
  /** The crashed process's ID, in hex as Windows prints it. */
  processId: string | undefined
}

function toCrashEvent(
  { id, timeCreated, data }: WindowsEvent,
  exeName: string,
): WindowsCrashEvent | undefined {
  if (id !== APPLICATION_ERROR_EVENT_ID) {
    return undefined
  }

  const isNamed = data.some(d => d.name !== undefined)
  const field = (fieldName: DataFieldName): string | undefined => {
    if (isNamed) {
      return data.find(d => d.name === fieldName)?.value
    }
    return data[DATA_FIELD_NAMES.indexOf(fieldName)]?.value
  }

  const appName = field('AppName')
  const moduleName = field('ModuleName')
  const exceptionCode = field('ExceptionCode')
  const faultOffset = field('FaultingOffset')
  if (
    appName === undefined ||
    appName.toLowerCase() !== exeName.toLowerCase() ||
    !moduleName ||
    !exceptionCode ||
    !faultOffset
  ) {
    return undefined
  }

  return {
    timeCreated,
    moduleName,
    exceptionCode,
    faultOffset,
    modulePath: field('ModulePath') || undefined,
    processId: field('ProcessId') || undefined,
  }
}

/**
 * Parses the XML `wevtutil qe Application /f:xml` prints (concatenated `<Event>` elements with no
 * root) and returns the Application Error entries for the executable named `exeName`, compared
 * case-insensitively. Anything that can't be read is skipped.
 */
export function parseApplicationErrorEvents(xml: string, exeName: string): WindowsCrashEvent[] {
  return toCrashEvents(parseWindowsEvents(xml), exeName)
}

function toCrashEvents(events: WindowsEvent[], exeName: string): WindowsCrashEvent[] {
  return events.map(e => toCrashEvent(e, exeName)).filter(e => e !== undefined)
}

/**
 * Reads the Application event log for crashes of the game executable recorded in the last
 * `sinceMs` milliseconds, newest first. Rejects if the log can't be read.
 */
export async function findRecentGameCrashEvents(sinceMs: number): Promise<WindowsCrashEvent[]> {
  const query =
    `*[System[Provider[@Name='Application Error'] and (EventID=${APPLICATION_ERROR_EVENT_ID}) ` +
    `and TimeCreated[timediff(@SystemTime) <= ${Math.ceil(sinceMs)}]]]`
  return toCrashEvents(await queryWindowsEvents('Application', query, MAX_EVENTS), GAME_EXE_NAME)
}
