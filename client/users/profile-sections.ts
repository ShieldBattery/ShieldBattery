import { LadderPlayer, ladderPlayerToMatchmakingDivision } from '../../common/ladder/ladder'
import {
  ALL_MATCHMAKING_TYPES,
  getDivisionContext,
  MatchmakingDivision,
  MatchmakingSeasonJson,
  MatchmakingType,
  SeasonId,
} from '../../common/matchmaking'
import { RaceChar, RaceStats } from '../../common/races'
import { getRaceSelectionCounts } from './race-selection-tooltip'

/** The order races with the same number of games are listed in. */
const RACE_TIE_BREAK_ORDER: ReadonlyArray<RaceChar> = ['p', 't', 'z', 'r']

/** One race's part of the games a player has played. */
export interface RaceShare {
  race: RaceChar
  games: number
  /** The share of all the player's games, from 0 to 1. */
  share: number
}

/**
 * Returns each race the player has played games with and its share of their games, most played
 * first. Games are counted by the race that was selected, so Random is its own race. Races with no
 * games are left out.
 */
export function getRaceShares(stats: Readonly<RaceStats>): RaceShare[] {
  const counts = getRaceSelectionCounts(stats)
  const total = counts.p + counts.t + counts.z + counts.r
  if (total === 0) {
    return []
  }

  return RACE_TIE_BREAK_ORDER.filter(race => counts[race] > 0)
    .map(race => ({ race, games: counts[race], share: counts[race] / total }))
    .sort((a, b) => b.games - a.games)
}

/**
 * Returns a race share as a whole-number percentage, or `'lessThanOne'` for a share that is above
 * zero but would round to less than 1%.
 */
export function getRaceSharePercent(share: number): number | 'lessThanOne' {
  const percent = Math.round(share * 100)
  return share > 0 && percent < 1 ? 'lessThanOne' : percent
}

/** The most seasons the profile's Past seasons section shows for one matchmaking type. */
export const MAX_PAST_SEASONS = 6

/** A player's final rank on one ladder in one finished season. */
export interface PastSeasonEntry {
  player: LadderPlayer
  season: MatchmakingSeasonJson
  division: MatchmakingDivision
}

/** A matchmaking type's entries in a player's Past seasons section. */
export interface PastSeasonsForType {
  matchmakingType: MatchmakingType
  /** The most recent seasons, at most `MAX_PAST_SEASONS`, oldest first. */
  entries: PastSeasonEntry[]
}

/**
 * Groups a player's ranking history by matchmaking type for the profile's Past seasons section.
 * Types come in the canonical matchmaking type order, and each keeps its `MAX_PAST_SEASONS` most
 * recent seasons, oldest first. Entries whose season is unknown or whose division is Unrated are
 * left out, as are types left with no entries.
 */
export function getPastSeasonsByType(
  history: ReadonlyArray<LadderPlayer>,
  seasons: ReadonlyArray<MatchmakingSeasonJson>,
  now: Date,
): PastSeasonsForType[] {
  const seasonsById = new Map<SeasonId, MatchmakingSeasonJson>(seasons.map(s => [s.id, s]))
  const byType = new Map<MatchmakingType, PastSeasonEntry[]>()
  for (const player of history) {
    const season = seasonsById.get(player.seasonId)
    if (!season) {
      continue
    }
    const division = ladderPlayerToMatchmakingDivision(player, getDivisionContext(now, season))
    if (division === MatchmakingDivision.Unrated) {
      continue
    }
    const entries = byType.get(player.matchmakingType) ?? []
    entries.push({ player, season, division })
    byType.set(player.matchmakingType, entries)
  }

  const result: PastSeasonsForType[] = []
  for (const matchmakingType of ALL_MATCHMAKING_TYPES) {
    const entries = byType.get(matchmakingType)
    if (!entries?.length) {
      continue
    }
    const newestFirst = entries.sort((a, b) => b.season.startDate - a.season.startDate)
    result.push({ matchmakingType, entries: newestFirst.slice(0, MAX_PAST_SEASONS).reverse() })
  }
  return result
}

/** Returns a win rate as a whole-number percentage, or 0 for a record with no games. */
export function getWinRatePercent(wins: number, losses: number): number {
  const games = wins + losses
  return games > 0 ? Math.round((100 * wins) / games) : 0
}
