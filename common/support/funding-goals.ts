/**
 * The kinds of funding goal:
 * - `dated`: raises money over a stretch of time from one-time payments made toward it. Only
 *   one-time payments made while the goal runs (and started from it) count toward it.
 * - `monthly`: a standing goal for monthly support, e.g. "$50 a month". It counts the monthly
 *   subscriptions that currently pay, each for what its latest payment was worth after refunds, so
 *   its total goes down as well as up. Its target is an amount per month, and payments are never
 *   made toward it.
 */
export type FundingGoalKind = 'dated' | 'monthly'

export const ALL_FUNDING_GOAL_KINDS: ReadonlyArray<FundingGoalKind> = ['dated', 'monthly']

/** The longest a funding goal's title can be, in characters. */
export const FUNDING_GOAL_TITLE_MAX_LENGTH = 80
/** The longest a funding goal's description can be, in characters. */
export const FUNDING_GOAL_DESCRIPTION_MAX_LENGTH = 1000
/** The largest target a funding goal can have, in cents. */
export const FUNDING_GOAL_TARGET_MAX_CENTS = 100_000_000

/**
 * How many days a dated goal keeps being shown, with its final total, after it ends. It's only
 * shown while no other dated goal is running.
 */
export const ENDED_FUNDING_GOAL_SHOWN_DAYS = 7

/** A funding goal and how much has been raised toward it. Contributors are never included. */
export interface FundingGoalJson {
  id: string
  kind: FundingGoalKind
  title: string
  /** Plain text, may contain line breaks. */
  description: string
  /**
   * The amount the goal aims for, in cents. For a `monthly` goal it's an amount per month and is
   * always set. A `dated` goal without one shows only the amount raised.
   */
  targetCents?: number
  /** When the goal starts (or started) running, in epoch milliseconds. */
  startsAt: number
  /** When the goal stops (or stopped) running, in epoch milliseconds. Unset for no end. */
  endsAt?: number
  /**
   * How much has been raised, in cents:
   * - `dated`: the one-time payments made toward the goal, minus what was refunded of them. Fully
   *   refunded and disputed payments don't count.
   * - `monthly`: what the latest payments (minus refunds) of the monthly subscriptions that
   *   currently pay add up to. A change to a subscription's amount doesn't move it until that
   *   amount is paid. This is the current total whatever state the goal is in; no history is kept
   *   for ended goals.
   */
  raisedCents: number
  /**
   * How many contributed: for a `dated` goal the payments counted in `raisedCents`, for a
   * `monthly` goal the subscriptions counted in it (the number of monthly supporters).
   */
  contributions: number
  /**
   * Whether the goal had ended (`endsAt` had passed) when this was produced. A client that keeps
   * the value around should check `endsAt` against the current time itself.
   */
  ended: boolean
}

/**
 * `GET /support/funding-goals`: the goals the Support page shows. Works without logging in, and is
 * the only way a logged-out visitor gets them.
 *
 * Also the payload of `FundingGoalsEvent`, which logged-in clients receive without asking.
 */
export interface GetFundingGoalsResponse {
  /**
   * The running dated goal. If none is running, the dated goal that ended most recently, if it
   * ended less than `ENDED_FUNDING_GOAL_SHOWN_DAYS` ago (its `ended` is then true).
   */
  dated?: FundingGoalJson
  /** The running monthly goal, if there is one. */
  monthly?: FundingGoalJson
  /**
   * When the next goal that hasn't started yet starts, in epoch milliseconds, if one is scheduled.
   * Starting a goal changes what this returns, but nothing is published for it (see
   * `FundingGoalsEvent`), so a client that wants to show it right away should fetch again then.
   */
  nextStartAt?: number
}

/**
 * The websocket path that `FundingGoalsEvent`s are published to. Every logged-in client is
 * subscribed to it when its socket connects, and is sent the current goals then. Logged-out
 * visitors have no socket, so they only have `GET /support/funding-goals`.
 */
export const FUNDING_GOALS_PATH = '/support/funding-goals'

