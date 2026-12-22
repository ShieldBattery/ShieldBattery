import { describe, expect, test } from 'vitest'
import { FundingGoalJson } from '../../common/support/funding-goals'
import {
  dueStartFetchAt,
  getFromYouCents,
  getFundingGoalBarFill,
  getFundingGoalTimeLeft,
  getThanksFundingGoalId,
  isNextStartDue,
  MAX_TIMEOUT_MS,
  NEXT_START_FETCH_DELAY_MS,
  NEXT_START_RETRY_FIRST_DELAY_MS,
  NEXT_START_RETRY_MAX_DELAY_MS,
  nextFundingGoalsChangeAt,
  nextStartRetryDelay,
  selectShownFundingGoal,
} from './funding-goal-display'

const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS
const NOW = 1_800_000_000_000

function goal(overrides: Partial<FundingGoalJson> = {}): FundingGoalJson {
  return {
    id: 'dated-1',
    kind: 'dated',
    title: 'Servers in South Africa',
    description: '',
    targetCents: 100_000,
    startsAt: NOW - 10 * DAY_MS,
    endsAt: NOW + 12 * DAY_MS,
    raisedCents: 64_000,
    contributions: 38,
    ended: false,
    ...overrides,
  }
}

function monthlyGoal(overrides: Partial<FundingGoalJson> = {}): FundingGoalJson {
  return goal({
    id: 'monthly-1',
    kind: 'monthly',
    title: 'Game servers in more parts of the world',
    targetCents: 5000,
    endsAt: undefined,
    raisedCents: 3000,
    contributions: 6,
    ...overrides,
  })
}

describe('selectShownFundingGoal', () => {
  test('shows nothing without goals', () => {
    expect(selectShownFundingGoal(undefined, NOW)).toBeUndefined()
    expect(selectShownFundingGoal({}, NOW)).toBeUndefined()
  })

  test('shows a running dated goal over the monthly goal', () => {
    const dated = goal()
    expect(selectShownFundingGoal({ dated, monthly: monthlyGoal() }, NOW)).toEqual({
      goal: dated,
      ended: false,
    })
  })

  test('treats a dated goal whose end has passed as ended, whatever the server said', () => {
    const dated = goal({ endsAt: NOW - HOUR_MS, ended: false })
    expect(selectShownFundingGoal({ dated, monthly: monthlyGoal() }, NOW)).toEqual({
      goal: dated,
      ended: true,
    })
  })

  test('believes the server that a goal has ended even if the local clock is behind', () => {
    const dated = goal({ endsAt: NOW + 5000, ended: true })
    expect(selectShownFundingGoal({ dated }, NOW)).toEqual({ goal: dated, ended: true })
  })

  test('keeps showing an ended dated goal until 7 days after it ended', () => {
    const dated = goal({ endsAt: NOW - 7 * DAY_MS + 1, ended: true })
    expect(selectShownFundingGoal({ dated }, NOW)?.goal).toBe(dated)
  })

  test('drops a dated goal 7 days after it ended and falls back to the monthly goal', () => {
    const dated = goal({ endsAt: NOW - 7 * DAY_MS, ended: true })
    const monthly = monthlyGoal()
    expect(selectShownFundingGoal({ dated, monthly }, NOW)).toEqual({
      goal: monthly,
      ended: false,
    })
    expect(selectShownFundingGoal({ dated }, NOW)).toBeUndefined()
  })

  test('shows the monthly goal when there is no dated goal', () => {
    const monthly = monthlyGoal()
    expect(selectShownFundingGoal({ monthly }, NOW)).toEqual({ goal: monthly, ended: false })
  })

  test('drops a monthly goal as soon as it ends', () => {
    expect(
      selectShownFundingGoal({ monthly: monthlyGoal({ endsAt: NOW - 1 }) }, NOW),
    ).toBeUndefined()
    expect(
      selectShownFundingGoal({ monthly: monthlyGoal({ endsAt: NOW + DAY_MS, ended: true }) }, NOW),
    ).toBeUndefined()
  })

  test("doesn't show a goal before it starts", () => {
    expect(selectShownFundingGoal({ dated: goal({ startsAt: NOW + 1 }) }, NOW)).toBeUndefined()
  })
})

