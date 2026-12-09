import type { ProgressValues } from './progress'
import type { TitleId } from './titles'
import type { SbUser } from './users/sb-user'

/**
 * A title a user holds. The id is a plain string because a client can be older than the server
 * that sent it, and so not know the title yet (see `getTitleDefinition`).
 */
export interface UnlockedTitleJson {
  id: string
  /** When the title was earned or granted, as a UTC timestamp in milliseconds. */
  unlockedAt: number
}

export interface GetSelfTitlesResponse {
  unlocked: UnlockedTitleJson[]
  /** The title the user displays, or `undefined` for the default one. */
  equipped?: string
  /** The user's progress metrics, which progress toward locked titles is shown from. */
  progress: ProgressValues
}

export interface EquipTitleRequest {
  /** The title to display. Equipping the default title clears the equipped one. */
  titleId: TitleId
}

export interface EquipTitleResponse {
  /** The user's updated info, with the newly equipped title. */
  user: SbUser
}

/** A title a user holds or has had revoked, as admins see it. */
export interface AdminUserTitleJson {
  id: string
  unlockedAt: number
  source: 'earned' | 'granted'
  /** When the title was revoked, if it has been. A revoked title is never earned again. */
  revokedAt?: number
}

export interface AdminGetUserTitlesResponse {
  titles: AdminUserTitleJson[]
}
