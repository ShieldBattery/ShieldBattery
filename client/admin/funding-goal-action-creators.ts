import {
  AdminCreateFundingGoalRequest,
  AdminFundingGoalResponse,
  AdminGetFundingGoalsResponse,
  AdminUpdateFundingGoalRequest,
} from '../../common/support/funding-goals'
import { apiUrl } from '../../common/urls'
import type { ThunkAction } from '../dispatch-registry'
import { abortableThunk, RequestHandlingSpec } from '../network/abortable-thunk'
import { encodeBodyAsParams, fetchJson } from '../network/fetch'

/** Loads every funding goal, newest start first, with how much each has raised. */
export function adminGetFundingGoals(
  spec: RequestHandlingSpec<AdminGetFundingGoalsResponse>,
): ThunkAction {
  return abortableThunk(spec, async () => {
    return await fetchJson<AdminGetFundingGoalsResponse>(apiUrl`admin/funding-goals`, {
      signal: spec.signal,
    })
  })
}

/** Starts a funding goal, or schedules it if it starts in the future. */
export function adminCreateFundingGoal(
  request: AdminCreateFundingGoalRequest,
  spec: RequestHandlingSpec<AdminFundingGoalResponse>,
): ThunkAction {
  return abortableThunk(spec, async () => {
    return await fetchJson<AdminFundingGoalResponse>(apiUrl`admin/funding-goals`, {
      method: 'POST',
      body: encodeBodyAsParams<AdminCreateFundingGoalRequest>(request),
      signal: spec.signal,
    })
  })
}

/** Replaces a funding goal's details. */
export function adminUpdateFundingGoal(
  goalId: string,
  request: AdminUpdateFundingGoalRequest,
  spec: RequestHandlingSpec<AdminFundingGoalResponse>,
): ThunkAction {
  return abortableThunk(spec, async () => {
    return await fetchJson<AdminFundingGoalResponse>(apiUrl`admin/funding-goals/${goalId}`, {
      method: 'PUT',
      body: encodeBodyAsParams<AdminUpdateFundingGoalRequest>(request),
      signal: spec.signal,
    })
  })
}

/** Ends a running funding goal now. */
export function adminEndFundingGoal(
  goalId: string,
  spec: RequestHandlingSpec<AdminFundingGoalResponse>,
): ThunkAction {
  return abortableThunk(spec, async () => {
    return await fetchJson<AdminFundingGoalResponse>(apiUrl`admin/funding-goals/${goalId}/end`, {
      method: 'POST',
      signal: spec.signal,
    })
  })
}

/** Deletes a funding goal that no payment was made toward. */
export function adminDeleteFundingGoal(
  goalId: string,
  spec: RequestHandlingSpec<void>,
): ThunkAction {
  return abortableThunk(spec, async () => {
    await fetchJson<void>(apiUrl`admin/funding-goals/${goalId}`, {
      method: 'DELETE',
      signal: spec.signal,
    })
  })
}
