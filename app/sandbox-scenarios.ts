import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { promises as fsPromises } from 'node:fs'
import path from 'node:path'
import {
  LocalScenarioSummary,
  LocalScenarioSync,
  PendingScenarioUpload,
  QueuedScenarioAttempt,
  ScenarioCacheMeta,
  ScenarioCacheResult,
  ScenarioUploaded,
  ScenarioUploadRefused,
} from '../common/sandbox/local-scenarios'
import {
  ALL_HEADLINE_METRICS,
  ALL_LEVEL_TIERS,
  HeadlineMetric,
  isLowerBetter,
  LevelTier,
  MAX_HEADLINE_VALUE,
  MAX_SANDBOX_SCENARIO_NAME_LENGTH,
  readSandboxScenario,
  readScenarioAttempt,
  SandboxScenario,
  SandboxScenarioReadResult,
  ScenarioAttempt,
  ScenarioBestShown,
  scenarioChallengeHash,
  summarizeSandboxScenario,
} from '../common/sandbox/scenario'
import { SbUserId } from '../common/users/sb-user-id'
import log from './logger'
import {
  knownVersionOf,
  ScenarioAccountFiles,
  ScenarioRecord,
  withKnownVersion,
  writeJsonFile,
} from './sandbox-scenario-account'
import { getUserDataPath } from './user-data-path'

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** The largest scenario file read: far past the most units a game can hold. */
const MAX_FILE_BYTES = 20 * 1024 * 1024

/** The folder of the scenarios folder that holds the attempt histories, one file per scenario. */
const ATTEMPTS_FOLDER = 'attempts'

/** The version of the attempt history file format. */
const ATTEMPTS_FORMAT_VERSION = 1

/** The most attempts kept of a scenario: the latest ones. */
const MAX_STORED_ATTEMPTS = 10

/** The most bests kept of a scenario: those of its latest versions. */
const MAX_STORED_BESTS = 5

/** The attempt histories are the smallest of the files, but not by far past a few hundred KB. */
const MAX_ATTEMPTS_FILE_BYTES = 64 * 1024 * 1024

/**
 * An attempt as it is kept: when it was made, and the `updatedAt` of the scenario it was made at,
 * since an attempt only means anything for the version of the position it was made at.
 */
export type StoredAttempt = ScenarioAttempt & {
  /** When the attempt was made, as an ISO 8601 date. */
  at: string
  /** The `updatedAt` of the scenario as it was when the attempt was made. */
  scenarioUpdatedAt: string
}

/** The best level reached at one version of a scenario's challenge. */
export interface StoredBest {
  /** The {@link scenarioChallengeHash} of the scenario the best was reached at. */
  challenge: string
  headline: HeadlineMetric
  value: number
  tier: LevelTier
  mmr: number
  /** When the best was reached, as an ISO 8601 date. */
  at: string
}

/** The file holding the attempts of one scenario. */
interface AttemptsFile {
  formatVersion: typeof ATTEMPTS_FORMAT_VERSION
  scenarioId: string
  /** Oldest first. */
  attempts: StoredAttempt[]
  /** The best at each version of the challenge, the one reached most recently last. */
  bests?: StoredBest[]
}

function isWholeNumber(value: unknown, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= max
}

/** Whether `value` is a best as it is kept. */
function isStoredBest(value: any): value is StoredBest {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof value.challenge === 'string' &&
    ALL_HEADLINE_METRICS.includes(value.headline) &&
    isWholeNumber(value.value, MAX_HEADLINE_VALUE) &&
    ALL_LEVEL_TIERS.includes(value.tier) &&
    isWholeNumber(value.mmr, 10_000) &&
    typeof value.at === 'string'
  )
}

/** Whether `id` names a scenario file: a UUID, which can't step outside the scenarios folder. */
export function isScenarioId(id: unknown): id is string {
  return typeof id === 'string' && UUID_PATTERN.test(id)
}

/** A scenario name as the user gave it, or `undefined` if it is none. */
export function cleanScenarioName(name: unknown): string | undefined {
  if (typeof name !== 'string') {
    return undefined
  }
  const trimmed = name.trim()
  return trimmed.length > 0 && trimmed.length <= MAX_SANDBOX_SCENARIO_NAME_LENGTH
    ? trimmed
    : undefined
}

