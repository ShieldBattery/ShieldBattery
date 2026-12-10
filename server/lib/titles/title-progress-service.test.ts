import { beforeEach, describe, expect, test, vi } from 'vitest'
import { GameType } from '../../../common/games/game-type'
import { MS_PER_GAME_FRAME } from '../../../common/games/replay-timestamp'
import { makeSeasonId, MatchmakingSeason, MatchmakingType } from '../../../common/matchmaking'
import { NotificationType } from '../../../common/notifications'
import { ProgressValues } from '../../../common/progress'
import { asMockedFunction } from '../../../common/testing/mocks'
import { TitleId } from '../../../common/titles'
import { makeSbUserId, SbUserId } from '../../../common/users/sb-user-id'
import { countTextMessagesByUser } from '../chat/chat-models'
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
  PROGRESS_HISTORY_VERSION,
} from './progress-history'
import {
  getProgressBatch,
  lockUserProgress,
  ProgressChange,
  recordProgressObservations,
  replaceUserProgress,
} from './progress-models'
import {
  getRecordedTitleIds,
  getTitleProgressState,
  insertEarnedTitles,
  setCatalogCheckHash,
  setProgressHistoryVersion,
} from './title-models'
import { getCatalogCheckHash, TitleProgressService } from './title-progress-service'

vi.mock('./progress-models', () => ({
  getProgressBatch: vi.fn(),
  lockUserProgress: vi.fn(),
  recordProgressObservations: vi.fn(),
  replaceUserProgress: vi.fn(),
}))

// Runs the real derivation (against the mocked models below), so its calls can be inspected.
vi.mock('./progress-history', async importOriginal => {
  const actual = await importOriginal<typeof import('./progress-history')>()
  return {
    ...actual,
    deriveProgressBatchFromHistory: vi.fn(actual.deriveProgressBatchFromHistory),
  }
})

