import { SbPermissions } from '../../common/users/permissions'
import { ClientRestrictionInfo } from '../../common/users/restrictions'
import { SbUser } from '../../common/users/sb-user'
import { SbUserId } from '../../common/users/sb-user-id'
import { ClientSessionInfo } from '../../common/users/session'
import {
  AcceptPoliciesResponse,
  AcceptRulesResponse,
  ChangeLanguagesResponse,
  EmailChangedEvent,
  UpdateCurrentUserAvatarResponse,
} from '../../common/users/user-network'

export type AuthActions =
  | LogOut
  | LoadCurrentSession
  | EmailChanged
  | EmailVerified
  | AcceptPolicies
  | AcceptRules
  | ChangeLanguage
  | PermissionsChanged
  | RestrictionsChanged
  | SessionUnauthorized
  | ClearRestriction
  | DisplayNameChanged
  | AvatarChanged
  | TitleChanged

export interface LogOut {
  type: '@auth/logOut'
  payload?: void
  error?: false
}

/**
 * Loading the current active user session from the server succeeded and the returned user is now
 * active.
 */
export interface LoadCurrentSession {
  type: '@auth/loadCurrentSession'
  payload: ClientSessionInfo
  error?: false
}

export interface EmailChanged {
  type: '@auth/emailChanged'
  payload: EmailChangedEvent
  error?: false
}

/** The server has notified this client that the active user's email is now verified. */
export interface EmailVerified {
  type: '@auth/emailVerified'
  payload?: void
  error?: false
}

/** Various legal policies have been accepted successfully by the current user. */
export interface AcceptPolicies {
  type: '@auth/acceptPolicies'
  payload: AcceptPoliciesResponse
  error?: false
}

/** The current user has accepted the current version of the platform rules. */
export interface AcceptRules {
  type: '@auth/acceptRules'
  payload: AcceptRulesResponse
  error?: false
}

/** The language was changed by the current user. */
export interface ChangeLanguage {
  type: '@auth/changeLanguage'
  payload: ChangeLanguagesResponse
  error?: false
}

export interface PermissionsChanged {
  type: '@auth/permissionsChanged'
  payload: {
    userId: SbUserId
    permissions: SbPermissions
  }
  error?: false
}

/** The server told us we were unauthorized (e.g. our session expired or was revoked). */
export interface SessionUnauthorized {
  type: '@auth/sessionUnauthorized'
  payload?: void
  error?: false
}

export interface RestrictionsChanged {
  type: '@auth/restrictionsChanged'
  payload: {
    restrictions: ReadonlyArray<ClientRestrictionInfo>
  }
  error?: false
}

export interface ClearRestriction {
  type: '@auth/clearRestriction'
  payload: {
    restriction: ClientRestrictionInfo
  }
  error?: false
}

export interface DisplayNameChanged {
  type: '@auth/displayNameChanged'
  payload: {
    userId: SbUserId
    newDisplayName: string
  }
  error?: false
}

/** The current user changed (or removed) their profile avatar. */
export interface AvatarChanged {
  type: '@auth/avatarChanged'
  payload: UpdateCurrentUserAvatarResponse
  error?: false
}

/**
 * The title a user displays changed: the current user equipped a title, or a title they displayed
 * was revoked.
 */
export interface TitleChanged {
  type: '@auth/titleChanged'
  payload: {
    /** The user's updated info. */
    user: SbUser
  }
  error?: false
}
