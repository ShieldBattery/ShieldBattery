import { RaceChar, RaceStats } from '../../common/races'
import { getRaceSelectionCounts } from './race-selection-tooltip'

/** Race order for breaking ties between equally played races. */
const TIE_BREAK_ORDER: ReadonlyArray<RaceChar> = ['p', 't', 'z', 'r']

/**
 * Returns the race a player has played the most games with, counted by *selected* race (Random is
 * its own race, whichever race it was assigned). Returns `undefined` only if the player has no
 * games. There is no minimum share: the leader wins even if it's well short of a majority.
 */
export function getMostPlayedRace(stats: Readonly<RaceStats>): RaceChar | undefined {
  const counts = getRaceSelectionCounts(stats)
  let best: RaceChar | undefined
  let bestCount = 0
  for (const race of TIE_BREAK_ORDER) {
    if (counts[race] > bestCount) {
      best = race
      bestCount = counts[race]
    }
  }
  return best
}
