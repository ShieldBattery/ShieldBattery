import { TypedIpcRenderer } from '../../common/ipc'
import { apiUrl, urlPath } from '../../common/urls'
import {
  RequestAccountDeletionRequest,
  RequestAccountDeletionResponse,
} from '../../common/users/account-deletion'
import { SbUserId } from '../../common/users/sb-user-id'
import { ClientSessionInfo } from '../../common/users/session'
import {
  RecoverUsernameRequest,
  RequestPasswordResetRequest,
  ResetPasswordRequest,
  UpdateCurrentUserAvatarResponse,
} from '../../common/users/user-network'
import { openDialog } from '../dialogs/action-creators'
import { DialogType } from '../dialogs/dialog-type'
import { dispatch, type ThunkAction } from '../dispatch-registry'
import { maybeChangeLanguageLocally } from '../i18n/action-creators'
import { jotaiStore } from '../jotai-store'
import logger from '../logging/logger'
import { lastChatSurfaceAtom } from '../messaging/local-message-target'
import { abortableThunk, RequestHandlingSpec } from '../network/abortable-thunk'
import {
  CREDENTIAL_STORAGE,
  CredentialStorageType,
  encodeBodyAsParams,
  fetchJson,
} from '../network/fetch'
import { loadCachedAccountSettings } from '../settings/action-creators'
import { lastWhisperSenderAtom } from '../whispers/whisper-atoms'
import { collectProof } from './collect-proof'
import { createLoginSession } from './login-request'
import { createSignupSession } from './signup-request'

const typedIpc = new TypedIpcRenderer()

async function getExtraSessionData() {
  let extraData: { clientIds: [number, string][] }
  if (IS_ELECTRON) {
    extraData = { clientIds: (await typedIpc.invoke('securityGetClientIds')) ?? [] }
  } else {
    extraData = { clientIds: [] }
  }

  return extraData
}

let sessionRefreshTimeout: ReturnType<typeof setTimeout> | undefined
function scheduleSessionRefresh() {
  if (sessionRefreshTimeout) {
    clearTimeout(sessionRefreshTimeout)
  }

  // 24 hours with 30 minute jtter
  const jitter = Math.random() * 1000 * 60 * 30 - 1000 * 60 * 15
  const time = 1000 * 60 * 60 * 24 + jitter

  sessionRefreshTimeout = setTimeout(() => {
    sessionRefreshTimeout = undefined
    dispatch(
      getCurrentSession(
        {},
        {
          onSuccess() {},
          onError(err) {
            logger.error(`Error refreshing session: ${err?.stack ?? String(err)}`)
          },
        },
      ),
    )
  }, time)
}

function clearSessionRefresh() {
  if (sessionRefreshTimeout) {
    clearTimeout(sessionRefreshTimeout)
    sessionRefreshTimeout = undefined
  }
}

/**
 * Discards everything local that belongs to the logged in session: the auth state, the stored
 * credentials, the pending refresh, and the atoms that point at the account that was in them.
 */
function endLocalSession(
  dispatch: (action: { type: '@auth/logOut' | '@auth/sessionUnauthorized' }) => void,
  action: '@auth/logOut' | '@auth/sessionUnauthorized',
) {
  dispatch({ type: action })
  // Who `/reply` answers, and which conversation a whisper with no surface of its own is shown
  // in, both belong to the account that was in them, so neither may survive into whichever account
  // logs in next.
  jotaiStore.set(lastWhisperSenderAtom, undefined)
  jotaiStore.set(lastChatSurfaceAtom, undefined)
  CREDENTIAL_STORAGE.store(undefined)
  clearSessionRefresh()
}

export function initSession(
  session: ClientSessionInfo,
  storageType = CredentialStorageType.Auto,
  wasSignup = false,
): ThunkAction {
  return dispatch => {
    CREDENTIAL_STORAGE.store(session.jwt, storageType)
    dispatch({
      type: '@auth/loadCurrentSession',
      payload: session,
    })
    dispatch(loadCachedAccountSettings(session.user.id))

    dispatch(maybeChangeLanguageLocally(session.user.locale))
    scheduleSessionRefresh()

    if (
      !wasSignup &&
      !session.user.emailVerified &&
      !localStorage.getItem('__SB_TEST_DONT_SHOW_EMAIL_VERIFICATION_DIALOG')
    ) {
      dispatch(
        openDialog({ type: DialogType.EmailVerification, initData: { showExplanation: true } }),
      )
    }
  }
}

export function logIn(
  {
    username,
    password,
    remember,
    locale,
    cancelDeletion,
  }: {
    username: string
    password: string
    remember: boolean
    locale?: string
    /** Cancels the account's scheduled deletion, if it has one, as part of logging in. */
    cancelDeletion?: boolean
  },
  spec: RequestHandlingSpec,
): ThunkAction {
  return abortableThunk(spec, async dispatch => {
    const result = await createLoginSession(
      { username, password, remember: !!remember, locale, cancelDeletion },
      {
        collectProof: IS_ELECTRON ? collectProof : undefined,
        collectLegacyIds: getExtraSessionData,
        developmentClient: !!window.SHIELDBATTERY_ELECTRON_API?.isDevelopment,
        onProofError(err) {
          logger.error(`Couldn't collect login proof: ${(err as any)?.stack ?? String(err)}`)
        },
      },
      spec.signal,
    )

    dispatch(
      initSession(result, remember ? CredentialStorageType.Local : CredentialStorageType.Session),
    )
  })
}