/**
 * Puts `best` among `bests` (the one reached most recently last): it replaces the one kept for its
 * challenge if it is better, and is added where there is none.
 */
function addBest(bests: StoredBest[], best: StoredBest) {
  const index = bests.findIndex(kept => kept.challenge === best.challenge)
  if (index >= 0) {
    const kept = bests[index]
    const better = isLowerBetter(best.headline) ? best.value < kept.value : best.value > kept.value
    if (!better) {
      return
    }
    bests.splice(index, 1)
  }
  bests.push(best)
}

export interface SandboxScenarioStoreEvents {
  /** A scenario of the map with this hash was saved, renamed or deleted. */
  changed: [mapHash: string]
  /** An attempt was queued to be sent to the server. */
  attemptQueued: []
}

/** How a scenario a game captured is saved (see {@link SandboxScenarioStore.save}). */
export interface SandboxScenarioSaveOptions {
  /** Whether it replaces the file of the scenario saved before, rather than being a new one. */
  overwrite: boolean
  /**
   * The ShieldBattery game the scenario's position was taken from, credited from its first upload
   * where it is saved as a new scenario.
   */
  creditGameId?: string
}

/** Thrown for a save over a scenario of another account's than the one logged in. */
export class ScenarioNotYoursError extends Error {
  constructor(readonly scenarioId: string) {
    super(`Sandbox scenario ${scenarioId} is another account's`)
    this.name = 'ScenarioNotYoursError'
  }
}

/** Whether the file a record is of holds changes its author made that the server doesn't have. */
function hasUnsentChanges(record: ScenarioRecord, updatedAt: string): boolean {
  return record.uploadedUpdatedAt !== updatedAt || (record.edits ?? 0) > 0
}

/** Whether the server refused the file a record is of as the file is now. */
function isRefusedAsIs(record: ScenarioRecord, updatedAt: string): boolean {
  return (
    record.refused !== undefined &&
    record.refused.updatedAt === updatedAt &&
    record.refused.edits === (record.edits ?? 0)
  )
}

/**
 * The sandbox scenarios saved on this computer: one JSON file per scenario, named by its id, in
 * one folder. Every file is checked against the format when it is read; one that doesn't pass is
 * left out of the list (with a log line) and refused when asked for.
 *
 * The attempts made at a scenario are kept beside it, in a file of its id in the `attempts` folder
 * of that folder.
 *
 * A file is written to a temporary file beside it first and then moved over it, so a scenario is
 * never left half written.
 *
 * Scenarios are kept on accounts: the folder is a cache of them plus an outbox. A record per
 * scenario file (see {@link ScenarioAccountFiles}) says whose it is and which of its content the
 * server has; a file with none is unclaimed, and becomes the scenario of the next account to sync.
 * The app learns the logged in account from the renderer ({@link setAccount}), which runs the sync:
 * it lists what to upload and what attempts to send, and reports back what the server made of them.
 * The list shows the logged in account its own scenarios and the unclaimed ones, and a game can't
 * save over another account's.
 */
export class SandboxScenarioStore extends EventEmitter<SandboxScenarioStoreEvents> {
  /** The writes in progress, by scenario id, which writes of the same scenario wait on. */
  private writing = new Map<string, Promise<unknown>>()
  /** The problem logged for each file left out of the list, so it is logged once. */
  private loggedProblems = new Map<string, string>()
  private readonly accountFiles: ScenarioAccountFiles
  /** The account logged in to the app, if one is. */
  private currentAccount: SbUserId | undefined

  constructor(readonly directory: string) {
    super()
    this.accountFiles = new ScenarioAccountFiles(directory)
  }

  /** The account logged in to the app, if one is. */
  get account(): SbUserId | undefined {
    return this.currentAccount
  }

  /** Sets the account logged in to the app, or none. */
  setAccount(userId: SbUserId | undefined) {
    this.currentAccount = userId
  }

  private fileFor(id: string): string {
    if (!isScenarioId(id)) {
      throw new Error(`Not a scenario id: ${String(id)}`)
    }
    return path.join(this.directory, `${id.toLowerCase()}.json`)
  }

