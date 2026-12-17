import { beforeEach, describe, expect, test, vi } from 'vitest'
import { ONE_TIME_SUPPORTER_DAYS } from '../../../common/support/support'
import { asMockedFunction } from '../../../common/testing/mocks'
import { makeSbUserId } from '../../../common/users/sb-user-id'
import { isAccountDeleted } from '../users/account-deletion-models'
import { lockUserSupporterUntil, setUserSupporterUntil } from '../users/user-model'
import { CacheBehavior, UserService } from '../users/user-service'
import {
  findSupporterInputs,
  SupporterOneTimePaymentInput,
  SupporterSubscriptionInput,
} from './support-models'
import {
  computeSupporterUntil,
  refreshCachedSupporter,
  updateSupporterUntil,
} from './supporter-status'

vi.mock('../logging/logger', () => ({ default: { error: vi.fn() } }))
vi.mock('../users/account-deletion-models', () => ({ isAccountDeleted: vi.fn() }))
vi.mock('../users/user-model', () => ({
  lockUserSupporterUntil: vi.fn(),
  setUserSupporterUntil: vi.fn(),
}))
vi.mock('../users/user-service', () => ({
  CacheBehavior: { AllowCached: 0, ForceRefresh: 1 },
  UserService: class {},
}))
vi.mock('./support-models', () => ({ findSupporterInputs: vi.fn() }))

const DAY_MS = 24 * 60 * 60 * 1000
const NOW = Date.UTC(2026, 11, 16, 12)
const USER_ID = makeSbUserId(42)
const DB_CLIENT = { fake: 'client' } as any

function daysFromNow(days: number): Date {
  return new Date(NOW + days * DAY_MS)
}

function subscription(
  overrides: Partial<SupporterSubscriptionInput> = {},
): SupporterSubscriptionInput {
  return {
    stripeStatus: 'active',
    currentPeriodEnd: daysFromNow(20),
    latestPaymentStatus: 'paid',
    ...overrides,
  }
}

function oneTime(
  daysAgo: number,
  status: SupporterOneTimePaymentInput['status'] = 'paid',
): SupporterOneTimePaymentInput {
  return { status, paidAt: daysFromNow(-daysAgo) }
}

/** Whether the badge shows at `NOW` for a computed value. */
function showsNow(until: Date | undefined): boolean {
  return until !== undefined && Number(until) > NOW
}

