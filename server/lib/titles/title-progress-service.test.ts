import { beforeEach, describe, expect, test, vi } from 'vitest'
import { makeSeasonId, MatchmakingSeason, MatchmakingType } from '../../../common/matchmaking'
import { NotificationType } from '../../../common/notifications'
import { ProgressValues } from '../../../common/progress'
import { asMockedFunction } from '../../../common/testing/mocks'
import { TitleDivision, TitleId } from '../../../common/titles'
import { makeSbUserId, SbUserId } from '../../../common/users/sb-user-id'
import { MatchmakingSeasonsService } from '../matchmaking/matchmaking-seasons'
import { getRatingChangesOfUsersAfter } from '../matchmaking/models'
import NotificationService from '../notifications/notification-service'
import { getProgressBatch, ProgressChange, recordProgressObservations } from './progress-models'
import {
  getRecordedTitleIds,
  getSweptCatalogHash,
  insertEarnedTitles,
  setSweptCatalogHash,
} from './title-models'
import { getCatalogHash, TitleProgressService } from './title-progress-service'

vi.mock('./progress-models', () => ({
  getProgressBatch: vi.fn(),
  recordProgressObservations: vi.fn(),
}))

vi.mock('./title-models', () => ({
  getRecordedTitleIds: vi.fn(),
  getSweptCatalogHash: vi.fn(),
  insertEarnedTitles: vi.fn(),
  setSweptCatalogHash: vi.fn(),
}))

