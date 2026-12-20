import { randomUUID } from 'node:crypto'
import { promises as fsPromises } from 'node:fs'
import path from 'node:path'
import { LocalScenarioRefusal } from '../common/sandbox/local-scenarios'
import { PostScenarioAttemptRequest } from '../common/sandbox/scenario-api'
import { SbUserId } from '../common/users/sb-user-id'
import log from './logger'

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** The folder of the scenarios folder holding one record per scenario file of an account. */
export const RECORDS_FOLDER = 'account'

/** The folder of the scenarios folder holding the attempts waiting to be sent, one file each. */
export const OUTBOX_FOLDER = 'outbox'

const RECORD_FORMAT_VERSION = 1
const OUTBOX_FORMAT_VERSION = 1

/** The most server versions a record remembers the challenge hash of. */
const MAX_KNOWN_VERSIONS = 10

/** The largest record or queued attempt read; each is a few hundred bytes. */
const MAX_SMALL_FILE_BYTES = 64 * 1024

/** A server version of a scenario and the challenge hash of its content. */
export interface KnownVersion {
  version: number
  challengeHash: string
}

/**
 * What this computer knows of a scenario file's place on the server: whose scenario it is, and
 * which of its content the server has. One file per scenario, so that app instances sharing the
 * folder (logged in to different accounts) never write over each other's records.
 */
export interface ScenarioRecord {
  formatVersion: typeof RECORD_FORMAT_VERSION
  scenarioId: string
  authorId: SbUserId
  /** Saved here by a game, or written from the server. */
  source: 'local' | 'server'
  /** The server's version of the content it last had of the file. */
  version?: number
  /** The `updatedAt` of the content the server last had of the file. */
  uploadedUpdatedAt?: string
  /** The challenge hash of the content the server last had of the file. */
  challengeHash?: string
  /** The versions seen of the scenario, oldest first, to send attempts made at earlier ones. */
  known?: KnownVersion[]
  /** Changes made in the app since the last upload that leave the file's `updatedAt` as it was. */
  edits?: number
  /** The game its position was taken from, credited from its first upload. */
  fromGameId?: string
  /** A refusal of the server's that stands while the file is as it was refused. */
  refused?: { reason: LocalScenarioRefusal; updatedAt: string; edits: number }
}

/** An attempt waiting to be sent to the server, as it is kept. */
export interface OutboxAttempt {
  formatVersion: typeof OUTBOX_FORMAT_VERSION
  id: string
  /** The account that made it, which alone sends it. */
  userId: SbUserId
  scenarioId: string
  /** The `updatedAt` of the scenario it was made at. */
  scenarioUpdatedAt: string
  /** The challenge hash of the scenario it was made at. */
  challengeHash: string
  /** The server's version of that content, where it was known when the attempt was made. */
  version?: number
  passed: boolean
  level?: { value: number; tier: NonNullable<PostScenarioAttemptRequest['tier']>; mmr: number }
  /** When it was played, in milliseconds. */
  playedAt: number
}

/** Writes `value` as the JSON file `file`, which is either all there or not there at all. */
export async function writeJsonFile(file: string, value: unknown, pretty = true): Promise<void> {
  await fsPromises.mkdir(path.dirname(file), { recursive: true })
  const temp = `${file}.${process.pid}.${randomUUID()}.tmp`
  try {
    await fsPromises.writeFile(temp, JSON.stringify(value, null, pretty ? 2 : undefined), 'utf8')
    await fsPromises.rename(temp, file)
  } catch (err) {
    await fsPromises.rm(temp, { force: true }).catch(() => {})
    throw err
  }
}

async function readSmallJson(file: string): Promise<unknown> {
  try {
    const stats = await fsPromises.stat(file)
    if (stats.size > MAX_SMALL_FILE_BYTES) {
      log.warning(`Ignoring ${file}: it is too large.`)
      return undefined
    }
    return JSON.parse(await fsPromises.readFile(file, 'utf8'))
  } catch (err: any) {
    if (err.code !== 'ENOENT') {
      log.warning(`Ignoring ${file}: ${err.message ?? err}`)
    }
    return undefined
  }
}

function isRecord(value: any, id: string): value is ScenarioRecord {
  return (
    typeof value === 'object' &&
    value !== null &&
    value.formatVersion === RECORD_FORMAT_VERSION &&
    typeof value.scenarioId === 'string' &&
    value.scenarioId.toLowerCase() === id.toLowerCase() &&
    Number.isSafeInteger(value.authorId) &&
    (value.source === 'local' || value.source === 'server')
  )
}