describe('computeSupporterUntil', () => {
  test('nothing paid gives no badge', () => {
    expect(computeSupporterUntil({ subscriptions: [], oneTimePayments: [] })).toBeUndefined()
  })

  test('an active subscription lasts until the end of its paid month', () => {
    expect(computeSupporterUntil({ subscriptions: [subscription()], oneTimePayments: [] })).toEqual(
      daysFromNow(20),
    )
  })

  test('a one-time payment lasts the set number of days after it was paid', () => {
    const until = computeSupporterUntil({ subscriptions: [], oneTimePayments: [oneTime(10)] })

    expect(until).toEqual(daysFromNow(ONE_TIME_SUPPORTER_DAYS - 10))
    expect(showsNow(until)).toBe(true)
  })

  test('a one-time payment older than that has run out', () => {
    const until = computeSupporterUntil({
      subscriptions: [],
      oneTimePayments: [oneTime(ONE_TIME_SUPPORTER_DAYS + 1)],
    })

    expect(until).toEqual(daysFromNow(-1))
    expect(showsNow(until)).toBe(false)
  })

  test('only the latest one-time payment counts; earlier ones do not add to it', () => {
    expect(
      computeSupporterUntil({
        subscriptions: [],
        oneTimePayments: [oneTime(25), oneTime(5), oneTime(15)],
      }),
    ).toEqual(daysFromNow(ONE_TIME_SUPPORTER_DAYS - 5))
  })

  test('a refunded one-time payment does not count', () => {
    expect(
      computeSupporterUntil({ subscriptions: [], oneTimePayments: [oneTime(2, 'refunded')] }),
    ).toBeUndefined()
  })

  test('a disputed one-time payment does not count', () => {
    expect(
      computeSupporterUntil({ subscriptions: [], oneTimePayments: [oneTime(2, 'disputed')] }),
    ).toBeUndefined()
  })

  test('a partly refunded one-time payment still counts', () => {
    expect(
      computeSupporterUntil({
        subscriptions: [],
        oneTimePayments: [oneTime(2, 'partiallyRefunded')],
      }),
    ).toEqual(daysFromNow(ONE_TIME_SUPPORTER_DAYS - 2))
  })

  test('a refunded latest one-time payment falls back to the latest one that still counts', () => {
    expect(
      computeSupporterUntil({
        subscriptions: [],
        oneTimePayments: [oneTime(2, 'refunded'), oneTime(12)],
      }),
    ).toEqual(daysFromNow(ONE_TIME_SUPPORTER_DAYS - 12))
  })

  test('a subscription set to cancel at its period end counts until then', () => {
    // Stripe keeps such a subscription `active` until the period ends
    const until = computeSupporterUntil({
      subscriptions: [subscription({ currentPeriodEnd: daysFromNow(6) })],
      oneTimePayments: [],
    })

    expect(until).toEqual(daysFromNow(6))
    expect(showsNow(until)).toBe(true)
  })

  test.each(['past_due', 'canceled', 'unpaid', 'incomplete', 'trialing', 'paused'] as const)(
    'a %s subscription does not count',
    stripeStatus => {
      expect(
        computeSupporterUntil({
          subscriptions: [subscription({ stripeStatus })],
          oneTimePayments: [],
        }),
      ).toBeUndefined()
    },
  )

  test('an active subscription with no recorded payment yet does not count', () => {
    expect(
      computeSupporterUntil({
        subscriptions: [subscription({ latestPaymentStatus: undefined })],
        oneTimePayments: [],
      }),
    ).toBeUndefined()
  })

  test.each(['refunded', 'disputed'] as const)(
    'a subscription whose latest payment was %s does not count',
    latestPaymentStatus => {
      expect(
        computeSupporterUntil({
          subscriptions: [subscription({ latestPaymentStatus })],
          oneTimePayments: [],
        }),
      ).toBeUndefined()
    },
  )

  test('a subscription whose latest payment was partly refunded still counts', () => {
    expect(
      computeSupporterUntil({
        subscriptions: [subscription({ latestPaymentStatus: 'partiallyRefunded' })],
        oneTimePayments: [],
      }),
    ).toEqual(daysFromNow(20))
  })

  test('the latest period end among counted subscriptions wins', () => {
    expect(
      computeSupporterUntil({
        subscriptions: [
          subscription({ currentPeriodEnd: daysFromNow(3) }),
          subscription({ currentPeriodEnd: daysFromNow(40), stripeStatus: 'canceled' }),
          subscription({ currentPeriodEnd: daysFromNow(9) }),
        ],
        oneTimePayments: [],
      }),
    ).toEqual(daysFromNow(9))
  })

  test('with both a subscription and a one-time payment, the one ending later wins', () => {
    expect(
      computeSupporterUntil({
        subscriptions: [subscription({ currentPeriodEnd: daysFromNow(5) })],
        oneTimePayments: [oneTime(1)],
      }),
    ).toEqual(daysFromNow(ONE_TIME_SUPPORTER_DAYS - 1))

    expect(
      computeSupporterUntil({
        subscriptions: [subscription({ currentPeriodEnd: daysFromNow(29) })],
        oneTimePayments: [oneTime(20)],
      }),
    ).toEqual(daysFromNow(29))
  })
})

