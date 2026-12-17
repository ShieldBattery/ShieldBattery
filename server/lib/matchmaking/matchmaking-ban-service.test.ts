import { beforeEach, describe, expect, test, vi } from 'vitest'

const {
  client,
  transact,
  checkActiveMatchmakingBan,
  checkActiveMatchmakingBans,
  checkUnclearedMatchmakingBan,
  addMatchmakingBan,
  addNotification,
  checkMultipleRestrictions,
  getActiveRestrictionEndTime,
} = vi.hoisted(() => {
  const client = { query: vi.fn() }
  return {
    client,
    transact: vi.fn(
      async (next: (connection: typeof client) => Promise<unknown>) => await next(client),
    ),
    checkActiveMatchmakingBan: vi.fn(),
    checkActiveMatchmakingBans: vi.fn(),
    checkUnclearedMatchmakingBan: vi.fn(),
    addMatchmakingBan: vi.fn(),
    addNotification: vi.fn(),
    checkMultipleRestrictions: vi.fn(),
    getActiveRestrictionEndTime: vi.fn(),
  }
})

vi.mock('tsyringe', () => ({
  container: { resolve: vi.fn() },
  singleton: () => (target: unknown) => target,
  injectable: () => (target: unknown) => target,
  inject: () => () => {},
  delay: (next: unknown) => next,
}))
vi.mock('../db/transaction', () => ({ default: transact }))
vi.mock('../notifications/notification-service', () => ({ default: class {} }))
vi.mock('./matchmaking-ban-models', () => ({
  addMatchmakingBan,
  checkActiveMatchmakingBan,
  checkActiveMatchmakingBans,
  checkUnclearedMatchmakingBan,
  GAME_PENALTY_ENFORCEMENT_LEASE_MINUTES: 5,
  markClearedBans: vi.fn(),
}))

import { NotificationType } from '../../../common/notifications'
import { RestrictionKind } from '../../../common/users/restrictions'
import { MatchmakingBanService } from './matchmaking-ban-service'

const USER_ID = 7 as any
const GAME_ID = '11111111-2222-4333-8444-555555555555'
const IDS = [[1, 'identifier']] as const
const NOW = 1_000
const MINUTES = 60 * 1000
const HOURS = 60 * MINUTES

function createService() {
  return new MatchmakingBanService(
    { now: () => NOW } as any,
    { addNotification } as any,
    { checkMultipleRestrictions, getActiveRestrictionEndTime } as any,
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  transact.mockImplementation(async next => await next(client))
  checkActiveMatchmakingBan.mockResolvedValue(undefined)
  checkActiveMatchmakingBans.mockResolvedValue(new Set())
  checkUnclearedMatchmakingBan.mockResolvedValue(undefined)
  checkMultipleRestrictions.mockResolvedValue([])
  getActiveRestrictionEndTime.mockResolvedValue(undefined)
  addMatchmakingBan.mockResolvedValue(undefined)
  addNotification.mockResolvedValue(undefined)
  client.query.mockImplementation(async query => {
    const text = typeof query === 'string' ? query : query.text
    if (text?.includes('SELECT penalty')) return { rowCount: 0, rows: [] }
    if (text?.includes('UPDATE matchmaking_game_bans')) return { rowCount: 1, rows: [] }
    return { rowCount: 1, rows: [] }
  })
})

