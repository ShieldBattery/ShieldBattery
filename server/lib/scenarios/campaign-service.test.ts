import { beforeEach, describe, expect, test, vi } from 'vitest'
import { makeSbMapId, SbMapId } from '../../../common/maps'
import {
  CampaignEntryChange,
  CampaignErrorCode,
  makeSbCampaignId,
  MAX_CAMPAIGN_SCENARIOS,
} from '../../../common/sandbox/campaign-api'
import {
  makeSbScenarioId,
  SbScenarioId,
  ScenarioVisibility,
} from '../../../common/sandbox/scenario-api'
import { makeSbUserId } from '../../../common/users/sb-user-id'
import { AdminReportCountsService } from '../admin/admin-report-counts-service'
import { RestrictionService } from '../users/restriction-service'
import {
  CampaignEntryRecord,
  CampaignRecord,
  createCampaign,
  getCampaign,
  getCampaignEntries,
  getCampaignLastPlayed,
  lockCampaign,
  publishCampaign,
  replaceCampaignEntries,
  unpublishCampaign,
} from './campaign-models'
import {
  CampaignService,
  CampaignServiceError,
  copiedCampaignName,
  planCampaignEntries,
  toCampaignEntry,
  toCampaignInfos,
} from './campaign-service'
import {
  getScenariosWithViewerVersion,
  ScenarioRecord,
  ScenarioVersionRecord,
  ScenarioWithVersion,
} from './scenario-models'

vi.mock('../db/transaction', () => ({
  default: vi.fn(async (fn: (client: unknown) => Promise<unknown>) => await fn({})),
}))
vi.mock('../maps/map-models', () => ({ getMapInfos: vi.fn().mockResolvedValue([]) }))
vi.mock('../users/user-model', () => ({ findUsersById: vi.fn().mockResolvedValue([]) }))
vi.mock('../users/restriction-service', () => ({ RestrictionService: class {} }))
vi.mock('../admin/admin-report-counts-service', () => ({ AdminReportCountsService: class {} }))
vi.mock('./scenario-models', async importOriginal => ({
  ...(await importOriginal<typeof import('./scenario-models')>()),
  getScenariosWithViewerVersion: vi.fn(),
  getScenarioProgress: vi.fn().mockResolvedValue([]),
}))
vi.mock('./campaign-models', async importOriginal => {
  const original = await importOriginal<typeof import('./campaign-models')>()
  const mocked: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(original)) {
    mocked[key] = typeof value === 'function' && key !== 'campaignVisibility' ? vi.fn() : value
  }
  return mocked
})

const CAMPAIGN_ID = makeSbCampaignId('99999999-2222-4333-8444-555555555555')
const ME = makeSbUserId(10)
const OTHER = makeSbUserId(11)
const MAP_A = makeSbMapId('01a16939-5981-7fd2-974c-223db203ad58')
const MAP_B = makeSbMapId('01a16939-5981-7fd2-974c-223db203ad59')

function scenarioId(n: number): SbScenarioId {
  return makeSbScenarioId(`00000000-0000-4000-8000-${String(n).padStart(12, '0')}`)
}

function makeScenario(n: number, overrides: Partial<ScenarioRecord> = {}): ScenarioRecord {
  return {
    id: scenarioId(n),
    authorId: OTHER,
    name: `Scenario ${n}`,
    description: '',
    createdAt: new Date(0),
    updatedAt: new Date(0),
    currentVersion: 3,
    publishedVersion: 2,
    publishedAt: new Date(0),
    listed: true,
    ...overrides,
  }
}

function withVersion(
  record: ScenarioRecord,
  mapId: SbMapId = MAP_A,
  overrides: Partial<ScenarioVersionRecord> = {},
): ScenarioWithVersion {
  return {
    record,
    version: {
      scenarioId: record.id,
      version: record.listed ? (record.publishedVersion ?? 1) : record.currentVersion,
      mapId,
      challengeHash: '0123456789abcdef',
      contentHash: 'hash',
      contentSize: 1,
      contentUpdatedAt: new Date(0),
      hasGoals: true,
      hasReference: false,
      race: 'z',
      opponentRaces: ['t'],
      createdAt: new Date(0),
      updatedAt: new Date(0),
      ...overrides,
    },
  }
}

