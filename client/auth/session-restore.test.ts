import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { asMockedFunction } from '../../common/testing/mocks'
import { jotaiStore } from '../jotai-store'
import { CREDENTIAL_STORAGE, fetchJson } from '../network/fetch'
import { FetchError, FetchNetworkError } from '../network/fetch-errors'
import { initSession } from './action-creators'
import { sessionRestorePendingAtom } from './auth-atoms'
import { isSessionAnswer, restoreSessionInBackground } from './session-restore'

vi.mock('../network/fetch', () => ({
  CREDENTIAL_STORAGE: { get: vi.fn() },
  fetchJson: vi.fn(),
}))
vi.mock('./action-creators', () => ({ initSession: vi.fn() }))

const windowFocus = vi.hoisted(() => {
  let focused = true
  const listeners = new Set<(focused: boolean) => void>()
  return {
    listeners,
    set(value: boolean) {
      focused = value
      for (const listener of listeners) {
        listener(value)
      }
    },
    tracker: {
      isFocused: () => focused,
      addListener: (listener: (focused: boolean) => void) => listeners.add(listener),
      removeListener: (listener: (focused: boolean) => void) => listeners.delete(listener),
    },
  }
})
vi.mock('../dom/window-focus', () => ({ default: windowFocus.tracker }))
vi.mock('../logging/logger', () => ({
  default: { debug: vi.fn(), warning: vi.fn(), error: vi.fn() },
}))

const session = { jwt: 'token' } as any

function fetchError(status: number) {
  return new FetchError(new Response('', { status }), '')
}

let state: { auth: { self?: unknown } }
const dispatch = vi.fn()

function run() {
  const thunk = restoreSessionInBackground({ locale: 'en' }) as any
  thunk(dispatch, () => state)
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(Math, 'random').mockReturnValue(0.5)
  state = { auth: {} }
  dispatch.mockReset()
  asMockedFunction(fetchJson).mockReset()
  asMockedFunction(initSession)
    .mockReset()
    .mockReturnValue('init-session' as any)
  asMockedFunction(CREDENTIAL_STORAGE.get).mockReset().mockReturnValue('token')
  jotaiStore.set(sessionRestorePendingAtom, false)
  windowFocus.set(true)
})