describe('nextFundingGoalsChangeAt', () => {
  test('is undefined when nothing is coming up', () => {
    expect(nextFundingGoalsChangeAt(undefined, NOW)).toBeUndefined()
    expect(nextFundingGoalsChangeAt({ monthly: monthlyGoal() }, NOW)).toBeUndefined()
  })

  test('is the end of a running dated goal', () => {
    expect(nextFundingGoalsChangeAt({ dated: goal() }, NOW)).toBe(NOW + 12 * DAY_MS)
  })

  test('is when an ended dated goal stops being shown', () => {
    const dated = goal({ endsAt: NOW - DAY_MS, ended: true })
    expect(nextFundingGoalsChangeAt({ dated }, NOW)).toBe(NOW + 6 * DAY_MS)
  })

  test('is the end of the monthly goal', () => {
    expect(nextFundingGoalsChangeAt({ monthly: monthlyGoal({ endsAt: NOW + HOUR_MS }) }, NOW)).toBe(
      NOW + HOUR_MS,
    )
  })

  test('is just after the next goal starts, if that comes first', () => {
    expect(nextFundingGoalsChangeAt({ dated: goal(), nextStartAt: NOW + DAY_MS }, NOW)).toBe(
      NOW + DAY_MS + NEXT_START_FETCH_DELAY_MS,
    )
  })

  test('skips instants that have already passed', () => {
    const goals = { dated: goal({ endsAt: NOW }), nextStartAt: NOW - 5 * DAY_MS }
    expect(nextFundingGoalsChangeAt(goals, NOW)).toBe(NOW + 7 * DAY_MS)
  })

  test('can be further away than a single timeout can wait', () => {
    const at = nextFundingGoalsChangeAt({ dated: goal({ endsAt: NOW + 60 * DAY_MS }) }, NOW)!
    expect(at - NOW).toBeGreaterThan(MAX_TIMEOUT_MS)
  })
})

describe('isNextStartDue', () => {
  test('is due once the next start (and the fetch delay) has passed', () => {
    const goals = { nextStartAt: NOW }
    expect(isNextStartDue(goals, NOW)).toBe(false)
    expect(isNextStartDue(goals, NOW + NEXT_START_FETCH_DELAY_MS)).toBe(true)
    expect(isNextStartDue({}, NOW)).toBe(false)
  })
})

describe('nextStartRetryDelay', () => {
  test('starts at 5 seconds and doubles', () => {
    expect(nextStartRetryDelay(0)).toBe(5000)
    expect(nextStartRetryDelay(1)).toBe(10_000)
    expect(nextStartRetryDelay(2)).toBe(20_000)
    expect(nextStartRetryDelay(5)).toBe(160_000)
  })

  test('stops growing at 5 minutes', () => {
    expect(nextStartRetryDelay(6)).toBe(NEXT_START_RETRY_MAX_DELAY_MS)
    expect(nextStartRetryDelay(100)).toBe(NEXT_START_RETRY_MAX_DELAY_MS)
  })
})