  private forgetWrite(id: string, settled: Promise<void>) {
    if (this.writing.get(id) === settled) {
      this.writing.delete(id)
    }
  }

  /** Runs `write` for the scenario `id` once every write of it before has finished. */
  private serialize<T>(id: string, write: () => Promise<T>): Promise<T> {
    const before = this.writing.get(id) ?? Promise.resolve()
    const result = before.then(write, write)
    const settled: Promise<void> = result.then(
      () => this.forgetWrite(id, settled),
      () => this.forgetWrite(id, settled),
    )
    this.writing.set(id, settled)
    return result
  }

  private async readFile(file: string): Promise<SandboxScenarioReadResult> {
    let text: string
    try {
      const stats = await fsPromises.stat(file)
      if (stats.size > MAX_FILE_BYTES) {
        return { ok: false, reason: `The file is larger than ${MAX_FILE_BYTES} bytes.` }
      }
      text = await fsPromises.readFile(file, 'utf8')
    } catch (err: any) {
      if (err.code === 'ENOENT') {
        return { ok: false, reason: 'The scenario no longer exists.' }
      }
      return { ok: false, reason: `The file couldn't be read: ${err.message ?? err}` }
    }
    let json: unknown
    try {
      json = JSON.parse(text)
    } catch (err: any) {
      return { ok: false, reason: `The file isn't valid JSON: ${err.message ?? err}` }
    }
    return readSandboxScenario(json)
  }

  /** Reads the scenario `id`, checked against the format. */
  async read(id: string): Promise<SandboxScenarioReadResult> {
    if (!isScenarioId(id)) {
      return { ok: false, reason: 'That is not a scenario id.' }
    }
    const result = await this.readFile(this.fileFor(id))
    if (result.ok && result.scenario.id.toLowerCase() !== id.toLowerCase()) {
      return { ok: false, reason: `The file holds another scenario (${result.scenario.id}).` }
    }
    return result
  }

  /**
   * Every scenario of the folder this build can read, one at a time: a folder of many scenarios
   * is read without holding every file open at once. Files that aren't are skipped, each logged
   * once.
   */
  private async *readAll(): AsyncGenerator<SandboxScenario> {
    let names: string[]
    try {
      names = await fsPromises.readdir(this.directory)
    } catch (err: any) {
      if (err.code === 'ENOENT') {
        return
      }
      throw err
    }
    for (const name of names.filter(name => name.toLowerCase().endsWith('.json'))) {
      const id = name.slice(0, -'.json'.length)
      const result = isScenarioId(id)
        ? await this.read(id)
        : ({ ok: false, reason: 'Its name is not a scenario id.' } as const)
      if (!result.ok) {
        if (this.loggedProblems.get(name) !== result.reason) {
          this.loggedProblems.set(name, result.reason)
          log.warning(`Leaving sandbox scenario file ${name} out of the list: ${result.reason}`)
        }
        continue
      }
      this.loggedProblems.delete(name)
      yield result.scenario
    }
  }

  /** What this computer knows of the server's copy of `scenario`, by its record. */
  private syncOf(scenario: SandboxScenario, record: ScenarioRecord | undefined): LocalScenarioSync {
    if (!record) {
      return { source: 'unclaimed', pending: true }
    }
    const refused = isRefusedAsIs(record, scenario.updatedAt) ? record.refused?.reason : undefined
    return {
      source: record.source,
      authorId: record.authorId,
      version: record.version,
      pending: !refused && hasUnsentChanges(record, scenario.updatedAt),
      ...(refused ? { refused } : {}),
    }
  }

  /**
   * The scenarios of the account `userId` (the logged in one, by default) saved for the map whose
   * hash is `mapHash`, and the unclaimed ones, most recently saved first. Files that aren't scenarios this build can read are
   * left out, each logged once.
   */
  async list(
    mapHash: string,
    userId: SbUserId | undefined = this.currentAccount,
  ): Promise<LocalScenarioSummary[]> {
    const summaries: LocalScenarioSummary[] = []
    for await (const scenario of this.readAll()) {
      if (scenario.map.hash !== mapHash) {
        continue
      }
      const record = await this.accountFiles.readRecord(scenario.id)
      if (record && record.authorId !== userId) {
        continue
      }
      summaries.push({ ...summarizeSandboxScenario(scenario), sync: this.syncOf(scenario, record) })
    }
    return summaries.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
  }

