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
    const saved = await store.save(scenario(), false)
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
    await store.save(scenario(), false)
    await store.rename(sample.id, 'Renamed in the app')
    const saved = await store.save(
      scenario({ name: 'The name the game had', createdAt: '2030-01-01T00:00:00.000Z' }),
      true,
    )
    expect(saved.name).toBe('Renamed in the app')
    expect(saved.createdAt).toBe(sample.createdAt)
    expect(saved.updatedAt).not.toBe(sample.updatedAt)
  })

  test('saving over a drill keeps its drill, whether or not the game sent one', async () => {
    const { drill, units } = JSON.parse(JSON.stringify(drillSample)) as SandboxScenario
    await store.save(scenario({ drill, units }), false)
    // A game started from the scenario passes its drill on.
    const passedOn = await store.save(scenario({ drill, units }), true)
    expect(passedOn.drill).toEqual(drill)
    // One that sent none keeps the drill the file has.
    const sentNone = await store.save(scenario({ units }), true)
    expect(sentNone.drill).toEqual(drill)
    const read = await store.read(sample.id)
    expect(read.ok && read.scenario.drill).toEqual(drill)
  })

  test('a scenario saved as new from a drill keeps the drill the game passed on', async () => {
    const { drill, units } = JSON.parse(JSON.stringify(drillSample)) as SandboxScenario
    const saved = await store.save(scenario({ id: OTHER_ID, drill, units }), false)
    expect(saved.drill).toEqual(drill)
    expect(await store.list(sample.map.hash)).toMatchObject([{ id: OTHER_ID, hasDrill: true }])
  })

  test('a corrupt, foreign or newer file is left out of the list and refused when read', async () => {
    await store.save(scenario(), false)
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
    await expect(store.save(scenario({ players: [] }), false)).rejects.toThrow()
    expect(await store.list(sample.map.hash)).toEqual([])
  })

  test('rename refuses an empty name and delete removes the file', async () => {
    await store.save(scenario(), false)
    await expect(store.rename(sample.id, '   ')).rejects.toThrow()
    await store.delete(sample.id)
    expect(await store.list(sample.map.hash)).toEqual([])
    // Deleting it again is no error.
    await store.delete(sample.id)
  })

  test('the list is newest first', async () => {
    await store.save(scenario(), false)
    await new Promise(resolve => setTimeout(resolve, 5))
    await store.save(scenario({ id: OTHER_ID, name: 'Second' }), false)
    expect((await store.list(sample.map.hash)).map(x => x.id)).toEqual([OTHER_ID, sample.id])
  })

  test('a missing folder lists no scenarios', async () => {
    const missing = new SandboxScenarioStore(path.join(directory, 'missing'))
    expect(await missing.list(sample.map.hash)).toEqual([])
  })
})