function makeCampaign(overrides: Partial<CampaignRecord> = {}): CampaignRecord {
  return {
    id: CAMPAIGN_ID,
    authorId: ME,
    name: 'Zerg basics',
    description: '',
    createdAt: new Date(0),
    updatedAt: new Date(0),
    listed: false,
    ...overrides,
  }
}

function entry(n: number, overrides: Partial<CampaignEntryRecord> = {}): CampaignEntryRecord {
  return {
    campaignId: CAMPAIGN_ID,
    position: n,
    scenarioId: scenarioId(n),
    addedVersion: 1,
    addedListed: true,
    addedAt: new Date(1000),
    ...overrides,
  }
}

async function caught(promise: Promise<unknown> | (() => unknown)): Promise<CampaignServiceError> {
  try {
    await (typeof promise === 'function' ? promise() : promise)
  } catch (err) {
    if (err instanceof CampaignServiceError) {
      return err
    }
    throw err
  }
  throw new Error('expected a CampaignServiceError')
}

describe('scenarios/campaign-service/planCampaignEntries', () => {
  test('adds your own unlisted scenarios and others’ listed ones at the version players play', () => {
    const own = makeScenario(1, { authorId: ME, listed: false, publishedAt: undefined })
    const listed = makeScenario(2)
    const planned = planCampaignEntries({
      userId: ME,
      scenarioIds: [own.id, listed.id],
      current: [],
      scenarios: new Map([
        [own.id, own],
        [listed.id, listed],
      ]),
    })
    expect(planned).toEqual([
      { scenarioId: own.id, addedVersion: 3, addedListed: false },
      { scenarioId: listed.id, addedVersion: 2, addedListed: true },
    ])
  })

  test("refuses someone else's unlisted scenario", async () => {
    const unlisted = makeScenario(1, { listed: false, publishedAt: undefined })
    const err = await caught(() =>
      planCampaignEntries({
        userId: ME,
        scenarioIds: [unlisted.id],
        current: [],
        scenarios: new Map([[unlisted.id, unlisted]]),
      }),
    )
    expect(err.code).toBe(CampaignErrorCode.ScenarioNotAddable)
    expect(err.data.scenarioId).toBe(unlisted.id)
  })

  test('refuses a deleted scenario, and one that does not exist', async () => {
    const deleted = makeScenario(1, { authorId: ME, deletedAt: new Date(0), listed: false })
    const deletedErr = await caught(() =>
      planCampaignEntries({
        userId: ME,
        scenarioIds: [deleted.id],
        current: [],
        scenarios: new Map([[deleted.id, deleted]]),
      }),
    )
    expect(deletedErr.code).toBe(CampaignErrorCode.ScenarioNotAddable)
    const missingErr = await caught(() =>
      planCampaignEntries({
        userId: ME,
        scenarioIds: [scenarioId(5)],
        current: [],
        scenarios: new Map(),
      }),
    )
    expect(missingErr.code).toBe(CampaignErrorCode.ScenarioNotAddable)
  })

  test('keeps scenarios the campaign holds already as they were added, in the new order', () => {
    // Unlisted since it was added: it can stay, though it couldn't be added now.
    const kept = makeScenario(1, { listed: false, publishedAt: undefined })
    const added = makeScenario(2)
    const planned = planCampaignEntries({
      userId: ME,
      scenarioIds: [added.id, kept.id],
      current: [entry(1, { addedVersion: 1, addedListed: true })],
      scenarios: new Map([
        [kept.id, kept],
        [added.id, added],
      ]),
    })
    expect(planned).toEqual([
      { scenarioId: added.id, addedVersion: 2, addedListed: true },
      { scenarioId: kept.id, addedVersion: 1, addedListed: true, addedAt: new Date(1000) },
    ])
  })

  test('refuses a scenario named twice', async () => {
    const s = makeScenario(1)
    const err = await caught(() =>
      planCampaignEntries({
        userId: ME,
        scenarioIds: [s.id, s.id],
        current: [],
        scenarios: new Map([[s.id, s]]),
      }),
    )
    expect(err.code).toBe(CampaignErrorCode.DuplicateScenario)
  })

  test('refuses more scenarios than a campaign holds', async () => {
    const ids = Array.from({ length: MAX_CAMPAIGN_SCENARIOS + 1 }, (_, i) => scenarioId(i))
    const err = await caught(() =>
      planCampaignEntries({
        userId: ME,
        scenarioIds: ids,
        current: [],
        scenarios: new Map(ids.map((id, i) => [id, makeScenario(i)])),
      }),
    )
    expect(err.code).toBe(CampaignErrorCode.TooManyScenarios)
  })
})