vi.mock('./title-models', () => ({
  getRecordedTitleIds: vi.fn(),
  getTitleProgressState: vi.fn(),
  insertEarnedTitles: vi.fn(),
  setCatalogCheckHash: vi.fn(),
  setProgressHistoryVersion: vi.fn(),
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

describe('server/lib/titles/title-progress-service', () => {
  let notificationService: {
    addNotification: ReturnType<typeof vi.fn>
    addNotificationForUsers: ReturnType<typeof vi.fn>
  }
  let seasonsService: { getSeasonForDate: ReturnType<typeof vi.fn> }
  let service: TitleProgressService

  beforeEach(() => {
    vi.resetAllMocks()
    notificationService = {
      addNotification: vi.fn().mockResolvedValue(undefined),
      addNotificationForUsers: vi.fn().mockResolvedValue(undefined),
    }
    seasonsService = { getSeasonForDate: vi.fn().mockResolvedValue([SEASON, undefined]) }
    service = new TitleProgressService(
      notificationService as unknown as NotificationService,
      seasonsService as unknown as MatchmakingSeasonsService,
    )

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

  describe('bringUpToDate', () => {
    function mockBatches(...batches: Array<Array<{ userId: SbUserId; progress: ProgressValues }>>) {
      const mock = asMockedFunction(getProgressBatch)
      for (const batch of batches) {
        mock.mockResolvedValueOnce(batch)
      }
      mock.mockResolvedValue([])
    }

    function mockState(historyVersion: number, catalogCheckHash: string | undefined) {
      asMockedFunction(getTitleProgressState).mockResolvedValue({
        historyVersion,
        catalogCheckHash,
      })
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
      mockState(PROGRESS_HISTORY_VERSION, getCatalogCheckHash())

      await service.bringUpToDate()

      expect(getUserIdsAfter).not.toHaveBeenCalled()
      expect(lockUserProgress).not.toHaveBeenCalled()
      expect(setProgressHistoryVersion).not.toHaveBeenCalled()
      expect(getProgressBatch).not.toHaveBeenCalled()
      expect(setCatalogCheckHash).not.toHaveBeenCalled()
      expect(notificationService.addNotificationForUsers).not.toHaveBeenCalled()
    })

    describe('when the history version differs', () => {
      beforeEach(() => {
        mockState(0, 'a hash from before the derivation')
      })

      test('derives every batch of users from history, then stores the version', async () => {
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
        expect(setProgressHistoryVersion).toHaveBeenCalledExactlyOnceWith(
          expect.anything(),
          PROGRESS_HISTORY_VERSION,
        )
        expect(
          asMockedFunction(setProgressHistoryVersion).mock.invocationCallOrder[0],
        ).toBeGreaterThan(
          Math.max(...asMockedFunction(replaceUserProgress).mock.invocationCallOrder),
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

      test('does not store the version or check the catalog when the derivation fails', async () => {
        mockHistory([user1])
        asMockedFunction(lockUserProgress).mockRejectedValue(new Error('db is on fire'))

        await expect(service.bringUpToDate()).rejects.toThrow('db is on fire')

        expect(setProgressHistoryVersion).not.toHaveBeenCalled()
        expect(getProgressBatch).not.toHaveBeenCalled()
        expect(setCatalogCheckHash).not.toHaveBeenCalled()
      })

      test('checks the catalog after deriving, then stores the hash', async () => {
        mockHistory([user1, user2])
        mockBatches([
          { userId: user1, progress: { gamesPlayed: 10 } },
          { userId: user2, progress: { gamesPlayed: 10 } },
        ])

        await service.bringUpToDate()

        expect(asMockedFunction(getProgressBatch).mock.invocationCallOrder[0]).toBeGreaterThan(
          asMockedFunction(setProgressHistoryVersion).mock.invocationCallOrder[0],
        )
        expect(notificationService.addNotificationForUsers).toHaveBeenCalledExactlyOnceWith({
          userIds: [user1, user2],
          data: { type: NotificationType.TitleUnlocked, titleIds: ['freshMeat', 'established'] },
        })
        expect(setCatalogCheckHash).toHaveBeenCalledWith(expect.anything(), getCatalogCheckHash())
      })

      test('still owes the catalog check after one that failed, without deriving again', async () => {
        mockState(0, undefined)
        mockHistory([user1])
        asMockedFunction(getProgressBatch).mockRejectedValueOnce(new Error('db is on fire'))

        await expect(service.bringUpToDate()).rejects.toThrow('db is on fire')
        expect(deriveProgressBatchFromHistory).toHaveBeenCalledTimes(1)
        expect(setProgressHistoryVersion).toHaveBeenCalledExactlyOnceWith(
          expect.anything(),
          PROGRESS_HISTORY_VERSION,
        )
        expect(setCatalogCheckHash).not.toHaveBeenCalled()

        // The next run, with what the database holds after the first.
        vi.clearAllMocks()
        mockState(PROGRESS_HISTORY_VERSION, undefined)
        mockBatches([{ userId: user1, progress: { gamesPlayed: 10 } }])

        await service.bringUpToDate()

        expect(countTextMessagesByUser).not.toHaveBeenCalled()
        expect(deriveProgressBatchFromHistory).not.toHaveBeenCalled()
        expect(setProgressHistoryVersion).not.toHaveBeenCalled()
        expect(notificationService.addNotificationForUsers).toHaveBeenCalledExactlyOnceWith({
          userIds: [user1],
          data: { type: NotificationType.TitlesIntroduced, count: 2 },
        })
        expect(setCatalogCheckHash).toHaveBeenCalledExactlyOnceWith(
          expect.anything(),
          getCatalogCheckHash(),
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
      expect(setProgressHistoryVersion).not.toHaveBeenCalled()
      expect(setCatalogCheckHash).toHaveBeenCalledWith(expect.anything(), getCatalogCheckHash())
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

        expect(setCatalogCheckHash).toHaveBeenCalledWith(expect.anything(), getCatalogCheckHash())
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
        expect(setCatalogCheckHash).toHaveBeenCalledWith(expect.anything(), getCatalogCheckHash())
      })

      test('does not notify users who unlocked nothing', async () => {
        mockBatches([{ userId: user1, progress: {} }])

        await service.bringUpToDate()

        expect(notificationService.addNotificationForUsers).not.toHaveBeenCalled()
      })
    })
  })
})
