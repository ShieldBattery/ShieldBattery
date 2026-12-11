import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { GameType } from '../../../common/games/game-type'
import { MS_PER_GAME_FRAME } from '../../../common/games/replay-timestamp'
import { makeSeasonId, MatchmakingSeason, MatchmakingType } from '../../../common/matchmaking'
import { NotificationType } from '../../../common/notifications'
import { ProgressMetric, ProgressValues } from '../../../common/progress'
import { asMockedFunction } from '../../../common/testing/mocks'
import { TitleId } from '../../../common/titles'
import { makeSbUserId, SbUserId } from '../../../common/users/sb-user-id'
import { countTextMessagesByUser } from '../chat/chat-models'
import transact from '../db/transaction'
import { getLeagueWinsInUserRange } from '../leagues/league-models'
import logger from '../logging/logger'
import { MatchmakingSeasonsService } from '../matchmaking/matchmaking-seasons'
import {
  countSeasonsPlayedByUsers,
  getRatedWinsInUserRange,
  getRatingChangeHistoryPage,
} from '../matchmaking/models'
import {
  getPlayedGameHistoryPage,
  getTimeEvidenceForGame,
  setCreditedPlayTimes,
} from '../models/games-users'
import NotificationService from '../notifications/notification-service'
import { getUserIdsAfter } from '../users/user-model'
import { getLifetimeRaceRecordsInUserRange } from '../users/user-stats-model'
import { GameResultsForProgress } from './game-progress'
import {
  deriveProgressBatchFromHistory,
  getMetricsToDerive,
  MetricHistoryMap,
  PROGRESS_HISTORY_VERSION,
} from './progress-history'
import {
  getProgressBatch,
  lockUserProgress,
  ProgressChange,
  recordProgressObservations,
} from './progress-models'
import {
  advanceHistoryDerivation,
  beginHistoryDerivation,
  completeHistoryDerivation,
  getRecordedTitleIds,
  insertEarnedTitles,
  setCatalogChecked,
  takeOverTitleProgress,
  TitleProgressState,
} from './title-models'
import { getCatalogHash, TitleProgressService } from './title-progress-service'

/**
 * The history version of the server build a test is running, when that isn't this build's.
 * `PROGRESS_HISTORY_VERSION` returns it while it is set.
 */
const testBuild = vi.hoisted(() => ({ version: undefined as number | undefined }))

vi.mock('./progress-models', () => ({
  getProgressBatch: vi.fn(),
  lockUserProgress: vi.fn(),
  recordProgressObservations: vi.fn(),
  replaceUserProgress: vi.fn(),
}))

// Runs the real functions (the derivation against the mocked models below), so their calls can be
// inspected and replaced in a test.
vi.mock('./progress-history', async importOriginal => {
  const actual = await importOriginal<typeof import('./progress-history')>()
  return {
    ...actual,
    get PROGRESS_HISTORY_VERSION() {
      return testBuild.version ?? actual.PROGRESS_HISTORY_VERSION
    },
    deriveProgressBatchFromHistory: vi.fn(actual.deriveProgressBatchFromHistory),
    getMetricsToDerive: vi.fn(actual.getMetricsToDerive),
  }
})

vi.mock('./title-models', () => ({
  advanceHistoryDerivation: vi.fn(),
  beginHistoryDerivation: vi.fn(),
  completeHistoryDerivation: vi.fn(),
  getRecordedTitleIds: vi.fn(),
  insertEarnedTitles: vi.fn(),
  setCatalogChecked: vi.fn(),
  takeOverTitleProgress: vi.fn(),
}))

vi.mock('../matchmaking/models', () => ({
  countSeasonsPlayedByUsers: vi.fn(),
  getRatedWinsInUserRange: vi.fn(),
  getRatingChangeHistoryPage: vi.fn(),
}))

vi.mock('../models/games-users', () => ({
  getPlayedGameHistoryPage: vi.fn(),
  getTimeEvidenceForGame: vi.fn(),
  setCreditedPlayTimes: vi.fn(),
}))

vi.mock('../chat/chat-models', () => ({
  countTextMessagesByUser: vi.fn(),
}))

vi.mock('../leagues/league-models', () => ({
  getLeagueWinsInUserRange: vi.fn(),
}))

vi.mock('../users/user-model', () => ({
  getUserIdsAfter: vi.fn(),
}))

vi.mock('../users/user-stats-model', () => ({
  getLifetimeRaceRecordsInUserRange: vi.fn(),
}))

vi.mock('../db/transaction', () => ({
  default: vi.fn(async (next: (client: any) => Promise<any>) => next({ query: vi.fn() })),
}))

vi.mock('../db', () => ({
  withDbClient: vi.fn(async (next: (client: any) => Promise<any>) => next({ query: vi.fn() })),
}))

vi.mock('../logging/logger', () => ({ default: { info: vi.fn(), error: vi.fn() } }))

const user1 = makeSbUserId(1)
const user2 = makeSbUserId(2)
const user3 = makeSbUserId(3)
const user4 = makeSbUserId(4)

const SEASON: MatchmakingSeason = {
  id: makeSeasonId(1),
  startDate: new Date('2026-07-01T00:00:00Z'),
  name: 'Season 1',
  resetMmr: false,
  divisionTableVersion: 2,
}

/** Groups the requested titles by user, as if every one of them was newly recorded. */
function insertEverything(
  _client: unknown,
  titles: ReadonlyArray<{ userId: SbUserId; titleId: TitleId }>,
): Promise<Map<SbUserId, TitleId[]>> {
  const result = new Map<SbUserId, TitleId[]>()
  for (const { userId, titleId } of titles) {
    result.set(userId, [...(result.get(userId) ?? []), titleId])
  }
  return Promise.resolve(result)
}

/**
 * Returns the state that `takeOverTitleProgress(client, version)` leaves the stored `state` in,
 * mirroring its statement in title-models.ts: both conditions are evaluated on the row before it
 * changes.
 */
function takeOver(state: Readonly<TitleProgressState>, version: number): TitleProgressState {
  const keepsDerivation = state.derivation?.version === version && state.historyVersion < version
  return {
    historyVersion: Math.min(state.historyVersion, version),
    derivation: keepsDerivation && state.derivation ? { ...state.derivation } : undefined,
    catalogCheckPending: state.catalogCheckPending,
    catalogHash: state.catalogHash,
  }
}

function copyState(state: Readonly<TitleProgressState>): TitleProgressState {
  return { ...state, derivation: state.derivation && { ...state.derivation } }
}

/** A write that has committed to a `FakeTitleProgressDb`, and the run it was made in. */
type Commit = { run: number } & (
  | { kind: 'derive'; userIds: SbUserId[]; metrics: ProgressMetric[] }
  | { kind: 'begin' | 'advance' | 'complete' | 'checked' }
)

/**
 * Stands in for the database the title progress models work against: the `title_progress_state`
 * row, the users a derivation goes through, and a log of every write that has committed. A
 * transaction's writes only survive if its callback resolves, and any step can be made to fail.
 */
class FakeTitleProgressDb {
  /** Every write that has committed, in order. */
  readonly commits: Commit[] = []
  /** The run that writes are logged as made in. */
  run = 0
  /** The step to fail, and which of its calls in the current run to fail, until it has failed. */
  failure: { step: string; call: number } | undefined
  /** How many times each step has been called in the current run. */
  calls = new Map<string, number>()

