import { MiningRatesServerAnswer, MiningRatesServerRequest } from '../../common/mining-rates'
import { urlPath } from '../../common/urls'
import { dispatch } from '../dispatch-registry'
import { uploadRetryDelay } from '../maps/map-uploads'
import { fetchJson } from '../network/fetch'
import { describeFetchError } from '../network/fetch-errors'
import { makeServerRsUrl } from '../network/server-url'

function isLoggedIn(): boolean {
  let result = false
  dispatch((_, getState) => {
    result = !!getState().auth.self
  })
  return result
}

/** Asks the server what the app's main process wants to know of mining rates, or to tell it. */
export async function askMiningRatesServer({
  type,
  body,
}: MiningRatesServerRequest): Promise<MiningRatesServerAnswer> {
  if (type === 'send' && !isLoggedIn()) {
    return { type: 'failed', error: 'only logged in users can send mining rates' }
  }
  const path = type === 'send' ? urlPath`/maps/mining-rates` : urlPath`/maps/mining-rates/lookup`
  try {
    return {
      type: 'response',
      body: await fetchJson(makeServerRsUrl(path), { method: 'POST', body: JSON.stringify(body) }),
    }
  } catch (err) {
    const afterMs = uploadRetryDelay(err)
    return afterMs === undefined
      ? { type: 'failed', error: describeFetchError(err) }
      : { type: 'retry', afterMs }
  }
}
