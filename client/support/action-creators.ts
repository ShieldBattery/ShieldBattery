import { getErrorStack } from '../../common/errors'
import { GetFundingGoalsResponse } from '../../common/support/funding-goals'
import {
  CreateSupportCardSetupResponse,
  CreateSupportCheckoutSessionRequest,
  CreateSupportCheckoutSessionResponse,
  GetSupportStatusResponse,
  SaveSupportCardRequest,
  SaveSupportCardResponse,
  UpdateSupportAmountRequest,
} from '../../common/support/support'
import { apiUrl } from '../../common/urls'
import type { ThunkAction } from '../dispatch-registry'
import logger from '../logging/logger'
import { abortableThunk, RequestHandlingSpec } from '../network/abortable-thunk'
import { clientId } from '../network/client-id'
import { encodeBodyAsParams, fetchJson } from '../network/fetch'

export function getSupportStatus(spec: RequestHandlingSpec<GetSupportStatusResponse>): ThunkAction {
  return abortableThunk(spec, async () => {
    return await fetchJson<GetSupportStatusResponse>(apiUrl`support/status`, {
      signal: spec.signal,
    })
  })
}

export function createSupportCheckoutSession(
  request: CreateSupportCheckoutSessionRequest,
  spec: RequestHandlingSpec<CreateSupportCheckoutSessionResponse>,
): ThunkAction {
  return abortableThunk(spec, async () => {
    return await fetchJson<CreateSupportCheckoutSessionResponse>(apiUrl`support/checkout-session`, {
      method: 'POST',
      body: encodeBodyAsParams<CreateSupportCheckoutSessionRequest>(request),
      signal: spec.signal,
    })
  })
}

/** Changes the amount of the user's monthly support, starting with its next payment. */
export function updateSupportAmount(
  request: UpdateSupportAmountRequest,
  spec: RequestHandlingSpec<GetSupportStatusResponse>,
): ThunkAction {
  return abortableThunk(spec, async () => {
    return await fetchJson<GetSupportStatusResponse>(apiUrl`support/subscription/amount`, {
      method: 'POST',
      body: encodeBodyAsParams<UpdateSupportAmountRequest>(request),
      signal: spec.signal,
    })
  })
}

/** Ends the user's monthly support when its current paid month runs out. */
export function cancelSupport(spec: RequestHandlingSpec<GetSupportStatusResponse>): ThunkAction {
  return abortableThunk(spec, async () => {
    return await fetchJson<GetSupportStatusResponse>(apiUrl`support/subscription/cancel`, {
      method: 'POST',
      signal: spec.signal,
    })
  })
}

/** Keeps monthly support that was set to end renewing as before. */
export function resumeSupport(spec: RequestHandlingSpec<GetSupportStatusResponse>): ThunkAction {
  return abortableThunk(spec, async () => {
    return await fetchJson<GetSupportStatusResponse>(apiUrl`support/subscription/resume`, {
      method: 'POST',
      signal: spec.signal,
    })
  })
}

/** Starts collecting a new card for the user's monthly support. */
export function createSupportCardSetup(
  spec: RequestHandlingSpec<CreateSupportCardSetupResponse>,
): ThunkAction {
  return abortableThunk(spec, async () => {
    return await fetchJson<CreateSupportCardSetupResponse>(
      apiUrl`support/subscription/card-setup`,
      {
        method: 'POST',
        signal: spec.signal,
      },
    )
  })
}

/** Makes the card collected by a confirmed card setup the one monthly support is paid with. */
export function saveSupportCard(
  request: SaveSupportCardRequest,
  spec: RequestHandlingSpec<SaveSupportCardResponse>,
): ThunkAction {
  return abortableThunk(spec, async () => {
    return await fetchJson<SaveSupportCardResponse>(apiUrl`support/subscription/card`, {
      method: 'POST',
      body: encodeBodyAsParams<SaveSupportCardRequest>(request),
      signal: spec.signal,
    })
  })
}

/** Fetches the funding goals the Support page shows. Works logged out. */
export function getFundingGoals(spec: RequestHandlingSpec<GetFundingGoalsResponse>): ThunkAction {
  return abortableThunk(spec, async () => {
    return await fetchJson<GetFundingGoalsResponse>(apiUrl`support/funding-goals`, {
      signal: spec.signal,
    })
  })
}

/**
 * Asks the server to send this client the funding goals whenever they change, starting with the
 * current ones. Only works while logged in and connected. A failure is only logged: the goals that
 * were fetched are still shown, they just don't update live.
 */
export function subscribeToFundingGoals(): ThunkAction {
  return () => {
    fetchJson(apiUrl`support/funding-goals/subscribe?clientId=${clientId}`, {
      method: 'POST',
    }).catch(err => {
      logger.warning(`Error subscribing to funding goals: ${getErrorStack(err)}`)
    })
  }
}

/** Stops the server sending this client funding goal updates. */
export function unsubscribeFromFundingGoals(): ThunkAction {
  return () => {
    fetchJson(apiUrl`support/funding-goals/unsubscribe?clientId=${clientId}`, {
      method: 'POST',
    }).catch(err => {
      logger.warning(`Error unsubscribing from funding goals: ${getErrorStack(err)}`)
    })
  }
}