  constructor(
    /** Stands in for the `title_progress_state` row. */
    public stored: TitleProgressState,
    /** The batches `getUserIdsAfter` serves, in order. */
    private readonly userBatches: ReadonlyArray<SbUserId[]>,
  ) {}

  /** Starts a new run: writes are logged as made in it, and calls are counted from 0 again. */
  startRun(): void {
    this.run += 1
    this.calls = new Map()
  }

  /** Makes the mocked models read and write this database. */
  install(): void {
    asMockedFunction(transact).mockImplementation(async (next: any) => {
      const before = copyState(this.stored)
      const committed = this.commits.length
      try {
        return await next({ query: vi.fn() })
      } catch (err) {
        this.stored = before
        this.commits.length = committed
        throw err
      }
    })

    // These mirror the statements in title-models.ts.
    asMockedFunction(takeOverTitleProgress).mockImplementation(async (_client, version) => {
      this.maybeFail('takeOverTitleProgress')
      this.stored = takeOver(this.stored, version)
      return copyState(this.stored)
    })
    asMockedFunction(beginHistoryDerivation).mockImplementation(async (_client, version) => {
      this.maybeFail('beginHistoryDerivation')
      this.stored.derivation = { version, throughUserId: undefined }
      this.stored.catalogCheckPending = true
      this.commits.push({ run: this.run, kind: 'begin' })
    })
    asMockedFunction(advanceHistoryDerivation).mockImplementation(
      async (_client, version, throughUserId) => {
        this.maybeFail('advanceHistoryDerivation')
        if (this.stored.derivation?.version !== version) {
          throw new Error(`no derivation toward version ${version} is going on`)
        }
        this.stored.derivation.throughUserId = throughUserId
        this.commits.push({ run: this.run, kind: 'advance' })
      },
    )
    asMockedFunction(completeHistoryDerivation).mockImplementation(async (_client, version) => {
      this.maybeFail('completeHistoryDerivation')
      if (this.stored.derivation?.version !== version) {
        throw new Error(`no derivation toward version ${version} is going on`)
      }
      this.stored.historyVersion = version
      this.stored.derivation = undefined
      this.commits.push({ run: this.run, kind: 'complete' })
    })
    asMockedFunction(setCatalogChecked).mockImplementation(async (_client, catalogHash) => {
      this.maybeFail('setCatalogChecked')
      this.stored.catalogHash = catalogHash
      this.stored.catalogCheckPending = false
      this.commits.push({ run: this.run, kind: 'checked' })
    })

    asMockedFunction(countTextMessagesByUser).mockImplementation(async () => {
      this.maybeFail('countTextMessagesByUser')
      return new Map()
    })
    asMockedFunction(getUserIdsAfter).mockImplementation(
      async (_client, afterUserId) =>
        this.userBatches.find(batch => afterUserId === undefined || batch[0] > afterUserId) ?? [],
    )
    asMockedFunction(deriveProgressBatchFromHistory).mockImplementation(
      async (_client, { metrics, userIds }) => {
        this.maybeFail('deriveProgressBatchFromHistory')
        this.commits.push({
          run: this.run,
          kind: 'derive',
          userIds: [...userIds],
          metrics: [...metrics],
        })
      },
    )
    asMockedFunction(getProgressBatch).mockImplementation(async (_client, afterUserId) => {
      this.maybeFail('getProgressBatch')
      return afterUserId === undefined ? [{ userId: user1, progress: { gamesPlayed: 10 } }] : []
    })
    asMockedFunction(insertEarnedTitles).mockImplementation(async (client, titles) => {
      this.maybeFail('insertEarnedTitles')
      return await insertEverything(client, titles)
    })
  }

  /** Fails the current call to `step` if it is the one `failure` names. */
  private maybeFail(step: string) {
    const call = (this.calls.get(step) ?? 0) + 1
    this.calls.set(step, call)
    if (this.failure?.step === step && this.failure.call === call) {
      this.failure = undefined
      throw new Error(`${step} failed`)
    }
  }
}

