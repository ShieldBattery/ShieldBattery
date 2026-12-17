import { atom, useAtomValue } from 'jotai'
import { useEffect } from 'react'
import { getErrorStack } from '../../common/errors'
import { FundingGoalsEvent, GetFundingGoalsResponse } from '../../common/support/funding-goals'
import { dispatch } from '../dispatch-registry'
import { jotaiStore } from '../jotai-store'
import logger from '../logging/logger'
import { getFundingGoals } from './action-creators'
import {
  dueStartFetchAt,
  DueStartFetches,
  isNextStartDue,
  MAX_TIMEOUT_MS,
  nextFundingGoalsChangeAt,
  selectShownFundingGoal,
  ShownFundingGoal,
} from './funding-goal-display'

/** The funding goals as the server last sent them, fetched or pushed over the socket. */
const fundingGoalsAtom = atom<Readonly<GetFundingGoalsResponse> | undefined>(undefined)

/**
 * The time the shown goal was last worked out for. It moves when goals arrive and when one of them
 * starts or ends by the clock, so the shown goal changes at those instants and no more often.
 */
const fundingGoalsClockAtom = atom(Date.now())

/** The goal the Support page and the home page show, if any. */
export const shownFundingGoalAtom = atom(get =>
  selectShownFundingGoal(get(fundingGoalsAtom), get(fundingGoalsClockAtom)),
)

/** The time `shownFundingGoalAtom` was worked out for, in epoch milliseconds. */
export const fundingGoalsClockMsAtom = atom(get => get(fundingGoalsClockAtom))

let consumers = 0
let changeTimer: ReturnType<typeof setTimeout> | undefined
let fetchAbortController: AbortController | undefined
/** Counts the updates pushed over the socket, so a fetch that was overtaken by one is dropped. */
let pushedUpdates = 0
/**
 * The fetches made for a scheduled start that was already due by this client's clock, and the
 * start they were made for. Cleared once that start is no longer due.
 */
let dueStartFetches: (DueStartFetches & { nextStartAt: number }) | undefined

function setFundingGoals(goals: Readonly<GetFundingGoalsResponse>) {
  jotaiStore.set(fundingGoalsAtom, goals)
  updateClock()
}

/**
 * Returns when to fetch the goals for the scheduled start they report if it's due by `now`, i.e.
 * the server hasn't shown the goal yet even though this client's clock says it has started.
 */
function getDueStartFetchAt(now: number): number | undefined {
  const goals = jotaiStore.get(fundingGoalsAtom)
  return dueStartFetchAt(
    goals,
    now,
    dueStartFetches?.nextStartAt === goals?.nextStartAt ? dueStartFetches : undefined,
  )
}

/**
 * Moves the clock to now and waits for the next instant the shown goal can change by itself, or
 * the goals need fetching again to pick up a scheduled goal that has started.
 */
function updateClock() {
  const now = Date.now()
  jotaiStore.set(fundingGoalsClockAtom, now)

  clearTimeout(changeTimer)
  changeTimer = undefined
  if (consumers === 0) {
    return
  }

  const goals = jotaiStore.get(fundingGoalsAtom)
  if (!isNextStartDue(goals, now)) {
    dueStartFetches = undefined
  }
  const wakeAt = Math.min(
    nextFundingGoalsChangeAt(goals, now) ?? Infinity,
    getDueStartFetchAt(now) ?? Infinity,
  )
  if (wakeAt !== Infinity) {
    // An instant further away than a timeout can wait just gets checked again on the way there.
    changeTimer = setTimeout(onChangeTime, Math.min(Math.max(0, wakeAt - now), MAX_TIMEOUT_MS))
  }
}

function onChangeTime() {
  changeTimer = undefined
  const now = Date.now()
  const fetchAt = getDueStartFetchAt(now)
  if (fetchAt !== undefined && fetchAt <= now) {
    fetchFundingGoals()
  }
  updateClock()
}

/**
 * Fetches the funding goals again, e.g. after a checkout was refused because the goal it was for
 * has ended.
 */
export function fetchFundingGoals() {
  fetchAbortController?.abort()
  const abortController = new AbortController()
  fetchAbortController = abortController
  const updatesBefore = pushedUpdates

  const now = Date.now()
  const goals = jotaiStore.get(fundingGoalsAtom)
  if (goals?.nextStartAt !== undefined && isNextStartDue(goals, now)) {
    dueStartFetches = {
      nextStartAt: goals.nextStartAt,
      count: dueStartFetches?.nextStartAt === goals.nextStartAt ? dueStartFetches.count + 1 : 1,
      lastAt: now,
    }
  }

  dispatch(
    getFundingGoals({
      signal: abortController.signal,
      onSuccess: goals => {
        // An update pushed while this was in flight may be newer than what it returned.
        if (pushedUpdates === updatesBefore) {
          setFundingGoals(goals)
        }
      },
      onError: err => {
        logger.error(`Error loading funding goals: ${getErrorStack(err)}`)
      },
    }),
  )
}

/**
 * Stores the funding goals pushed to this client over the socket. Every logged-in client is sent
 * them when its socket connects and whenever they change, whether or not anything shows them.
 */
export function receiveFundingGoalsEvent({ type: _type, ...goals }: FundingGoalsEvent) {
  pushedUpdates++
  setFundingGoals(goals)
}

/**
 * Registers something that shows the funding goals. The first one fetches them (a logged-out
 * visitor, or a client whose socket isn't connected, gets no pushed updates), and while any are
 * registered the shown goal changes when goals start and end. Returns a function that unregisters.
 */
function acquireFundingGoals(): () => void {
  consumers++
  if (consumers === 1) {
    fetchFundingGoals()
    updateClock()
  }

  return () => {
    consumers--
    if (consumers === 0) {
      clearTimeout(changeTimer)
      changeTimer = undefined
      dueStartFetches = undefined
      fetchAbortController?.abort()
      fetchAbortController = undefined
    }
  }
}

/**
 * Returns the funding goal to show, keeping the goals loaded and the shown goal current while the
 * calling component is mounted.
 */
export function useFundingGoals(): ShownFundingGoal | undefined {
  useEffect(() => acquireFundingGoals(), [])
  return useAtomValue(shownFundingGoalAtom)
}