describe('matchmaking/matchmaking-ban-service game penalties', () => {
  test('records an outcome and claims enforcement with the same transaction as escalation', async () => {
    const service = createService()

    await expect(service.applyGamePenalty(USER_ID, IDS, GAME_ID)).resolves.toEqual({
      penalty: 'lossAndWarning',
      needsEnforcement: true,
    })
    expect(transact).toHaveBeenCalledTimes(1)
    expect(checkUnclearedMatchmakingBan).toHaveBeenCalledWith(
      expect.objectContaining({ userId: USER_ID }),
      client,
    )
    expect(addMatchmakingBan).toHaveBeenCalledWith(
      expect.objectContaining({ userId: USER_ID, banDurationMillis: 0 }),
      client,
    )
  })

  test('does not escalate again for an existing game outcome', async () => {
    client.query.mockImplementation(async query => {
      const text = typeof query === 'string' ? query : query.text
      if (text?.includes('SELECT penalty')) {
        return { rowCount: 1, rows: [{ penalty: 'lossAndBan' }] }
      }
      if (text?.includes('UPDATE matchmaking_game_bans')) return { rowCount: 0, rows: [] }
      return { rowCount: 1, rows: [] }
    })
    const service = createService()

    await expect(service.applyGamePenalty(USER_ID, IDS, GAME_ID)).resolves.toEqual({
      penalty: 'lossAndBan',
      needsEnforcement: false,
    })
    expect(checkUnclearedMatchmakingBan).not.toHaveBeenCalled()
    expect(addMatchmakingBan).not.toHaveBeenCalled()
  })

  test('leaves announcing a game penalty to the caller', async () => {
    const service = createService()

    await service.applyGamePenalty(USER_ID, IDS, GAME_ID)

    expect(addMatchmakingBan).toHaveBeenCalled()
    expect(addNotification).not.toHaveBeenCalled()
  })

  test('rolls back a new game outcome when the account consequence fails', async () => {
    addMatchmakingBan.mockRejectedValueOnce(new Error('insert failed'))
    const service = createService()

    await expect(service.applyGamePenalty(USER_ID, IDS, GAME_ID)).rejects.toThrow('insert failed')
    expect(client.query).not.toHaveBeenCalledWith(
      expect.objectContaining({
        text: expect.stringContaining('INSERT INTO matchmaking_game_bans'),
      }),
    )
  })

  test('keeps legacy calls outside the game claim transaction', async () => {
    const service = createService()

    await service.banUser(USER_ID, IDS, 'left')

    expect(transact).not.toHaveBeenCalled()
    expect(addMatchmakingBan).toHaveBeenCalledWith(expect.anything(), undefined)
  })

  test('stores the reason a game penalty was given', async () => {
    const service = createService()

    await service.applyGamePenalty(USER_ID, IDS, GAME_ID, 'leftEarly')

    expect(addMatchmakingBan).toHaveBeenCalledWith(
      expect.objectContaining({ userId: USER_ID, reason: 'leftEarly' }),
      client,
    )
  })

  test('escalates once per game when a reason is given', async () => {
    client.query.mockImplementation(async query => {
      const text = typeof query === 'string' ? query : query.text
      if (text?.includes('SELECT penalty')) {
        return { rowCount: 1, rows: [{ penalty: 'lossAndWarning' }] }
      }
      if (text?.includes('UPDATE matchmaking_game_bans')) return { rowCount: 0, rows: [] }
      return { rowCount: 1, rows: [] }
    })
    const service = createService()

    await expect(service.applyGamePenalty(USER_ID, IDS, GAME_ID, 'leftEarly')).resolves.toEqual({
      penalty: 'lossAndWarning',
      needsEnforcement: false,
    })
    expect(addMatchmakingBan).not.toHaveBeenCalled()
  })

  test('returns when a newly issued ban ends', async () => {
    checkUnclearedMatchmakingBan.mockResolvedValue({
      banLevel: 0,
      clearsAt: new Date(Date.now() + 4 * HOURS),
    })
    const service = createService()

    await expect(service.applyGamePenalty(USER_ID, IDS, GAME_ID, 'leftEarly')).resolves.toEqual({
      penalty: 'lossAndBan',
      needsEnforcement: true,
      bannedUntil: NOW + 15 * MINUTES,
    })
    expect(checkActiveMatchmakingBan).not.toHaveBeenCalled()
  })

  test('looks up when the ban ends for a reclaimed enforcement lease', async () => {
    client.query.mockImplementation(async query => {
      const text = typeof query === 'string' ? query : query.text
      if (text?.includes('SELECT penalty')) {
        return { rowCount: 1, rows: [{ penalty: 'lossAndBan' }] }
      }
      return { rowCount: 1, rows: [] }
    })
    checkActiveMatchmakingBan.mockResolvedValue({ expiresAt: new Date(NOW + 10 * MINUTES) })
    const service = createService()

    await expect(service.applyGamePenalty(USER_ID, IDS, GAME_ID, 'leftEarly')).resolves.toEqual({
      penalty: 'lossAndBan',
      needsEnforcement: true,
      bannedUntil: NOW + 10 * MINUTES,
    })
    expect(checkActiveMatchmakingBan).toHaveBeenCalledWith(
      expect.objectContaining({ userId: USER_ID }),
      client,
    )
    expect(addMatchmakingBan).not.toHaveBeenCalled()
  })

  describe('shares escalation with bans for failed match starts', () => {
    beforeEach(() => {
      // Each recorded ban becomes the uncleared ban the next escalation reads
      addMatchmakingBan.mockImplementation(
        async ({
          banLevel,
          clearDurationMillis,
        }: {
          banLevel: number
          clearDurationMillis: number
        }) => {
          checkUnclearedMatchmakingBan.mockResolvedValue({
            banLevel,
            clearsAt: new Date(Date.now() + clearDurationMillis),
          })
        },
      )
    })

    test('a game penalty escalates past an earlier failed-start warning', async () => {
      const service = createService()

      await service.banUser(USER_ID, IDS, 'notReady')
      await expect(
        service.applyGamePenalty(USER_ID, IDS, GAME_ID, 'leftEarly'),
      ).resolves.toMatchObject({ penalty: 'lossAndBan', bannedUntil: NOW + 15 * MINUTES })

      expect(addMatchmakingBan).toHaveBeenLastCalledWith(
        expect.objectContaining({ banLevel: 1, reason: 'leftEarly' }),
        client,
      )
    })

    test('a failed match start escalates past an earlier game penalty', async () => {
      const service = createService()

      await service.applyGamePenalty(USER_ID, IDS, GAME_ID, 'leftEarly')
      await service.banUser(USER_ID, IDS, 'left')

      expect(addMatchmakingBan).toHaveBeenLastCalledWith(
        expect.objectContaining({ banLevel: 1, reason: 'left' }),
        undefined,
      )
      expect(addNotification).toHaveBeenCalledExactlyOnceWith({
        userId: USER_ID,
        data: {
          type: NotificationType.MatchmakingBan,
          bannedUntil: NOW + 15 * MINUTES,
          reason: 'left',
        },
      })
    })
  })

  test('acknowledges live-match enforcement without another account penalty', async () => {
    const service = createService()

    await service.acknowledgeGamePenaltyEnforced(GAME_ID, USER_ID)

    expect(checkUnclearedMatchmakingBan).not.toHaveBeenCalled()
    expect(addMatchmakingBan).not.toHaveBeenCalled()
    expect(client.query).toHaveBeenCalledWith(
      expect.objectContaining({ text: expect.stringContaining('SET enforced_at = NOW()') }),
    )
  })
})