  /** Whose scenario the file `id` is, where that is known. */
  async authorOf(id: string): Promise<SbUserId | undefined> {
    return isScenarioId(id) ? (await this.accountFiles.readRecord(id))?.authorId : undefined
  }

  /** The game the scenario `id` was taken from, where one is to be credited. */
  async creditOf(id: string): Promise<string | undefined> {
    return isScenarioId(id) ? (await this.accountFiles.readRecord(id))?.fromGameId : undefined
  }

  /**
   * The scenarios of the account `userId` whose content the server doesn't have yet, claiming
   * every unclaimed file for it first. Files the server refused as they are now are left out.
   */
  async pendingUploads(userId: SbUserId): Promise<PendingScenarioUpload[]> {
    const pending: PendingScenarioUpload[] = []
    for await (const scenario of this.readAll()) {
      const record = await this.serialize(scenario.id, async () => {
        const existing = await this.accountFiles.readRecord(scenario.id)
        if (existing) {
          return existing
        }
        log.info(`Claiming sandbox scenario ${scenario.id} for account ${userId}`)
        const claimed: ScenarioRecord = {
          formatVersion: 1,
          scenarioId: scenario.id,
          authorId: userId,
          source: 'local',
        }
        await this.accountFiles.writeRecord(claimed)
        return claimed
      })
      if (
        record.authorId === userId &&
        hasUnsentChanges(record, scenario.updatedAt) &&
        !isRefusedAsIs(record, scenario.updatedAt)
      ) {
        pending.push({
          id: scenario.id,
          updatedAt: scenario.updatedAt,
          edits: record.edits ?? 0,
          ...(record.fromGameId && record.version === undefined
            ? { fromGameId: record.fromGameId }
            : {}),
        })
      }
    }
    return pending.sort((a, b) => Date.parse(a.updatedAt) - Date.parse(b.updatedAt))
  }

  /** Records what the server made of an upload of the scenario `id`. */
  uploaded(id: string, uploaded: ScenarioUploaded): Promise<void> {
    return this.serialize(id, async () => {
      const record = await this.accountFiles.readRecord(id)
      if (!record || record.authorId !== uploaded.userId) {
        log.warning(`Not recording an upload of sandbox scenario ${id}: it isn't the uploader's`)
        return
      }
      const { refused: _, ...rest } = record
      await this.accountFiles.writeRecord({
        ...rest,
        version: uploaded.version,
        uploadedUpdatedAt: uploaded.updatedAt,
        challengeHash: uploaded.challengeHash,
        known: withKnownVersion(record, {
          version: uploaded.version,
          challengeHash: uploaded.challengeHash,
        }),
        edits: Math.max(0, (record.edits ?? 0) - uploaded.edits),
      })
    })
  }

  /** Records a refusal of an upload of the scenario `id`, which stands until the file changes. */
  uploadRefused(id: string, refused: ScenarioUploadRefused): Promise<void> {
    return this.serialize(id, async () => {
      const record = await this.accountFiles.readRecord(id)
      if (!record || record.authorId !== refused.userId) {
        return
      }
      log.warning(`The server refused sandbox scenario ${id}: ${refused.reason}`)
      await this.accountFiles.writeRecord({
        ...record,
        refused: { reason: refused.reason, updatedAt: refused.updatedAt, edits: refused.edits },
      })
    })
  }

  /**
   * Gives the scenario `id` a new id, for a file of the logged in account's whose id the server
   * knows as another account's scenario: the file, its attempts and the attempts queued for it move
   * to the new id, which is resolved to. The moved file is uploaded as a scenario of its own.
   */
  reassign(id: string): Promise<string> {
    return this.serialize(id, async () => {
      const result = await this.read(id)
      if (!result.ok) {
        throw new Error(result.reason)
      }
      return this.moveToNewId(result.scenario, await this.accountFiles.readRecord(id))
    })
  }

