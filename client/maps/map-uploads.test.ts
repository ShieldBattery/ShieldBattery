import { expect, test, vi } from 'vitest'
import { FetchError, FetchNetworkError } from '../network/fetch-errors'
import { uploadRetryDelay } from './map-uploads'

vi.mock('../network/site-socket', () => ({ default: {} }))

function fetchError(status: number, body: unknown) {
  return new FetchError(new Response(null, { status }), JSON.stringify(body))
}

test('maps/map-uploads/uploadRetryDelay retries only uploads refused for coming too quickly', () => {
  const tooMany = { code: 'tooManyRequests', message: '', retryAfterMs: 12_000 }
  expect(uploadRetryDelay(fetchError(429, tooMany))).toBe(12_000)
  expect(uploadRetryDelay(fetchError(429, 'Too Many Requests'))).toBeUndefined()
  expect(uploadRetryDelay(fetchError(429, undefined))).toBeUndefined()
  expect(uploadRetryDelay(fetchError(400, { code: 'invalidMapFile' }))).toBeUndefined()
  expect(uploadRetryDelay(new FetchNetworkError(new TypeError('failed')))).toBeUndefined()
})
