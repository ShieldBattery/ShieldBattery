import { EventEmitter } from 'node:events'
import { promises as fsPromises } from 'node:fs'
import path from 'node:path'
import {
  MAX_SANDBOX_SCENARIO_NAME_LENGTH,
  readSandboxScenario,
  readScenarioAttempt,
  SandboxScenario,
  SandboxScenarioReadResult,
  SandboxScenarioSummary,
  ScenarioAttempt,
  summarizeSandboxScenario,
} from '../common/sandbox/scenario'
import log from './logger'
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

/** The file holding the attempts of one scenario. */
interface AttemptsFile {
  formatVersion: typeof ATTEMPTS_FORMAT_VERSION
  scenarioId: string
  /** Oldest first. */
  attempts: StoredAttempt[]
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

export interface SandboxScenarioStoreEvents {
  /** A scenario of the map with this hash was saved, renamed or deleted. */
  changed: [mapHash: string]
}

/** How a scenario a game captured is saved (see {@link SandboxScenarioStore.save}). */
export interface SandboxScenarioSaveOptions {
  /** Whether it replaces the file of the scenario saved before, rather than being a new one. */
  overwrite: boolean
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
 */
export class SandboxScenarioStore extends EventEmitter<SandboxScenarioStoreEvents> {
  /** The writes in progress, by scenario id, which writes of the same scenario wait on. */
  private writing = new Map<string, Promise<unknown>>()
  /** The problem logged for each file left out of the list, so it is logged once. */
  private loggedProblems = new Map<string, string>()

  constructor(readonly directory: string) {
    super()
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
   * The scenarios saved for the map whose hash is `mapHash`, most recently saved first. Files that
   * aren't scenarios this build can read are left out, each logged once.
   */
  async list(mapHash: string): Promise<SandboxScenarioSummary[]> {
    let names: string[]
    try {
      names = await fsPromises.readdir(this.directory)
    } catch (err: any) {
      if (err.code === 'ENOENT') {
        return []
      }
      throw err
    }
    const files = names.filter(name => name.toLowerCase().endsWith('.json'))
    const summaries: SandboxScenarioSummary[] = []
    // One at a time: a folder of many scenarios is read without holding every file open at once.
    for (const name of files) {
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
      if (result.scenario.map.hash === mapHash) {
        summaries.push(summarizeSandboxScenario(result.scenario))
      }
    }
    return summaries.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
  }

  private attemptsFileFor(id: string): string {
    return path.join(this.directory, ATTEMPTS_FOLDER, path.basename(this.fileFor(id)))
  }

  /** Writes `value` as the JSON file `file`, which is either all there or not there at all. */
  private async writeJson(file: string, value: unknown): Promise<void> {
    await fsPromises.mkdir(path.dirname(file), { recursive: true })
    const temp = `${file}.${process.pid}.tmp`
    try {
      await fsPromises.writeFile(temp, JSON.stringify(value, null, 2), 'utf8')
      await fsPromises.rename(temp, file)
    } catch (err) {
      await fsPromises.rm(temp, { force: true }).catch(() => {})
      throw err
    }
  }

  private write(scenario: SandboxScenario): Promise<void> {
    return this.writeJson(this.fileFor(scenario.id), scenario)
  }

  /** The attempts file of the scenario `id`, with nothing in it where there is none to read. */
  private async readAttemptsFile(id: string): Promise<StoredAttempt[]> {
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
      return []
    }
    if (
      json?.formatVersion !== ATTEMPTS_FORMAT_VERSION ||
      !Array.isArray(json.attempts) ||
      typeof json.scenarioId !== 'string' ||
      json.scenarioId.toLowerCase() !== id.toLowerCase()
    ) {
      log.warning(`Ignoring the attempts file of sandbox scenario ${id}: it is of another format.`)
      return []
    }
    return json.attempts
  }

  /**
   * Adds an attempt, made at the version of the scenario `id` that was saved at `scenarioUpdatedAt`.
   * The attempt is checked against the scenario; the latest {@link MAX_STORED_ATTEMPTS} are kept.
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
      const stored = await this.readAttemptsFile(id)
      stored.push({ ...checked.attempt, at: new Date().toISOString(), scenarioUpdatedAt })
      const file: AttemptsFile = {
        formatVersion: ATTEMPTS_FORMAT_VERSION,
        scenarioId: scenario.scenario.id,
        attempts: stored.slice(-MAX_STORED_ATTEMPTS),
      }
      await this.writeJson(this.attemptsFileFor(id), file)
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
    const stored = (await this.readAttemptsFile(id)).filter(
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
   * Saves a scenario a game captured. When `overwrite` is set and the scenario's file exists, the
   * name, description and creation time it has there are kept: the user may have renamed it while
   * the game ran. The game is the authority on everything else, goals, areas, reference run and
   * moments included. Resolves to the scenario as saved.
   */
  save(captured: SandboxScenario, options: SandboxScenarioSaveOptions): Promise<SandboxScenario> {
    return this.serialize(captured.id, async () => {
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
      this.emit('changed', checked.scenario.map.hash)
      return checked.scenario
    })
  }

  /** Renames the scenario `id`. */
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
      await this.write({ ...result.scenario, name: cleaned })
      this.emit('changed', result.scenario.map.hash)
    })
  }

  /** Deletes the scenario `id`, and the attempts made at it. A scenario already gone counts as deleted. */
  delete(id: string): Promise<void> {
    return this.serialize(id, async () => {
      const result = await this.read(id)
      await fsPromises.rm(this.fileFor(id), { force: true })
      await fsPromises.rm(this.attemptsFileFor(id), { force: true })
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