describe('server/lib/titles/title-progress-service', () => {
  let notificationService: {
    addNotification: ReturnType<typeof vi.fn>
    addNotificationForUsers: ReturnType<typeof vi.fn>
  }
  let seasonsService: { getSeasonForDate: ReturnType<typeof vi.fn> }
  let service: TitleProgressService

  /** Constructs a service the way a server that is starting does. */
  function startServer(): TitleProgressService {
    return new TitleProgressService(
      notificationService as unknown as NotificationService,
      seasonsService as unknown as MatchmakingSeasonsService,
    )
  }

  beforeEach(() => {
    vi.resetAllMocks()
    testBuild.version = undefined
    notificationService = {
      addNotification: vi.fn().mockResolvedValue(undefined),
      addNotificationForUsers: vi.fn().mockResolvedValue(undefined),
    }
    seasonsService = { getSeasonForDate: vi.fn().mockResolvedValue([SEASON, undefined]) }
    service = startServer()

    asMockedFunction(recordProgressObservations).mockResolvedValue([])
    asMockedFunction(insertEarnedTitles).mockImplementation(insertEverything)
  })

  describe('recordGameResultsInTransaction', () => {
    const START = new Date(Number(SEASON.startDate) + 24 * 60 * 60 * 1000)
    const FRAMES = 10_000

    const change: ProgressChange = {
      userId: user1,
      before: { raceWinsP: 24 },
      after: { raceWinsP: 25 },
      changed: ['raceWinsP'],
    }

    const rated = {
      matchmakingType: MatchmakingType.Match1v1,
      points: 7600,
      lifetimeGames: 1,
      changeDate: START,
    }

    function gameResults(
      players: GameResultsForProgress['players'] = [
        {
          userId: user1,
          result: 'win',
          lifetimeRecord: { selectedRace: 'p', result: 'win' },
          leagueWins: 0,
        },
      ],
    ): GameResultsForProgress {
      return {
        gameId: 'some-game',
        gameType: GameType.OneVsOne,
        gameStartTime: START,
        gameLengthMs: 20 * 60 * 1000,
        appliedAt: new Date(Number(START) + 60 * 60 * 1000),
        assignedMatchup: null,
        season: SEASON,
        seasonEnd: undefined,
        players,
      }
    }

    beforeEach(() => {
      asMockedFunction(getTimeEvidenceForGame).mockResolvedValue(
        new Map([
          [user1, { relayReportFrame: FRAMES, departureTime: null }],
          [user2, { relayReportFrame: FRAMES, departureTime: null }],
          [user3, { relayReportFrame: FRAMES, departureTime: null }],
        ]),
      )
      asMockedFunction(countSeasonsPlayedByUsers).mockResolvedValue(new Map())
    })

    test('records inside a savepoint and returns what was inserted', async () => {
      const client = { query: vi.fn() }
      const unlocks = new Map<SbUserId, TitleId[]>([[user1, ['additionalPylons']]])
      asMockedFunction(recordProgressObservations).mockResolvedValue([change])
      asMockedFunction(insertEarnedTitles).mockResolvedValue(unlocks)

      const result = await service.recordGameResultsInTransaction(client as any, gameResults())

      expect(result).toBe(unlocks)
      expect(client.query.mock.calls.map(c => c[0])).toEqual([
        'SAVEPOINT title_progress',
        'RELEASE SAVEPOINT title_progress',
      ])
      expect(getTimeEvidenceForGame).toHaveBeenCalledWith(client, 'some-game')
      expect(recordProgressObservations).toHaveBeenCalledWith(
        client,
        new Map([[user1, { msPlayed: FRAMES * MS_PER_GAME_FRAME, gamesPlayed: 1, raceWinsP: 1 }]]),
      )
    })

    test('asks to insert exactly the titles newly earned by the change', async () => {
      const client = { query: vi.fn() }
      asMockedFunction(recordProgressObservations).mockResolvedValue([
        change,
        {
          // Already met before the change, so not newly earned.
          userId: user2,
          before: { raceWinsP: 25 },
          after: { raceWinsP: 26 },
          changed: ['raceWinsP'],
        },
        {
          // Crosses two tiers at once.
          userId: user3,
          before: { gamesPlayed: 0 },
          after: { gamesPlayed: 10 },
          changed: ['gamesPlayed'],
        },
      ])

      await service.recordGameResultsInTransaction(client as any, gameResults())

      expect(insertEarnedTitles).toHaveBeenCalledWith(client, [
        { userId: user1, titleId: 'additionalPylons' },
        { userId: user3, titleId: 'freshMeat' },
        { userId: user3, titleId: 'established' },
      ])
    })

    test('bounds the time of a player with no relay frame by their earlier departure', async () => {
      const client = { query: vi.fn() }
      asMockedFunction(getTimeEvidenceForGame).mockResolvedValue(
        new Map([
          [user1, { relayReportFrame: null, departureTime: new Date(Number(START) + 90_000) }],
        ]),
      )

      await service.recordGameResultsInTransaction(client as any, gameResults())

      expect(recordProgressObservations).toHaveBeenCalledWith(
        client,
        new Map([[user1, { msPlayed: 90_000, gamesPlayed: 1, raceWinsP: 1 }]]),
      )
    })

    test('counts seasons played once, for every player whose first game of the season it was', async () => {
      const client = { query: vi.fn() }
      asMockedFunction(countSeasonsPlayedByUsers).mockResolvedValue(
        new Map([
          [user1, 3],
          [user3, 1],
        ]),
      )

      await service.recordGameResultsInTransaction(
        client as any,
        gameResults([
          {
            userId: user1,
            result: 'win',
            rated: { ...rated, outcome: 'win', firstGameOfSeason: true },
            leagueWins: 0,
          },
          {
            userId: user2,
            result: 'loss',
            rated: { ...rated, outcome: 'loss', firstGameOfSeason: false },
            leagueWins: 0,
          },
          {
            userId: user3,
            result: 'loss',
            rated: { ...rated, outcome: 'loss', firstGameOfSeason: true },
            leagueWins: 0,
          },
        ]),
      )

      expect(countSeasonsPlayedByUsers).toHaveBeenCalledExactlyOnceWith(client, [user1, user3])
      const observations = asMockedFunction(recordProgressObservations).mock.calls[0][1]
      expect(observations.get(user1)).toHaveProperty('rankedSeasons', 3)
      expect(observations.get(user2)).not.toHaveProperty('rankedSeasons')
      expect(observations.get(user3)).toHaveProperty('rankedSeasons', 1)
    })

    test("doesn't count seasons played when it's no player's first game of the season", async () => {
      const client = { query: vi.fn() }

      await service.recordGameResultsInTransaction(
        client as any,
        gameResults([
          {
            userId: user1,
            result: 'win',
            rated: { ...rated, outcome: 'win', firstGameOfSeason: false },
            leagueWins: 0,
          },
        ]),
      )

      expect(countSeasonsPlayedByUsers).not.toHaveBeenCalled()
      expect(recordProgressObservations).toHaveBeenCalled()
    })

    test('rolls back to the savepoint, does not throw, and unlocks nothing when recording fails', async () => {
      const client = { query: vi.fn() }
      asMockedFunction(recordProgressObservations).mockRejectedValue(new Error('db is on fire'))

      const result = await service.recordGameResultsInTransaction(client as any, gameResults())

      expect(result.size).toBe(0)
      expect(client.query.mock.calls.map(c => c[0])).toEqual([
        'SAVEPOINT title_progress',
        'ROLLBACK TO SAVEPOINT title_progress',
      ])
      expect(logger.error).toHaveBeenCalled()
    })

    test('rolls back to the savepoint, does not throw, and unlocks nothing when reading the time evidence fails', async () => {
      const client = { query: vi.fn() }
      asMockedFunction(getTimeEvidenceForGame).mockRejectedValue(new Error('db is on fire'))

      const result = await service.recordGameResultsInTransaction(client as any, gameResults())

      expect(result.size).toBe(0)
      expect(client.query.mock.calls.map(c => c[0])).toEqual([
        'SAVEPOINT title_progress',
        'ROLLBACK TO SAVEPOINT title_progress',
      ])
      expect(recordProgressObservations).not.toHaveBeenCalled()
      expect(logger.error).toHaveBeenCalled()
    })

    test('rolls back to the savepoint, does not throw, and unlocks nothing when counting seasons fails', async () => {
      const client = { query: vi.fn() }
      asMockedFunction(countSeasonsPlayedByUsers).mockRejectedValue(new Error('db is on fire'))

      const result = await service.recordGameResultsInTransaction(
        client as any,
        gameResults([
          {
            userId: user1,
            result: 'win',
            rated: { ...rated, outcome: 'win', firstGameOfSeason: true },
            leagueWins: 0,
          },
        ]),
      )

      expect(result.size).toBe(0)
      expect(client.query.mock.calls.map(c => c[0])).toEqual([
        'SAVEPOINT title_progress',
        'ROLLBACK TO SAVEPOINT title_progress',
      ])
      expect(recordProgressObservations).not.toHaveBeenCalled()
      expect(logger.error).toHaveBeenCalled()
    })

    test("stores each player's credited time inside the savepoint", async () => {
      const client = { query: vi.fn() }

      await service.recordGameResultsInTransaction(client as any, {
        ...gameResults([
          { userId: user1, result: 'win', leagueWins: 0 },
          { userId: user4, result: 'loss', leagueWins: 0 },
        ]),
        // With no known length, a player the relay recorded no frame for has no known time.
        gameLengthMs: 0,
      })

      expect(setCreditedPlayTimes).toHaveBeenCalledExactlyOnceWith(
        client,
        'some-game',
        new Map([
          [user1, FRAMES * MS_PER_GAME_FRAME],
          [user4, 0],
        ]),
      )
      const [savepointAt, releaseAt] = client.query.mock.invocationCallOrder
      const storedAt = asMockedFunction(setCreditedPlayTimes).mock.invocationCallOrder[0]
      expect(storedAt).toBeGreaterThan(savepointAt)
      expect(storedAt).toBeLessThan(releaseAt)
    })

    test('rolls back to the savepoint, does not throw, and unlocks nothing when storing the credited times fails', async () => {
      const client = { query: vi.fn() }
      asMockedFunction(setCreditedPlayTimes).mockRejectedValue(new Error('db is on fire'))

      const result = await service.recordGameResultsInTransaction(client as any, gameResults())

      expect(result.size).toBe(0)
      expect(client.query.mock.calls.map(c => c[0])).toEqual([
        'SAVEPOINT title_progress',
        'ROLLBACK TO SAVEPOINT title_progress',
      ])
      expect(recordProgressObservations).not.toHaveBeenCalled()
      expect(insertEarnedTitles).not.toHaveBeenCalled()
      expect(logger.error).toHaveBeenCalled()
    })

    test('does nothing when no player counts', async () => {
      const client = { query: vi.fn() }

      const result = await service.recordGameResultsInTransaction(client as any, gameResults([]))

      expect(result.size).toBe(0)
      expect(client.query).not.toHaveBeenCalled()
      expect(getTimeEvidenceForGame).not.toHaveBeenCalled()
      expect(recordProgressObservations).not.toHaveBeenCalled()
    })

    test('records nothing, inside the savepoint, when the results give no progress', async () => {
      const client = { query: vi.fn() }

      const result = await service.recordGameResultsInTransaction(
        client as any,
        gameResults([{ userId: user1, result: 'unknown', leagueWins: 0 }]),
      )

      expect(result.size).toBe(0)
      expect(client.query.mock.calls.map(c => c[0])).toEqual([
        'SAVEPOINT title_progress',
        'RELEASE SAVEPOINT title_progress',
      ])
    })
  })

  describe('announceUnlocks', () => {
    test('sends one notification per user', () => {
      service.announceUnlocks(
        new Map<SbUserId, TitleId[]>([
          [user1, ['freshMeat', 'established']],
          [user2, ['dabbler']],
        ]),
      )

      expect(notificationService.addNotification).toHaveBeenCalledTimes(2)
      expect(notificationService.addNotification).toHaveBeenCalledWith({
        userId: user1,
        data: { type: NotificationType.TitleUnlocked, titleIds: ['freshMeat', 'established'] },
      })
      expect(notificationService.addNotification).toHaveBeenCalledWith({
        userId: user2,
        data: { type: NotificationType.TitleUnlocked, titleIds: ['dabbler'] },
      })
    })

    test('does not throw when a notification fails', async () => {
      notificationService.addNotification.mockRejectedValue(new Error('nope'))

      expect(() => service.announceUnlocks(new Map([[user1, ['freshMeat']]]))).not.toThrow()
      // Lets the rejection handler run, which would surface as an unhandled rejection if missing.
      await new Promise(resolve => setTimeout(resolve, 0))
      expect(notificationService.addNotification).toHaveBeenCalledTimes(1)
    })
  })

  describe('queueProgress and flushQueuedProgress', () => {
    test("combines a user's queued observations into one recording", async () => {
      service.queueProgress(user1, { chatMessages: 1 })
      service.queueProgress(user1, { chatMessages: 1 })
      service.queueProgress(user2, { chatMessages: 1 })

      await service.flushQueuedProgress()

      expect(recordProgressObservations).toHaveBeenCalledTimes(1)
      const observations = asMockedFunction(recordProgressObservations).mock.calls[0][1]
      expect(new Map(observations)).toEqual(
        new Map([
          [user1, { chatMessages: 2 }],
          [user2, { chatMessages: 1 }],
        ]),
      )
    })

    test('records nothing on a second flush', async () => {
      service.queueProgress(user1, { chatMessages: 1 })
      await service.flushQueuedProgress()
      asMockedFunction(recordProgressObservations).mockClear()

      await service.flushQueuedProgress()

      expect(recordProgressObservations).not.toHaveBeenCalled()
    })

    test('announces titles the queued progress unlocked', async () => {
      asMockedFunction(recordProgressObservations).mockResolvedValue([
        {
          userId: user1,
          before: { chatMessages: 999 },
          after: { chatMessages: 1000 },
          changed: ['chatMessages'],
        },
      ])
      service.queueProgress(user1, { chatMessages: 1 })

      await service.flushQueuedProgress()

      expect(notificationService.addNotification).toHaveBeenCalledWith({
        userId: user1,
        data: { type: NotificationType.TitleUnlocked, titleIds: ['keyboardWarrior'] },
      })
    })

    test('does not throw or requeue when recording fails', async () => {
      asMockedFunction(recordProgressObservations).mockRejectedValueOnce(new Error('nope'))
      service.queueProgress(user1, { chatMessages: 1 })

      await expect(service.flushQueuedProgress()).resolves.toBeUndefined()
      asMockedFunction(recordProgressObservations).mockClear()
      await service.flushQueuedProgress()

      expect(recordProgressObservations).not.toHaveBeenCalled()
    })
  })

  describe('initialize', () => {
    test('takes over title progress for this version and does nothing else', async () => {
      // Owes both a derivation and a catalog check, which are left to `bringUpToDate`.
      asMockedFunction(takeOverTitleProgress).mockResolvedValue({
        historyVersion: 0,
        derivation: undefined,
        catalogCheckPending: true,
        catalogHash: undefined,
      })

      await service.initialize()

      expect(takeOverTitleProgress).toHaveBeenCalledExactlyOnceWith(
        expect.anything(),
        PROGRESS_HISTORY_VERSION,
      )
      expect(beginHistoryDerivation).not.toHaveBeenCalled()
      expect(getUserIdsAfter).not.toHaveBeenCalled()
      expect(deriveProgressBatchFromHistory).not.toHaveBeenCalled()
      expect(advanceHistoryDerivation).not.toHaveBeenCalled()
      expect(completeHistoryDerivation).not.toHaveBeenCalled()
      expect(getProgressBatch).not.toHaveBeenCalled()
      expect(setCatalogChecked).not.toHaveBeenCalled()
    })

    test('rejects when taking over fails', async () => {
      asMockedFunction(takeOverTitleProgress).mockRejectedValue(new Error('db is on fire'))

      await expect(service.initialize()).rejects.toThrow('db is on fire')
    })
  })

  describe('bringUpToDate', () => {
    function mockBatches(...batches: Array<Array<{ userId: SbUserId; progress: ProgressValues }>>) {
      const mock = asMockedFunction(getProgressBatch)
      for (const batch of batches) {
        mock.mockResolvedValueOnce(batch)
      }
      mock.mockResolvedValue([])
    }

    /** Makes `takeOverTitleProgress` act on a database that holds this state. */
    function mockState(
      historyVersion: number,
      catalogHash: string | undefined,
      rest: Partial<Pick<TitleProgressState, 'derivation' | 'catalogCheckPending'>> = {},
    ) {
      const stored: TitleProgressState = {
        historyVersion,
        derivation: undefined,
        catalogCheckPending: false,
        catalogHash,
        ...rest,
      }
      asMockedFunction(takeOverTitleProgress).mockImplementation(async (_client, version) =>
        takeOver(stored, version),
      )
    }

    /** Makes a derivation from history find `users` (and nothing else about them). */
    function mockHistory(...userBatches: SbUserId[][]) {
      asMockedFunction(countTextMessagesByUser).mockResolvedValue(new Map())
      for (const batch of userBatches) {
        asMockedFunction(getUserIdsAfter).mockResolvedValueOnce(batch)
      }
      asMockedFunction(getUserIdsAfter).mockResolvedValue([])
      asMockedFunction(lockUserProgress).mockImplementation(async (_client, userIds) => {
        return new Map(userIds.map(id => [id, {}]))
      })
      asMockedFunction(getLifetimeRaceRecordsInUserRange).mockResolvedValue([])
      asMockedFunction(getRatedWinsInUserRange).mockResolvedValue([])
      asMockedFunction(countSeasonsPlayedByUsers).mockResolvedValue(new Map())
      asMockedFunction(getLeagueWinsInUserRange).mockResolvedValue(new Map())
      asMockedFunction(getPlayedGameHistoryPage).mockResolvedValue([])
      asMockedFunction(getRatingChangeHistoryPage).mockResolvedValue([])
    }

    beforeEach(() => {
      asMockedFunction(getRecordedTitleIds).mockResolvedValue(new Map())
      mockBatches()
      mockHistory()
    })

    test('does nothing when the history version and catalog hash are both current', async () => {
      mockState(PROGRESS_HISTORY_VERSION, getCatalogHash())

      await service.bringUpToDate()

      expect(getUserIdsAfter).not.toHaveBeenCalled()
      expect(lockUserProgress).not.toHaveBeenCalled()
      expect(beginHistoryDerivation).not.toHaveBeenCalled()
      expect(completeHistoryDerivation).not.toHaveBeenCalled()
      expect(getProgressBatch).not.toHaveBeenCalled()
      expect(setCatalogChecked).not.toHaveBeenCalled()
      expect(notificationService.addNotificationForUsers).not.toHaveBeenCalled()
    })

    describe('when the history version differs', () => {
      beforeEach(() => {
        // The catalog hasn't changed, so only the derivation makes a catalog check owed.
        mockState(0, getCatalogHash())
      })

      test('derives every batch of users from history, storing how far it got, then completes', async () => {
        mockHistory([user1, user2], [user3])

        await service.bringUpToDate()

        expect(asMockedFunction(getUserIdsAfter).mock.calls.map(c => c[1])).toEqual([
          undefined,
          user2,
          user3,
        ])
        expect(asMockedFunction(lockUserProgress).mock.calls.map(c => c[1])).toEqual([
          [user1, user2],
          [user3],
        ])
        expect(countTextMessagesByUser).toHaveBeenCalledTimes(1)
        expect(
          asMockedFunction(deriveProgressBatchFromHistory).mock.calls.map(c => c[1].metrics),
        ).toEqual([getMetricsToDerive(0), getMetricsToDerive(0)])
        expect(beginHistoryDerivation).toHaveBeenCalledExactlyOnceWith(
          expect.anything(),
          PROGRESS_HISTORY_VERSION,
        )
        expect(asMockedFunction(beginHistoryDerivation).mock.invocationCallOrder[0]).toBeLessThan(
          asMockedFunction(getUserIdsAfter).mock.invocationCallOrder[0],
        )
        expect(asMockedFunction(advanceHistoryDerivation).mock.calls.map(c => c.slice(1))).toEqual([
          [PROGRESS_HISTORY_VERSION, user2],
          [PROGRESS_HISTORY_VERSION, user3],
        ])
        expect(completeHistoryDerivation).toHaveBeenCalledExactlyOnceWith(
          expect.anything(),
          PROGRESS_HISTORY_VERSION,
        )
        expect(
          asMockedFunction(completeHistoryDerivation).mock.invocationCallOrder[0],
        ).toBeGreaterThan(
          Math.max(...asMockedFunction(advanceHistoryDerivation).mock.invocationCallOrder),
        )
        expect(logger.info).toHaveBeenCalledWith(
          expect.stringMatching(/^Derived the title progress of 3 users from history in \d+ms\b/),
        )
      })

      test('reads history only after the batch is locked', async () => {
        mockHistory([user1, user2])

        await service.bringUpToDate()

        const lockedAt = asMockedFunction(lockUserProgress).mock.invocationCallOrder[0]
        const reads = {
          getLifetimeRaceRecordsInUserRange,
          getRatedWinsInUserRange,
          countSeasonsPlayedByUsers,
          getLeagueWinsInUserRange,
          getPlayedGameHistoryPage,
          getRatingChangeHistoryPage,
        }
        const firstReads = Object.entries(reads).map(([name, read]) => [
          name,
          Math.min(...asMockedFunction(read).mock.invocationCallOrder),
        ])
        // Every read happened (so its first call isn't Infinity), and after the lock.
        expect(firstReads.filter(([, at]) => !(Number(at) > lockedAt && at !== Infinity))).toEqual(
          [],
        )
      })

      test('does not complete the derivation or check the catalog when the derivation fails', async () => {
        mockHistory([user1])
        asMockedFunction(lockUserProgress).mockRejectedValue(new Error('db is on fire'))

        await expect(service.bringUpToDate()).rejects.toThrow('db is on fire')

        expect(advanceHistoryDerivation).not.toHaveBeenCalled()
        expect(completeHistoryDerivation).not.toHaveBeenCalled()
        expect(getProgressBatch).not.toHaveBeenCalled()
        expect(setCatalogChecked).not.toHaveBeenCalled()
      })

      test('checks the catalog after deriving even though its hash is current', async () => {
        mockHistory([user1, user2])
        mockBatches([
          { userId: user1, progress: { gamesPlayed: 10 } },
          { userId: user2, progress: { gamesPlayed: 10 } },
        ])

        await service.bringUpToDate()

        expect(asMockedFunction(getProgressBatch).mock.invocationCallOrder[0]).toBeGreaterThan(
          asMockedFunction(completeHistoryDerivation).mock.invocationCallOrder[0],
        )
        expect(notificationService.addNotificationForUsers).toHaveBeenCalledExactlyOnceWith({
          userIds: [user1, user2],
          data: { type: NotificationType.TitleUnlocked, titleIds: ['freshMeat', 'established'] },
        })
        expect(setCatalogChecked).toHaveBeenCalledWith(expect.anything(), getCatalogHash())
      })

      test('still owes the catalog check after one that failed, without deriving again', async () => {
        mockState(0, undefined)
        mockHistory([user1])
        asMockedFunction(getProgressBatch).mockRejectedValueOnce(new Error('db is on fire'))

        await expect(service.bringUpToDate()).rejects.toThrow('db is on fire')
        expect(deriveProgressBatchFromHistory).toHaveBeenCalledTimes(1)
        expect(completeHistoryDerivation).toHaveBeenCalledExactlyOnceWith(
          expect.anything(),
          PROGRESS_HISTORY_VERSION,
        )
        expect(setCatalogChecked).not.toHaveBeenCalled()

        // The next run, with what the database holds after the first.
        vi.clearAllMocks()
        mockState(PROGRESS_HISTORY_VERSION, undefined, { catalogCheckPending: true })
        mockBatches([{ userId: user1, progress: { gamesPlayed: 10 } }])

        await service.bringUpToDate()

        expect(countTextMessagesByUser).not.toHaveBeenCalled()
        expect(deriveProgressBatchFromHistory).not.toHaveBeenCalled()
        expect(beginHistoryDerivation).not.toHaveBeenCalled()
        expect(completeHistoryDerivation).not.toHaveBeenCalled()
        expect(notificationService.addNotificationForUsers).toHaveBeenCalledExactlyOnceWith({
          userIds: [user1],
          data: { type: NotificationType.TitlesIntroduced, count: 2 },
        })
        expect(setCatalogChecked).toHaveBeenCalledExactlyOnceWith(
          expect.anything(),
          getCatalogHash(),
        )
      })

      test('holds off flushing queued progress until the derivation is done', async () => {
        let releaseUsers!: (userIds: SbUserId[]) => void
        asMockedFunction(getUserIdsAfter).mockReset()
        asMockedFunction(getUserIdsAfter)
          .mockReturnValueOnce(new Promise(resolve => (releaseUsers = resolve)))
          .mockResolvedValue([])

        const bringingUpToDate = service.bringUpToDate()
        await vi.waitFor(() => expect(getUserIdsAfter).toHaveBeenCalled())
        service.queueProgress(user1, { chatMessages: 1 })
        await service.flushQueuedProgress()
        expect(recordProgressObservations).not.toHaveBeenCalled()

        releaseUsers([user1])
        await bringingUpToDate
        await service.flushQueuedProgress()

        expect(recordProgressObservations).toHaveBeenCalledExactlyOnceWith(
          expect.anything(),
          new Map([[user1, { chatMessages: 1 }]]),
        )
      })

      test('flushes queued progress again after a derivation that failed', async () => {
        asMockedFunction(countTextMessagesByUser).mockRejectedValue(new Error('db is on fire'))

        await expect(service.bringUpToDate()).rejects.toThrow()
        service.queueProgress(user1, { chatMessages: 1 })
        await service.flushQueuedProgress()

        expect(recordProgressObservations).toHaveBeenCalledTimes(1)
      })
    })

    test('does not derive history again when only the catalog changed', async () => {
      mockState(PROGRESS_HISTORY_VERSION, 'an older catalog hash')

      await service.bringUpToDate()

      expect(deriveProgressBatchFromHistory).not.toHaveBeenCalled()
      expect(getUserIdsAfter).not.toHaveBeenCalled()
      expect(lockUserProgress).not.toHaveBeenCalled()
      expect(beginHistoryDerivation).not.toHaveBeenCalled()
      expect(completeHistoryDerivation).not.toHaveBeenCalled()
      expect(setCatalogChecked).toHaveBeenCalledWith(expect.anything(), getCatalogHash())
    })

    test('checks the catalog without deriving when a check is still owed after a derivation', async () => {
      mockState(PROGRESS_HISTORY_VERSION, getCatalogHash(), { catalogCheckPending: true })
      mockBatches([{ userId: user1, progress: { gamesPlayed: 10 } }])

      await service.bringUpToDate()

      expect(beginHistoryDerivation).not.toHaveBeenCalled()
      expect(getUserIdsAfter).not.toHaveBeenCalled()
      expect(completeHistoryDerivation).not.toHaveBeenCalled()
      expect(getProgressBatch).toHaveBeenCalled()
      expect(setCatalogChecked).toHaveBeenCalledExactlyOnceWith(expect.anything(), getCatalogHash())
    })

    test('continues an unfinished derivation toward this version after the last user it stored', async () => {
      mockState(0, undefined, {
        derivation: { version: PROGRESS_HISTORY_VERSION, throughUserId: user2 },
        catalogCheckPending: true,
      })
      mockHistory([user3], [user4])

      await service.bringUpToDate()

      expect(beginHistoryDerivation).not.toHaveBeenCalled()
      expect(asMockedFunction(getUserIdsAfter).mock.calls[0][1]).toBe(user2)
      const derives = asMockedFunction(deriveProgressBatchFromHistory).mock
      const advances = asMockedFunction(advanceHistoryDerivation).mock
      expect(derives.calls.map(c => c[1].userIds)).toEqual([[user3], [user4]])
      expect(advances.calls).toEqual([
        [derives.calls[0][0], PROGRESS_HISTORY_VERSION, user3],
        [derives.calls[1][0], PROGRESS_HISTORY_VERSION, user4],
      ])
      expect(derives.invocationCallOrder[0]).toBeLessThan(advances.invocationCallOrder[0])
      expect(advances.invocationCallOrder[0]).toBeLessThan(derives.invocationCallOrder[1])
      expect(derives.invocationCallOrder[1]).toBeLessThan(advances.invocationCallOrder[1])
      expect(completeHistoryDerivation).toHaveBeenCalledExactlyOnceWith(
        expect.anything(),
        PROGRESS_HISTORY_VERSION,
      )
      expect(
        asMockedFunction(completeHistoryDerivation).mock.invocationCallOrder[0],
      ).toBeGreaterThan(advances.invocationCallOrder[1])
      expect(setCatalogChecked).toHaveBeenCalledWith(expect.anything(), getCatalogHash())
    })

    test('starts over from the first user when the unfinished derivation is toward another version', async () => {
      mockState(0, getCatalogHash(), {
        derivation: { version: PROGRESS_HISTORY_VERSION + 1, throughUserId: user2 },
        catalogCheckPending: true,
      })
      mockHistory([user1, user2], [user3])

      await service.bringUpToDate()

      expect(takeOverTitleProgress).toHaveBeenCalledExactlyOnceWith(
        expect.anything(),
        PROGRESS_HISTORY_VERSION,
      )
      expect(beginHistoryDerivation).toHaveBeenCalledExactlyOnceWith(
        expect.anything(),
        PROGRESS_HISTORY_VERSION,
      )
      expect(asMockedFunction(beginHistoryDerivation).mock.invocationCallOrder[0]).toBeLessThan(
        asMockedFunction(getUserIdsAfter).mock.invocationCallOrder[0],
      )
      expect(asMockedFunction(getUserIdsAfter).mock.calls[0][1]).toBeUndefined()
      expect(
        asMockedFunction(deriveProgressBatchFromHistory).mock.calls.map(c => c[1].userIds),
      ).toEqual([[user1, user2], [user3]])
      expect(completeHistoryDerivation).toHaveBeenCalledExactlyOnceWith(
        expect.anything(),
        PROGRESS_HISTORY_VERSION,
      )
    })

    test('does nothing else when the take-over drops an unfinished derivation toward another version and the stored version is current', async () => {
      mockState(PROGRESS_HISTORY_VERSION, getCatalogHash(), {
        derivation: { version: PROGRESS_HISTORY_VERSION + 1, throughUserId: user2 },
      })

      await service.bringUpToDate()

      expect(takeOverTitleProgress).toHaveBeenCalledExactlyOnceWith(
        expect.anything(),
        PROGRESS_HISTORY_VERSION,
      )
      expect(beginHistoryDerivation).not.toHaveBeenCalled()
      expect(getUserIdsAfter).not.toHaveBeenCalled()
      expect(deriveProgressBatchFromHistory).not.toHaveBeenCalled()
      expect(advanceHistoryDerivation).not.toHaveBeenCalled()
      expect(completeHistoryDerivation).not.toHaveBeenCalled()
      expect(getProgressBatch).not.toHaveBeenCalled()
      expect(setCatalogChecked).not.toHaveBeenCalled()
    })

    test("leaves lowering a stored version above this server's to the take-over, deriving nothing", async () => {
      mockState(PROGRESS_HISTORY_VERSION + 1, getCatalogHash())

      await service.bringUpToDate()

      expect(takeOverTitleProgress).toHaveBeenCalledExactlyOnceWith(
        expect.anything(),
        PROGRESS_HISTORY_VERSION,
      )
      expect(beginHistoryDerivation).not.toHaveBeenCalled()
      expect(getUserIdsAfter).not.toHaveBeenCalled()
      expect(deriveProgressBatchFromHistory).not.toHaveBeenCalled()
      expect(advanceHistoryDerivation).not.toHaveBeenCalled()
      expect(completeHistoryDerivation).not.toHaveBeenCalled()
      expect(getProgressBatch).not.toHaveBeenCalled()
      expect(setCatalogChecked).not.toHaveBeenCalled()
    })

    test('shares one run between calls made while it is going on', async () => {
      mockState(0, getCatalogHash())
      let releaseUsers!: (userIds: SbUserId[]) => void
      asMockedFunction(getUserIdsAfter).mockReset()
      asMockedFunction(getUserIdsAfter)
        .mockReturnValueOnce(new Promise(resolve => (releaseUsers = resolve)))
        .mockResolvedValue([])

      const first = service.bringUpToDate()
      await vi.waitFor(() => expect(getUserIdsAfter).toHaveBeenCalled())
      const second = service.bringUpToDate()
      releaseUsers([user1])
      await expect(Promise.all([first, second])).resolves.toEqual([undefined, undefined])

      expect(takeOverTitleProgress).toHaveBeenCalledTimes(1)
      expect(deriveProgressBatchFromHistory).toHaveBeenCalledTimes(1)
      expect(setCatalogChecked).toHaveBeenCalledTimes(1)

      await service.bringUpToDate()

      expect(takeOverTitleProgress).toHaveBeenCalledTimes(2)
    })

    test('counts chat messages only when a metric derived from them is being derived', async () => {
      mockState(0, getCatalogHash())
      mockHistory([user1])
      asMockedFunction(getMetricsToDerive).mockReturnValue(['umsGames'])

      await service.bringUpToDate()

      expect(countTextMessagesByUser).not.toHaveBeenCalled()
      expect(deriveProgressBatchFromHistory).toHaveBeenCalledExactlyOnceWith(
        expect.anything(),
        expect.objectContaining({ metrics: ['umsGames'], userIds: [user1] }),
      )
    })

    describe('the first catalog check', () => {
      beforeEach(() => {
        mockState(0, undefined)
      })

      test('skips titles a user already has a record of', async () => {
        mockBatches([
          { userId: user1, progress: { gamesPlayed: 10 } },
          { userId: user2, progress: { gamesPlayed: 10 } },
        ])
        asMockedFunction(getRecordedTitleIds).mockResolvedValue(
          new Map([[user1, new Set(['established', 'freshMeat'])]]),
        )

        await service.bringUpToDate()

        expect(insertEarnedTitles).toHaveBeenCalledWith(expect.anything(), [
          { userId: user2, titleId: 'freshMeat' },
          { userId: user2, titleId: 'established' },
        ])
      })

      test('notifies with TitlesIntroduced, sharing a call between users with the same count', async () => {
        mockBatches([
          { userId: user1, progress: { gamesPlayed: 1 } },
          { userId: user2, progress: { gamesPlayed: 10 } },
          { userId: user3, progress: { gamesPlayed: 1 } },
          { userId: user4, progress: {} },
        ])

        await service.bringUpToDate()

        expect(notificationService.addNotificationForUsers).toHaveBeenCalledTimes(2)
        expect(notificationService.addNotificationForUsers).toHaveBeenCalledWith({
          userIds: [user1, user3],
          data: { type: NotificationType.TitlesIntroduced, count: 1 },
        })
        expect(notificationService.addNotificationForUsers).toHaveBeenCalledWith({
          userIds: [user2],
          data: { type: NotificationType.TitlesIntroduced, count: 2 },
        })
      })

      test('stores the hash', async () => {
        await service.bringUpToDate()

        expect(setCatalogChecked).toHaveBeenCalledWith(expect.anything(), getCatalogHash())
      })
    })

    describe('a later catalog check', () => {
      beforeEach(() => {
        mockState(PROGRESS_HISTORY_VERSION, 'an older catalog hash')
      })

      test('notifies with TitleUnlocked and stores the hash', async () => {
        mockBatches([
          { userId: user1, progress: { gamesPlayed: 10 } },
          { userId: user2, progress: { gamesPlayed: 10 } },
        ])

        await service.bringUpToDate()

        expect(notificationService.addNotificationForUsers).toHaveBeenCalledTimes(1)
        expect(notificationService.addNotificationForUsers).toHaveBeenCalledWith({
          userIds: [user1, user2],
          data: { type: NotificationType.TitleUnlocked, titleIds: ['freshMeat', 'established'] },
        })
        expect(setCatalogChecked).toHaveBeenCalledWith(expect.anything(), getCatalogHash())
      })

      test('does not notify users who unlocked nothing', async () => {
        mockBatches([{ userId: user1, progress: {} }])

        await service.bringUpToDate()

        expect(notificationService.addNotificationForUsers).not.toHaveBeenCalled()
      })
    })

    describe.each([
      ['a database that has done nothing', undefined],
      // Only `catalogCheckPending` makes a check owed once the derivation has completed.
      ['a database whose catalog check is current but that has derived nothing', getCatalogHash()],
    ])('stopping at any step, from %s', (_, initialCatalogHash) => {
      const ALL_USERS = [1, 2, 3, 4, 5, 6, 7].map(makeSbUserId)
      /** The batches `getUserIdsAfter` serves, in order. */
      const USER_BATCHES = [ALL_USERS.slice(0, 3), ALL_USERS.slice(3, 5), ALL_USERS.slice(5)]

      let db: FakeTitleProgressDb

      beforeEach(() => {
        db = new FakeTitleProgressDb(
          {
            historyVersion: 0,
            derivation: undefined,
            catalogCheckPending: false,
            catalogHash: initialCatalogHash,
          },
          USER_BATCHES,
        )
        db.install()
      })

      /**
       * Starts the server again and runs `bringUpToDate` once, as a run of its own, returning
       * whether both finished.
       */
      async function runOnce(): Promise<boolean> {
        db.startRun()
        try {
          const server = startServer()
          await server.initialize()
          await server.bringUpToDate()
          return true
        } catch {
          return false
        }
      }

      const steps: Array<[step: string, call: number]> = [
        // The first call is made by `initialize`, the second by `bringUpToDate`.
        ['takeOverTitleProgress', 1],
        ['takeOverTitleProgress', 2],
        ['beginHistoryDerivation', 1],
        ['countTextMessagesByUser', 1],
        ...USER_BATCHES.map((_, i): [string, number] => ['deriveProgressBatchFromHistory', i + 1]),
        ...USER_BATCHES.map((_, i): [string, number] => ['advanceHistoryDerivation', i + 1]),
        ['completeHistoryDerivation', 1],
        ['getProgressBatch', 1],
        ['insertEarnedTitles', 1],
        ['setCatalogChecked', 1],
      ]

      test.each(steps)(
        'the next run does exactly what is left when %s fails on call %i',
        async (step, call) => {
          db.failure = { step, call }
          expect(await runOnce()).toBe(false)
          // The failure was reached, so this case tests what it names.
          expect(db.failure).toBeUndefined()

          expect(await runOnce()).toBe(true)

          const derived = db.commits.flatMap(c => (c.kind === 'derive' ? c.userIds : []))
          expect(derived.sort((a, b) => a - b)).toEqual(ALL_USERS)
          expect(db.stored).toEqual({
            historyVersion: PROGRESS_HISTORY_VERSION,
            derivation: undefined,
            catalogCheckPending: false,
            catalogHash: getCatalogHash(),
          })
          const lastDerive = db.commits.findLastIndex(c => c.kind === 'derive')
          const lastChecked = db.commits.findLastIndex(c => c.kind === 'checked')
          expect(lastChecked).toBeGreaterThan(lastDerive)
          expect(db.commits[lastChecked].run).toBe(2)

          const committedBefore = db.commits.length
          expect(await runOnce()).toBe(true)
          expect(db.commits.length).toBe(committedBefore)
          expect(Object.fromEntries(db.calls)).toEqual({ takeOverTitleProgress: 2 })
        },
      )
    })

    describe('switching between server builds', () => {
      const OLDER = 1
      const NEWER = 2
      /**
       * How the metrics these tests use are derived from history. A build only derives (and
       * records) the ones whose version is at most its own.
       */
      const TEST_HISTORY = {
        gamesPlayed: { version: OLDER, source: 'lifetimeRecords' },
        chatMessages: { version: NEWER, source: 'chatMessages' },
      } as const satisfies Partial<MetricHistoryMap>
      const ALL_USERS = [1, 2, 3, 4, 5].map(makeSbUserId)
      /** The batches `getUserIdsAfter` serves, in order. */
      const USER_BATCHES = [ALL_USERS.slice(0, 2), ALL_USERS.slice(2, 4), ALL_USERS.slice(4)]
      /** What the database holds once the newer build has brought everything up to date. */
      const UP_TO_DATE: TitleProgressState = {
        historyVersion: NEWER,
        derivation: undefined,
        catalogCheckPending: false,
        catalogHash: getCatalogHash(),
      }
      /** Interrupts a derivation once it has stored its first batch of users. */
      const AFTER_FIRST_BATCH = { step: 'deriveProgressBatchFromHistory', call: 2 }

      let db: FakeTitleProgressDb
      let actualGetMetricsToDerive: typeof getMetricsToDerive

      /** Returns how the build with history version `version` derives metrics from history. */
      function getBuildHistory(version: number): MetricHistoryMap {
        return Object.fromEntries(
          Object.entries(TEST_HISTORY).filter(([, history]) => history.version <= version),
        ) as MetricHistoryMap
      }

      beforeAll(async () => {
        const actual =
          await vi.importActual<typeof import('./progress-history')>('./progress-history')
        actualGetMetricsToDerive = actual.getMetricsToDerive
      })

      beforeEach(() => {
        db = new FakeTitleProgressDb(
          {
            historyVersion: 0,
            derivation: undefined,
            catalogCheckPending: false,
            catalogHash: undefined,
          },
          USER_BATCHES,
        )
        db.install()
        asMockedFunction(getMetricsToDerive).mockImplementation(storedVersion =>
          actualGetMetricsToDerive(storedVersion, getBuildHistory(PROGRESS_HISTORY_VERSION)),
        )
      })

      /** Starts a server of the build with history version `version`, as a run of its own. */
      async function bootBuild(version: number): Promise<TitleProgressService> {
        testBuild.version = version
        db.startRun()
        const server = startServer()
        await server.initialize()
        return server
      }

      /**
       * Runs `bringUpToDate` on `server`, failing the call `failure` names if one is given, and
       * returns whether it finished. Expects the failure to have been reached.
       */
      async function bringUpToDate(
        server: TitleProgressService,
        failure?: FakeTitleProgressDb['failure'],
      ): Promise<boolean> {
        db.failure = failure
        const finished = await server.bringUpToDate().then(
          () => true,
          () => false,
        )
        expect(db.failure).toBeUndefined()
        return finished
      }

      /** Starts a server of the build with history version `version` and brings it up to date. */
      async function runBuild(version: number): Promise<void> {
        expect(await bringUpToDate(await bootBuild(version))).toBe(true)
      }

      /**
       * Expects run `run` to have derived exactly `metrics` for every user, once each, starting
       * from the first user, followed by a catalog check, leaving everything up to date with the
       * newer build.
       */
      function expectDerivedForEveryUser(run: number, metrics: ProgressMetric[]) {
        expect(db.commits.filter(c => c.run === run && c.kind === 'derive')).toEqual(
          USER_BATCHES.map(userIds => ({ run, kind: 'derive', userIds, metrics })),
        )
        const lastDerive = db.commits.findLastIndex(c => c.kind === 'derive')
        const lastChecked = db.commits.findLastIndex(c => c.kind === 'checked')
        expect(lastChecked).toBeGreaterThan(lastDerive)
        expect(db.commits[lastChecked].run).toBe(run)
        expect(db.stored).toEqual(UP_TO_DATE)
      }

      test.each<
        [description: string, olderRun: { failure: FakeTitleProgressDb['failure'] } | undefined]
      >([
        ['is replaced before it runs bringUpToDate', undefined],
        ['finishes bringUpToDate', { failure: undefined }],
        // The first call is made by `initialize`.
        [
          'fails at takeOverTitleProgress in bringUpToDate',
          { failure: { step: 'takeOverTitleProgress', call: 2 } },
        ],
      ])(
        'the newer build derives its newer metric again after an older build that %s',
        async (_, olderRun) => {
          await runBuild(NEWER)
          expect(db.stored).toEqual(UP_TO_DATE)

          const olderServer = await bootBuild(OLDER)
          expect(db.stored).toEqual({ ...UP_TO_DATE, historyVersion: OLDER })
          const olderFinished =
            olderRun !== undefined && (await bringUpToDate(olderServer, olderRun.failure))
          expect(olderFinished).toBe(olderRun !== undefined && !olderRun.failure)
          expect(db.commits.filter(c => c.run === 2)).toEqual([])
          // The take-over is the only step the older build reaches, so the cases above fail it at
          // every step it reaches.
          expect(Object.fromEntries(db.calls)).toEqual({ takeOverTitleProgress: olderRun ? 2 : 1 })

          await runBuild(NEWER)
          expectDerivedForEveryUser(3, ['chatMessages'])
        },
      )

      test('a build that restarts after bringing everything up to date derives nothing again', async () => {
        await runBuild(NEWER)
        expectDerivedForEveryUser(1, ['gamesPlayed', 'chatMessages'])

        await runBuild(NEWER)

        expect(db.commits.filter(c => c.run === 2)).toEqual([])
        expect(db.stored).toEqual(UP_TO_DATE)
      })

      test.each<[description: string, olderRuns: boolean, metrics: ProgressMetric[]]>([
        ['finishes bringUpToDate', true, ['chatMessages']],
        ['is replaced before it runs bringUpToDate', false, ['gamesPlayed', 'chatMessages']],
      ])(
        'the newer build derives from the first user again after its interrupted derivation was dropped by an older build that %s',
        async (_, olderRuns, metrics) => {
          expect(await bringUpToDate(await bootBuild(NEWER), AFTER_FIRST_BATCH)).toBe(false)
          expect(db.stored.derivation).toEqual({ version: NEWER, throughUserId: ALL_USERS[1] })

          const olderServer = await bootBuild(OLDER)
          const olderFinished = olderRuns && (await bringUpToDate(olderServer))
          expect(olderFinished).toBe(olderRuns)

          await runBuild(NEWER)
          expectDerivedForEveryUser(3, metrics)
        },
      )

      test("the newer build derives every metric from the first user after an older build's derivation was interrupted", async () => {
        expect(await bringUpToDate(await bootBuild(OLDER), AFTER_FIRST_BATCH)).toBe(false)
        expect(db.stored.derivation).toEqual({ version: OLDER, throughUserId: ALL_USERS[1] })

        await runBuild(NEWER)

        expectDerivedForEveryUser(2, ['gamesPlayed', 'chatMessages'])
      })
    })
  })
})
