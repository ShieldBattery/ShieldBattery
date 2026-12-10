import { SbUserId } from '../../common/users/sb-user-id'
import { getUserLocalStorageValue } from '../react/state-hooks'

export const SPOILER_FREE_KEY = 'gamesSpoilerFree'

/**
 * The non-hook counterpart of `useSpoilerFree`, for code outside React components. `userId` is 0
 * when logged out, as in the hook. Anything other than `true` counts as off.
 */
export function readSpoilerFree(userId: SbUserId | 0): boolean {
  try {
    return getUserLocalStorageValue<unknown>(userId, SPOILER_FREE_KEY) === true
  } catch {
    // Local storage can be unavailable in some browser contexts.
    return false
  }
}
