import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

const GAME_EXE_NAME = 'StarCraft.exe'
const WEVTUTIL_TIMEOUT_MS = 5000
const WEVTUTIL_MAX_BUFFER = 4 * 1024 * 1024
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

const XML_ENTITIES: Record<string, string> = {
  '&lt;': '<',
  '&gt;': '>',
  '&amp;': '&',
  '&quot;': '"',
  '&apos;': "'",
}

function decodeXmlEntities(text: string): string {
  return text.replace(/&(?:lt|gt|amp|quot|apos);/g, entity => XML_ENTITIES[entity])
}

/** Returns the `<Data>` values of an event's `<EventData>`, with the name attribute if it has one. */
function readEventData(eventXml: string): Array<{ name: string | undefined; value: string }> {
  const eventData = /<EventData\b[^>]*>([\s\S]*?)<\/EventData>/.exec(eventXml)
  if (!eventData) {
    return []
  }

  const result: Array<{ name: string | undefined; value: string }> = []
  const dataPattern = /<Data(?=[\s>/])([^>]*?)(?:\/>|>([\s\S]*?)<\/Data>)/g
  for (const match of eventData[1].matchAll(dataPattern)) {
    const name = /\bName\s*=\s*(['"])(.*?)\1/.exec(match[1])?.[2]
    result.push({
      name: name !== undefined ? decodeXmlEntities(name) : undefined,
      value: decodeXmlEntities((match[2] ?? '').trim()),
    })
  }
  return result
}

function parseEvent(eventXml: string, exeName: string): WindowsCrashEvent | undefined {
  const eventId = /<EventID\b[^>]*>\s*(\d+)\s*<\/EventID>/.exec(eventXml)?.[1]
  if (Number(eventId) !== APPLICATION_ERROR_EVENT_ID) {
    return undefined
  }
  const timeCreated = /<TimeCreated\b[^>]*\bSystemTime\s*=\s*(['"])(.*?)\1/.exec(eventXml)?.[2]
  if (!timeCreated) {
    return undefined
  }

  const data = readEventData(eventXml)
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
  const events: WindowsCrashEvent[] = []
  for (const match of xml.matchAll(/<Event\b[^>]*>([\s\S]*?)<\/Event>/g)) {
    try {
      const event = parseEvent(match[1], exeName)
      if (event) {
        events.push(event)
      }
    } catch {
      // Skip an event that can't be read
    }
  }
  return events
}

/**
 * Reads the Application event log for crashes of the game executable recorded in the last
 * `sinceMs` milliseconds, newest first. Rejects if the log can't be read.
 */
export async function findRecentGameCrashEvents(sinceMs: number): Promise<WindowsCrashEvent[]> {
  const query =
    `*[System[Provider[@Name='Application Error'] and (EventID=${APPLICATION_ERROR_EVENT_ID}) ` +
    `and TimeCreated[timediff(@SystemTime) <= ${Math.ceil(sinceMs)}]]]`
  const { stdout } = await execFileAsync(
    'wevtutil.exe',
    ['qe', 'Application', '/q:' + query, '/f:xml', '/c:10', '/rd:true'],
    { windowsHide: true, timeout: WEVTUTIL_TIMEOUT_MS, maxBuffer: WEVTUTIL_MAX_BUFFER },
  )
  return parseApplicationErrorEvents(stdout, GAME_EXE_NAME)
}
