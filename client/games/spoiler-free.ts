import { useUserLocalStorageValue } from '../react/state-hooks'

/**
 * Whether the current user wants spoilers hidden, remembered per-user on this device. When on,
 * surfaces that show how a game went (match results, rating changes, game length, chat timestamps
 * that reveal when the game ended) hide that information until the user asks to see it.
 */
export function useSpoilerFree(): [spoilerFree: boolean, setSpoilerFree: (v: boolean) => void] {
  return useUserLocalStorageValue('gamesSpoilerFree', false)
}