describe('dueStartFetchAt', () => {
  const due = { nextStartAt: NOW - NEXT_START_FETCH_DELAY_MS }

  test('is undefined while no start is due', () => {
    expect(dueStartFetchAt(undefined, NOW, undefined)).toBeUndefined()
    expect(dueStartFetchAt({ dated: goal() }, NOW, { count: 3, lastAt: NOW })).toBeUndefined()
    expect(dueStartFetchAt({ nextStartAt: NOW }, NOW, { count: 1, lastAt: NOW })).toBeUndefined()
  })

  test('is right away when no fetch was made for the due start', () => {
    expect(dueStartFetchAt(due, NOW, undefined)).toBe(NOW)
  })

  test('backs off from the last fetch with each one that still reported the start', () => {
    const lastAt = NOW - 1000
    expect(dueStartFetchAt(due, NOW, { count: 1, lastAt })).toBe(
      lastAt + NEXT_START_RETRY_FIRST_DELAY_MS,
    )
    expect(dueStartFetchAt(due, NOW, { count: 2, lastAt })).toBe(
      lastAt + 2 * NEXT_START_RETRY_FIRST_DELAY_MS,
    )
    expect(dueStartFetchAt(due, NOW, { count: 50, lastAt })).toBe(
      lastAt + NEXT_START_RETRY_MAX_DELAY_MS,
    )
  })

  test('can be in the past when a retry is overdue', () => {
    expect(dueStartFetchAt(due, NOW, { count: 1, lastAt: NOW - DAY_MS })).toBeLessThan(NOW)
  })
})

describe('getFundingGoalTimeLeft', () => {
  test('counts whole days, rounding up', () => {
    expect(getFundingGoalTimeLeft(NOW + 12 * DAY_MS, NOW)).toEqual({ unit: 'days', count: 12 })
    expect(getFundingGoalTimeLeft(NOW + 11 * DAY_MS + 1, NOW)).toEqual({ unit: 'days', count: 12 })
    expect(getFundingGoalTimeLeft(NOW + DAY_MS, NOW)).toEqual({ unit: 'days', count: 1 })
  })

  test('counts hours on the last day', () => {
    expect(getFundingGoalTimeLeft(NOW + DAY_MS - 1, NOW)).toEqual({ unit: 'hours', count: 24 })
    expect(getFundingGoalTimeLeft(NOW + 2 * HOUR_MS, NOW)).toEqual({ unit: 'hours', count: 2 })
    expect(getFundingGoalTimeLeft(NOW + HOUR_MS + 1, NOW)).toEqual({ unit: 'hours', count: 2 })
    expect(getFundingGoalTimeLeft(NOW + 1, NOW)).toEqual({ unit: 'hours', count: 1 })
  })

  test('is undefined once the end has passed', () => {
    expect(getFundingGoalTimeLeft(NOW, NOW)).toBeUndefined()
    expect(getFundingGoalTimeLeft(NOW - DAY_MS, NOW)).toBeUndefined()
  })
})

describe('getFundingGoalBarFill', () => {
  test('fills the share of the target raised', () => {
    expect(getFundingGoalBarFill(64_000, 100_000)).toEqual({ others: 0.64, fromYou: 0 })
    expect(getFundingGoalBarFill(0, 100_000)).toEqual({ others: 0, fromYou: 0 })
  })

  test('is full past the target', () => {
    expect(getFundingGoalBarFill(124_000, 100_000)).toEqual({ others: 1, fromYou: 0 })
  })

  test("makes the user's part the trailing part of the server's total", () => {
    const fill = getFundingGoalBarFill(4500, 5000, 1500)
    expect(fill.others).toBeCloseTo(0.6)
    expect(fill.fromYou).toBeCloseTo(0.3)
  })

  test("never adds the user's part to a total that hasn't caught up with it", () => {
    // The total is still what it was before the user's $25 was recorded
    const fill = getFundingGoalBarFill(64_000, 100_000, 2500)
    expect(fill.others + fill.fromYou).toBeCloseTo(0.64)
    expect(fill.fromYou).toBeCloseTo(0.025)
  })

  test("doesn't let the user's part be more than the total", () => {
    expect(getFundingGoalBarFill(1000, 100_000, 2500)).toEqual({ others: 0, fromYou: 0.01 })
  })

  test("keeps the user's part at the end of a full bar past the target", () => {
    const fill = getFundingGoalBarFill(124_000, 100_000, 2500)
    expect(fill.others).toBeCloseTo(0.975)
    expect(fill.fromYou).toBeCloseTo(0.025)
    expect(getFundingGoalBarFill(124_000, 1000, 2500)).toEqual({ others: 0, fromYou: 1 })
  })
})