/**
 * Sent on `FUNDING_GOALS_PATH` with the full current goals (the same as
 * `GET /support/funding-goals` returns) to each logged-in client's socket when it connects (unless
 * the goals couldn't be loaded then), and to every connected client whenever something may have
 * changed them: a payment made toward the dated goal is recorded, refunded or disputed; anything
 * changes about monthly support (a subscription or one of its payments); or staff create, edit, end
 * or delete a goal. It's sent after any change to monthly support whether or not the monthly goal's
 * total moved, so an event can arrive with the same totals as the one before.
 *
 * Nothing is published when a goal starts or ends just because its start or end time passes. A
 * client must handle that itself: treat a goal whose `endsAt` has passed as ended (a dated one
 * stays shown with its final total until `ENDED_FUNDING_GOAL_SHOWN_DAYS` after `endsAt`, a monthly
 * one disappears), and fetch again at `nextStartAt` to pick up a goal that starts. A client clock
 * that runs ahead of the server's gets the same `nextStartAt` back, so it should keep fetching now
 * and then until the goal shows up.
 */
export interface FundingGoalsEvent extends GetFundingGoalsResponse {
  type: 'update'
}

/** A funding goal as staff see it in the admin list. */
export interface AdminFundingGoalJson extends FundingGoalJson {
  /**
   * Whether the goal can be deleted: no payment was made toward it, whatever happened to the
   * payment since (refunded and disputed payments still count). A goal that hasn't started, and
   * any monthly goal, can always be deleted.
   */
  canDelete: boolean
}

/** `GET /admin/funding-goals`: every goal, newest start first. */
export interface AdminGetFundingGoalsResponse {
  goals: AdminFundingGoalJson[]
}

/** `POST /admin/funding-goals`: starts or schedules a goal. */
export interface AdminCreateFundingGoalRequest {
  kind: FundingGoalKind
  /** At most `FUNDING_GOAL_TITLE_MAX_LENGTH` characters. */
  title: string
  /** At most `FUNDING_GOAL_DESCRIPTION_MAX_LENGTH` characters. May be empty. */
  description: string
  /** Required for a `monthly` goal, where it's per month. At most `FUNDING_GOAL_TARGET_MAX_CENTS`. */
  targetCents?: number
  /** Epoch milliseconds. A time in the past (or now) starts the goal now. */
  startsAt: number
  /** Epoch milliseconds, after `startsAt` and in the future. Leave unset for no end. */
  endsAt?: number
}

/**
 * `PUT /admin/funding-goals/:goalId`: replaces a goal's details. Fields left unset are cleared, so
 * send the whole goal. A goal that has ended can't be edited.
 */
export interface AdminUpdateFundingGoalRequest {
  title: string
  description: string
  /** Required for a `monthly` goal. Unset removes the target of a `dated` goal. */
  targetCents?: number
  /**
   * Epoch milliseconds. Only a goal that hasn't started yet can change it (a time in the past or
   * now starts it now); for a running goal it must be its current `startsAt`.
   */
  startsAt: number
  /** Epoch milliseconds, after `startsAt` and in the future. Unset for no end. */
  endsAt?: number
}

/** The response to creating, editing or ending a goal. */
export interface AdminFundingGoalResponse {
  goal: AdminFundingGoalJson
}

export enum FundingGoalErrorCode {
  NotFound = 'notFound',
  /** The goal's time would overlap another goal of the same kind. */
  Overlap = 'overlap',
  /** The goal has ended, so it can't be changed anymore. */
  Ended = 'ended',
  /** The goal has started, so its start time can't change. */
  AlreadyStarted = 'alreadyStarted',
  /** The goal hasn't started, so it can't be ended (it can be deleted instead). */
  NotStarted = 'notStarted',
  /** The end time isn't after the start time, or is in the past. */
  InvalidEndTime = 'invalidEndTime',
  /** Payments were made toward the goal, so it can't be deleted. */
  HasPayments = 'hasPayments',
  /** A monthly goal was given no target. */
  TargetRequired = 'targetRequired',
}

/** Whether a goal is running at `now`: it has started and hasn't ended. */
export function isFundingGoalRunning(
  goal: { startsAt: number; endsAt?: number },
  now: number,
): boolean {
  return goal.startsAt <= now && (goal.endsAt === undefined || goal.endsAt > now)
}
