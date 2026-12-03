import { apiUrl, urlPath } from '../../common/urls'
import { ClientSessionInfo } from '../../common/users/session'
import { type ReduxAction } from '../action-types'
import { type DispatchFunction, type ThunkAction } from '../dispatch-registry'
import windowFocusTracker from '../dom/window-focus'
import { jotaiStore } from '../jotai-store'
import logger from '../logging/logger'
import { CREDENTIAL_STORAGE, fetchJson } from '../network/fetch'
import { describeFetchError, isFetchError } from '../network/fetch-errors'
import { type RootState } from '../root-reducer'
import { initSession } from './action-creators'
import { sessionRestorePendingAtom } from './auth-atoms'

const BASE_DELAY_MS = 2000
/** The longest nominal wait between attempts while the window is focused. */
const FOCUSED_MAX_DELAY_MS = 60_000
/**
 * The longest nominal wait between attempts while the window isn't focused. Nobody is waiting on
 * the result then, and an app left open for weeks behind something that never gives an answer (a
 * blocked address, a proxy returning junk, a server error specific to its session) shouldn't keep
 * requesting every minute.
 */
const UNFOCUSED_MAX_DELAY_MS = 5 * 60_000
/** The least time between the end of one attempt and the start of the next. */
const MIN_ATTEMPT_SPACING_MS = 2000
const REQUEST_TIMEOUT_MS = 30_000

/**
 * Returns whether the server actually answered that there is no usable session, as opposed to the
 * request failing to get an answer (network trouble, timeouts, server errors, throttling), in which
 * case the stored credentials may still be good.
 */
export function isSessionAnswer(err: unknown): boolean {
  return (
    isFetchError(err) &&
    err.status >= 400 &&
    err.status < 500 &&
    err.status !== 408 &&
    err.status !== 429
  )
}

let restoreRunning = false

function retryDelayMs(attempt: number): number {
  const maxDelay = windowFocusTracker.isFocused() ? FOCUSED_MAX_DELAY_MS : UNFOCUSED_MAX_DELAY_MS
  const nominal = Math.min(BASE_DELAY_MS * 2 ** attempt, maxDelay)
  return nominal * (0.5 + Math.random())
}

/**
 * Waits out a retry delay, cutting it short when the window gains focus or the network comes back:
 * someone has just returned to the app, or the likeliest cause of the failures has just gone away.
 * A shortened wait still lasts `MIN_ATTEMPT_SPACING_MS`, so a window that keeps gaining focus can't
 * turn into rapid requests.
 */
function waitForNextAttempt(delayMs: number): Promise<void> {
  return new Promise(resolve => {
    const startedAt = Date.now()
    let wasFocused = windowFocusTracker.isFocused()
    let timer: ReturnType<typeof setTimeout> | undefined

    const finish = () => {
      clearTimeout(timer)
      windowFocusTracker.removeListener(onFocusChange)
      window.removeEventListener('online', wakeEarly)
      resolve()
    }
    const wakeEarly = () => {
      const remaining = Math.min(delayMs, MIN_ATTEMPT_SPACING_MS) - (Date.now() - startedAt)
      clearTimeout(timer)
      timer = setTimeout(finish, Math.max(0, remaining))
    }
    // The tracker also calls a new listener with the current state, so only a change to focused
    // counts.
    const onFocusChange = (focused: boolean) => {
      if (focused && !wasFocused) {
        wakeEarly()
      }
      wasFocused = focused
    }

    timer = setTimeout(finish, delayMs)
    windowFocusTracker.addListener(onFocusChange)
    window.addEventListener('online', wakeEarly)
  })
}

async function runRestoreLoop(
  token: string,
  locale: string | undefined,
  dispatch: DispatchFunction<ReduxAction>,
  getState: () => RootState,
): Promise<void> {
  const isSuperseded = () => CREDENTIAL_STORAGE.get() !== token || !!getState().auth.self

  restoreRunning = true
  jotaiStore.set(sessionRestorePendingAtom, true)
  logger.warning('Retrying the current session in the background')
  try {
    for (let attempt = 0; ; attempt++) {
      await waitForNextAttempt(retryDelayMs(attempt))
      if (isSuperseded()) {
        logger.debug('Stopped restoring the session: login state changed')
        return
      }

      let result: ClientSessionInfo
      try {
        result = await fetchJson<ClientSessionInfo>(
          apiUrl`sessions?date=${Date.now()}` + (locale ? urlPath`&locale=${locale}` : ''),
          { method: 'get', signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) },
        )
      } catch (err) {
        if (isSessionAnswer(err)) {
          logger.debug(`Stopped restoring the session: server answered: ${describeFetchError(err)}`)
          return
        }
        logger.debug(`Session restore attempt ${attempt + 1} failed: ${describeFetchError(err)}`)
        continue
      }

      if (isSuperseded()) {
        logger.debug('Stopped restoring the session: login state changed')
        return
      }
      dispatch(initSession(result))
      logger.debug('Restored the session in the background')
      return
    }
  } finally {
    restoreRunning = false
    jotaiStore.set(sessionRestorePendingAtom, false)
  }
}

/**
 * Keeps requesting the current session until one is loaded, for when the startup request got no
 * answer. Backs off with jitter, since this state is most common right after a server restart,
 * when every client is reconnecting at once, and tries again right away when the window gains focus
 * or the network comes back.
 *
 * This applies the session only if nothing else has changed who is logged in in the meantime, which
 * is why it doesn't share `getCurrentSession`: that applies its result unconditionally.
 */
export function restoreSessionInBackground({ locale }: { locale?: string }): ThunkAction {
  return (dispatch, getState) => {
    const token = CREDENTIAL_STORAGE.get()
    if (!token || restoreRunning) {
      return
    }

    runRestoreLoop(token, locale, dispatch, getState).catch(err => {
      logger.error(`Error restoring the session in the background: ${describeFetchError(err)}`)
    })
  }
}