describe('scenarios/campaign-service/toCampaignEntry', () => {
  test('marks a scenario by someone else that players play a newer version of', () => {
    expect(toCampaignEntry(entry(1, { addedVersion: 1 }), ME, makeScenario(1)).change).toBe(
      CampaignEntryChange.NewVersion,
    )
    expect(
      toCampaignEntry(entry(1, { addedVersion: 2 }), ME, makeScenario(1)).change,
    ).toBeUndefined()
  })

  test('marks a deleted scenario, whoever made it', () => {
    expect(
      toCampaignEntry(
        entry(1, { addedVersion: 2 }),
        ME,
        makeScenario(1, { authorId: ME, deletedAt: new Date(0), listed: false }),
      ).change,
    ).toBe(CampaignEntryChange.Deleted)
  })
})

describe('scenarios/campaign-service/toCampaignInfos', () => {
  test('previews the maps of the first scenarios that are not deleted, each once', () => {
    const scenarios = new Map(
      [
        withVersion(makeScenario(1), MAP_A),
        withVersion(makeScenario(2, { deletedAt: new Date(0), listed: false }), MAP_B),
        withVersion(makeScenario(3), MAP_A),
        withVersion(makeScenario(4), MAP_B),
      ].map(s => [s.record.id, s]),
    )
    const [info] = toCampaignInfos({
      records: [makeCampaign()],
      entries: [entry(1), entry(2), entry(3), entry(4)],
      scenarios,
      progress: [
        {
          scenarioId: scenarioId(1),
          version: 2,
          attempts: 2,
          passes: 1,
          lastPlayedAt: new Date(0),
        },
      ],
      lastPlayed: new Map(),
      viewer: { userId: ME, isStaff: false },
    })
    expect(info.previewMapIds).toEqual([MAP_A, MAP_B])
    expect(info.scenarioCount).toBe(4)
    expect(info.progress).toEqual({ done: 1, total: 3, nextScenarioId: scenarioId(3) })
    expect(info.visibility).toBe(ScenarioVisibility.Unlisted)
  })

  test('sends no progress to a logged out viewer, and no delisting note to others', () => {
    const [info] = toCampaignInfos({
      records: [makeCampaign({ delistedAt: new Date(0), delistedNote: 'spam' })],
      entries: [],
      scenarios: new Map(),
      progress: [],
      lastPlayed: new Map(),
      viewer: { isStaff: false },
    })
    expect(info.progress).toBeUndefined()
    expect(info.delisted).toBeUndefined()
  })
})

describe('scenarios/campaign-service/copiedCampaignName', () => {
  test('names a copy after what it was copied from', () => {
    expect(copiedCampaignName('Zerg basics')).toBe('Copy of Zerg basics')
    expect(copiedCampaignName('x'.repeat(100))).toHaveLength(100)
  })
})