  /** Moves `scenario` to a new id (see {@link reassign}). Must run serialized for its id. */
  private async moveToNewId(
    scenario: SandboxScenario,
    record: ScenarioRecord | undefined,
  ): Promise<string> {
    const { id } = scenario
    const newId = randomUUID()
    const moved: SandboxScenario = { ...scenario, id: newId }
    await this.write(moved)
    const attempts = await this.readAttemptsFile(id)
    if (attempts.attempts.length || attempts.bests.length) {
      await writeJsonFile(this.attemptsFileFor(newId), {
        formatVersion: ATTEMPTS_FORMAT_VERSION,
        scenarioId: newId,
        attempts: attempts.attempts,
        ...(attempts.bests.length ? { bests: attempts.bests } : {}),
      } satisfies AttemptsFile)
    }
    const authorId = record?.authorId ?? this.currentAccount
    if (authorId !== undefined) {
      await this.accountFiles.writeRecord({
        formatVersion: 1,
        scenarioId: newId,
        authorId,
        source: 'local',
        ...(record?.fromGameId ? { fromGameId: record.fromGameId } : {}),
      })
    }
    for (const queued of await this.accountFiles.queuedAttempts()) {
      if (queued.scenarioId.toLowerCase() === id.toLowerCase()) {
        const { version: _, ...rest } = queued
        await this.accountFiles.writeQueuedAttempt({ ...rest, scenarioId: newId })
      }
    }
    await fsPromises.rm(this.fileFor(id), { force: true })
    await fsPromises.rm(this.attemptsFileFor(id), { force: true })
    await this.accountFiles.deleteRecord(id)
    log.info(`Moved sandbox scenario ${id} to ${newId}: the server knows ${id} as another's`)
    this.emit('changed', moved.map.hash)
    return newId
  }

  /**
   * Writes a scenario from the server to the folder, as a cache of it, unless the file there holds
   * changes its author made on this computer that the server doesn't have yet (or `replace` is
   * set, which writes over them). A file there of the logged in account's (or unclaimed) that the
   * server says is another account's scenario is moved to a new id of its own first, so neither is
   * lost.
   */
  cache(
    scenario: unknown,
    meta: ScenarioCacheMeta,
    options: { replace?: boolean } = {},
  ): Promise<ScenarioCacheResult> {
    const checked = readSandboxScenario(scenario)
    if (!checked.ok) {
      return Promise.reject(new Error(`The scenario isn't valid: ${checked.reason}`))
    }
    const incoming = checked.scenario
    return this.serialize(incoming.id, async () => {
      const [read, readRecord] = await Promise.all([
        this.read(incoming.id),
        this.accountFiles.readRecord(incoming.id),
      ])
      let existing = read.ok ? read.scenario : undefined
      let record = readRecord
      const userId = this.currentAccount
      const ours = record ? record.authorId === userId : userId !== undefined
      if (existing && ours && meta.authorId !== userId) {
        await this.moveToNewId(existing, record)
        existing = undefined
        record = undefined
      }
      const ownUnsent =
        existing &&
        (!record ||
          (record.authorId === userId &&
            hasUnsentChanges(record, existing.updatedAt) &&
            !isRefusedAsIs(record, existing.updatedAt)))
      if (ownUnsent && !options.replace && existing?.updatedAt !== incoming.updatedAt) {
        return 'keptLocal'
      }
      const sameContent = existing?.updatedAt === incoming.updatedAt
      if (!sameContent) {
        await this.write(incoming)
      }
      await this.accountFiles.writeRecord({
        formatVersion: 1,
        scenarioId: incoming.id,
        authorId: meta.authorId,
        source: record?.authorId === meta.authorId ? record.source : 'server',
        version: meta.version,
        uploadedUpdatedAt: incoming.updatedAt,
        challengeHash: meta.challengeHash,
        known: withKnownVersion(record?.authorId === meta.authorId ? record : {}, {
          version: meta.version,
          challengeHash: meta.challengeHash,
        }),
        ...(meta.fromGameId ? { fromGameId: meta.fromGameId } : {}),
      })
      if (!sameContent) {
        this.emit('changed', incoming.map.hash)
      }
      return 'written'
    })
  }

