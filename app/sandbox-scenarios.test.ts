import { promises as fsPromises } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import {
  AttemptLevel,
  SandboxScenario,
  ScenarioAttempt,
  scenarioChallengeHash,
} from '../common/sandbox/scenario'
import replaySample from '../common/sandbox/scenario-replay-sample.json'
import sample from '../common/sandbox/scenario-sample.json'
import { makeSbUserId } from '../common/users/sb-user-id'
import { SandboxScenarioStore, ScenarioNotYoursError } from './sandbox-scenarios'

vi.mock('./user-data-path', () => ({ getUserDataPath: () => os.tmpdir() }))
vi.mock('./logger', () => ({
  default: { log: () => {}, verbose: () => {}, info: () => {}, warning: () => {}, error: () => {} },
}))

const OTHER_ID = '1f8e2c71-5d3a-4b9e-8c1f-2a6b7d9e4f11'

/** Saved as a new scenario, or over the one saved before. */
const AS_NEW = { overwrite: false }
const OVER = { overwrite: true }

function attempt(overrides: Partial<ScenarioAttempt> = {}): ScenarioAttempt {
  return {
    seed: 7,
    frames: 300,
    outcome: 'passed',
    commands: [{ frame: 0, player: 0, bytes: 'AA==' }],
    moments: ['done', 'shown'],
    events: [{ kind: 'met', frame: 20, goal: 0 }],
    ...overrides,
  }
}