describe('getFromYouCents', () => {
  const dated = { goal: goal(), ended: false }
  const monthly = { goal: monthlyGoal(), ended: false }

  test('counts a one-time payment made toward the shown dated goal', () => {
    expect(
      getFromYouCents(dated, { kind: 'oneTime', amountCents: 2500, fundingGoalId: 'dated-1' }),
    ).toBe(2500)
  })

  test("doesn't count a payment made toward nothing or toward another goal", () => {
    expect(getFromYouCents(dated, { kind: 'oneTime', amountCents: 2500 })).toBeUndefined()
    expect(
      getFromYouCents(dated, { kind: 'oneTime', amountCents: 2500, fundingGoalId: 'other' }),
    ).toBeUndefined()
    expect(getFromYouCents(dated, { kind: 'monthly', amountCents: 1500 })).toBeUndefined()
  })

  test('counts monthly support started while the monthly goal is shown', () => {
    expect(getFromYouCents(monthly, { kind: 'monthly', amountCents: 1500 })).toBe(1500)
    expect(getFromYouCents(monthly, { kind: 'oneTime', amountCents: 1500 })).toBeUndefined()
  })

  test('is undefined without a goal or a thank-you', () => {
    expect(getFromYouCents(undefined, { kind: 'monthly', amountCents: 1500 })).toBeUndefined()
    expect(getFromYouCents(monthly, undefined)).toBeUndefined()
  })
})

describe('getThanksFundingGoalId', () => {
  const running = { goal: goal(), ended: false }
  const ended = { goal: goal({ endsAt: NOW - HOUR_MS }), ended: true }

  test('uses the goal the server recorded the payment with', () => {
    expect(getThanksFundingGoalId('dated-1', { fundingGoalId: 'dated-1' }, running)).toBe('dated-1')
    expect(getThanksFundingGoalId('dated-1', { fundingGoalId: 'dated-1' }, ended)).toBe('dated-1')
    expect(getThanksFundingGoalId(undefined, { fundingGoalId: 'dated-1' }, undefined)).toBe(
      'dated-1',
    )
  })

  test('counts toward no goal when the server recorded the payment without one', () => {
    expect(getThanksFundingGoalId('dated-1', {}, running)).toBeUndefined()
    expect(getThanksFundingGoalId('dated-1', {}, ended)).toBeUndefined()
  })

  test("until the server records it, uses the checkout's goal while that goal runs", () => {
    expect(getThanksFundingGoalId('dated-1', undefined, running)).toBe('dated-1')
    expect(getThanksFundingGoalId('dated-1', undefined, ended)).toBeUndefined()
    expect(getThanksFundingGoalId('other', undefined, running)).toBeUndefined()
    expect(
      getThanksFundingGoalId('dated-1', undefined, { goal: monthlyGoal(), ended: false }),
    ).toBeUndefined()
    expect(getThanksFundingGoalId('dated-1', undefined, undefined)).toBeUndefined()
    expect(getThanksFundingGoalId(undefined, undefined, running)).toBeUndefined()
  })

  test('feeds what the user gave to the goal block only when it counts toward the goal', () => {
    const thanks = (recorded: { fundingGoalId?: string } | undefined) => ({
      kind: 'oneTime' as const,
      amountCents: 1000,
      fundingGoalId: getThanksFundingGoalId('dated-1', recorded, ended),
    })
    expect(getFromYouCents(ended, thanks({ fundingGoalId: 'dated-1' }))).toBe(1000)
    expect(getFromYouCents(ended, thanks({}))).toBeUndefined()
    expect(getFromYouCents(ended, thanks(undefined))).toBeUndefined()
  })
})
