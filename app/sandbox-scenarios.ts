import { EventEmitter } from 'node:events'
import { promises as fsPromises } from 'node:fs'
import path from 'node:path'
import {
  MAX_SANDBOX_SCENARIO_NAME_LENGTH,
  readSandboxScenario,
  SandboxScenario,
  SandboxScenarioReadResult,
  SandboxScenarioSummary,
  summarizeSandboxScenario,
} from '../common/sandbox/scenario'
import log from './logger'
import { getUserDataPath } from './user-data-path'

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** The largest scenario file read: far past the most units a game can hold. */
const MAX_FILE_BYTES = 20 * 1024 * 1024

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

/**
 * The sandbox scenarios saved on this computer: one JSON file per scenario, named by its id, in
 * one folder. Every file is checked against the format when it is read; one that doesn't pass is
 * left out of the list (with a log line) and refused when asked for.
 *
 * A file is written to a temporary file beside it first and then moved over it, so a scenario is
 * never left half written.
 */
/** How a scenario a game captured is saved (see {@link SandboxScenarioStore.save}). */
export interface SandboxScenarioSaveOptions {
  /** Whether it replaces the file of the scenario saved before, rather than being a new one. */
  overwrite: boolean
  /** Whether its drill, or its having none, is the game's own. */
  drillKnown: boolean
}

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

  private async write(scenario: SandboxScenario): Promise<void> {
    await fsPromises.mkdir(this.directory, { recursive: true })
    const file = this.fileFor(scenario.id)
    const temp = `${file}.${process.pid}.tmp`
    try {
      await fsPromises.writeFile(temp, JSON.stringify(scenario, null, 2), 'utf8')
      await fsPromises.rename(temp, file)
    } catch (err) {
      await fsPromises.rm(temp, { force: true }).catch(() => {})
      throw err
    }
  }

  /**
   * Saves a scenario a game captured. When `overwrite` is set and the scenario's file exists, the
   * name, description and creation time it has there are kept: the user may have renamed it while
   * the game ran. A game passes on the drill of the scenario it was started from, its unit
   * indexes made those of the units as captured, so one saved as new keeps it too.
   *
   * The scenario's drill, or its having none, is what the game has when `drillKnown` is set: a
   * drill removed in the game is removed from the file too. When it isn't (the game had no drill of
   * its own to say anything of, or predates saying so), the drill in the file is kept if the game
   * sent none and the scenario is still valid with it: its unit indexes are those the file's units
   * had, which the captured units may not have. Resolves to the scenario as saved.
   */
  save(captured: SandboxScenario, options: SandboxScenarioSaveOptions): Promise<SandboxScenario> {
    return this.serialize(captured.id, async () => {
      let scenario: SandboxScenario = { ...captured, updatedAt: new Date().toISOString() }
      let keptDrill = false
      if (options.overwrite) {
        const existing = await this.read(captured.id)
        if (existing.ok) {
          const { name, description, createdAt, drill } = existing.scenario
          scenario = { ...scenario, name, createdAt }
          if (description !== undefined) {
            scenario.description = description
          } else {
            delete scenario.description
          }
          if (!options.drillKnown && scenario.drill === undefined && drill !== undefined) {
            scenario.drill = drill
            keptDrill = true
          }
        }
      }
      let checked = readSandboxScenario(scenario)
      if (!checked.ok && keptDrill) {
        log.warning(
          `Saving sandbox scenario ${scenario.id} without the drill its file had: ` +
            `${checked.reason}`,
        )
        delete scenario.drill
        checked = readSandboxScenario(scenario)
      }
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

  /** Deletes the scenario `id`. A scenario that is already gone counts as deleted. */
  delete(id: string): Promise<void> {
    return this.serialize(id, async () => {
      const result = await this.read(id)
      await fsPromises.rm(this.fileFor(id), { force: true })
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
