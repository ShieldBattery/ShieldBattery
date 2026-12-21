import { beforeEach, describe, expect, test, vi } from 'vitest'
import { makeSbMapId } from '../../../common/maps'
import { SandboxScenario } from '../../../common/sandbox/scenario'
import {
  makeSbScenarioId,
  MAX_SCENARIO_CONTENT_BYTES,
  ScenarioErrorCode,
  ScenarioVisibility,
} from '../../../common/sandbox/scenario-api'
import sample from '../../../common/sandbox/scenario-sample.json'
import { makeSbUserId } from '../../../common/users/sb-user-id'
import { AdminReportCountsService } from '../admin/admin-report-counts-service'
import { findMapIdByHash } from '../maps/map-models'
import { RestrictionService } from '../users/restriction-service'
import {
  deleteScenarioContentIfUnused,
  readScenarioContent,
  storeScenarioContent,
  toScenarioContent,
} from './scenario-content'
import {
  addScenarioVersion,
  createScenario,
  getScenario,
  getScenariosWithViewerVersion,
  getScenarioVersion,
  lockScenario,
  markScenarioPassedByAuthor,
  publishScenario,
  recordScenarioAttempt,
  replaceScenarioVersionContent,
  ScenarioRecord,
  ScenarioVersionRecord,
  setScenarioVersionChallengeHash,
  unpublishScenario,
} from './scenario-models'
import {
  copiedScenarioName,
  decideScenarioUpload,
  describeScenarioVersion,
  ScenarioService,
  ScenarioServiceError,
} from './scenario-service'

vi.mock('../db/transaction', () => ({
  default: vi.fn(async (fn: (client: unknown) => Promise<unknown>) => await fn({})),
}))
vi.mock('../maps/map-models', () => ({
  findMapIdByHash: vi.fn(),
  getMapInfos: vi.fn().mockResolvedValue([]),
  resolveMapPageId: vi.fn(),
}))
vi.mock('../users/user-model', () => ({ findUsersById: vi.fn().mockResolvedValue([]) }))
vi.mock('../users/restriction-service', () => ({ RestrictionService: class {} }))
vi.mock('../admin/admin-report-counts-service', () => ({ AdminReportCountsService: class {} }))
vi.mock('./scenario-content', async importOriginal => ({
  ...(await importOriginal<typeof import('./scenario-content')>()),
  storeScenarioContent: vi.fn(),
  readScenarioContent: vi.fn(),
  deleteScenarioContentIfUnused: vi.fn(),
}))
vi.mock('./scenario-models', async importOriginal => {
  const original = await importOriginal<typeof import('./scenario-models')>()
  const mocked: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(original)) {
    mocked[key] =
      typeof value === 'function' &&
      !['toScenarioInfo', 'viewerVersion', 'scenarioVisibility'].includes(key)
        ? vi.fn()
        : value
  }
  return mocked
})

const SCENARIO_ID = makeSbScenarioId('11111111-2222-4333-8444-555555555555')
const MAP_ID = makeSbMapId('01a16939-5981-7fd2-974c-223db203ad58')
const AUTHOR = makeSbUserId(10)
const OTHER = makeSbUserId(11)

function makeSample(): SandboxScenario {
  return JSON.parse(JSON.stringify(sample))
}

function versionOf(
  scenario: SandboxScenario,
  overrides: Partial<ScenarioVersionRecord> = {},
): ScenarioVersionRecord {
  const content = toScenarioContent(scenario)
  return {
    scenarioId: SCENARIO_ID,
    version: 1,
    ...describeScenarioVersion(scenario, content, MAP_ID),
    createdAt: new Date(0),
    updatedAt: new Date(0),
    ...overrides,
  }
}

function makeRecord(overrides: Partial<ScenarioRecord> = {}): ScenarioRecord {
  return {
    id: SCENARIO_ID,
    authorId: AUTHOR,
    name: 'Muta micro',
    description: '',
    createdAt: new Date(0),
    updatedAt: new Date(0),
    currentVersion: 1,
    listed: false,
    ...overrides,
  }
}

async function caught(promise: Promise<unknown>): Promise<ScenarioServiceError> {
  try {
    await promise
  } catch (err) {
    if (err instanceof ScenarioServiceError) {
      return err
    }
    throw err
  }
  throw new Error('expected a ScenarioServiceError')
}

