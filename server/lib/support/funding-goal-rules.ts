import {
  ENDED_FUNDING_GOAL_SHOWN_DAYS,
  GetFundingGoalsResponse,
} from '../../../common/support/funding-goals'
import { FundingGoal } from './funding-goal-models'
import { FundingGoalPaymentGroup, MonthlyGoalSubscriptionInput } from './support-models'
import { paymentCountsAsSupport, subscriptionCountsAsSupport } from './supporter-status'

export const ENDED_FUNDING_GOAL_SHOWN_MS = ENDED_FUNDING_GOAL_SHOWN_DAYS * 24 * 60 * 60 * 1000

export interface FundingGoalTotals {
  raisedCents: number
  contributions: number
}

/** Whether `goal` is running at `time`: it has started and hasn't ended. */
export function isRunningAt(goal: Pick<FundingGoal, 'startsAt' | 'endsAt'>, time: Date): boolean {
  return (
    Number(goal.startsAt) <= Number(time) &&
    (goal.endsAt === undefined || Number(goal.endsAt) > Number(time))
  )
}

/**
 * Returns the goal a one-time payment made toward `goal` (as asked for when its checkout started)
 * counts toward: `goal` if it's a dated goal that was running when the payment was made. Otherwise
 * the payment is ordinary support and `undefined` is returned, e.g. for a payment that went through
 * after the goal ended or a goal that no longer exists.
 */
export function fundingGoalIdForPayment(
  goal: FundingGoal | undefined,
  paidAt: Date,
): string | undefined {
  return goal && goal.kind === 'dated' && isRunningAt(goal, paidAt) ? goal.id : undefined
}

/**
 * Adds up the payments made toward a dated goal. A payment counts for its amount minus what was
 * refunded of it, unless it was fully refunded or disputed, in which case it doesn't count at all.
 */
export function computeDatedGoalTotals(
  groups: ReadonlyArray<Pick<FundingGoalPaymentGroup, 'status' | 'payments' | 'netCents'>>,
): FundingGoalTotals {
  let raisedCents = 0
  let contributions = 0
  for (const group of groups) {
    if (paymentCountsAsSupport(group.status)) {
      raisedCents += group.netCents
      contributions += group.payments
    }
  }
  return { raisedCents, contributions }
}

/**
 * Adds up the subscriptions that count toward the monthly goal: those that currently count as paid
 * monthly support, by the same rule as the Supporter badge (see `subscriptionCountsAsSupport`).
 * Each counts for what its latest payment was worth after refunds, not for its current price, so
 * the total only moves with money that was actually paid or refunded.
 */
export function computeMonthlyGoalTotals(
  subscriptions: ReadonlyArray<MonthlyGoalSubscriptionInput>,
): FundingGoalTotals {
  let raisedCents = 0
  let contributions = 0
  for (const subscription of subscriptions) {
    if (subscriptionCountsAsSupport(subscription)) {
      raisedCents += subscription.latestPaymentNetCents ?? 0
      contributions += 1
    }
  }
  return { raisedCents, contributions }
}

/**
 * Whether `goal` can be deleted, given the payment groups made toward it (of every status): only
 * when no payment references it, since refunded and disputed payments still do. Payments are never
 * made toward a monthly goal, so it can always be deleted.
 */
export function canDeleteFundingGoal(
  goal: Pick<FundingGoal, 'kind'>,
  paymentGroups: ReadonlyArray<Pick<FundingGoalPaymentGroup, 'payments'>>,
): boolean {
  return goal.kind === 'monthly' || paymentGroups.every(group => group.payments === 0)
}

export interface VisibleFundingGoals {
  /** The running dated goal, or else the most recently ended one if it ended recently enough. */
  dated?: FundingGoal
  /** The running monthly goal. */
  monthly?: FundingGoal
  /** When the next goal that hasn't started yet starts. */
  nextStartAt?: Date
}

/**
 * Picks the goals a visitor to the Support page sees at `now` from `goals`, which must include
 * every goal that hasn't ended or ended within `ENDED_FUNDING_GOAL_SHOWN_DAYS` of `now`.
 */
export function selectVisibleFundingGoals(
  goals: ReadonlyArray<FundingGoal>,
  now: Date,
): VisibleFundingGoals {
  const nowMs = Number(now)
  let runningDated: FundingGoal | undefined
  let endedDated: FundingGoal | undefined
  let monthly: FundingGoal | undefined
  let nextStartMs: number | undefined

  for (const goal of goals) {
    if (Number(goal.startsAt) > nowMs) {
      nextStartMs = Math.min(nextStartMs ?? Infinity, Number(goal.startsAt))
    } else if (isRunningAt(goal, now)) {
      if (goal.kind === 'dated') {
        runningDated = goal
      } else {
        monthly = goal
      }
    } else if (
      goal.kind === 'dated' &&
      goal.endsAt !== undefined &&
      Number(goal.endsAt) > nowMs - ENDED_FUNDING_GOAL_SHOWN_MS &&
      (!endedDated || Number(goal.endsAt) > Number(endedDated.endsAt))
    ) {
      endedDated = goal
    }
  }

  return {
    dated: runningDated ?? endedDated,
    monthly,
    nextStartAt: nextStartMs !== undefined ? new Date(nextStartMs) : undefined,
  }
}

/**
 * The longest a computed copy of the visible goals is reused, in milliseconds. Every change to
 * goals or to what they've raised is meant to replace the copy right away; this bounds how stale it
 * gets if one doesn't.
 */
export const VISIBLE_FUNDING_GOALS_MAX_AGE_MS = 60 * 1000

/**
 * Returns until when (in epoch milliseconds) `goals`, the visible goals as computed at
 * `computedAt`, stay accurate without anything being written: the earliest of the next instant the
 * passing of time alone changes them (the next goal starts, the dated goal ends or stops being
 * shown, the monthly goal ends) and `VISIBLE_FUNDING_GOALS_MAX_AGE_MS` after `computedAt`.
 */
export function visibleFundingGoalsValidUntil(
  goals: GetFundingGoalsResponse,
  computedAt: number,
): number {
  const changesAt = [
    goals.nextStartAt,
    goals.dated?.endsAt,
    goals.dated?.endsAt !== undefined
      ? goals.dated.endsAt + ENDED_FUNDING_GOAL_SHOWN_MS
      : undefined,
    goals.monthly?.endsAt,
  ]
  let validUntil = computedAt + VISIBLE_FUNDING_GOALS_MAX_AGE_MS
  for (const time of changesAt) {
    if (time !== undefined && time > computedAt) {
      validUntil = Math.min(validUntil, time)
    }
  }
  return validUntil
}