  /**
   * The attempts the account `userId` made that are ready to send, in the order they were made,
   * each with the server's version of the content it was made at. Attempts at content the server
   * will never have (a scenario deleted from this computer, or changed before the content the
   * attempt was made at was uploaded) are dropped; those at content still to be uploaded wait.
   */
  async pendingAttempts(userId: SbUserId): Promise<QueuedScenarioAttempt[]> {
    const ready: QueuedScenarioAttempt[] = []
    for (const queued of await this.accountFiles.queuedAttempts()) {
      if (queued.userId !== userId) {
        continue
      }
      const record = isScenarioId(queued.scenarioId)
        ? await this.accountFiles.readRecord(queued.scenarioId)
        : undefined
      const version =
        queued.version ?? (record ? knownVersionOf(record, queued.challengeHash) : undefined)
      if (version !== undefined) {
        ready.push({
          id: queued.id,
          scenarioId: queued.scenarioId,
          request: {
            version,
            challengeHash: queued.challengeHash,
            passed: queued.passed,
            ...(queued.level
              ? {
                  headlineValue: queued.level.value,
                  tier: queued.level.tier,
                  mmr: queued.level.mmr,
                }
              : {}),
            playedAt: queued.playedAt,
          },
        })
        continue
      }
      const file = record?.authorId === userId ? await this.read(queued.scenarioId) : undefined
      const waiting =
        record &&
        file?.ok &&
        file.scenario.updatedAt === queued.scenarioUpdatedAt &&
        hasUnsentChanges(record, file.scenario.updatedAt) &&
        !isRefusedAsIs(record, file.scenario.updatedAt)
      if (!waiting) {
        log.info(
          `Dropping a queued attempt at sandbox scenario ${queued.scenarioId}: the server has no ` +
            'version of the content it was made at',
        )
        await this.accountFiles.removeQueuedAttempt(queued.id)
      }
    }
    return ready
  }

  /** Takes attempts out of the queue once the server has them (or refused them for good). */
  async attemptsSent(ids: ReadonlyArray<string>): Promise<void> {
    for (const id of ids) {
      await this.accountFiles.removeQueuedAttempt(id)
    }
  }

  private attemptsFileFor(id: string): string {
    return path.join(this.directory, ATTEMPTS_FOLDER, path.basename(this.fileFor(id)))
  }

  private write(scenario: SandboxScenario): Promise<void> {
    return writeJsonFile(this.fileFor(scenario.id), scenario)
  }

  /** The attempts file of the scenario `id`, with nothing in it where there is none to read. */
  private async readAttemptsFile(
    id: string,
  ): Promise<{ attempts: StoredAttempt[]; bests: StoredBest[] }> {
    const file = this.attemptsFileFor(id)
    let json: any
    try {
      const stats = await fsPromises.stat(file)
      if (stats.size > MAX_ATTEMPTS_FILE_BYTES) {
        throw new Error('The file is too large.')
      }
      json = JSON.parse(await fsPromises.readFile(file, 'utf8'))
    } catch (err: any) {
      if (err.code !== 'ENOENT') {
        log.warning(`Ignoring the attempts file of sandbox scenario ${id}: ${err.message ?? err}`)
      }
      return { attempts: [], bests: [] }
    }
    if (
      json?.formatVersion !== ATTEMPTS_FORMAT_VERSION ||
      !Array.isArray(json.attempts) ||
      typeof json.scenarioId !== 'string' ||
      json.scenarioId.toLowerCase() !== id.toLowerCase()
    ) {
      log.warning(`Ignoring the attempts file of sandbox scenario ${id}: it is of another format.`)
      return { attempts: [], bests: [] }
    }
    return {
      attempts: json.attempts,
      bests: Array.isArray(json.bests) ? json.bests.filter(isStoredBest) : [],
    }
  }