describe('updateSupporterUntil', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    asMockedFunction(isAccountDeleted).mockResolvedValue(false)
  })

  test('locks the user before reading the support tables, then stores a changed value', async () => {
    const order: string[] = []
    asMockedFunction(lockUserSupporterUntil).mockImplementation(async () => {
      order.push('lock')
      return {}
    })
    asMockedFunction(findSupporterInputs).mockImplementation(async () => {
      order.push('read')
      return { subscriptions: [subscription()], oneTimePayments: [] }
    })
    asMockedFunction(setUserSupporterUntil).mockImplementation(async () => {
      order.push('write')
    })

    expect(await updateSupporterUntil(USER_ID, DB_CLIENT)).toBe(true)
    expect(order).toEqual(['lock', 'read', 'write'])
    expect(lockUserSupporterUntil).toHaveBeenCalledWith(USER_ID, DB_CLIENT)
    expect(findSupporterInputs).toHaveBeenCalledWith(USER_ID, DB_CLIENT)
    expect(setUserSupporterUntil).toHaveBeenCalledWith(USER_ID, daysFromNow(20), DB_CLIENT)
  })

  test('clears the value when nothing counts any more', async () => {
    asMockedFunction(lockUserSupporterUntil).mockResolvedValue({ supporterUntil: daysFromNow(3) })
    asMockedFunction(findSupporterInputs).mockResolvedValue({
      subscriptions: [],
      oneTimePayments: [oneTime(1, 'refunded')],
    })

    expect(await updateSupporterUntil(USER_ID, DB_CLIENT)).toBe(true)
    expect(setUserSupporterUntil).toHaveBeenCalledWith(USER_ID, undefined, DB_CLIENT)
  })

  test('writes nothing and reports no change when the value is the same', async () => {
    asMockedFunction(lockUserSupporterUntil).mockResolvedValue({
      supporterUntil: new Date(Number(daysFromNow(20))),
    })
    asMockedFunction(findSupporterInputs).mockResolvedValue({
      subscriptions: [subscription()],
      oneTimePayments: [],
    })

    expect(await updateSupporterUntil(USER_ID, DB_CLIENT)).toBe(false)
    expect(setUserSupporterUntil).not.toHaveBeenCalled()
  })

  test('reports no change for a user with no support before or after', async () => {
    asMockedFunction(lockUserSupporterUntil).mockResolvedValue({})
    asMockedFunction(findSupporterInputs).mockResolvedValue({
      subscriptions: [],
      oneTimePayments: [],
    })

    expect(await updateSupporterUntil(USER_ID, DB_CLIENT)).toBe(false)
    expect(setUserSupporterUntil).not.toHaveBeenCalled()
  })

  test('clears the value of an account deleted for good, whatever it paid', async () => {
    const order: string[] = []
    asMockedFunction(lockUserSupporterUntil).mockImplementation(async () => {
      order.push('lock')
      return { supporterUntil: daysFromNow(20) }
    })
    asMockedFunction(isAccountDeleted).mockImplementation(async () => {
      order.push('deleted')
      return true
    })
    asMockedFunction(findSupporterInputs).mockResolvedValue({
      subscriptions: [subscription()],
      oneTimePayments: [oneTime(1)],
    })

    expect(await updateSupporterUntil(USER_ID, DB_CLIENT)).toBe(true)
    expect(order).toEqual(['lock', 'deleted'])
    expect(isAccountDeleted).toHaveBeenCalledWith(USER_ID, DB_CLIENT)
    expect(setUserSupporterUntil).toHaveBeenCalledExactlyOnceWith(USER_ID, undefined, DB_CLIENT)
  })

  test('writes nothing for an account deleted for good whose value is already cleared', async () => {
    asMockedFunction(lockUserSupporterUntil).mockResolvedValue({})
    asMockedFunction(isAccountDeleted).mockResolvedValue(true)
    asMockedFunction(findSupporterInputs).mockResolvedValue({
      subscriptions: [],
      oneTimePayments: [oneTime(1)],
    })

    expect(await updateSupporterUntil(USER_ID, DB_CLIENT)).toBe(false)
    expect(setUserSupporterUntil).not.toHaveBeenCalled()
  })

  test('does nothing for a user that does not exist', async () => {
    asMockedFunction(lockUserSupporterUntil).mockResolvedValue(undefined)

    expect(await updateSupporterUntil(USER_ID, DB_CLIENT)).toBe(false)
    expect(findSupporterInputs).not.toHaveBeenCalled()
    expect(setUserSupporterUntil).not.toHaveBeenCalled()
  })
})

describe('refreshCachedSupporter', () => {
  test('reloads the cached user', async () => {
    const userService = { getSelfUserInfo: vi.fn().mockResolvedValue({}) }

    await refreshCachedSupporter(userService as unknown as UserService, USER_ID)

    expect(userService.getSelfUserInfo).toHaveBeenCalledWith(USER_ID, CacheBehavior.ForceRefresh)
  })

  test('only logs a failure', async () => {
    const userService = { getSelfUserInfo: vi.fn().mockRejectedValue(new Error('redis down')) }

    await expect(
      refreshCachedSupporter(userService as unknown as UserService, USER_ID),
    ).resolves.toBeUndefined()
  })
})
