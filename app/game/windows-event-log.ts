import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

const WEVTUTIL_TIMEOUT_MS = 5000
const WEVTUTIL_MAX_BUFFER = 4 * 1024 * 1024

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

/** One `<Data>` value of an event. */
export interface WindowsEventData {
  name: string | undefined
  value: string
}

/** An entry of a Windows event log. */
export interface WindowsEvent {
  provider: string
  id: number
  /** ISO timestamp the event was written at. */
  timeCreated: string
  /** The `<Data>` values of the event's `<EventData>`, in order. */
  data: WindowsEventData[]
}

function readEventData(eventXml: string): WindowsEventData[] {
  const eventData = /<EventData\b[^>]*>([\s\S]*?)<\/EventData>/.exec(eventXml)
  if (!eventData) {
    return []
  }

  const result: WindowsEventData[] = []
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

/**
 * Parses the XML `wevtutil qe <log> /f:xml` prints (concatenated `<Event>` elements with no root).
 * Events without a provider, ID or time are skipped.
 */
export function parseWindowsEvents(xml: string): WindowsEvent[] {
  const events: WindowsEvent[] = []
  for (const [, eventXml] of xml.matchAll(/<Event\b[^>]*>([\s\S]*?)<\/Event>/g)) {
    const provider = /<Provider\b[^>]*\bName\s*=\s*(['"])(.*?)\1/.exec(eventXml)?.[2]
    const id = /<EventID\b[^>]*>\s*(\d+)\s*<\/EventID>/.exec(eventXml)?.[1]
    const timeCreated = /<TimeCreated\b[^>]*\bSystemTime\s*=\s*(['"])(.*?)\1/.exec(eventXml)?.[2]
    if (provider && id && timeCreated) {
      events.push({
        provider: decodeXmlEntities(provider),
        id: Number(id),
        timeCreated,
        data: readEventData(eventXml),
      })
    }
  }
  return events
}

/**
 * Returns up to `maxEvents` entries of the event log `logName` matching the XPath `query`, newest
 * first. Rejects if the log can't be read.
 */
export async function queryWindowsEvents(
  logName: string,
  query: string,
  maxEvents: number,
): Promise<WindowsEvent[]> {
  const { stdout } = await execFileAsync(
    'wevtutil.exe',
    ['qe', logName, '/q:' + query, '/f:xml', `/c:${maxEvents}`, '/rd:true'],
    { windowsHide: true, timeout: WEVTUTIL_TIMEOUT_MS, maxBuffer: WEVTUTIL_MAX_BUFFER },
  )
  return parseWindowsEvents(stdout)
}
