import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { createDeferred, Deferred } from '../../common/async/deferred'
import { MicrotaskBatchRequester } from './batch-requests'

describe('client/network/batch-requests/MicrotaskBatchRequester', () => {
  const dispatch = vi.fn()
  const onError = vi.fn()
  let requests: Array<{ items: ReadonlyArray<number>; response: Deferred<void> }>
  let requester: MicrotaskBatchRequester<number>

  beforeEach(() => {
    requests = []
    requester = new MicrotaskBatchRequester<number>(
      2,
      (_, items) => {
        const response = createDeferred<void>()
        requests.push({ items, response })
        return response
      },
      onError,
    )
  })

  afterEach(() => {
    vi.resetAllMocks()
  })

  const flush = () => new Promise(resolve => setTimeout(resolve, 0))

  test('requests made together are split into requests of the maximum size', async () => {
    for (const id of [1, 2, 3, 2, 4, 5]) {
      requester.request(dispatch, id)
    }
    await flush()

    expect(requests.map(r => r.items)).toEqual([[1, 2], [3, 4], [5]])
  })

  test('tells everyone waiting on an item once its own request has finished', async () => {
    const first = vi.fn()
    const second = vi.fn()
    const other = vi.fn()
    requester.request(dispatch, 1, first)
    requester.request(dispatch, 2)
    requester.request(dispatch, 3, other)
    await flush()
    // Joins the request already in flight
    requester.request(dispatch, 1, second)
    expect(first).not.toHaveBeenCalled()

    requests[0].response.resolve()
    await flush()
    expect(first).toHaveBeenCalledTimes(1)
    expect(second).toHaveBeenCalledTimes(1)
    expect(other).not.toHaveBeenCalled()
    expect(requests).toHaveLength(2)

    requests[1].response.resolve()
    await flush()
    expect(other).toHaveBeenCalledTimes(1)
    expect(first).toHaveBeenCalledTimes(1)
  })

  test('a failed request also finishes, and its items can be requested again', async () => {
    const finished = vi.fn()
    requester.request(dispatch, 1, finished)
    await flush()
    requests[0].response.reject(new Error('Server on fire'))
    await flush()
    expect(finished).toHaveBeenCalledTimes(1)

    requester.request(dispatch, 1, finished)
    await flush()
    expect(requests).toHaveLength(2)
    requests[1].response.resolve()
    await flush()
    expect(finished).toHaveBeenCalledTimes(2)
  })

  test('an item can be requested again while others requested with it are still in flight', async () => {
    const finished = vi.fn()
    for (const id of [1, 2, 3]) {
      requester.request(dispatch, id)
    }
    await flush()
    requests[0].response.resolve()
    await flush()

    requester.request(dispatch, 1, finished)
    requests[1].response.resolve()
    await flush()
    expect(requests.map(r => r.items)).toEqual([[1, 2], [3], [1]])
    expect(finished).not.toHaveBeenCalled()

    requests[2].response.resolve()
    await flush()
    expect(finished).toHaveBeenCalledTimes(1)
  })

  test('a request that throws before starting still finishes', async () => {
    const throwing = new MicrotaskBatchRequester<number>(
      2,
      () => {
        throw new Error('Bad request')
      },
      onError,
    )
    const finished = vi.fn()
    throwing.request(dispatch, 1, finished)
    await flush()

    expect(finished).toHaveBeenCalledTimes(1)
    expect(onError).toHaveBeenCalledTimes(1)
  })
})