describe('matchmaking/matchmaking-ban-service dodge bans', () => {
  test('notifies a first offense as a warning', async () => {
    const service = createService()

    await service.banUser(USER_ID, IDS, 'left')

    expect(addMatchmakingBan).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: USER_ID,
        banLevel: 0,
        banDurationMillis: 0,
        reason: 'left',
      }),
      undefined,
    )
    expect(addNotification).toHaveBeenCalledExactlyOnceWith({
      userId: USER_ID,
      data: { type: NotificationType.MatchmakingBan, bannedUntil: undefined, reason: 'left' },
    })
  })

  test('notifies an escalated offense with when the ban ends', async () => {
    checkUnclearedMatchmakingBan.mockResolvedValue({
      banLevel: 0,
      clearsAt: new Date(Date.now() + 4 * HOURS),
    })
    const service = createService()

    await service.banUser(USER_ID, IDS, 'left')

    expect(addMatchmakingBan).toHaveBeenCalledWith(
      expect.objectContaining({ banLevel: 1, banDurationMillis: 15 * MINUTES }),
      undefined,
    )
    expect(addNotification).toHaveBeenCalledExactlyOnceWith({
      userId: USER_ID,
      data: {
        type: NotificationType.MatchmakingBan,
        bannedUntil: NOW + 15 * MINUTES,
        reason: 'left',
      },
    })
  })

  test("doesn't notify when the ban couldn't be recorded", async () => {
    addMatchmakingBan.mockRejectedValueOnce(new Error('insert failed'))
    const service = createService()

    await expect(service.banUser(USER_ID, IDS, 'left')).rejects.toThrow('insert failed')
    expect(addNotification).not.toHaveBeenCalled()
  })
})

describe('matchmaking/matchmaking-ban-service exclusion', () => {
  const BANNED = 1 as any
  const RESTRICTED = 2 as any
  const NEITHER = 3 as any

  test('keeps out users with a matchmaking restriction as well as banned ones', async () => {
    checkActiveMatchmakingBans.mockResolvedValue(new Set([BANNED]))
    checkMultipleRestrictions.mockResolvedValue([RESTRICTED])
    const service = createService()

    await expect(service.findExcludedUsers([BANNED, RESTRICTED, NEITHER])).resolves.toEqual(
      new Set([BANNED, RESTRICTED]),
    )
    expect(checkMultipleRestrictions).toHaveBeenCalledWith(
      [BANNED, RESTRICTED, NEITHER],
      RestrictionKind.Matchmaking,
    )
  })

  test('keeps out a single user who only has a matchmaking restriction', async () => {
    checkMultipleRestrictions.mockResolvedValue([RESTRICTED])
    const service = createService()

    await expect(service.isExcluded(RESTRICTED)).resolves.toBe(true)
  })

  test("doesn't keep out a user with neither", async () => {
    const service = createService()

    await expect(service.isExcluded(NEITHER)).resolves.toBe(false)
    await expect(service.getExclusionStatus(NEITHER)).resolves.toEqual({
      excludedUntil: undefined,
      banReason: undefined,
    })
  })

  test("reports the ban's end and reason when it outlasts the restriction", async () => {
    checkActiveMatchmakingBan.mockResolvedValue({
      expiresAt: new Date(NOW + 2 * HOURS),
      reason: 'left',
    })
    getActiveRestrictionEndTime.mockResolvedValue(NOW + 1 * HOURS)
    const service = createService()

    await expect(service.getExclusionStatus(USER_ID)).resolves.toEqual({
      excludedUntil: NOW + 2 * HOURS,
      banReason: 'left',
    })
  })

  test("reports the restriction's end, without the ban's reason, when it outlasts the ban", async () => {
    checkActiveMatchmakingBan.mockResolvedValue({
      expiresAt: new Date(NOW + 1 * HOURS),
      reason: 'left',
    })
    getActiveRestrictionEndTime.mockResolvedValue(NOW + 2 * HOURS)
    const service = createService()

    await expect(service.getExclusionStatus(USER_ID)).resolves.toEqual({
      excludedUntil: NOW + 2 * HOURS,
      banReason: undefined,
    })
    expect(getActiveRestrictionEndTime).toHaveBeenCalledWith(USER_ID, RestrictionKind.Matchmaking)
  })
})