afterEach(async () => {
  // A loop that is still retrying would leave the module refusing to start another one.
  asMockedFunction(CREDENTIAL_STORAGE.get).mockReturnValue(undefined)
  await vi.advanceTimersByTimeAsync(10 * 60_000)
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('isSessionAnswer', () => {
  test.each([410, 401])('treats %i as an answer', status => {
    expect(isSessionAnswer(fetchError(status))).toBe(true)
  })

  test.each([500, 429, 408])('treats %i as no answer', status => {
    expect(isSessionAnswer(fetchError(status))).toBe(false)
  })

  test('treats network failures and timeouts as no answer', () => {
    expect(isSessionAnswer(new FetchNetworkError(new TypeError('Failed to fetch')))).toBe(false)
    expect(isSessionAnswer(new DOMException('timed out', 'TimeoutError'))).toBe(false)
  })
})

describe('restoreSessionInBackground', () => {
  test('does nothing without a stored token', async () => {
    asMockedFunction(CREDENTIAL_STORAGE.get).mockReturnValue(undefined)
    run()
    await vi.advanceTimersByTimeAsync(0)
    expect(fetchJson).not.toHaveBeenCalled()
    expect(jotaiStore.get(sessionRestorePendingAtom)).toBe(false)
  })

  test('retries after a network failure and applies the session once', async () => {
    asMockedFunction(fetchJson)
      .mockRejectedValueOnce(new FetchNetworkError(new TypeError('Failed to fetch')))
      .mockResolvedValueOnce(session)

    run()
    expect(jotaiStore.get(sessionRestorePendingAtom)).toBe(true)
    await vi.advanceTimersByTimeAsync(2000)
    expect(fetchJson).toHaveBeenCalledTimes(1)
    expect(jotaiStore.get(sessionRestorePendingAtom)).toBe(true)
    await vi.advanceTimersByTimeAsync(4000)
    await vi.advanceTimersByTimeAsync(0)

    expect(fetchJson).toHaveBeenCalledTimes(2)
    expect(initSession).toHaveBeenCalledTimes(1)
    expect(initSession).toHaveBeenCalledWith(session)
    expect(dispatch).toHaveBeenCalledWith('init-session')
    expect(jotaiStore.get(sessionRestorePendingAtom)).toBe(false)
  })

  test('stops without applying anything when the server answers', async () => {
    asMockedFunction(fetchJson).mockRejectedValueOnce(fetchError(410))

    run()
    await vi.advanceTimersByTimeAsync(2000)
    await vi.advanceTimersByTimeAsync(0)

    expect(fetchJson).toHaveBeenCalledTimes(1)
    expect(initSession).not.toHaveBeenCalled()
    expect(jotaiStore.get(sessionRestorePendingAtom)).toBe(false)
  })

  test('does not apply a result that arrives after the token changed', async () => {
    let resolveRequest: (value: unknown) => void = () => {}
    asMockedFunction(fetchJson).mockReturnValueOnce(
      new Promise(resolve => {
        resolveRequest = resolve
      }) as any,
    )

    run()
    await vi.advanceTimersByTimeAsync(2000)
    expect(fetchJson).toHaveBeenCalledTimes(1)

    asMockedFunction(CREDENTIAL_STORAGE.get).mockReturnValue('other-token')
    resolveRequest(session)
    await vi.advanceTimersByTimeAsync(0)

    expect(initSession).not.toHaveBeenCalled()
    expect(dispatch).not.toHaveBeenCalled()
    expect(jotaiStore.get(sessionRestorePendingAtom)).toBe(false)
  })

  test('stops without another request once a user is logged in', async () => {
    run()
    state = { auth: { self: { user: {} } } }
    await vi.advanceTimersByTimeAsync(2000)
    await vi.advanceTimersByTimeAsync(0)

    expect(fetchJson).not.toHaveBeenCalled()
    expect(initSession).not.toHaveBeenCalled()
    expect(jotaiStore.get(sessionRestorePendingAtom)).toBe(false)
  })

  test('does not start a second loop while one is running', async () => {
    asMockedFunction(fetchJson).mockResolvedValue(session)

    run()
    run()
    await vi.advanceTimersByTimeAsync(2000)
    await vi.advanceTimersByTimeAsync(0)

    expect(fetchJson).toHaveBeenCalledTimes(1)
    expect(initSession).toHaveBeenCalledTimes(1)
  })

  describe('while the server never answers', () => {
    beforeEach(() => {
      asMockedFunction(fetchJson).mockRejectedValue(
        new FetchNetworkError(new TypeError('Failed to fetch')),
      )
    })

    test('waits at most a minute between attempts while the window is focused', async () => {
      run()
      // 2 + 4 + 8 + 16 + 32 seconds
      await vi.advanceTimersByTimeAsync(62_000)
      expect(fetchJson).toHaveBeenCalledTimes(5)

      await vi.advanceTimersByTimeAsync(59_999)
      expect(fetchJson).toHaveBeenCalledTimes(5)
      await vi.advanceTimersByTimeAsync(1)
      expect(fetchJson).toHaveBeenCalledTimes(6)
      await vi.advanceTimersByTimeAsync(60_000)
      expect(fetchJson).toHaveBeenCalledTimes(7)
    })

    test('waits up to five minutes between attempts while the window is unfocused', async () => {
      windowFocus.set(false)
      run()
      // 2 + 4 + 8 + 16 + 32 + 64 + 128 + 256 seconds
      await vi.advanceTimersByTimeAsync(510_000)
      expect(fetchJson).toHaveBeenCalledTimes(8)

      await vi.advanceTimersByTimeAsync(299_999)
      expect(fetchJson).toHaveBeenCalledTimes(8)
      await vi.advanceTimersByTimeAsync(1)
      expect(fetchJson).toHaveBeenCalledTimes(9)
    })

    test('tries again right away when the window gains focus', async () => {
      windowFocus.set(false)
      run()
      await vi.advanceTimersByTimeAsync(14_000)
      expect(fetchJson).toHaveBeenCalledTimes(3)

      // 5 seconds into a 16 second wait
      await vi.advanceTimersByTimeAsync(5000)
      windowFocus.set(true)
      await vi.advanceTimersByTimeAsync(0)
      expect(fetchJson).toHaveBeenCalledTimes(4)
    })

    test('tries again right away when the network comes back', async () => {
      run()
      await vi.advanceTimersByTimeAsync(14_000)
      expect(fetchJson).toHaveBeenCalledTimes(3)

      await vi.advanceTimersByTimeAsync(5000)
      window.dispatchEvent(new Event('online'))
      await vi.advanceTimersByTimeAsync(0)
      expect(fetchJson).toHaveBeenCalledTimes(4)
    })

    test('keeps a minimum gap between attempts when focus is gained right after one', async () => {
      windowFocus.set(false)
      run()
      await vi.advanceTimersByTimeAsync(14_000)
      expect(fetchJson).toHaveBeenCalledTimes(3)

      windowFocus.set(true)
      await vi.advanceTimersByTimeAsync(1999)
      expect(fetchJson).toHaveBeenCalledTimes(3)
      await vi.advanceTimersByTimeAsync(1)
      expect(fetchJson).toHaveBeenCalledTimes(4)
    })

    test('losing focus does not trigger an attempt', async () => {
      run()
      await vi.advanceTimersByTimeAsync(14_000)
      expect(fetchJson).toHaveBeenCalledTimes(3)

      await vi.advanceTimersByTimeAsync(5000)
      windowFocus.set(false)
      await vi.advanceTimersByTimeAsync(0)
      expect(fetchJson).toHaveBeenCalledTimes(3)
    })
  })

  test('stops listening for focus changes once the loop ends', async () => {
    asMockedFunction(fetchJson).mockResolvedValue(session)
    run()
    expect(windowFocus.listeners.size).toBe(1)
    await vi.advanceTimersByTimeAsync(2000)
    await vi.advanceTimersByTimeAsync(0)

    expect(initSession).toHaveBeenCalledTimes(1)
    expect(windowFocus.listeners.size).toBe(0)
  })
})