export function logOut(spec: RequestHandlingSpec): ThunkAction {
  return abortableThunk(spec, async dispatch => {
    await fetchJson<void>(apiUrl`sessions`, {
      method: 'delete',
    })
    endLocalSession(dispatch, '@auth/logOut')
  })
}

/**
 * Schedules the current user's account for deletion. The server ends every session of the account
 * (including this one) as part of the request, so on success this tears down the local session
 * without asking the server to. Resolves with when the account will be deleted, in ms since the
 * epoch.
 */
export function requestAccountDeletion(
  request: RequestAccountDeletionRequest,
  spec: RequestHandlingSpec<number>,
): ThunkAction {
  return abortableThunk(spec, async dispatch => {
    const result = await fetchJson<RequestAccountDeletionResponse>(apiUrl`account-deletion`, {
      method: 'POST',
      body: JSON.stringify(request),
      signal: spec.signal,
    })
    endLocalSession(dispatch, '@auth/logOut')
    return result.scheduledFor
  })
}

export function signUp(
  {
    username,
    email,
    password,
    locale,
    signupCode,
  }: { username: string; email: string; password: string; locale?: string; signupCode?: string },
  spec: RequestHandlingSpec,
): ThunkAction {
  return abortableThunk(spec, async dispatch => {
    const fields = { username, email, password, locale, signupCode: signupCode?.trim() }
    const result = await createSignupSession(
      fields,
      {
        collectProof,
        collectLegacyIds: getExtraSessionData,
      },
      spec.signal,
    )

    dispatch(initSession(result, CredentialStorageType.Session, true /* wasSignup */))
  })
}

export function getCurrentSession(
  { locale }: { locale?: string },
  spec: RequestHandlingSpec,
): ThunkAction {
  return abortableThunk(spec, async dispatch => {
    const result = await fetchJson<ClientSessionInfo>(
      apiUrl`sessions?date=${Date.now()}` + (locale ? urlPath`&locale=${locale}` : ''),
      {
        method: 'get',
        signal: spec.signal,
      },
    )

    dispatch(initSession(result))
  })
}

/**
 * "Loads" the session from what was sent on the page. This is only usable in web clients, since
 * Electron clients load a static local page. */
export function bootstrapSession(session?: ClientSessionInfo): ThunkAction {
  return dispatch => {
    if (session) {
      dispatch(initSession(session))
    }
  }
}

export function revokeSession(): ThunkAction {
  return dispatch => {
    endLocalSession(dispatch, '@auth/sessionUnauthorized')
  }
}

export function recoverUsername(email: string, spec: RequestHandlingSpec): ThunkAction {
  return abortableThunk(spec, async () => {
    await fetchJson<void>(apiUrl`users/recovery/user`, {
      method: 'post',
      body: encodeBodyAsParams<RecoverUsernameRequest>({
        email,
      }),
    })
  })
}

export function requestPasswordReset(
  { username, email }: { username: string; email: string },
  spec: RequestHandlingSpec,
): ThunkAction {
  return abortableThunk(spec, async () => {
    await fetchJson<void>(apiUrl`users/recovery/password`, {
      method: 'post',
      body: encodeBodyAsParams<RequestPasswordResetRequest>({
        username,
        email,
      }),
    })
  })
}

export function resetPassword(
  { code, password }: { code: string; password: string },
  spec: RequestHandlingSpec,
): ThunkAction {
  return abortableThunk(spec, async () => {
    await fetchJson<void>(apiUrl`users/recovery/reset-password`, {
      method: 'post',
      body: encodeBodyAsParams<ResetPasswordRequest>({
        code,
        password,
      }),
    })
  })
}

export function verifyEmail(
  { userId, code }: { userId: SbUserId; code: string },
  spec: RequestHandlingSpec,
): ThunkAction {
  return abortableThunk(spec, async dispatch => {
    await fetchJson<void>(apiUrl`users/${userId}/email-verification`, {
      method: 'post',
      body: encodeBodyAsParams({ code }),
    })
    dispatch({
      type: '@auth/emailVerified',
    })
  })
}

export function sendVerificationEmail(userId: SbUserId, spec: RequestHandlingSpec): ThunkAction {
  return abortableThunk(spec, () =>
    fetchJson<void>(apiUrl`users/${userId}/email-verification/send`, { method: 'post' }),
  )
}

export function uploadUserAvatar(
  userId: SbUserId,
  file: File,
  spec: RequestHandlingSpec<void>,
): ThunkAction {
  return abortableThunk(spec, async dispatch => {
    const formData = new FormData()
    formData.append('avatar', file)

    const result = await fetchJson<UpdateCurrentUserAvatarResponse>(
      apiUrl`users/${userId}/avatar`,
      {
        method: 'POST',
        signal: spec.signal,
        body: formData,
      },
    )

    dispatch({
      type: '@auth/avatarChanged',
      payload: result,
    })
  })
}

export function removeUserAvatar(userId: SbUserId, spec: RequestHandlingSpec<void>): ThunkAction {
  return abortableThunk(spec, async dispatch => {
    const result = await fetchJson<UpdateCurrentUserAvatarResponse>(
      apiUrl`users/${userId}/avatar`,
      {
        method: 'DELETE',
        signal: spec.signal,
      },
    )

    dispatch({
      type: '@auth/avatarChanged',
      payload: result,
    })
  })
}