describe('scenarios/scenario-service/decideScenarioUpload', () => {
  const base = makeSample()
  const current = versionOf(base)

  function decide(change: (scenario: SandboxScenario) => void) {
    const changed = makeSample()
    change(changed)
    return decideScenarioUpload(current, versionOf(changed))
  }

  test('an upload of the same content changes nothing', () => {
    expect(decide(() => {})).toBe('unchanged')
  })

  test('coaching edits replace the newest version', () => {
    expect(
      decide(s => {
        s.name = 'Renamed'
        s.updatedAt = '2030-01-01T00:00:00.000Z'
      }),
    ).toBe('replace')
    expect(
      decide(s => {
        s.camera = { x: 64, y: 64 }
        s.moments = []
        s.description = 'New words'
        s.updatedAt = '2030-01-01T00:00:00.000Z'
      }),
    ).toBe('replace')
  })

  test('challenge edits make a new version', () => {
    expect(
      decide(s => {
        s.units[0].hitPoints = 1
        s.updatedAt = '2030-01-01T00:00:00.000Z'
      }),
    ).toBe('newVersion')
    expect(
      decide(s => {
        s.levels!.bars.silver = 1300
        s.updatedAt = '2030-01-01T00:00:00.000Z'
      }),
    ).toBe('newVersion')
    expect(
      decide(s => {
        s.seed = s.seed + 1
        s.updatedAt = '2030-01-01T00:00:00.000Z'
      }),
    ).toBe('newVersion')
  })

  test('a changed reference run makes a new version', () => {
    expect(
      decide(s => {
        s.reference!.frames += 1
        s.updatedAt = '2030-01-01T00:00:00.000Z'
      }),
    ).toBe('newVersion')
  })

  test('an upload saved before the newest version is refused', () => {
    expect(
      decide(s => {
        s.name = 'Older'
        s.updatedAt = '2000-01-01T00:00:00.000Z'
      }),
    ).toBe('outOfDate')
  })
})

