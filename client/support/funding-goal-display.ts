import {
  ENDED_FUNDING_GOAL_SHOWN_DAYS,
  FundingGoalJson,
  GetFundingGoalsResponse,
} from '../../common/support/funding-goals'
import { SupportKind } from '../../common/support/support'
import { formatUsd } from './support-amounts'

const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS
const ENDED_FUNDING_GOAL_SHOWN_MS = ENDED_FUNDING_GOAL_SHOWN_DAYS * DAY_MS

/**
 * How long after a scheduled goal's start to fetch the goals again. The server only lists a goal
 * once its own clock passes the start, so asking a moment later keeps a client whose clock runs a
 * little ahead from fetching the goals before the server shows the new one.
 */
export const NEXT_START_FETCH_DELAY_MS = 1000

/** The longest delay `setTimeout` takes; longer ones fire at once. */
export const MAX_TIMEOUT_MS = 2 ** 31 - 1

/** The goal shown on the Support page and the home page, and whether it has ended. */
export interface ShownFundingGoal {
  goal: FundingGoalJson
  ended: boolean
}

function hasEnded(goal: FundingGoalJson, now: number): boolean {
  return goal.ended || (goal.endsAt !== undefined && goal.endsAt <= now)
}

/**
 * Picks the goal to show at `now` from what the server last sent: the dated goal while it runs and
 * for `ENDED_FUNDING_GOAL_SHOWN_DAYS` after it ends, otherwise the monthly goal while it runs.
 * Goals start and end by the clock without the server saying so, so this checks their times rather
 * than trusting the response to still be current.
 */
export function selectShownFundingGoal(
  goals: Readonly<GetFundingGoalsResponse> | undefined,
  now: number,
): ShownFundingGoal | undefined {
  const dated = goals?.dated
  if (dated && dated.startsAt <= now) {
    const ended = hasEnded(dated, now)
    if (
      !ended ||
      (dated.endsAt !== undefined && dated.endsAt + ENDED_FUNDING_GOAL_SHOWN_MS > now)
    ) {
      return { goal: dated, ended }
    }
  }

  const monthly = goals?.monthly
  if (monthly && monthly.startsAt <= now && !hasEnded(monthly, now)) {
    return { goal: monthly, ended: false }
  }

  return undefined
}

/**
 * Returns the next instant after `now` at which the shown goal can change without the server
 * publishing anything: a goal ending, an ended dated goal stopping being shown, or a scheduled goal
 * starting (which needs the goals to be fetched again). Undefined if nothing is coming up.
 */
export function nextFundingGoalsChangeAt(
  goals: Readonly<GetFundingGoalsResponse> | undefined,
  now: number,
): number | undefined {
  const candidates: number[] = []
  if (goals?.dated) {
    candidates.push(goals.dated.startsAt)
    if (goals.dated.endsAt !== undefined) {
      candidates.push(goals.dated.endsAt, goals.dated.endsAt + ENDED_FUNDING_GOAL_SHOWN_MS)
    }
  }
  if (goals?.monthly) {
    candidates.push(goals.monthly.startsAt)
    if (goals.monthly.endsAt !== undefined) {
      candidates.push(goals.monthly.endsAt)
    }
  }
  if (goals?.nextStartAt !== undefined) {
    candidates.push(goals.nextStartAt + NEXT_START_FETCH_DELAY_MS)
  }

  let next: number | undefined
  for (const at of candidates) {
    if (at > now && (next === undefined || at < next)) {
      next = at
    }
  }
  return next
}

/** Whether a goal that the server said is scheduled to start has started by `now`. */
export function isNextStartDue(
  goals: Readonly<GetFundingGoalsResponse> | undefined,
  now: number,
): boolean {
  return goals?.nextStartAt !== undefined && goals.nextStartAt + NEXT_START_FETCH_DELAY_MS <= now
}

/** How long to wait before fetching the goals again the first time a due start hasn't shown up. */
export const NEXT_START_RETRY_FIRST_DELAY_MS = 5000
/** The longest wait between fetches for a due start that hasn't shown up. */
export const NEXT_START_RETRY_MAX_DELAY_MS = 5 * 60 * 1000

/**
 * How long to wait before fetching the goals again when they still report a scheduled start that
 * is due by this client's clock, after `retries` such fetches were already retried: the wait starts
 * at `NEXT_START_RETRY_FIRST_DELAY_MS` and doubles each time, up to `NEXT_START_RETRY_MAX_DELAY_MS`.
 * The server only shows a goal once its own clock passes the start, so a client clock that runs
 * ahead keeps getting the same `nextStartAt` back for a while.
 */
export function nextStartRetryDelay(retries: number): number {
  return Math.min(NEXT_START_RETRY_FIRST_DELAY_MS * 2 ** retries, NEXT_START_RETRY_MAX_DELAY_MS)
}

