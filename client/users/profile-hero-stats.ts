import { RaceChar, RaceStats } from '../../common/races'
import { getMostPlayedRace } from './most-played-race'

/** The headline numbers of a player's profile hero. */
export interface ProfileHeroStats {
  /** The race the player has selected most often (Random counts as its own race). */
  mainRace: RaceChar
  wins: number
  losses: number
  /** All games the stats count: `wins + losses`. */
  games: number
  /** The share of `games` that were won, from 0 to 1. */
  winRate: number
}

/**
 * Returns the hero's headline numbers for a player, or `undefined` if they have no games. Wins and
 * losses are summed over the four selected races; the per-race breakdown of Random games is part of
 * the Random counts already, so it isn't added in again.
 */
export function getProfileHeroStats(stats: Readonly<RaceStats>): ProfileHeroStats | undefined {
  const wins = stats.pWins + stats.tWins + stats.zWins + stats.rWins
  const losses = stats.pLosses + stats.tLosses + stats.zLosses + stats.rLosses
  const games = wins + losses
  const mainRace = getMostPlayedRace(stats)
  if (games === 0 || !mainRace) {
    return undefined
  }

  return { mainRace, wins, losses, games, winRate: wins / games }
}