  /**
   * Adds an attempt, made at the version of the scenario `id` that was saved at `scenarioUpdatedAt`.
   * The attempt is checked against the scenario; the latest {@link MAX_STORED_ATTEMPTS} are kept.
   * With an account logged in, it is also queued to be sent to the server as that account's
   * progress.
   */
  addAttempt(id: string, scenarioUpdatedAt: string, attempt: unknown): Promise<void> {
    return this.serialize(id, async () => {
      if (typeof scenarioUpdatedAt !== 'string' || Number.isNaN(Date.parse(scenarioUpdatedAt))) {
        throw new Error('The scenario version is not a date.')
      }
      const scenario = await this.read(id)
      if (!scenario.ok) {
        throw new Error(scenario.reason)
      }
      const checked = readScenarioAttempt(attempt, scenario.scenario)
      if (!checked.ok) {
        throw new Error(`The attempt isn't valid: ${checked.reason}`)
      }
      const { attempts: stored, bests } = await this.readAttemptsFile(id)
      const at = new Date().toISOString()
      stored.push({ ...checked.attempt, at, scenarioUpdatedAt })
      const { level } = checked.attempt
      const { levels } = scenario.scenario
      if (level && levels) {
        if (scenario.scenario.updatedAt === scenarioUpdatedAt) {
          addBest(bests, {
            challenge: scenarioChallengeHash(scenario.scenario),
            headline: levels.headline,
            ...level,
            at,
          })
        } else {
          log.warning(
            `Not keeping the best of an attempt at sandbox scenario ${id}: it was made at ` +
              'another version of the scenario than the one saved.',
          )
        }
      }
      const file: AttemptsFile = {
        formatVersion: ATTEMPTS_FORMAT_VERSION,
        scenarioId: scenario.scenario.id,
        attempts: stored.slice(-MAX_STORED_ATTEMPTS),
        ...(bests.length ? { bests: bests.slice(-MAX_STORED_BESTS) } : {}),
      }
      await writeJsonFile(this.attemptsFileFor(id), file)

      const userId = this.currentAccount
      if (userId === undefined) {
        return
      }
      if (scenario.scenario.updatedAt !== scenarioUpdatedAt) {
        log.warning(
          `Not sending an attempt at sandbox scenario ${id} to the server: it was made at ` +
            'another version of the scenario than the one saved.',
        )
        return
      }
      const challengeHash = scenarioChallengeHash(scenario.scenario)
      const record = await this.accountFiles.readRecord(id)
      const version = record ? knownVersionOf(record, challengeHash) : undefined
      await this.accountFiles.queueAttempt({
        userId,
        scenarioId: scenario.scenario.id,
        scenarioUpdatedAt,
        challengeHash,
        ...(version !== undefined ? { version } : {}),
        passed: checked.attempt.outcome === 'passed',
        ...(level ? { level } : {}),
        playedAt: Date.parse(at),
      })
      this.emit('attemptQueued')
    })
  }

  /**
   * The attempts made at the scenario `id` as it was saved at `scenarioUpdatedAt`, oldest first.
   * Those made at another version of it belong to another position, and are left out, as is any
   * that is no valid attempt at the scenario.
   */
  async attempts(id: string, scenarioUpdatedAt: string): Promise<StoredAttempt[]> {
    if (!isScenarioId(id)) {
      return []
    }
    const stored = (await this.readAttemptsFile(id)).attempts.filter(
      attempt => attempt?.scenarioUpdatedAt === scenarioUpdatedAt,
    )
    if (!stored.length) {
      return []
    }
    const scenario = await this.read(id)
    if (!scenario.ok) {
      return []
    }
    return stored.flatMap(({ at, scenarioUpdatedAt, ...attempt }) => {
      const checked = readScenarioAttempt(attempt, scenario.scenario)
      return checked.ok && typeof at === 'string'
        ? [{ ...checked.attempt, at, scenarioUpdatedAt }]
        : []
    })
  }

  /**
   * The best level reached at the scenario `id`: the one reached at the version of what it asks
   * that it has now, else the most recent one reached at an earlier version. Nothing where the
   * scenario has no levels or none was reached.
   */
  async best(id: string): Promise<ScenarioBestShown | undefined> {
    if (!isScenarioId(id)) {
      return undefined
    }
    const scenario = await this.read(id)
    if (!scenario.ok || !scenario.scenario.levels) {
      return undefined
    }
    const { bests } = await this.readAttemptsFile(id)
    const challenge = scenarioChallengeHash(scenario.scenario)
    const current = bests.find(best => best.challenge === challenge)
    const shown = current ?? bests.at(-1)
    if (!shown) {
      return undefined
    }
    return {
      headline: shown.headline,
      value: shown.value,
      tier: shown.tier,
      mmr: shown.mmr,
      earlier: !current,
    }
  }

