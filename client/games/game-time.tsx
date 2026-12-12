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

/**
 * Writes a game's length with units, e.g. `13m 27s` or `1h 02m 11s`, in the language `formatter`
 * was built for. Every unit after the first is padded to two digits so the length reads the same
 * whatever its size. `formatter` must be a `style: 'narrow'` duration format that always displays
 * minutes and seconds.
 */
export function formatGameLengthWithUnits(
  lengthMs: number,
  formatter: Intl.DurationFormat,
): string {
  const totalSeconds = Math.floor(lengthMs / 1000)
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor(totalSeconds / 60) % 60
  const seconds = totalSeconds % 60

  return formatter
    .formatToParts({ hours, minutes, seconds })
    .map(part => {
      const isLeadingUnit = part.unit === 'hour' || (part.unit === 'minute' && hours === 0)
      return part.type === 'integer' && !isLeadingUnit ? part.value.padStart(2, '0') : part.value
    })
    .join('')
}
