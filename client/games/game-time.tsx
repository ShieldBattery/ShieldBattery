import { getGameDurationString } from '../../common/games/games'

/** Shown in place of a game's length when it's unknown or hidden as a spoiler. */
const GAME_LENGTH_PLACEHOLDER = '—'

/**
 * Returns the text for a finished game's length (e.g. `12:34`), or a placeholder when the length is
 * unknown or `masked` (hidden as a spoiler). Every display of a game's length uses this, so an
 * unknown or hidden length reads the same everywhere.
 */
export function formatGameLength(lengthMs: number | undefined | null, masked = false): string {
  return masked || !lengthMs ? GAME_LENGTH_PLACEHOLDER : getGameDurationString(lengthMs)
}
