import { describe, expect, test } from 'vitest'
import { FundingGoalJson } from '../../../common/support/funding-goals'
import { FundingGoal } from './funding-goal-models'
import {
  canDeleteFundingGoal,
  computeDatedGoalTotals,
  computeMonthlyGoalTotals,
  ENDED_FUNDING_GOAL_SHOWN_MS,
  fundingGoalIdForPayment,
  selectVisibleFundingGoals,
  VISIBLE_FUNDING_GOALS_MAX_AGE_MS,
  visibleFundingGoalsValidUntil,
} from './funding-goal-rules'
import { MonthlyGoalSubscriptionInput } from './support-models'

const DAY_MS = 24 * 60 * 60 * 1000
const NOW = new Date(Date.UTC(2026, 11, 16, 12))

function at(offsetMs: number): Date {
  return new Date(Number(NOW) + offsetMs)
}

function goal(id: string, overrides: Partial<FundingGoal> = {}): FundingGoal {
  return {
    id,
    kind: 'dated',
    title: id,
    description: '',
    startsAt: at(-10 * DAY_MS),
    endsAt: at(10 * DAY_MS),
    createdAt: at(-20 * DAY_MS),
    updatedAt: at(-20 * DAY_MS),
    ...overrides,
  }
}

describe('computeDatedGoalTotals', () => {
  test('counts paid payments in full', () => {
    expect(
      computeDatedGoalTotals([
        { status: 'paid', payments: 3, netCents: 4500 },
        { status: 'paid', payments: 1, netCents: 500 },
      ]),
    ).toEqual({ raisedCents: 5000, contributions: 4 })
  })

  test('counts partially refunded payments net of the refund', () => {
    expect(
      computeDatedGoalTotals([
        { status: 'paid', payments: 1, netCents: 2500 },
        { status: 'partiallyRefunded', payments: 1, netCents: 1500 },
      ]),
    ).toEqual({ raisedCents: 4000, contributions: 2 })
  })

  test('leaves out refunded and disputed payments entirely', () => {
    expect(
      computeDatedGoalTotals([
        { status: 'paid', payments: 2, netCents: 2000 },
        { status: 'refunded', payments: 4, netCents: 0 },
        { status: 'disputed', payments: 1, netCents: 2500 },
      ]),
    ).toEqual({ raisedCents: 2000, contributions: 2 })
  })

  test('is zero with no payments', () => {
    expect(computeDatedGoalTotals([])).toEqual({ raisedCents: 0, contributions: 0 })
  })
})

describe('computeMonthlyGoalTotals', () => {
  function subscription(
    overrides: Partial<MonthlyGoalSubscriptionInput> = {},
  ): MonthlyGoalSubscriptionInput {
    return {
      latestPaymentNetCents: 500,
      stripeStatus: 'active',
      currentPeriodEnd: at(DAY_MS),
      latestPaymentStatus: 'paid',
      ...overrides,
    }
  }

  test('adds up the subscriptions that count as paid monthly support', () => {
    expect(
      computeMonthlyGoalTotals([
        subscription({ latestPaymentNetCents: 500 }),
        subscription({ latestPaymentNetCents: 1500, latestPaymentStatus: 'partiallyRefunded' }),
        subscription({ latestPaymentNetCents: 1000 }),
      ]),
    ).toEqual({ raisedCents: 3000, contributions: 3 })
  })

  test('counts what the latest payment was worth after refunds', () => {
    expect(
      computeMonthlyGoalTotals([
        subscription({ latestPaymentNetCents: 400, latestPaymentStatus: 'partiallyRefunded' }),
        subscription({ latestPaymentNetCents: 700 }),
      ]),
    ).toEqual({ raisedCents: 1100, contributions: 2 })
  })

  test.each<[string, Partial<MonthlyGoalSubscriptionInput>]>([
    ['past due', { stripeStatus: 'past_due' }],
    ['canceled', { stripeStatus: 'canceled' }],
    ['without a payment yet', { latestPaymentStatus: undefined }],
    ['whose latest payment was refunded', { latestPaymentStatus: 'refunded' }],
    ['whose latest payment was disputed', { latestPaymentStatus: 'disputed' }],
    ['without a period', { currentPeriodEnd: undefined }],
  ])('leaves out a subscription %s', (_, overrides) => {
    expect(computeMonthlyGoalTotals([subscription(), subscription(overrides)])).toEqual({
      raisedCents: 500,
      contributions: 1,
    })
  })
})