describe('scenarios/scenario-service/ScenarioService', () => {
  const restrictionService = { isRestricted: vi.fn() }
  const adminReportCountsService = { refresh: vi.fn() }
  let service: ScenarioService

  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(findMapIdByHash).mockResolvedValue(MAP_ID)
    restrictionService.isRestricted.mockResolvedValue(false)
    service = new ScenarioService(
      restrictionService as any as RestrictionService,
      adminReportCountsService as any as AdminReportCountsService,
    )
  })

  /** Has the version lookups answer with `versions`, and info reads with the first of them. */
  function useScenario(record: ScenarioRecord, versions: ScenarioVersionRecord[]) {
    vi.mocked(lockScenario).mockResolvedValue(record)
    vi.mocked(getScenario).mockResolvedValue(record)
    vi.mocked(getScenarioVersion).mockImplementation(async (_id, version) =>
      versions.find(v => v.version === version),
    )
    vi.mocked(getScenariosWithViewerVersion).mockResolvedValue([
      { record, version: versions.at(-1)! },
    ])
  }

  describe('upload', () => {
    function upload(scenario: unknown, userId = AUTHOR) {
      return service.upload({
        id: SCENARIO_ID,
        userId,
        text: typeof scenario === 'string' ? scenario : JSON.stringify(scenario),
      })
    }

    test('refuses a file that is not JSON', async () => {
      const err = await caught(upload('{nope'))
      expect(err.code).toBe(ScenarioErrorCode.InvalidScenario)
      expect(storeScenarioContent).not.toHaveBeenCalled()
    })

    test('refuses a file of a newer format', async () => {
      const err = await caught(upload({ ...makeSample(), formatVersion: 99 }))
      expect(err.code).toBe(ScenarioErrorCode.NewerFormat)
    })

    test('refuses a unit type the game does not have', async () => {
      const scenario = makeSample()
      scenario.units[0].unitType = 4000
      const err = await caught(upload(scenario))
      expect(err.code).toBe(ScenarioErrorCode.InvalidScenario)
      expect(err.data.reason).toContain('units[0]')
    })

    test('refuses a file over the size cap', async () => {
      const err = await caught(upload(' '.repeat(MAX_SCENARIO_CONTENT_BYTES + 1)))
      expect(err.code).toBe(ScenarioErrorCode.TooLarge)
    })

    test("refuses a scenario whose map isn't on the server", async () => {
      vi.mocked(findMapIdByHash).mockResolvedValue(undefined)
      const err = await caught(upload(makeSample()))
      expect(err.code).toBe(ScenarioErrorCode.MapNotFound)
      expect(createScenario).not.toHaveBeenCalled()
    })

    test('makes a new scenario authored by the uploader, under the id it was uploaded as', async () => {
      vi.mocked(lockScenario).mockResolvedValue(undefined)
      vi.mocked(createScenario).mockResolvedValue(true)
      vi.mocked(getScenariosWithViewerVersion).mockResolvedValue([
        { record: makeRecord(), version: versionOf(makeSample()) },
      ])

      const result = await upload({ ...makeSample(), id: '99999999-2222-4333-8444-555555555555' })

      expect(result.created).toBe(true)
      const [args] = vi.mocked(createScenario).mock.calls[0]
      expect(args).toMatchObject({
        id: SCENARIO_ID,
        authorId: AUTHOR,
        content: { mapId: MAP_ID },
      })
      const stored = vi.mocked(storeScenarioContent).mock.calls[0][0]
      expect(JSON.parse(stored.json).id).toBe(SCENARIO_ID)
    })

    test("refuses to save over another author's scenario", async () => {
      const scenario = { ...makeSample(), id: SCENARIO_ID }
      useScenario(makeRecord(), [versionOf(scenario)])
      const err = await caught(upload(scenario, OTHER))
      expect(err.code).toBe(ScenarioErrorCode.NotAuthor)
      expect(replaceScenarioVersionContent).not.toHaveBeenCalled()
      expect(addScenarioVersion).not.toHaveBeenCalled()
      // The content stored for the refused upload is cleaned up again.
      const storedHash = vi.mocked(storeScenarioContent).mock.calls[0][0].hash
      expect(deleteScenarioContentIfUnused).toHaveBeenCalledWith(storedHash)
    })

    test('refuses to save over a deleted scenario', async () => {
      const scenario = { ...makeSample(), id: SCENARIO_ID }
      useScenario(makeRecord({ deletedAt: new Date() }), [versionOf(scenario)])
      const err = await caught(upload(scenario))
      expect(err.code).toBe(ScenarioErrorCode.Deleted)
    })

    test('a coaching edit replaces the newest version in place', async () => {
      const scenario = { ...makeSample(), id: SCENARIO_ID }
      useScenario(makeRecord(), [versionOf(scenario)])

      const result = await upload({
        ...scenario,
        name: 'Renamed',
        updatedAt: '2030-01-01T00:00:00.000Z',
      })

      expect(result).toMatchObject({ created: false, newVersion: false })
      expect(vi.mocked(replaceScenarioVersionContent).mock.calls[0][0]).toMatchObject({
        id: SCENARIO_ID,
        version: 1,
        name: 'Renamed',
      })
      expect(addScenarioVersion).not.toHaveBeenCalled()
    })

    test('the same position listed in another order replaces a version stored with an older hash', async () => {
      const scenario = { ...makeSample(), id: SCENARIO_ID }
      useScenario(makeRecord(), [versionOf(scenario, { challengeHash: 'aaaaaaaaaaaaaaaa' })])
      vi.mocked(readScenarioContent).mockResolvedValue(JSON.stringify(scenario))
      const relisted = makeSample()
      relisted.resources.reverse()

      const result = await upload({ ...relisted, updatedAt: '2030-01-01T00:00:00.000Z' })

      expect(result).toMatchObject({ created: false, newVersion: false })
      expect(addScenarioVersion).not.toHaveBeenCalled()
      expect(replaceScenarioVersionContent).toHaveBeenCalled()
      expect(setScenarioVersionChallengeHash).toHaveBeenCalledWith(
        SCENARIO_ID,
        1,
        versionOf(scenario).challengeHash,
        expect.anything(),
      )
    })

    test('a challenge edit adds a version, which waits for a pass while the scenario is listed', async () => {
      const scenario = { ...makeSample(), id: SCENARIO_ID }
      useScenario(makeRecord({ listed: true, publishedVersion: 1, publishedAt: new Date() }), [
        versionOf(scenario),
      ])
      const changed = makeSample()
      changed.units[0].hitPoints = 1

      const result = await upload({ ...changed, updatedAt: '2030-01-01T00:00:00.000Z' })

      expect(result).toMatchObject({ created: false, newVersion: true })
      expect(vi.mocked(addScenarioVersion).mock.calls[0][0]).toMatchObject({
        version: 2,
        publish: false,
      })
    })

    test('a new version without goals is published at once while the scenario is listed', async () => {
      const scenario = { ...makeSample(), id: SCENARIO_ID }
      delete scenario.goals
      delete scenario.levels
      useScenario(makeRecord({ listed: true, publishedVersion: 1, publishedAt: new Date() }), [
        versionOf(scenario),
      ])

      await upload({ ...scenario, seed: 5, updatedAt: '2030-01-01T00:00:00.000Z' })

      expect(vi.mocked(addScenarioVersion).mock.calls[0][0]).toMatchObject({
        version: 2,
        publish: true,
      })
    })
  })

  describe('setVisibility', () => {
    const scenario = { ...makeSample(), id: SCENARIO_ID }

    test('refuses to publish a scenario with goals its author has not passed', async () => {
      useScenario(makeRecord(), [versionOf(scenario)])
      const err = await caught(
        service.setVisibility(SCENARIO_ID, AUTHOR, ScenarioVisibility.Public),
      )
      expect(err.code).toBe(ScenarioErrorCode.NotPassed)
      expect(publishScenario).not.toHaveBeenCalled()
    })

    test('publishes the newest version once its author passed it', async () => {
      useScenario(makeRecord({ currentVersion: 2 }), [
        versionOf(scenario, { version: 1, authorPassedAt: new Date() }),
        versionOf(scenario, { version: 2, authorPassedAt: new Date() }),
      ])
      await service.setVisibility(SCENARIO_ID, AUTHOR, ScenarioVisibility.Public)
      expect(publishScenario).toHaveBeenCalledWith(SCENARIO_ID, 2, expect.anything())
    })

    test('a scenario without goals needs no pass', async () => {
      const noGoals = { ...scenario }
      delete noGoals.goals
      delete noGoals.levels
      useScenario(makeRecord(), [versionOf(noGoals)])
      await service.setVisibility(SCENARIO_ID, AUTHOR, ScenarioVisibility.Public)
      expect(publishScenario).toHaveBeenCalledWith(SCENARIO_ID, 1, expect.anything())
    })

    test('refuses to publish for an author with the publishing restriction', async () => {
      restrictionService.isRestricted.mockResolvedValue(true)
      useScenario(makeRecord(), [versionOf(scenario, { authorPassedAt: new Date() })])
      const err = await caught(
        service.setVisibility(SCENARIO_ID, AUTHOR, ScenarioVisibility.Public),
      )
      expect(err.code).toBe(ScenarioErrorCode.PublishingRestricted)
    })

    test('refuses to relist a scenario staff delisted', async () => {
      useScenario(makeRecord({ delistedAt: new Date() }), [
        versionOf(scenario, { authorPassedAt: new Date() }),
      ])
      const err = await caught(
        service.setVisibility(SCENARIO_ID, AUTHOR, ScenarioVisibility.Public),
      )
      expect(err.code).toBe(ScenarioErrorCode.DelistedByStaff)
    })

    test('only the author changes it', async () => {
      useScenario(makeRecord(), [versionOf(scenario, { authorPassedAt: new Date() })])
      const err = await caught(service.setVisibility(SCENARIO_ID, OTHER, ScenarioVisibility.Public))
      expect(err.code).toBe(ScenarioErrorCode.NotAuthor)
    })

    test('unlisting needs no pass', async () => {
      useScenario(makeRecord({ listed: true, publishedVersion: 1, publishedAt: new Date() }), [
        versionOf(scenario),
      ])
      await service.setVisibility(SCENARIO_ID, AUTHOR, ScenarioVisibility.Unlisted)
      expect(unpublishScenario).toHaveBeenCalled()
    })
  })

  describe('getContent', () => {
    const scenario = { ...makeSample(), id: SCENARIO_ID }
    const versions = [
      versionOf(scenario, { version: 1, contentHash: 'one' }),
      versionOf(scenario, { version: 2, contentHash: 'two' }),
    ]

    beforeEach(() => {
      vi.mocked(readScenarioContent).mockImplementation(async hash => `"${hash}"`)
    })

    test('others play the published version while it is listed', async () => {
      useScenario(
        makeRecord({
          currentVersion: 2,
          publishedVersion: 1,
          publishedAt: new Date(),
          listed: true,
        }),
        versions,
      )
      await expect(
        service.getContent(SCENARIO_ID, { userId: OTHER, isStaff: false }),
      ).resolves.toMatchObject({ version: 1, json: '"one"' })
      await expect(
        service.getContent(SCENARIO_ID, { userId: undefined, isStaff: false }),
      ).resolves.toMatchObject({ version: 1 })
    })

    test('its author plays the newest version', async () => {
      useScenario(
        makeRecord({
          currentVersion: 2,
          publishedVersion: 1,
          publishedAt: new Date(),
          listed: true,
        }),
        versions,
      )
      await expect(
        service.getContent(SCENARIO_ID, { userId: AUTHOR, isStaff: false }),
      ).resolves.toMatchObject({ version: 2, json: '"two"' })
    })

    test('everyone plays the newest version while it is unlisted', async () => {
      useScenario(makeRecord({ currentVersion: 2, publishedVersion: 1 }), versions)
      await expect(
        service.getContent(SCENARIO_ID, { userId: OTHER, isStaff: false }),
      ).resolves.toMatchObject({ version: 2 })
    })

    test('only its author and staff can ask for another version', async () => {
      useScenario(
        makeRecord({
          currentVersion: 2,
          publishedVersion: 1,
          publishedAt: new Date(),
          listed: true,
        }),
        versions,
      )
      const err = await caught(
        service.getContent(SCENARIO_ID, { userId: OTHER, isStaff: false }, 2),
      )
      expect(err.code).toBe(ScenarioErrorCode.VersionNotFound)
      await expect(
        service.getContent(SCENARIO_ID, { userId: OTHER, isStaff: true }, 2),
      ).resolves.toMatchObject({ version: 2 })
      await expect(
        service.getContent(SCENARIO_ID, { userId: AUTHOR, isStaff: false }, 1),
      ).resolves.toMatchObject({ version: 1 })
    })

    test('a deleted scenario has no content', async () => {
      useScenario(makeRecord({ deletedAt: new Date() }), versions)
      const err = await caught(service.getContent(SCENARIO_ID, { userId: AUTHOR, isStaff: false }))
      expect(err.code).toBe(ScenarioErrorCode.Deleted)
    })
  })

  describe('recordAttempt', () => {
    const scenario = { ...makeSample(), id: SCENARIO_ID }
    const version = versionOf(scenario)
    const level = { value: 700, tier: 'diamond' as const, mmr: 1900 }

    beforeEach(() => {
      vi.mocked(recordScenarioAttempt).mockResolvedValue({
        scenarioId: SCENARIO_ID,
        version: 1,
        attempts: 1,
        passes: 1,
        lastPlayedAt: new Date(),
      })
    })

    test("refuses an attempt whose challenge isn't the version's", async () => {
      useScenario(makeRecord(), [version])
      const err = await caught(
        service.recordAttempt(SCENARIO_ID, OTHER, {
          version: 1,
          challengeHash: '0000000000000000',
          passed: true,
          playedAt: new Date(),
        }),
      )
      expect(err.code).toBe(ScenarioErrorCode.ChallengeMismatch)
      expect(recordScenarioAttempt).not.toHaveBeenCalled()
    })

    test('counts an attempt at a version stored with an older hash of its content', async () => {
      useScenario(makeRecord(), [{ ...version, challengeHash: 'aaaaaaaaaaaaaaaa' }])
      vi.mocked(readScenarioContent).mockResolvedValue(JSON.stringify(scenario))
      await service.recordAttempt(SCENARIO_ID, OTHER, {
        version: 1,
        challengeHash: version.challengeHash,
        passed: false,
        playedAt: new Date(),
      })
      expect(recordScenarioAttempt).toHaveBeenCalled()
      expect(setScenarioVersionChallengeHash).toHaveBeenCalledWith(
        SCENARIO_ID,
        1,
        version.challengeHash,
        undefined,
      )
    })

    test('refuses an attempt at a version that does not exist', async () => {
      useScenario(makeRecord(), [version])
      const err = await caught(
        service.recordAttempt(SCENARIO_ID, OTHER, {
          version: 2,
          challengeHash: version.challengeHash,
          passed: false,
          playedAt: new Date(),
        }),
      )
      expect(err.code).toBe(ScenarioErrorCode.VersionNotFound)
    })

    test("counts a player's pass with its level, without marking the version passed", async () => {
      useScenario(makeRecord(), [version])
      await service.recordAttempt(SCENARIO_ID, OTHER, {
        version: 1,
        challengeHash: version.challengeHash,
        passed: true,
        level,
        playedAt: new Date(1000),
      })
      expect(vi.mocked(recordScenarioAttempt).mock.calls[0][0]).toMatchObject({
        userId: OTHER,
        version: 1,
        passed: true,
        best: level,
        // The sample is measured by time taken.
        lowerIsBetter: true,
        playedAt: new Date(1000),
      })
      expect(markScenarioPassedByAuthor).not.toHaveBeenCalled()
    })

    test("the author's pass marks the version passed", async () => {
      useScenario(makeRecord({ listed: true, publishedVersion: 1, publishedAt: new Date() }), [
        version,
      ])
      await service.recordAttempt(SCENARIO_ID, AUTHOR, {
        version: 1,
        challengeHash: version.challengeHash,
        passed: true,
        playedAt: new Date(1000),
      })
      expect(markScenarioPassedByAuthor).toHaveBeenCalledWith(
        SCENARIO_ID,
        1,
        new Date(1000),
        expect.anything(),
      )
    })

    test("a failed attempt keeps no level and doesn't mark the version passed", async () => {
      useScenario(makeRecord(), [version])
      await service.recordAttempt(SCENARIO_ID, AUTHOR, {
        version: 1,
        challengeHash: version.challengeHash,
        passed: false,
        level,
        playedAt: new Date(1000),
      })
      expect(vi.mocked(recordScenarioAttempt).mock.calls[0][0].best).toBeUndefined()
      expect(markScenarioPassedByAuthor).not.toHaveBeenCalled()
    })

    test('an attempt played in the future counts as played now', async () => {
      useScenario(makeRecord(), [version])
      const before = Date.now()
      await service.recordAttempt(SCENARIO_ID, OTHER, {
        version: 1,
        challengeHash: version.challengeHash,
        passed: false,
        playedAt: new Date(before + 60 * 60 * 1000),
      })
      const { playedAt } = vi.mocked(recordScenarioAttempt).mock.calls[0][0]
      expect(playedAt.getTime()).toBeLessThanOrEqual(Date.now())
      expect(playedAt.getTime()).toBeGreaterThanOrEqual(before)
    })
  })

  describe('report', () => {
    test("refuses a report of one's own scenario", async () => {
      useScenario(makeRecord(), [versionOf({ ...makeSample(), id: SCENARIO_ID })])
      const err = await caught(service.report(SCENARIO_ID, AUTHOR, { kind: 'spam' as any }))
      expect(err.code).toBe(ScenarioErrorCode.OwnScenario)
    })

    test('refuses a report from a player with the reporting restriction', async () => {
      restrictionService.isRestricted.mockResolvedValue(true)
      useScenario(makeRecord(), [versionOf({ ...makeSample(), id: SCENARIO_ID })])
      const err = await caught(service.report(SCENARIO_ID, OTHER, { kind: 'spam' as any }))
      expect(err.code).toBe(ScenarioErrorCode.ReportingRestricted)
    })
  })
})

describe('scenarios/scenario-service/copiedScenarioName', () => {
  test('names a copy after what it was copied from, within the name length', () => {
    expect(copiedScenarioName('Muta micro')).toBe('Copy of Muta micro')
    expect(copiedScenarioName('x'.repeat(100))).toHaveLength(100)
    // Cut before an emoji whose second half would be past the limit.
    expect(copiedScenarioName('x'.repeat(91) + '🙂')).toBe('Copy of ' + 'x'.repeat(91))
  })
})