function passed(value: number, tier: AttemptLevel['tier'] = 'gold'): ScenarioAttempt {
  return attempt({ level: { value, tier, mmr: 6000 } })
}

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

  test('saving over a scenario takes the goals, areas, reference and moments of the game', async () => {
    await store.save(scenario(), AS_NEW)
    const bare: Partial<SandboxScenario> = scenario()
    for (const field of ['goals', 'levels', 'areas', 'reference', 'moments'] as const) {
      delete bare[field]
    }
    const saved = await store.save(bare as SandboxScenario, OVER)
    expect(saved).not.toHaveProperty('goals')
    expect(saved).not.toHaveProperty('areas')
    expect(saved).not.toHaveProperty('reference')
    expect(saved).not.toHaveProperty('moments')
    const read = await store.read(sample.id)
    expect(read.ok && read.scenario).toEqual(saved)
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

  test('a scenario is listed as having goals and a reference', async () => {
    await store.save(scenario({ id: OTHER_ID }), AS_NEW)
    expect(await store.list(sample.map.hash)).toMatchObject([
      { id: OTHER_ID, hasGoals: true, hasReference: true },
    ])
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

  describe('bests', () => {
    const attemptsFile = () => path.join(directory, 'attempts', `${sample.id}.json`)
    const storedBests = async () =>
      JSON.parse(await fsPromises.readFile(attemptsFile(), 'utf8')).bests

    /** The sample's levels, with the gold bar moved, which makes it ask another challenge. */
    const withGold = (gold: number): Partial<SandboxScenario> => ({
      levels: { ...sample.levels, bars: { ...sample.levels.bars, gold } } as any,
    })

    test('a passed attempt with a level keeps a best', async () => {
      const saved = await store.save(scenario(), AS_NEW)
      expect(await store.best(sample.id)).toBeUndefined()
      await store.addAttempt(sample.id, saved.updatedAt, passed(900, 'platinum'))
      expect(await store.best(sample.id)).toEqual({
        headline: 'timeTaken',
        value: 900,
        tier: 'platinum',
        mmr: 6000,
        earlier: false,
      })
    })

    test('a worse attempt keeps the best and a better one replaces it, where lower is better', async () => {
      const saved = await store.save(scenario(), AS_NEW)
      await store.addAttempt(sample.id, saved.updatedAt, passed(900))
      await store.addAttempt(sample.id, saved.updatedAt, passed(1000))
      await store.addAttempt(sample.id, saved.updatedAt, passed(900))
      expect((await store.best(sample.id))?.value).toBe(900)
      await store.addAttempt(sample.id, saved.updatedAt, passed(800))
      expect((await store.best(sample.id))?.value).toBe(800)
      expect(await storedBests()).toHaveLength(1)
    })

    test('a worse attempt keeps the best and a better one replaces it, where higher is better', async () => {
      const levels = {
        headline: 'valueKilled',
        bars: { silver: 100, gold: 200, platinum: 300, diamond: 400, champion: 500 },
        setBy: 'author',
      } as const
      const saved = await store.save(scenario({ levels }), AS_NEW)
      await store.addAttempt(sample.id, saved.updatedAt, passed(250))
      await store.addAttempt(sample.id, saved.updatedAt, passed(150))
      expect((await store.best(sample.id))?.value).toBe(250)
      await store.addAttempt(sample.id, saved.updatedAt, passed(350))
      expect(await store.best(sample.id)).toMatchObject({ headline: 'valueKilled', value: 350 })
    })

    test('an attempt without a level keeps no best', async () => {
      const saved = await store.save(scenario(), AS_NEW)
      await store.addAttempt(sample.id, saved.updatedAt, attempt())
      expect(await store.best(sample.id)).toBeUndefined()
      expect(JSON.parse(await fsPromises.readFile(attemptsFile(), 'utf8'))).not.toHaveProperty(
        'bests',
      )
    })

    test('a best is of an earlier version once the goals or bars change', async () => {
      const first = await store.save(scenario(), AS_NEW)
      await store.addAttempt(sample.id, first.updatedAt, passed(900))
      const second = await store.save(scenario(withGold(1100)), OVER)
      expect(await store.best(sample.id)).toMatchObject({ value: 900, earlier: true })

      await store.addAttempt(sample.id, second.updatedAt, passed(1000))
      expect(await store.best(sample.id)).toMatchObject({ value: 1000, earlier: false })
      expect(await storedBests()).toHaveLength(2)

      const goals = scenario().goals!
      const third = await store.save(
        scenario({ ...withGold(1100), goals: { ...goals, fail: [] } }),
        OVER,
      )
      expect(third.updatedAt).toBeDefined()
      expect(await store.best(sample.id)).toMatchObject({ value: 1000, earlier: true })
    })

    test('renaming a scenario keeps its best current', async () => {
      const saved = await store.save(scenario(), AS_NEW)
      await store.addAttempt(sample.id, saved.updatedAt, passed(900))
      await store.rename(sample.id, 'Another name')
      expect(await store.best(sample.id)).toMatchObject({ earlier: false })
    })

    test('at most 5 bests are kept, the latest', async () => {
      for (let gold = 1100; gold < 1106; gold++) {
        const saved = await store.save(scenario(withGold(gold)), OVER)
        await store.addAttempt(sample.id, saved.updatedAt, passed(gold))
      }
      const bests = await storedBests()
      expect(bests.map((best: any) => best.value)).toEqual([1101, 1102, 1103, 1104, 1105])
      expect(await store.best(sample.id)).toMatchObject({ value: 1105, earlier: false })
    })

    test('an attempt made at another version than the saved one keeps no best', async () => {
      const first = await store.save(scenario(), AS_NEW)
      await store.save(scenario(withGold(1100)), OVER)
      await store.addAttempt(sample.id, first.updatedAt, passed(900))
      expect(await store.best(sample.id)).toBeUndefined()
      expect((await store.attempts(sample.id, first.updatedAt)).length).toBe(1)
    })

    test('a scenario without levels has no best', async () => {
      const bare: Partial<SandboxScenario> = scenario()
      delete bare.levels
      const saved = await store.save(bare as SandboxScenario, AS_NEW)
      await store.addAttempt(sample.id, saved.updatedAt, attempt())
      expect(await store.best(sample.id)).toBeUndefined()
      expect(await store.best('../x')).toBeUndefined()
      expect(await store.best(OTHER_ID)).toBeUndefined()
    })

    test('malformed stored bests are ignored', async () => {
      const saved = await store.save(scenario(), AS_NEW)
      await store.addAttempt(sample.id, saved.updatedAt, passed(900))
      const file = JSON.parse(await fsPromises.readFile(attemptsFile(), 'utf8'))
      const good = file.bests[0]
      file.bests = [
        null,
        'best',
        { ...good, tier: 'wood' },
        { ...good, value: -1 },
        { ...good, mmr: 1.5 },
        { ...good, headline: 'speed' },
        { ...good, challenge: 7 },
        good,
      ]
      await fsPromises.writeFile(attemptsFile(), JSON.stringify(file))
      expect(await store.best(sample.id)).toMatchObject({ value: 900, earlier: false })
      await store.addAttempt(sample.id, saved.updatedAt, passed(1000))
      expect(await storedBests()).toEqual([good])
    })

    test('an attempts file without bests is still read', async () => {
      const saved = await store.save(scenario(), AS_NEW)
      await store.addAttempt(sample.id, saved.updatedAt, attempt())
      expect(await store.best(sample.id)).toBeUndefined()
      expect(await store.attempts(sample.id, saved.updatedAt)).toHaveLength(1)
    })
  })

  describe('attempts', () => {
    const attemptsFile = () => path.join(directory, 'attempts', `${sample.id}.json`)

    test('an attempt is kept for the version of the scenario it was made at', async () => {
      const saved = await store.save(scenario(), AS_NEW)
      await store.addAttempt(sample.id, saved.updatedAt, attempt())
      const found = await store.attempts(sample.id, saved.updatedAt)
      expect(found).toEqual([
        { ...attempt(), at: expect.any(String), scenarioUpdatedAt: saved.updatedAt },
      ])
      expect(Number.isNaN(Date.parse(found[0].at))).toBe(false)
      expect(JSON.parse(await fsPromises.readFile(attemptsFile(), 'utf8'))).toMatchObject({
        formatVersion: 1,
        scenarioId: sample.id,
        attempts: [{ seed: 7, scenarioUpdatedAt: saved.updatedAt }],
      })
    })

    test('attempts made at another version of the scenario are not returned', async () => {
      const first = await store.save(scenario(), AS_NEW)
      await store.addAttempt(sample.id, first.updatedAt, attempt({ seed: 1 }))
      await new Promise(resolve => setTimeout(resolve, 5))
      const second = await store.save(scenario(), OVER)
      expect(second.updatedAt).not.toBe(first.updatedAt)
      expect(await store.attempts(sample.id, second.updatedAt)).toEqual([])
      await store.addAttempt(sample.id, second.updatedAt, attempt({ seed: 2 }))
      expect((await store.attempts(sample.id, second.updatedAt)).map(a => a.seed)).toEqual([2])
      expect((await store.attempts(sample.id, first.updatedAt)).map(a => a.seed)).toEqual([1])
    })

    test('the latest 10 attempts are kept, oldest first', async () => {
      const saved = await store.save(scenario(), AS_NEW)
      for (let seed = 0; seed < 13; seed++) {
        await store.addAttempt(sample.id, saved.updatedAt, attempt({ seed }))
      }
      const seeds = (await store.attempts(sample.id, saved.updatedAt)).map(a => a.seed)
      expect(seeds).toEqual([3, 4, 5, 6, 7, 8, 9, 10, 11, 12])
    })

    test('attempts added together are all kept', async () => {
      const saved = await store.save(scenario(), AS_NEW)
      await Promise.all(
        [1, 2, 3].map(seed => store.addAttempt(sample.id, saved.updatedAt, attempt({ seed }))),
      )
      expect((await store.attempts(sample.id, saved.updatedAt)).map(a => a.seed)).toEqual([1, 2, 3])
    })

    test('an attempt that does not fit the scenario is refused', async () => {
      const saved = await store.save(scenario(), AS_NEW)
      await expect(
        store.addAttempt(
          sample.id,
          saved.updatedAt,
          attempt({ moments: ['done', 'done', 'done', 'done'] }),
        ),
      ).rejects.toThrow(/isn't valid/)
      await expect(
        store.addAttempt(sample.id, saved.updatedAt, { frames: 'many' }),
      ).rejects.toThrow(/isn't valid/)
      await expect(store.addAttempt(sample.id, 'yesterday', attempt())).rejects.toThrow()
      expect(await store.attempts(sample.id, saved.updatedAt)).toEqual([])
    })

    test('an attempt at a scenario that is not there is refused', async () => {
      await expect(store.addAttempt(OTHER_ID, sample.updatedAt, attempt())).rejects.toThrow()
      await expect(store.addAttempt('../x', sample.updatedAt, attempt())).rejects.toThrow()
      expect(await store.attempts('../x', sample.updatedAt)).toEqual([])
      expect(await store.attempts(OTHER_ID, sample.updatedAt)).toEqual([])
    })

    test('a corrupt attempts file reads as no attempts, and is written over by the next', async () => {
      const saved = await store.save(scenario(), AS_NEW)
      await fsPromises.mkdir(path.dirname(attemptsFile()), { recursive: true })
      await fsPromises.writeFile(attemptsFile(), '{ not json')
      expect(await store.attempts(sample.id, saved.updatedAt)).toEqual([])
      await store.addAttempt(sample.id, saved.updatedAt, attempt({ seed: 5 }))
      expect((await store.attempts(sample.id, saved.updatedAt)).map(a => a.seed)).toEqual([5])
    })

    test('a stored attempt that is not valid is left out', async () => {
      const saved = await store.save(scenario(), AS_NEW)
      await store.addAttempt(sample.id, saved.updatedAt, attempt({ seed: 5 }))
      const file = JSON.parse(await fsPromises.readFile(attemptsFile(), 'utf8'))
      file.attempts.unshift({ ...file.attempts[0], outcome: 'won' })
      await fsPromises.writeFile(attemptsFile(), JSON.stringify(file))
      expect((await store.attempts(sample.id, saved.updatedAt)).map(a => a.seed)).toEqual([5])
    })

    test('deleting a scenario deletes its attempts', async () => {
      const saved = await store.save(scenario(), AS_NEW)
      await store.addAttempt(sample.id, saved.updatedAt, attempt())
      await store.delete(sample.id)
      await expect(fsPromises.stat(attemptsFile())).rejects.toThrow()
      expect(await store.attempts(sample.id, saved.updatedAt)).toEqual([])
    })

    test('the attempts folder is left out of the list', async () => {
      const saved = await store.save(scenario(), AS_NEW)
      await store.addAttempt(sample.id, saved.updatedAt, attempt())
      expect((await store.list(sample.map.hash)).map(x => x.id)).toEqual([sample.id])
    })
  })

  describe('accounts', () => {
    const ALICE = makeSbUserId(10)
    const BOB = makeSbUserId(11)
    const GAME_ID = '0189797a-7797-7f74-ac6c-f9a02cf0c609'
    const recordFile = (id: string) => path.join(directory, 'account', `${id}.json`)
    const readRecord = async (id: string) =>
      JSON.parse(await fsPromises.readFile(recordFile(id), 'utf8'))
    const outbox = async () => {
      const names = await fsPromises.readdir(path.join(directory, 'outbox')).catch(() => [])
      return Promise.all(
        names.map(async name =>
          JSON.parse(await fsPromises.readFile(path.join(directory, 'outbox', name), 'utf8')),
        ),
      )
    }
    /** Writes a scenario file as one saved before scenarios were kept on accounts. */
    const writeUnclaimed = (s: SandboxScenario) =>
      fsPromises.writeFile(path.join(directory, `${s.id}.json`), JSON.stringify(s))
    const uploadedAs = async (s: SandboxScenario, version: number, userId = ALICE) =>
      store.uploaded(s.id, {
        userId,
        updatedAt: s.updatedAt,
        edits: 0,
        version,
        challengeHash: scenarioChallengeHash(s),
      })

    test("a scenario saved while logged in is the account's, and pending until uploaded", async () => {
      store.setAccount(ALICE)
      const saved = await store.save(scenario(), AS_NEW)
      expect(await readRecord(sample.id)).toMatchObject({ authorId: ALICE, source: 'local' })
      expect(await store.pendingUploads(ALICE)).toEqual([
        { id: sample.id, updatedAt: saved.updatedAt, edits: 0 },
      ])
      expect(await store.list(sample.map.hash)).toMatchObject([
        { id: sample.id, sync: { source: 'local', authorId: ALICE, pending: true } },
      ])

      await uploadedAs(saved, 1)
      expect(await store.pendingUploads(ALICE)).toEqual([])
      expect(await store.list(sample.map.hash)).toMatchObject([
        { sync: { version: 1, pending: false } },
      ])

      // Saving it again makes it pending again.
      await store.save(scenario(), OVER)
      expect((await store.pendingUploads(ALICE)).map(p => p.id)).toEqual([sample.id])
    })

    test('unclaimed files are claimed by the first account to sync, and listed only for it', async () => {
      await writeUnclaimed(scenario())
      await writeUnclaimed(scenario({ id: OTHER_ID }))
      // Before anyone syncs, every account sees them.
      expect(await store.list(sample.map.hash, BOB)).toHaveLength(2)
      expect((await store.list(sample.map.hash, ALICE))[0].sync).toEqual({
        source: 'unclaimed',
        pending: true,
      })

      expect((await store.pendingUploads(ALICE)).map(p => p.id).sort()).toEqual(
        [sample.id, OTHER_ID].sort(),
      )
      expect(await readRecord(OTHER_ID)).toMatchObject({ authorId: ALICE, source: 'local' })
      // Another account that syncs later neither claims nor uploads them.
      expect(await store.pendingUploads(BOB)).toEqual([])
      expect(await store.list(sample.map.hash, BOB)).toEqual([])
      expect(await store.list(sample.map.hash, ALICE)).toHaveLength(2)
      store.setAccount(BOB)
      expect(await store.list(sample.map.hash)).toEqual([])
    })

    test("saving over another account's scenario is refused, and saving it as new is not", async () => {
      store.setAccount(ALICE)
      await store.save(scenario(), AS_NEW)
      store.setAccount(BOB)
      await expect(store.save(scenario(), OVER)).rejects.toBeInstanceOf(ScenarioNotYoursError)
      await expect(store.save(scenario(), AS_NEW)).rejects.toBeInstanceOf(ScenarioNotYoursError)
      await expect(store.rename(sample.id, 'Mine now')).rejects.toBeInstanceOf(
        ScenarioNotYoursError,
      )
      const read = await store.read(sample.id)
      expect(read.ok && read.scenario.name).toBe(sample.name)

      const copy = await store.save(scenario({ id: OTHER_ID }), AS_NEW)
      expect(copy.id).toBe(OTHER_ID)
      expect(await readRecord(OTHER_ID)).toMatchObject({ authorId: BOB })
    })

    test("a server scenario cached for another account can't be saved over", async () => {
      store.setAccount(BOB)
      expect(
        await store.cache(scenario(), { authorId: ALICE, version: 3, challengeHash: 'abc' }),
      ).toBe('written')
      await expect(store.save(scenario(), OVER)).rejects.toBeInstanceOf(ScenarioNotYoursError)
      // Bob doesn't list it as one of his, and doesn't upload it.
      expect(await store.list(sample.map.hash)).toEqual([])
      expect(await store.pendingUploads(BOB)).toEqual([])
    })

    test('a cache write records where it came from and leaves nothing to upload', async () => {
      store.setAccount(ALICE)
      const changed = vi.fn()
      store.on('changed', changed)
      const content = scenario()
      const hash = scenarioChallengeHash(content)
      await store.cache(content, {
        authorId: ALICE,
        version: 2,
        challengeHash: hash,
        fromGameId: GAME_ID,
      })
      expect(changed).toHaveBeenCalledWith(sample.map.hash)
      expect(await readRecord(sample.id)).toMatchObject({
        authorId: ALICE,
        source: 'server',
        version: 2,
        uploadedUpdatedAt: content.updatedAt,
        challengeHash: hash,
        fromGameId: GAME_ID,
      })
      expect(await store.pendingUploads(ALICE)).toEqual([])
      expect(await store.list(sample.map.hash)).toMatchObject([
        { sync: { source: 'server', version: 2, pending: false } },
      ])

      // The same content again writes no file.
      changed.mockClear()
      await store.cache(content, { authorId: ALICE, version: 2, challengeHash: hash })
      expect(changed).not.toHaveBeenCalled()
    })

    test("a cache write keeps the author's unsent changes unless told to replace them", async () => {
      store.setAccount(ALICE)
      const local = await store.save(scenario({ name: 'Edited offline' }), AS_NEW)
      const server = scenario({ name: 'On the server', updatedAt: '2026-12-01T00:00:00.000Z' })
      const meta = { authorId: ALICE, version: 4, challengeHash: scenarioChallengeHash(server) }
      expect(await store.cache(server, meta)).toBe('keptLocal')
      let read = await store.read(sample.id)
      expect(read.ok && read.scenario.updatedAt).toBe(local.updatedAt)

      expect(await store.cache(server, meta, { replace: true })).toBe('written')
      read = await store.read(sample.id)
      expect(read.ok && read.scenario.name).toBe('On the server')
      expect(await store.pendingUploads(ALICE)).toEqual([])
    })

    test('a cache write over a scenario already uploaded replaces it', async () => {
      store.setAccount(ALICE)
      const local = await store.save(scenario(), AS_NEW)
      await uploadedAs(local, 1)
      const newer = scenario({ name: 'Newer', updatedAt: '2031-01-01T00:00:00.000Z' })
      expect(
        await store.cache(newer, {
          authorId: ALICE,
          version: 2,
          challengeHash: scenarioChallengeHash(newer),
        }),
      ).toBe('written')
      const read = await store.read(sample.id)
      expect(read.ok && read.scenario.name).toBe('Newer')
    })

    test("a file the server knows as another's scenario moves to a new id when that is opened", async () => {
      store.setAccount(BOB)
      const own = await store.save(scenario({ name: "Bob's edit" }), AS_NEW)
      await store.addAttempt(sample.id, own.updatedAt, passed(900))
      await store.uploadRefused(sample.id, {
        userId: BOB,
        updatedAt: own.updatedAt,
        edits: 0,
        reason: 'notAuthor' as any,
      })
      expect(await store.pendingUploads(BOB)).toEqual([])

      const server = scenario({ name: "Alice's" })
      expect(
        await store.cache(server, {
          authorId: ALICE,
          version: 1,
          challengeHash: scenarioChallengeHash(server),
        }),
      ).toBe('written')
      const read = await store.read(sample.id)
      expect(read.ok && read.scenario.name).toBe("Alice's")
      const [mine] = await store.list(sample.map.hash)
      expect(mine).toMatchObject({ name: "Bob's edit", sync: { authorId: BOB, pending: true } })
      expect(mine.id).not.toBe(sample.id)
      expect(await store.attempts(mine.id, own.updatedAt)).toHaveLength(1)
      expect((await store.pendingUploads(BOB)).map(p => p.id)).toEqual([mine.id])
    })

    test("an unclaimed file under the id of another's scenario moves aside when that is opened", async () => {
      store.setAccount(BOB)
      await writeUnclaimed(scenario({ name: 'Unclaimed' }))
      const server = scenario({ name: "Alice's" })
      await store.cache(server, {
        authorId: ALICE,
        version: 1,
        challengeHash: scenarioChallengeHash(server),
      })
      expect((await store.list(sample.map.hash)).map(s => s.name)).toEqual(['Unclaimed'])
    })

    test('an invalid scenario from the server is not cached', async () => {
      await expect(
        store.cache(scenario({ players: [] }), { authorId: ALICE, version: 1, challengeHash: 'x' }),
      ).rejects.toThrow()
      await expect(fsPromises.stat(path.join(directory, `${sample.id}.json`))).rejects.toThrow()
    })

    test("a rename is uploaded though it leaves the file's time as it was", async () => {
      store.setAccount(ALICE)
      const saved = await store.save(scenario(), AS_NEW)
      await uploadedAs(saved, 1)
      await store.rename(sample.id, 'Renamed')
      const [pending] = await store.pendingUploads(ALICE)
      expect(pending).toEqual({ id: sample.id, updatedAt: saved.updatedAt, edits: 1 })
      await store.uploaded(sample.id, {
        userId: ALICE,
        updatedAt: saved.updatedAt,
        edits: pending.edits,
        version: 1,
        challengeHash: scenarioChallengeHash(saved),
      })
      expect(await store.pendingUploads(ALICE)).toEqual([])
    })

    test('a rename during an upload is uploaded after it', async () => {
      store.setAccount(ALICE)
      const saved = await store.save(scenario(), AS_NEW)
      const [pending] = await store.pendingUploads(ALICE)
      await store.rename(sample.id, 'Renamed meanwhile')
      await store.uploaded(sample.id, {
        userId: ALICE,
        updatedAt: saved.updatedAt,
        edits: pending.edits,
        version: 1,
        challengeHash: scenarioChallengeHash(saved),
      })
      expect(await store.pendingUploads(ALICE)).toMatchObject([{ id: sample.id, edits: 1 }])
    })

    test('a refused upload waits until the file changes', async () => {
      store.setAccount(ALICE)
      const saved = await store.save(scenario(), AS_NEW)
      await store.uploadRefused(sample.id, {
        userId: ALICE,
        updatedAt: saved.updatedAt,
        edits: 0,
        reason: 'invalidScenario' as any,
      })
      expect(await store.pendingUploads(ALICE)).toEqual([])
      expect(await store.list(sample.map.hash)).toMatchObject([
        { sync: { pending: false, refused: 'invalidScenario' } },
      ])
      await store.save(scenario(), OVER)
      expect((await store.pendingUploads(ALICE)).map(p => p.id)).toEqual([sample.id])
    })

    test('a practice cut saved as new carries the game to credit until its first upload', async () => {
      store.setAccount(ALICE)
      const cut = await store.save(scenario(replaySample as any), {
        overwrite: false,
        creditGameId: GAME_ID,
      })
      expect(await store.creditOf(cut.id)).toBe(GAME_ID)
      expect(await store.pendingUploads(ALICE)).toMatchObject([{ id: cut.id, fromGameId: GAME_ID }])
      await uploadedAs(cut, 1)
      await store.save(scenario(replaySample as any), OVER)
      expect((await store.pendingUploads(ALICE))[0]).not.toHaveProperty('fromGameId')

      // A scenario not taken from a replay credits no game.
      await store.save(scenario(), { overwrite: false, creditGameId: GAME_ID })
      expect(await store.creditOf(sample.id)).toBeUndefined()
    })

    test('an attempt made logged in is queued, and sent with the version it was made at', async () => {
      store.setAccount(ALICE)
      const queued = vi.fn()
      store.on('attemptQueued', queued)
      const saved = await store.save(scenario(), AS_NEW)
      await store.addAttempt(sample.id, saved.updatedAt, passed(900, 'platinum'))
      expect(queued).toHaveBeenCalledOnce()
      // Not uploaded yet, so it waits.
      expect(await store.pendingAttempts(ALICE)).toEqual([])
      expect(await outbox()).toHaveLength(1)

      await uploadedAs(saved, 1)
      const [ready] = await store.pendingAttempts(ALICE)
      expect(ready).toMatchObject({
        scenarioId: sample.id,
        request: {
          version: 1,
          challengeHash: scenarioChallengeHash(saved),
          passed: true,
          headlineValue: 900,
          tier: 'platinum',
          mmr: 6000,
        },
      })
      expect(typeof ready.request.playedAt).toBe('number')
      // Another account doesn't send it.
      expect(await store.pendingAttempts(BOB)).toEqual([])

      await store.attemptsSent([ready.id])
      expect(await outbox()).toEqual([])
      // The local history for Review is kept either way.
      expect(await store.attempts(sample.id, saved.updatedAt)).toHaveLength(1)
    })

    test('a failed attempt is sent as not passed, with no level', async () => {
      store.setAccount(ALICE)
      const saved = await store.save(scenario(), AS_NEW)
      await uploadedAs(saved, 3)
      await store.addAttempt(sample.id, saved.updatedAt, attempt({ outcome: 'failed' }))
      const [ready] = await store.pendingAttempts(ALICE)
      expect(ready.request).toEqual({
        version: 3,
        challengeHash: scenarioChallengeHash(saved),
        passed: false,
        playedAt: expect.any(Number),
      })
    })

    test('an attempt at a version since changed is sent with the version it was made at', async () => {
      store.setAccount(ALICE)
      const first = await store.save(scenario(), AS_NEW)
      await uploadedAs(first, 1)
      await store.addAttempt(sample.id, first.updatedAt, passed(900))
      const goals = scenario().goals!
      const second = await store.save(scenario({ goals: { ...goals, fail: [] } }), OVER)
      await uploadedAs(second, 2)
      expect((await store.pendingAttempts(ALICE)).map(a => a.request.version)).toEqual([1])
    })

    test('an attempt at content the server will never have is dropped', async () => {
      store.setAccount(ALICE)
      const first = await store.save(scenario(), AS_NEW)
      await store.addAttempt(sample.id, first.updatedAt, passed(900))
      // Changed before the content the attempt was made at was uploaded.
      const goals = scenario().goals!
      const second = await store.save(scenario({ goals: { ...goals, fail: [] } }), OVER)
      expect(await store.pendingAttempts(ALICE)).toEqual([])
      await uploadedAs(second, 1)
      expect(await store.pendingAttempts(ALICE)).toEqual([])
      expect(await outbox()).toEqual([])
    })

    test('an attempt at a deleted scenario is dropped', async () => {
      store.setAccount(ALICE)
      const saved = await store.save(scenario(), AS_NEW)
      await store.addAttempt(sample.id, saved.updatedAt, passed(900))
      await store.delete(sample.id)
      expect(await store.pendingAttempts(ALICE)).toEqual([])
      expect(await outbox()).toEqual([])
      await expect(fsPromises.stat(recordFile(sample.id))).rejects.toThrow()
    })

    test('an attempt at a cached server scenario is sent with the cached version', async () => {
      store.setAccount(BOB)
      const content = scenario()
      await store.cache(content, {
        authorId: ALICE,
        version: 5,
        challengeHash: scenarioChallengeHash(content),
      })
      await store.addAttempt(sample.id, content.updatedAt, passed(900))
      expect(await store.pendingAttempts(BOB)).toMatchObject([{ request: { version: 5 } }])
    })

    test('no attempt is queued while logged out', async () => {
      const saved = await store.save(scenario(), AS_NEW)
      await store.addAttempt(sample.id, saved.updatedAt, passed(900))
      expect(await outbox()).toEqual([])
    })

    test('a file moved to a new id takes its attempts, record and queued attempts along', async () => {
      store.setAccount(ALICE)
      const saved = await store.save(scenario(replaySample as any), {
        overwrite: false,
        creditGameId: GAME_ID,
      })
      await store.addAttempt(saved.id, saved.updatedAt, passed(900))
      const newId = await store.reassign(saved.id)
      expect(newId).not.toBe(saved.id)
      expect(await store.read(saved.id)).toMatchObject({ ok: false })
      const moved = await store.read(newId)
      expect(moved.ok && moved.scenario.id).toBe(newId)
      expect(await store.attempts(newId, saved.updatedAt)).toHaveLength(1)
      expect(await readRecord(newId)).toEqual({
        formatVersion: 1,
        scenarioId: newId,
        authorId: ALICE,
        source: 'local',
        fromGameId: GAME_ID,
      })
      expect((await outbox()).map(a => a.scenarioId)).toEqual([newId])
      expect(await store.pendingUploads(ALICE)).toMatchObject([{ id: newId, fromGameId: GAME_ID }])
    })
  })
})