function isOutboxAttempt(value: any): value is OutboxAttempt {
  return (
    typeof value === 'object' &&
    value !== null &&
    value.formatVersion === OUTBOX_FORMAT_VERSION &&
    typeof value.id === 'string' &&
    UUID_PATTERN.test(value.id) &&
    Number.isSafeInteger(value.userId) &&
    typeof value.scenarioId === 'string' &&
    typeof value.scenarioUpdatedAt === 'string' &&
    typeof value.challengeHash === 'string' &&
    typeof value.passed === 'boolean' &&
    Number.isFinite(value.playedAt)
  )
}

/** Adds `known` to the versions a record remembers, keeping the latest few. */
export function withKnownVersion(
  record: Pick<ScenarioRecord, 'known'>,
  known: KnownVersion,
): KnownVersion[] {
  const kept = (record.known ?? []).filter(k => k.version !== known.version)
  kept.push(known)
  return kept.slice(-MAX_KNOWN_VERSIONS)
}

/** The server version whose content has the challenge hash `challengeHash`, if one is known. */
export function knownVersionOf(
  record: Pick<ScenarioRecord, 'known' | 'version' | 'challengeHash'>,
  challengeHash: string,
): number | undefined {
  if (record.version !== undefined && record.challengeHash === challengeHash) {
    return record.version
  }
  return record.known?.findLast(k => k.challengeHash === challengeHash)?.version
}

/**
 * The records of the scenario files of a scenarios folder and its queue of attempts to send, kept
 * in two folders of it. Every write is of a file of its own, written whole.
 */
export class ScenarioAccountFiles {
  constructor(readonly directory: string) {}

  private recordFile(id: string): string {
    if (!UUID_PATTERN.test(id)) {
      throw new Error(`Not a scenario id: ${String(id)}`)
    }
    return path.join(this.directory, RECORDS_FOLDER, `${id.toLowerCase()}.json`)
  }

  private outboxFile(attemptId: string): string {
    if (!UUID_PATTERN.test(attemptId)) {
      throw new Error(`Not an attempt id: ${String(attemptId)}`)
    }
    return path.join(this.directory, OUTBOX_FOLDER, `${attemptId.toLowerCase()}.json`)
  }

  async readRecord(id: string): Promise<ScenarioRecord | undefined> {
    const value = await readSmallJson(this.recordFile(id))
    return isRecord(value, id) ? value : undefined
  }

  writeRecord(record: ScenarioRecord): Promise<void> {
    return writeJsonFile(this.recordFile(record.scenarioId), record)
  }

  async deleteRecord(id: string): Promise<void> {
    await fsPromises.rm(this.recordFile(id), { force: true })
  }

  /** Queues an attempt to send, under an id of its own. */
  async queueAttempt(attempt: Omit<OutboxAttempt, 'formatVersion' | 'id'>): Promise<void> {
    const id = randomUUID()
    await writeJsonFile(this.outboxFile(id), {
      formatVersion: OUTBOX_FORMAT_VERSION,
      id,
      ...attempt,
    } satisfies OutboxAttempt)
  }

  /** The attempts waiting to be sent, in the order they were played. */
  async queuedAttempts(): Promise<OutboxAttempt[]> {
    let names: string[]
    try {
      names = await fsPromises.readdir(path.join(this.directory, OUTBOX_FOLDER))
    } catch (err: any) {
      if (err.code === 'ENOENT') {
        return []
      }
      throw err
    }
    const attempts: OutboxAttempt[] = []
    for (const name of names) {
      if (!name.toLowerCase().endsWith('.json')) {
        continue
      }
      const id = name.slice(0, -'.json'.length)
      if (!UUID_PATTERN.test(id)) {
        continue
      }
      const value = await readSmallJson(this.outboxFile(id))
      if (isOutboxAttempt(value) && value.id.toLowerCase() === id.toLowerCase()) {
        attempts.push(value)
      }
    }
    return attempts.sort((a, b) => a.playedAt - b.playedAt || a.id.localeCompare(b.id))
  }

  writeQueuedAttempt(attempt: OutboxAttempt): Promise<void> {
    return writeJsonFile(this.outboxFile(attempt.id), attempt)
  }

  async removeQueuedAttempt(attemptId: string): Promise<void> {
    if (UUID_PATTERN.test(attemptId)) {
      await fsPromises.rm(this.outboxFile(attemptId), { force: true })
    }
  }
}
