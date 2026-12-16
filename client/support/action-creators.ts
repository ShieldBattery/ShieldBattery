import {
  CreateSupportCheckoutSessionRequest,
  CreateSupportCheckoutSessionResponse,
  GetSupportStatusResponse,
} from '../../common/support/support'
import { apiUrl } from '../../common/urls'
import type { ThunkAction } from '../dispatch-registry'
import { abortableThunk, RequestHandlingSpec } from '../network/abortable-thunk'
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
