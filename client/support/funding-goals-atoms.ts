import { atom, useAtomValue } from 'jotai'
import { useEffect } from 'react'
import { getErrorStack } from '../../common/errors'
import { FundingGoalsEvent, GetFundingGoalsResponse } from '../../common/support/funding-goals'
import { useSelfUser } from '../auth/auth-utils'
import { dispatch } from '../dispatch-registry'
import { jotaiStore } from '../jotai-store'
import logger from '../logging/logger'
import { isConnectedAtom, siteConnectionAtom } from '../network/network-atoms'
import {
  getFundingGoals,
  subscribeToFundingGoals,
  unsubscribeFromFundingGoals,
} from './action-creators'
import {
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

/** How long the last subscriber leaving waits before unsubscribing. */
const UNSUBSCRIBE_DELAY_MS = 1000

let consumers = 0
let subscribers = 0
/** The connection (by when it connected) this client is subscribed to the goals on, if any. */
let subscribedConnection: number | undefined
let unsubscribeTimer: ReturnType<typeof setTimeout> | undefined
let changeTimer: ReturnType<typeof setTimeout> | undefined
let fetchAbortController: AbortController | undefined
/** Counts the updates pushed over the socket, so a fetch that was overtaken by one is dropped. */
let pushedUpdates = 0

function setFundingGoals(goals: Readonly<GetFundingGoalsResponse>) {
  jotaiStore.set(fundingGoalsAtom, goals)
  updateClock()
}

/** Moves the clock to now and waits for the next instant the shown goal can change by itself. */
function updateClock() {
  const now = Date.now()
  jotaiStore.set(fundingGoalsClockAtom, now)

  clearTimeout(changeTimer)
  changeTimer = undefined
  if (consumers === 0) {
    return
  }
  const changeAt = nextFundingGoalsChangeAt(jotaiStore.get(fundingGoalsAtom), now)
  if (changeAt !== undefined) {
    // An instant further away than a timeout can wait just gets checked again on the way there.
    changeTimer = setTimeout(onChangeTime, Math.min(changeAt - now, MAX_TIMEOUT_MS))
  }
}

function onChangeTime() {
  changeTimer = undefined
  if (isNextStartDue(jotaiStore.get(fundingGoalsAtom), Date.now())) {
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

/** Stores the funding goals pushed to this client over the socket. */
export function receiveFundingGoalsEvent({ type: _type, ...goals }: FundingGoalsEvent) {
  pushedUpdates++
  setFundingGoals(goals)
}

/**
 * Registers something that shows the funding goals. The first one fetches them, and while any are
 * registered the shown goal changes when goals start and end. Returns a function that unregisters.
 */
function acquireFundingGoals(): () => void {
  consumers++
  if (consumers === 1) {
    updateClock()
    fetchFundingGoals()
  }

  return () => {
    consumers--
    if (consumers === 0) {
      clearTimeout(changeTimer)
      changeTimer = undefined
      fetchAbortController?.abort()
      fetchAbortController = undefined
    }
  }
}

/**
 * Registers something that wants the funding goals to update live. The first one subscribes this
 * client to them and the last one to leave unsubscribes. Returns a function that unregisters.
 *
 * Unsubscribing waits a moment, and a new registration in that time keeps the subscription instead.
 * Moving between two pages that both show the goals releases and registers within one render, and
 * an unsubscribe and subscribe sent together can reach the server in either order, which could
 * leave the client unsubscribed.
 */
function acquireFundingGoalsSubscription(): () => void {
  subscribers++
  if (subscribers === 1) {
    clearTimeout(unsubscribeTimer)
    unsubscribeTimer = undefined
    // A subscription ends with the socket connection it was made on.
    const connection = jotaiStore.get(siteConnectionAtom).since
    if (subscribedConnection !== connection) {
      subscribedConnection = connection
      dispatch(subscribeToFundingGoals())
    }
  }

  return () => {
    subscribers--
    if (subscribers === 0) {
      unsubscribeTimer = setTimeout(() => {
        unsubscribeTimer = undefined
        const connection = subscribedConnection
        subscribedConnection = undefined
        const { status, since } = jotaiStore.get(siteConnectionAtom)
        if (status === 'connected' && since === connection) {
          dispatch(unsubscribeFromFundingGoals())
        }
      }, UNSUBSCRIBE_DELAY_MS)
    }
  }
}

/**
 * Returns the funding goal to show, keeping the goals loaded (and, when logged in, live) while the
 * calling component is mounted.
 */
export function useFundingGoals(): ShownFundingGoal | undefined {
  const selfUser = useSelfUser()
  const isConnected = useAtomValue(isConnectedAtom)
  // The site socket only connects for logged in users, and a reconnect needs a new subscription.
  const canSubscribe = !!selfUser && isConnected

  useEffect(() => acquireFundingGoals(), [])
  useEffect(() => (canSubscribe ? acquireFundingGoalsSubscription() : undefined), [canSubscribe])

  return useAtomValue(shownFundingGoalAtom)
}
