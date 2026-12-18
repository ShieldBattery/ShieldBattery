import { promises as fsPromises } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { SandboxScenario } from '../common/sandbox/scenario'
import drillSample from '../common/sandbox/scenario-drill-sample.json'
import sample from '../common/sandbox/scenario-sample.json'
import { SandboxScenarioStore } from './sandbox-scenarios'

vi.mock('./user-data-path', () => ({ getUserDataPath: () => os.tmpdir() }))
vi.mock('./logger', () => ({
  default: { log: () => {}, verbose: () => {}, info: () => {}, warning: () => {}, error: () => {} },
}))

const OTHER_ID = '1f8e2c71-5d3a-4b9e-8c1f-2a6b7d9e4f11'

/** Saved as a new scenario, or over the one saved before, by a game that says what drill it has. */
const AS_NEW = { overwrite: false, drillKnown: true }
const OVER = { overwrite: true, drillKnown: true }

function scenario(overrides: Partial<SandboxScenario> = {}): SandboxScenario {
  return { ...(JSON.parse(JSON.stringify(sample)) as SandboxScenario), ...overrides }
}

describe('app/sandbox-scenarios', () => {
  let directory: string
  let store: SandboxScenarioStore

  beforeEach(async () => {
    directory = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'sb-scenarios-'))
    store = new SandboxScenarioStore(directory)
  })

  afterEach(async () => {
    await fsPromises.rm(directory, { recursive: true, force: true })
  })

  test('a saved scenario is listed for its map and read back', async () => {
    const changed = vi.fn()
    store.on('changed', changed)
    const saved = await store.save(scenario(), AS_NEW)
    expect(changed).toHaveBeenCalledWith(sample.map.hash)
    expect(await store.list(sample.map.hash)).toMatchObject([
      { id: sample.id, name: sample.name, unitCount: sample.units.length },
    ])
    expect(await store.list('another map')).toEqual([])
    const read = await store.read(sample.id)
    expect(read).toEqual({ ok: true, scenario: saved })
    // Nothing is left behind but the scenario's own file.
    expect(await fsPromises.readdir(directory)).toEqual([`${sample.id}.json`])
  })

  test('saving over a scenario keeps the name and creation time it has on disk', async () => {
    await store.save(scenario(), AS_NEW)
    await store.rename(sample.id, 'Renamed in the app')
    const saved = await store.save(
      scenario({ name: 'The name the game had', createdAt: '2030-01-01T00:00:00.000Z' }),
      OVER,
    )
    expect(saved.name).toBe('Renamed in the app')
    expect(saved.createdAt).toBe(sample.createdAt)
    expect(saved.updatedAt).not.toBe(sample.updatedAt)
  })

  test('saving over a drill writes the drill the game has, or none if it removed it', async () => {
    const { drill, units } = JSON.parse(JSON.stringify(drillSample)) as SandboxScenario
    await store.save(scenario({ drill, units }), AS_NEW)
    // A game started from the scenario passes its drill on.
    const passedOn = await store.save(scenario({ drill, units }), OVER)
    expect(passedOn.drill).toEqual(drill)
    // One whose drill was removed sends none, and the file's goes too.
    const removed = await store.save(scenario({ units }), OVER)
    expect(removed.drill).toBeUndefined()
    const read = await store.read(sample.id)
    expect(read.ok && read.scenario.drill).toBeUndefined()
  })

  test('a game that says nothing of a drill keeps the one the file has, if it still fits', async () => {
    const { drill, units } = JSON.parse(JSON.stringify(drillSample)) as SandboxScenario
    await store.save(scenario({ drill, units }), AS_NEW)
    const unknown = { overwrite: true, drillKnown: false }
    const kept = await store.save(scenario({ units }), unknown)
    expect(kept.drill).toEqual(drill)
    // The units it names are no longer there: the scenario is saved without it.
    const dropped = await store.save(scenario({ units: units.slice(0, 1) }), unknown)
    expect(dropped.drill).toBeUndefined()
    expect(dropped.units).toHaveLength(1)
  })

  test('saving over a scenario whose file was deleted meanwhile saves it anew', async () => {
    await store.save(scenario(), AS_NEW)
    await store.rename(sample.id, 'Renamed in the app')
    await store.delete(sample.id)
    const saved = await store.save(scenario({ name: 'The name the game had' }), OVER)
    expect(saved.name).toBe('The name the game had')
    expect(await store.list(sample.map.hash)).toMatchObject([{ id: sample.id }])
  })

  test('a file too large to be a scenario is refused unread', async () => {
    const file = path.join(directory, `${OTHER_ID}.json`)
    await fsPromises.writeFile(file, '')
    await fsPromises.truncate(file, 20 * 1024 * 1024 + 1)
    expect(await store.read(OTHER_ID)).toMatchObject({ ok: false, reason: /larger than/ })
  })

  test('a scenario saved as new from a drill keeps the drill the game passed on', async () => {
    const { drill, units } = JSON.parse(JSON.stringify(drillSample)) as SandboxScenario
    const saved = await store.save(scenario({ id: OTHER_ID, drill, units }), AS_NEW)
    expect(saved.drill).toEqual(drill)
    expect(await store.list(sample.map.hash)).toMatchObject([{ id: OTHER_ID, hasDrill: true }])
  })

  test('a corrupt, foreign or newer file is left out of the list and refused when read', async () => {
    await store.save(scenario(), AS_NEW)
    await fsPromises.writeFile(path.join(directory, `${OTHER_ID}.json`), '{ not json')
    const newer = scenario({ id: '2f8e2c71-5d3a-4b9e-8c1f-2a6b7d9e4f12', formatVersion: 99 })
    await fsPromises.writeFile(path.join(directory, `${newer.id}.json`), JSON.stringify(newer))
    await fsPromises.writeFile(path.join(directory, 'notes.json'), '{}')
    await fsPromises.writeFile(path.join(directory, 'readme.txt'), 'hello')

    const listed = await store.list(sample.map.hash)
    expect(listed.map(x => x.id)).toEqual([sample.id])
    expect(await store.read(OTHER_ID)).toMatchObject({ ok: false })
    expect(await store.read(newer.id)).toMatchObject({ ok: false, newerVersion: true })
  })

  test('a file holding another scenario than its name says is refused', async () => {
    await fsPromises.writeFile(path.join(directory, `${OTHER_ID}.json`), JSON.stringify(sample))
    expect(await store.read(OTHER_ID)).toMatchObject({ ok: false })
  })

  test('an id that is no UUID is refused before any file is touched', async () => {
    expect(await store.read('../settings')).toMatchObject({ ok: false })
    await expect(store.rename('../settings', 'x')).rejects.toThrow()
    await expect(store.delete('..\\settings')).rejects.toThrow()
  })

  test('an invalid scenario from a game is not written', async () => {
    await expect(store.save(scenario({ players: [] }), AS_NEW)).rejects.toThrow()
    expect(await store.list(sample.map.hash)).toEqual([])
  })

  test('rename refuses an empty name and delete removes the file', async () => {
    await store.save(scenario(), AS_NEW)
    await expect(store.rename(sample.id, '   ')).rejects.toThrow()
    await store.delete(sample.id)
    expect(await store.list(sample.map.hash)).toEqual([])
    // Deleting it again is no error.
    await store.delete(sample.id)
  })

  test('the list is newest first', async () => {
    await store.save(scenario(), AS_NEW)
    await new Promise(resolve => setTimeout(resolve, 5))
    await store.save(scenario({ id: OTHER_ID, name: 'Second' }), AS_NEW)
    expect((await store.list(sample.map.hash)).map(x => x.id)).toEqual([OTHER_ID, sample.id])
  })

  test('a missing folder lists no scenarios', async () => {
    const missing = new SandboxScenarioStore(path.join(directory, 'missing'))
    expect(await missing.list(sample.map.hash)).toEqual([])
  })
})