  /**
   * Saves a scenario a game captured. When `overwrite` is set and the scenario's file exists, the
   * name, description and creation time it has there are kept: the user may have renamed it while
   * the game ran. The game is the authority on everything else, goals, areas, reference run and
   * moments included. Resolves to the scenario as saved.
   *
   * A scenario of another account's than the one logged in is refused with a
   * {@link ScenarioNotYoursError}; others never change someone's scenario, though they can save it
   * as a new one of their own. A new scenario saved with an account logged in is that account's.
   */
  save(captured: SandboxScenario, options: SandboxScenarioSaveOptions): Promise<SandboxScenario> {
    return this.serialize(captured.id, async () => {
      const userId = this.currentAccount
      const record = isScenarioId(captured.id)
        ? await this.accountFiles.readRecord(captured.id)
        : undefined
      if (record && userId !== undefined && record.authorId !== userId) {
        throw new ScenarioNotYoursError(captured.id)
      }
      let scenario: SandboxScenario = { ...captured, updatedAt: new Date().toISOString() }
      if (options.overwrite) {
        const existing = await this.read(captured.id)
        if (existing.ok) {
          const { name, description, createdAt } = existing.scenario
          scenario = { ...scenario, name, createdAt }
          if (description !== undefined) {
            scenario.description = description
          } else {
            delete scenario.description
          }
        }
      }
      const checked = readSandboxScenario(scenario)
      if (!checked.ok) {
        throw new Error(`The scenario isn't valid: ${checked.reason}`)
      }
      await this.write(checked.scenario)
      if (!record && userId !== undefined) {
        const credit = checked.scenario.fromReplay ? options.creditGameId : undefined
        await this.accountFiles.writeRecord({
          formatVersion: 1,
          scenarioId: checked.scenario.id,
          authorId: userId,
          source: 'local',
          ...(credit ? { fromGameId: credit } : {}),
        })
      }
      this.emit('changed', checked.scenario.map.hash)
      return checked.scenario
    })
  }

  /**
   * Renames the scenario `id`, which the server gets with its next upload. Another account's
   * scenario is refused.
   */
  rename(id: string, name: string): Promise<void> {
    return this.serialize(id, async () => {
      const cleaned = cleanScenarioName(name)
      if (!cleaned) {
        throw new Error('That is not a scenario name.')
      }
      const result = await this.read(id)
      if (!result.ok) {
        throw new Error(result.reason)
      }
      const record = await this.accountFiles.readRecord(id)
      if (record && this.currentAccount !== undefined && record.authorId !== this.currentAccount) {
        throw new ScenarioNotYoursError(id)
      }
      await this.write({ ...result.scenario, name: cleaned })
      if (record) {
        await this.accountFiles.writeRecord({ ...record, edits: (record.edits ?? 0) + 1 })
      }
      this.emit('changed', result.scenario.map.hash)
    })
  }

  /**
   * Deletes the scenario `id` from this computer, with the attempts made at it and its record. A
   * scenario already gone counts as deleted. The server's copy is left as it is.
   */
  delete(id: string): Promise<void> {
    return this.serialize(id, async () => {
      const result = await this.read(id)
      await fsPromises.rm(this.fileFor(id), { force: true })
      await fsPromises.rm(this.attemptsFileFor(id), { force: true })
      await this.accountFiles.deleteRecord(id)
      if (result.ok) {
        this.emit('changed', result.scenario.map.hash)
      }
    })
  }
}

let store: SandboxScenarioStore | undefined

/** The scenarios saved in the app's user data folder. */
export function sandboxScenarioStore(): SandboxScenarioStore {
  if (!store) {
    store = new SandboxScenarioStore(path.join(getUserDataPath(), 'scenarios'))
  }
  return store
}