/** The fetches made for a scheduled start since it was due: how many, and when the last one was. */
export interface DueStartFetches {
  count: number
  lastAt: number
}

/**
 * Returns when to fetch the goals for the scheduled start they report, if it's due by `now`: right
 * away if no fetch was made for it since it was due (`previous` is undefined), otherwise
 * `nextStartRetryDelay` after the last fetch. Undefined while no start is due.
 */
export function dueStartFetchAt(
  goals: Readonly<GetFundingGoalsResponse> | undefined,
  now: number,
  previous: DueStartFetches | undefined,
): number | undefined {
  if (!isNextStartDue(goals, now)) {
    return undefined
  }
  return previous ? previous.lastAt + nextStartRetryDelay(previous.count - 1) : now
}

/** How long a goal has left, counted the way it's shown: whole days, or hours on the last day. */
export type FundingGoalTimeLeft = { unit: 'days' | 'hours'; count: number }

/**
 * Returns how long is left until `endsAt`, rounded up: "3 days left" means more than 2 days are
 * left, and the last day counts down in hours instead. Undefined once `endsAt` has passed.
 */
export function getFundingGoalTimeLeft(
  endsAt: number,
  now: number,
): FundingGoalTimeLeft | undefined {
  const remainingMs = endsAt - now
  if (remainingMs <= 0) {
    return undefined
  }
  if (remainingMs < DAY_MS) {
    return { unit: 'hours', count: Math.max(1, Math.ceil(remainingMs / HOUR_MS)) }
  }
  return { unit: 'days', count: Math.ceil(remainingMs / DAY_MS) }
}

/** How much of a goal's progress bar is filled, as fractions of the whole bar. */
export interface FundingGoalBarFill {
  /** The part filled by everything except `fromYou`. */
  others: number
  /** The trailing part of the fill that stands for what the user just gave. */
  fromYou: number
}

/**
 * Works out a goal's progress bar: the fill is `raisedCents` of `targetCents` (full past the
 * target), and the user's own contribution is the trailing part of it. The server's total is the
 * only total: the user's amount is never added to it, so a total that doesn't include it yet just
 * makes the user's part cover the end of what's there.
 */
export function getFundingGoalBarFill(
  raisedCents: number,
  targetCents: number,
  fromYouCents = 0,
): FundingGoalBarFill {
  if (targetCents <= 0) {
    return { others: 0, fromYou: 0 }
  }
  const fill = Math.min(1, Math.max(0, raisedCents / targetCents))
  const fromYou = Math.min(fill, Math.max(0, Math.min(fromYouCents, raisedCents)) / targetCents)
  return { others: fill - fromYou, fromYou }
}

/** What the support card's thank-you step is showing, as far as the goal block cares. */
export interface SupportThanks {
  kind: SupportKind
  amountCents: number
  /** The goal a one-time payment counts toward, if any. */
  fundingGoalId?: string
}

/**
 * Returns the goal a one-time payment counts toward, for the thank-you step. Once the server has
 * recorded the payment (`recorded` is set), that is the goal it recorded the payment with: a
 * payment started toward a goal that had ended by the time it went through counts toward none.
 * Until then it is `checkoutGoalId`, the goal the checkout was made toward, but only while `shown`
 * says that goal is still running.
 */
export function getThanksFundingGoalId(
  checkoutGoalId: string | undefined,
  recorded: { fundingGoalId?: string } | undefined,
  shown: ShownFundingGoal | undefined,
): string | undefined {
  if (recorded) {
    return recorded.fundingGoalId
  }
  return checkoutGoalId !== undefined &&
    shown?.goal.kind === 'dated' &&
    shown.goal.id === checkoutGoalId &&
    !shown.ended
    ? checkoutGoalId
    : undefined
}

/**
 * Returns how much of the shown goal's total the user just gave, if the thank-you step is showing
 * support that counts toward it: a one-time payment made toward the dated goal, or monthly support
 * while the monthly goal is shown.
 */
export function getFromYouCents(
  shown: ShownFundingGoal | undefined,
  thanks: SupportThanks | undefined,
): number | undefined {
  if (!shown || !thanks) {
    return undefined
  }
  if (shown.goal.kind === 'dated') {
    return thanks.kind === 'oneTime' && thanks.fundingGoalId === shown.goal.id
      ? thanks.amountCents
      : undefined
  }
  return thanks.kind === 'monthly' ? thanks.amountCents : undefined
}

/** Formats a goal amount in dollars, leaving off the cents of whole-dollar amounts. */
export function formatGoalUsd(cents: number, locale: string): string {
  return formatUsd(cents, locale, { trimWholeDollars: true })
}
