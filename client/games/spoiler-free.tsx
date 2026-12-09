import { useTranslation } from 'react-i18next'
import { SbUserId } from '../../common/users/sb-user-id'
import { MaterialIcon } from '../icons/material/material-icon'
import { FilterChip } from '../material/filter-chip'
import { getUserLocalStorageValue, useUserLocalStorageValue } from '../react/state-hooks'

const SPOILER_FREE_KEY = 'gamesSpoilerFree'

/**
 * Whether the current user wants spoilers hidden, remembered per-user on this device. When on,
 * surfaces that show how a game went (match results, rating changes, game length) hide that
 * information.
 */
export function useSpoilerFree(): [spoilerFree: boolean, setSpoilerFree: (v: boolean) => void] {
  return useUserLocalStorageValue(SPOILER_FREE_KEY, false)
}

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

/** Toggle chip for the spoiler-free setting, shared by every surface that offers the control. */
export function SpoilerFreeChip({
  spoilerFree,
  setSpoilerFree,
}: {
  spoilerFree: boolean
  setSpoilerFree: (v: boolean) => void
}) {
  const { t } = useTranslation()
  return (
    <FilterChip
      label={t('game.filters.spoilerFree', 'Spoiler-free')}
      icon={<MaterialIcon icon='visibility_off' size={18} />}
      selected={spoilerFree}
      onClick={() => setSpoilerFree(!spoilerFree)}
    />
  )
}
