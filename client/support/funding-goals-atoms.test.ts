import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { FundingGoalJson, GetFundingGoalsResponse } from '../../common/support/funding-goals'
import { asMockedFunction } from '../../common/testing/mocks'
import type { RequestHandlingSpec } from '../network/abortable-thunk'

vi.mock('./action-creators', () => ({ getFundingGoals: vi.fn() }))
vi.mock('../dispatch-registry', () => ({ dispatch: vi.fn() }))
vi.mock('../logging/logger', () => ({
  default: { verbose: vi.fn(), debug: vi.fn(), warning: vi.fn(), error: vi.fn() },
}))

const SECOND_MS = 1000
const DAY_MS = 24 * 60 * 60 * SECOND_MS
const NOW = 1_800_000_000_000
/** When the scheduled goal starts. The server's clock is a few seconds behind the client's. */
const STARTS_AT = NOW + 10 * SECOND_MS

const scheduledGoal: FundingGoalJson = {
  id: 'dated-1',
  kind: 'dated',
  title: 'Servers in South Africa',
  description: '',
  targetCents: 100_000,
  startsAt: STARTS_AT,
  endsAt: STARTS_AT + 10 * DAY_MS,
  raisedCents: 0,
  contributions: 0,
  ended: false,
}

// The module keeps its state (and the store its atoms) between renders, so each test loads it anew
let atoms: typeof import('./funding-goals-atoms')
let jotaiStore: typeof import('../jotai-store').jotaiStore
let getFundingGoals: typeof import('./action-creators').getFundingGoals

beforeEach(async () => {
  vi.useFakeTimers({ now: NOW })
  vi.resetModules()
  atoms = await import('./funding-goals-atoms')
  ;({ jotaiStore } = await import('../jotai-store'))
  ;({ getFundingGoals } = await import('./action-creators'))
})

afterEach(() => {
  vi.useRealTimers()
})

function fetchCount(): number {
  return asMockedFunction(getFundingGoals).mock.calls.length
}

/** Answers the most recent fetch with `goals`. */
function respond(goals: GetFundingGoalsResponse) {
  const calls = asMockedFunction(getFundingGoals).mock.calls
  const spec = calls[calls.length - 1][0] as RequestHandlingSpec<GetFundingGoalsResponse>
  act(() => {
    spec.onSuccess?.(goals)
  })
}

function advance(ms: number) {
  act(() => {
    vi.advanceTimersByTime(ms)
  })
}

describe('fetching for a scheduled goal', () => {
  test('keeps fetching while the server has not started the goal yet, then shows it', () => {
    const { unmount } = renderHook(() => atoms.useFundingGoals())
    expect(fetchCount()).toBe(1)
    respond({ nextStartAt: STARTS_AT })

    // Just after the start by the client's clock; the server's clock hasn't reached it
    advance(STARTS_AT + SECOND_MS - NOW)
    expect(fetchCount()).toBe(2)
    respond({ nextStartAt: STARTS_AT })
    expect(jotaiStore.get(atoms.shownFundingGoalAtom)).toBeUndefined()

    advance(5 * SECOND_MS - 1)
    expect(fetchCount()).toBe(2)
    advance(1)
    expect(fetchCount()).toBe(3)
    respond({ dated: scheduledGoal })

    expect(jotaiStore.get(atoms.shownFundingGoalAtom)).toEqual({
      goal: scheduledGoal,
      ended: false,
    })
    advance(10 * 60 * SECOND_MS)
    expect(fetchCount()).toBe(3)

    unmount()
  })

  test('waits twice as long after each fetch that still does not show the goal', () => {
    const { unmount } = renderHook(() => atoms.useFundingGoals())
    respond({ nextStartAt: STARTS_AT })
    advance(STARTS_AT + SECOND_MS - NOW)
    expect(fetchCount()).toBe(2)
    respond({ nextStartAt: STARTS_AT })

    advance(5 * SECOND_MS)
    expect(fetchCount()).toBe(3)
    respond({ nextStartAt: STARTS_AT })

    advance(10 * SECOND_MS - 1)
    expect(fetchCount()).toBe(3)
    advance(1)
    expect(fetchCount()).toBe(4)
    respond({ nextStartAt: STARTS_AT })

    advance(20 * SECOND_MS - 1)
    expect(fetchCount()).toBe(4)
    advance(1)
    expect(fetchCount()).toBe(5)

    unmount()
  })

  test('stops fetching once nothing shows the goals', () => {
    const { unmount } = renderHook(() => atoms.useFundingGoals())
    respond({ nextStartAt: STARTS_AT })
    advance(STARTS_AT + SECOND_MS - NOW)
    respond({ nextStartAt: STARTS_AT })

    unmount()
    advance(10 * 60 * SECOND_MS)

    expect(fetchCount()).toBe(2)
  })
})

describe('pushed goals', () => {
  test('are stored while nothing shows them', () => {
    const dated = { ...scheduledGoal, startsAt: NOW - DAY_MS }

    atoms.receiveFundingGoalsEvent({ type: 'update', dated })

    expect(fetchCount()).toBe(0)
    expect(jotaiStore.get(atoms.shownFundingGoalAtom)).toEqual({ goal: dated, ended: false })
  })
})