describe('scenarios/campaign-service/CampaignService', () => {
  const restrictionService = { isRestricted: vi.fn() }
  const adminReportCountsService = { refresh: vi.fn() }
  let service: CampaignService

  beforeEach(() => {
    vi.clearAllMocks()
    restrictionService.isRestricted.mockResolvedValue(false)
    vi.mocked(getCampaignEntries).mockResolvedValue([])
    vi.mocked(getScenariosWithViewerVersion).mockResolvedValue([])
    vi.mocked(getCampaignLastPlayed).mockResolvedValue(new Map())
    service = new CampaignService(
      restrictionService as any as RestrictionService,
      adminReportCountsService as any as AdminReportCountsService,
    )
  })

  function useCampaign(record: CampaignRecord) {
    vi.mocked(getCampaign).mockResolvedValue(record)
    vi.mocked(lockCampaign).mockResolvedValue(record)
  }

  test("refuses changes to someone else's campaign", async () => {
    useCampaign(makeCampaign({ authorId: OTHER }))
    const err = await caught(service.setScenarios(CAMPAIGN_ID, ME, []))
    expect(err.code).toBe(CampaignErrorCode.NotAuthor)
    expect(replaceCampaignEntries).not.toHaveBeenCalled()
  })

  test('refuses changes to a deleted campaign', async () => {
    useCampaign(makeCampaign({ deletedAt: new Date(0) }))
    const err = await caught(service.update(CAMPAIGN_ID, ME, { name: 'New' }))
    expect(err.code).toBe(CampaignErrorCode.Deleted)
  })

  test('saves an addable list in order', async () => {
    useCampaign(makeCampaign())
    const listed = makeScenario(1)
    vi.mocked(getScenariosWithViewerVersion).mockResolvedValue([withVersion(listed)])
    await service.setScenarios(CAMPAIGN_ID, ME, [listed.id])
    expect(replaceCampaignEntries).toHaveBeenCalledWith(
      CAMPAIGN_ID,
      [{ scenarioId: listed.id, addedVersion: 2, addedListed: true }],
      expect.anything(),
    )
  })

  test('refuses to make an empty campaign public', async () => {
    useCampaign(makeCampaign())
    const err = await caught(service.setVisibility(CAMPAIGN_ID, ME, ScenarioVisibility.Public))
    expect(err.code).toBe(CampaignErrorCode.Empty)
    expect(publishCampaign).not.toHaveBeenCalled()
  })

  test('refuses to make a campaign public while its author is restricted from publishing', async () => {
    useCampaign(makeCampaign())
    vi.mocked(getCampaignEntries).mockResolvedValue([entry(1)])
    restrictionService.isRestricted.mockResolvedValue(true)
    const err = await caught(service.setVisibility(CAMPAIGN_ID, ME, ScenarioVisibility.Public))
    expect(err.code).toBe(CampaignErrorCode.PublishingRestricted)
  })

  test('refuses to list again a campaign staff delisted', async () => {
    useCampaign(makeCampaign({ delistedAt: new Date(0) }))
    vi.mocked(getCampaignEntries).mockResolvedValue([entry(1)])
    const err = await caught(service.setVisibility(CAMPAIGN_ID, ME, ScenarioVisibility.Public))
    expect(err.code).toBe(CampaignErrorCode.DelistedByStaff)
  })

  test('makes a campaign with scenarios public, and unlisted again', async () => {
    useCampaign(makeCampaign())
    vi.mocked(getCampaignEntries).mockResolvedValue([entry(1)])
    await service.setVisibility(CAMPAIGN_ID, ME, ScenarioVisibility.Public)
    expect(publishCampaign).toHaveBeenCalledWith(CAMPAIGN_ID, expect.anything())
    await service.setVisibility(CAMPAIGN_ID, ME, ScenarioVisibility.Unlisted)
    expect(unpublishCampaign).toHaveBeenCalledWith(CAMPAIGN_ID, expect.anything())
  })

  test('copies a campaign as an unlisted one of the copier’s, without deleted scenarios', async () => {
    useCampaign(makeCampaign({ authorId: OTHER, listed: true, publishedAt: new Date(0) }))
    const copyId = makeSbCampaignId('88888888-2222-4333-8444-555555555555')
    vi.mocked(createCampaign).mockResolvedValue(copyId)
    vi.mocked(getCampaignEntries).mockResolvedValue([entry(1), entry(2)])
    vi.mocked(getScenariosWithViewerVersion).mockResolvedValue([
      withVersion(makeScenario(1)),
      withVersion(makeScenario(2, { deletedAt: new Date(0), listed: false })),
    ])
    await service.copy(CAMPAIGN_ID, ME)
    expect(createCampaign).toHaveBeenCalledWith(
      { authorId: ME, name: 'Copy of Zerg basics', description: '', copiedFrom: CAMPAIGN_ID },
      expect.anything(),
    )
    expect(replaceCampaignEntries).toHaveBeenCalledWith(
      copyId,
      [{ scenarioId: scenarioId(1), addedVersion: 2, addedListed: true }],
      expect.anything(),
    )
  })

  test('refuses a report of your own campaign', async () => {
    useCampaign(makeCampaign())
    const err = await caught(service.report(CAMPAIGN_ID, ME, { kind: 'spam' as any }))
    expect(err.code).toBe(CampaignErrorCode.OwnCampaign)
  })
})