vi.mock('../matchmaking/models', () => ({
  getRatingChangesOfUsersAfter: vi.fn(),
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

  describe('recordProgressInTransaction', () => {
    const change: ProgressChange = {
      userId: user1,
      before: { raceWinsP: 24 },
      after: { raceWinsP: 25 },
      changed: ['raceWinsP'],
    }

    test('records inside a savepoint and returns what was inserted', async () => {
      const client = { query: vi.fn() }
      const unlocks = new Map<SbUserId, TitleId[]>([[user1, ['additionalPylons']]])
      asMockedFunction(recordProgressObservations).mockResolvedValue([change])
      asMockedFunction(insertEarnedTitles).mockResolvedValue(unlocks)
      const observations = new Map<SbUserId, ProgressValues>([[user1, { raceWinsP: 1 }]])

      const result = await service.recordProgressInTransaction(client as any, observations)

      expect(result).toBe(unlocks)
      expect(client.query.mock.calls.map(c => c[0])).toEqual([
        'SAVEPOINT title_progress',
        'RELEASE SAVEPOINT title_progress',
      ])
      expect(recordProgressObservations).toHaveBeenCalledWith(client, observations)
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

      await service.recordProgressInTransaction(client as any, new Map([[user1, { raceWinsP: 1 }]]))

      expect(insertEarnedTitles).toHaveBeenCalledWith(client, [
        { userId: user1, titleId: 'additionalPylons' },
        { userId: user3, titleId: 'freshMeat' },
        { userId: user3, titleId: 'established' },
      ])
    })

    test('rolls back to the savepoint, does not throw, and unlocks nothing on failure', async () => {
      const client = { query: vi.fn() }
      asMockedFunction(recordProgressObservations).mockRejectedValue(new Error('db is on fire'))

      const result = await service.recordProgressInTransaction(
        client as any,
        new Map([[user1, { gamesPlayed: 1 }]]),
      )

      expect(result.size).toBe(0)
      expect(client.query.mock.calls.map(c => c[0])).toEqual([
        'SAVEPOINT title_progress',
        'ROLLBACK TO SAVEPOINT title_progress',
      ])
    })

    test('does nothing for an empty set of observations', async () => {
      const client = { query: vi.fn() }

      const result = await service.recordProgressInTransaction(client as any, new Map())

      expect(result.size).toBe(0)
      expect(client.query).not.toHaveBeenCalled()
      expect(recordProgressObservations).not.toHaveBeenCalled()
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

  describe('sweepCatalogIfChanged', () => {
    function mockBatches(...batches: Array<Array<{ userId: SbUserId; progress: ProgressValues }>>) {
      const mock = asMockedFunction(getProgressBatch)
      for (const batch of batches) {
        mock.mockResolvedValueOnce(batch)
      }
      mock.mockResolvedValue([])
    }

    test('does nothing when the stored hash equals the catalog hash', async () => {
      asMockedFunction(getSweptCatalogHash).mockResolvedValue(getCatalogHash())

      await service.sweepCatalogIfChanged()

      expect(getProgressBatch).not.toHaveBeenCalled()
      expect(getRatingChangesOfUsersAfter).not.toHaveBeenCalled()
      expect(setSweptCatalogHash).not.toHaveBeenCalled()
      expect(notificationService.addNotificationForUsers).not.toHaveBeenCalled()
    })

    describe('the first sweep', () => {
      beforeEach(() => {
        asMockedFunction(getSweptCatalogHash).mockResolvedValue(undefined)
        asMockedFunction(getRecordedTitleIds).mockResolvedValue(new Map())
        asMockedFunction(getRatingChangesOfUsersAfter).mockResolvedValueOnce([
          {
            userId: user1,
            matchmakingType: MatchmakingType.Match1v1,
            points: 7600,
            lifetimeGames: 20,
            changeDate: new Date(Number(SEASON.startDate) + 24 * 60 * 60 * 1000),
          },
          {
            // Still in placements, so it has no division yet.
            userId: user2,
            matchmakingType: MatchmakingType.Match1v1,
            points: 7600,
            lifetimeGames: 2,
            changeDate: new Date(Number(SEASON.startDate) + 24 * 60 * 60 * 1000),
          },
        ])
        asMockedFunction(getRatingChangesOfUsersAfter).mockResolvedValue([])
        mockBatches()
      })

      test('derives peak divisions from rating changes', async () => {
        await service.sweepCatalogIfChanged()

        expect(recordProgressObservations).toHaveBeenCalledTimes(1)
        const observations = asMockedFunction(recordProgressObservations).mock.calls[0][1]
        expect(new Map(observations)).toEqual(
          new Map([[user1, { peakDivision: TitleDivision.Diamond }]]),
        )
      })

      test('walks rating changes by the last user it saw', async () => {
        await service.sweepCatalogIfChanged()

        expect(asMockedFunction(getRatingChangesOfUsersAfter).mock.calls.map(c => c[1])).toEqual([
          undefined,
          user2,
        ])
      })

      test('skips titles a user already has a record of', async () => {
        mockBatches([
          { userId: user1, progress: { gamesPlayed: 10 } },
          { userId: user2, progress: { gamesPlayed: 10 } },
        ])
        asMockedFunction(getRecordedTitleIds).mockResolvedValue(
          new Map([[user1, new Set(['established', 'freshMeat'])]]),
        )

        await service.sweepCatalogIfChanged()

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

        await service.sweepCatalogIfChanged()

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
        await service.sweepCatalogIfChanged()

        expect(setSweptCatalogHash).toHaveBeenCalledWith(expect.anything(), getCatalogHash())
      })
    })

    describe('a later sweep', () => {
      beforeEach(() => {
        asMockedFunction(getSweptCatalogHash).mockResolvedValue('an older catalog hash')
        asMockedFunction(getRecordedTitleIds).mockResolvedValue(new Map())
      })

      test('does not derive peak divisions', async () => {
        mockBatches()

        await service.sweepCatalogIfChanged()

        expect(getRatingChangesOfUsersAfter).not.toHaveBeenCalled()
        expect(recordProgressObservations).not.toHaveBeenCalled()
      })

      test('notifies with TitleUnlocked and stores the hash', async () => {
        mockBatches([
          { userId: user1, progress: { gamesPlayed: 10 } },
          { userId: user2, progress: { gamesPlayed: 10 } },
        ])

        await service.sweepCatalogIfChanged()

        expect(notificationService.addNotificationForUsers).toHaveBeenCalledTimes(1)
        expect(notificationService.addNotificationForUsers).toHaveBeenCalledWith({
          userIds: [user1, user2],
          data: { type: NotificationType.TitleUnlocked, titleIds: ['freshMeat', 'established'] },
        })
        expect(setSweptCatalogHash).toHaveBeenCalledWith(expect.anything(), getCatalogHash())
      })

      test('does not notify users who unlocked nothing', async () => {
        mockBatches([{ userId: user1, progress: {} }])

        await service.sweepCatalogIfChanged()

        expect(notificationService.addNotificationForUsers).not.toHaveBeenCalled()
      })
    })
  })
})
