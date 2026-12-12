import { Jsonify } from '../json'
import { SbUserId } from './sb-user-id'

export const LOGIN_NAME_CHANGE_COOLDOWN_MS = 30 * 24 * 60 * 60 * 1000 // 30 days

/**
 * Information about any user in the system, mainly things that represent the "identity" of the
 * user.
 */
export interface SbUser {
  id: SbUserId
  /** The user's display name. */
  name: string
  /**
   * When the user's account was created, as a UTC timestamp in milliseconds. Represented as a
   * number (rather than a `Date`) because `SbUser`s are sent over the wire as-is, without a
   * `Jsonify` conversion step.
   */
  created: number
  /**
   * A fully-qualified URL to the user's uploaded profile avatar, or `undefined` if they haven't
   * uploaded one (in which case clients render a generated placeholder). This is a resolved URL,
   * not the underlying storage path.
   */
  avatarUrl?: string
  /**
   * Whether this account is marked as speaking for ShieldBattery, which clients render as a badge
   * on their avatar. This marker is granted by hand and is orthogonal to permissions: an account
   * can hold moderation permissions without the badge, or the badge without any permissions.
   * Absent (rather than `false`) for the common case of accounts without it.
   */
  staffBadge?: boolean
  /**
   * The id of the title the user has chosen to display under their name (see `TITLES` in
   * common/titles.ts), absent for users displaying the default one. This is a plain string because
   * a client can be older than the server that sent it, and so not know the title yet: look it up
   * with `getTitleDefinition` and handle it being missing.
   */
  title?: string
}

/** Information about the current user. */
export interface SelfUser extends SbUser {
  /** The name the user logs in with (may differ from their display name). */
  loginName: string
  email: string
  emailVerified: boolean
  /** The last version of the privacy policy this user has seen/accepted. */
  acceptedPrivacyVersion: number
  /** The last version of the terms of service this user has seen/accepted. */
  acceptedTermsVersion: number
  /** The last version of the acceptable use policy this user has seen/accepted. */
  acceptedUsePolicyVersion: number
  /** The last version of the platform rules this user has seen/accepted. */
  acceptedRulesVersion: number
  /**
   * The locale that this user has set, either as an explicit choice or as reported by their
   * browser. This string is a BCP 47 code that will be used locally to select from the available
   * languages for app content, falling back to English if no better alternative can be found.
   *
   * This field was added after many accounts were created, and only accounts that have logged in
   * since then will have a locale present.
   */
  locale?: string
  /** When the user last changed their login name (for rate limiting) */
  lastLoginNameChange?: Date
  /** When the user last changed their display name (for rate limiting) */
  lastNameChange?: Date
  /** Number of display name change tokens available */
  nameChangeTokens: number
}

export type SelfUserJson = Jsonify<SelfUser>

export function toSelfUserJson(user: SelfUser): SelfUserJson {
  return {
    id: user.id,
    name: user.name,
    created: user.created,
    avatarUrl: user.avatarUrl,
    staffBadge: user.staffBadge,
    title: user.title,
    loginName: user.loginName,
    email: user.email,
    emailVerified: user.emailVerified,
    acceptedPrivacyVersion: user.acceptedPrivacyVersion,
    acceptedTermsVersion: user.acceptedTermsVersion,
    acceptedUsePolicyVersion: user.acceptedUsePolicyVersion,
    acceptedRulesVersion: user.acceptedRulesVersion,
    locale: user.locale,
    lastLoginNameChange: user.lastLoginNameChange ? Number(user.lastLoginNameChange) : undefined,
    lastNameChange: user.lastNameChange ? Number(user.lastNameChange) : undefined,
    nameChangeTokens: user.nameChangeTokens,
  }
}

export function fromSelfUserJson(userJson: SelfUserJson): SelfUser {
  return {
    id: userJson.id,
    name: userJson.name,
    created: userJson.created,
    avatarUrl: userJson.avatarUrl,
    staffBadge: userJson.staffBadge,
    title: userJson.title,
    loginName: userJson.loginName,
    email: userJson.email,
    emailVerified: userJson.emailVerified,
    acceptedPrivacyVersion: userJson.acceptedPrivacyVersion,
    acceptedTermsVersion: userJson.acceptedTermsVersion,
    acceptedUsePolicyVersion: userJson.acceptedUsePolicyVersion,
    acceptedRulesVersion: userJson.acceptedRulesVersion,
    locale: userJson.locale,
    lastLoginNameChange: userJson.lastLoginNameChange
      ? new Date(userJson.lastLoginNameChange)
      : undefined,
    lastNameChange: userJson.lastNameChange ? new Date(userJson.lastNameChange) : undefined,
    nameChangeTokens: userJson.nameChangeTokens,
  }
}