describe('canDeleteFundingGoal', () => {
  test('allows a dated goal without payments', () => {
    expect(canDeleteFundingGoal(goal('a'), [])).toBe(true)
  })

  test('refuses a dated goal with payments', () => {
    expect(canDeleteFundingGoal(goal('a'), [{ payments: 2 }])).toBe(false)
    expect(canDeleteFundingGoal(goal('a'), [{ payments: 1 }, { payments: 3 }])).toBe(false)
  })

  test('allows a monthly goal', () => {
    expect(canDeleteFundingGoal(goal('a', { kind: 'monthly' }), [])).toBe(true)
  })
})

describe('fundingGoalIdForPayment', () => {
  test('tags a payment made while a dated goal runs', () => {
    expect(fundingGoalIdForPayment(goal('a'), NOW)).toBe('a')
  })

  test('tags a payment made toward a dated goal with no end', () => {
    expect(fundingGoalIdForPayment(goal('a', { endsAt: undefined }), NOW)).toBe('a')
  })

  test('tags a payment made the moment a goal starts', () => {
    expect(fundingGoalIdForPayment(goal('a', { startsAt: NOW }), NOW)).toBe('a')
  })

  test('does not tag a payment made after the goal ended', () => {
    expect(fundingGoalIdForPayment(goal('a', { endsAt: at(-1) }), NOW)).toBeUndefined()
    expect(fundingGoalIdForPayment(goal('a', { endsAt: NOW }), NOW)).toBeUndefined()
  })

  test('does not tag a payment made before the goal started', () => {
    expect(fundingGoalIdForPayment(goal('a', { startsAt: at(1) }), NOW)).toBeUndefined()
  })

  test('does not tag a payment with a monthly goal', () => {
    expect(
      fundingGoalIdForPayment(goal('a', { kind: 'monthly', endsAt: undefined }), NOW),
    ).toBeUndefined()
  })

  test('does not tag a payment with a goal that does not exist', () => {
    expect(fundingGoalIdForPayment(undefined, NOW)).toBeUndefined()
  })
})

describe('selectVisibleFundingGoals', () => {
  test('shows the running goal of each kind', () => {
    const dated = goal('dated')
    const monthly = goal('monthly', { kind: 'monthly', endsAt: undefined })

    expect(selectVisibleFundingGoals([dated, monthly], NOW)).toEqual({
      dated,
      monthly,
      nextStartAt: undefined,
    })
  })

  test('shows nothing when no goal runs', () => {
    expect(selectVisibleFundingGoals([], NOW)).toEqual({})
  })

  test('shows a recently ended dated goal while no dated goal runs', () => {
    const ended = goal('ended', { startsAt: at(-20 * DAY_MS), endsAt: at(-2 * DAY_MS) })

    expect(selectVisibleFundingGoals([ended], NOW).dated).toBe(ended)
  })

  test('shows the most recently ended dated goal of several', () => {
    const older = goal('older', { startsAt: at(-20 * DAY_MS), endsAt: at(-5 * DAY_MS) })
    const newer = goal('newer', { startsAt: at(-5 * DAY_MS), endsAt: at(-1 * DAY_MS) })

    expect(selectVisibleFundingGoals([newer, older], NOW).dated).toBe(newer)
    expect(selectVisibleFundingGoals([older, newer], NOW).dated).toBe(newer)
  })

  test('prefers the running dated goal over one that ended', () => {
    const ended = goal('ended', { startsAt: at(-20 * DAY_MS), endsAt: at(-2 * DAY_MS) })
    const running = goal('running', { startsAt: at(-2 * DAY_MS) })

    expect(selectVisibleFundingGoals([ended, running], NOW).dated).toBe(running)
  })

  test('stops showing an ended dated goal once its days are up', () => {
    const ended = goal('ended', {
      startsAt: at(-20 * DAY_MS),
      endsAt: at(-ENDED_FUNDING_GOAL_SHOWN_MS),
    })

    expect(selectVisibleFundingGoals([ended], NOW).dated).toBeUndefined()
  })

  test('never shows an ended monthly goal', () => {
    const ended = goal('ended', {
      kind: 'monthly',
      startsAt: at(-20 * DAY_MS),
      endsAt: at(-1 * DAY_MS),
    })

    expect(selectVisibleFundingGoals([ended], NOW).monthly).toBeUndefined()
  })

  test('does not show a goal that has not started, but tells when the next one starts', () => {
    const later = goal('later', { startsAt: at(5 * DAY_MS), endsAt: undefined })
    const sooner = goal('sooner', { kind: 'monthly', startsAt: at(2 * DAY_MS), endsAt: undefined })

    expect(selectVisibleFundingGoals([later, sooner], NOW)).toEqual({
      dated: undefined,
      monthly: undefined,
      nextStartAt: at(2 * DAY_MS),
    })
  })
})

describe('visibleFundingGoalsValidUntil', () => {
  const computedAt = Number(NOW)
  const maxAgeEnd = computedAt + VISIBLE_FUNDING_GOALS_MAX_AGE_MS
  const SECOND_MS = 1000

  function goalJson(overrides: Partial<FundingGoalJson> = {}): FundingGoalJson {
    return {
      id: 'a',
      kind: 'dated',
      title: 'a',
      description: '',
      startsAt: computedAt - DAY_MS,
      endsAt: computedAt + DAY_MS,
      raisedCents: 0,
      contributions: 0,
      ended: false,
      ...overrides,
    }
  }

  test('lasts the maximum age when no goal changes by the clock before then', () => {
    expect(visibleFundingGoalsValidUntil({}, computedAt)).toBe(maxAgeEnd)
    expect(
      visibleFundingGoalsValidUntil(
        {
          dated: goalJson(),
          monthly: goalJson({ kind: 'monthly', endsAt: undefined }),
          nextStartAt: computedAt + DAY_MS,
        },
        computedAt,
      ),
    ).toBe(maxAgeEnd)
  })

  test('ends when the next goal starts', () => {
    expect(
      visibleFundingGoalsValidUntil({ nextStartAt: computedAt + 10 * SECOND_MS }, computedAt),
    ).toBe(computedAt + 10 * SECOND_MS)
  })

  test('ends when the running dated goal ends', () => {
    expect(
      visibleFundingGoalsValidUntil(
        { dated: goalJson({ endsAt: computedAt + 20 * SECOND_MS }) },
        computedAt,
      ),
    ).toBe(computedAt + 20 * SECOND_MS)
  })

  test('ends when an ended dated goal stops being shown', () => {
    const endsAt = computedAt - ENDED_FUNDING_GOAL_SHOWN_MS + 30 * SECOND_MS
    expect(
      visibleFundingGoalsValidUntil({ dated: goalJson({ endsAt, ended: true }) }, computedAt),
    ).toBe(computedAt + 30 * SECOND_MS)
  })

  test('ends when the monthly goal ends', () => {
    expect(
      visibleFundingGoalsValidUntil(
        { monthly: goalJson({ kind: 'monthly', endsAt: computedAt + 40 * SECOND_MS }) },
        computedAt,
      ),
    ).toBe(computedAt + 40 * SECOND_MS)
  })

  test('takes the earliest change', () => {
    expect(
      visibleFundingGoalsValidUntil(
        {
          dated: goalJson({ endsAt: computedAt + 20 * SECOND_MS }),
          monthly: goalJson({ kind: 'monthly', endsAt: computedAt + 15 * SECOND_MS }),
          nextStartAt: computedAt + 25 * SECOND_MS,
        },
        computedAt,
      ),
    ).toBe(computedAt + 15 * SECOND_MS)
  })

  test('ignores times that are not after the computation', () => {
    expect(
      visibleFundingGoalsValidUntil(
        {
          dated: goalJson({ endsAt: computedAt, ended: true }),
          nextStartAt: computedAt,
        },
        computedAt,
      ),
    ).toBe(maxAgeEnd)
  })
})
