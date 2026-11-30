import { assertUnreachable } from '../../../common/assert-unreachable'
import {
  getMatchmakingModeInfo,
  MatchmakingType,
  NUM_PLACEMENT_MATCHES,
  SeasonId,
} from '../../../common/matchmaking'
import { RaceChar, RaceStats } from '../../../common/races'
import { SbUserId } from '../../../common/users/sb-user-id'
import { MatchmakingRating } from './models'
import { adjustMatchmakingRatingForInactivity } from './rating'

/**
 * A player's Glicko-2 rating on one race in a race-rated matchmaking mode. Random (`r`) is a race of
 * its own here: Random players are matched and rated on their Random rating, which also keeps the
 * advantage of an opponent not knowing their race out of the other race ratings.
 */
export interface RaceRating {
  userId: SbUserId
  matchmakingType: MatchmakingType
  seasonId: SeasonId
  race: RaceChar
  rating: number
  uncertainty: number
  volatility: number
  /** Rated games on this race since the last MMR reset. */
  lifetimeGames: number
  /** When this race was last played, which drives its inactivity. */
  lastPlayedDate: Date
}

/**
 * Whether a matchmaking type keeps a rating per race. Only modes with one player per side do: in
 * team modes races are drafted after the match forms, so scoring on the drafted race would let a
 * player who expects to lose pick their worst race to soften the loss.
 */
export function hasRaceRatings(type: MatchmakingType): boolean {
  return getMatchmakingModeInfo(type).teamSize === 1
}

/**
 * How far below their main race a player's rating on another locked race is expected to be, in
 * rating points, as a function of that race's share of their games: `a + b * ln(share)`. A race
 * played rarely is far weaker (about -120 at 2% of games), and one played often is close (about -40
 * at 45%). Fitted on ranked 1v1 records, comparing each player's win rate on a race against their
 * win rate on their main race (both were matched on the same single rating, so opponent strength is
 * the same for both).
 */
const OFF_RACE_GAP_INTERCEPT = -19
const OFF_RACE_GAP_SLOPE = 26.6
/** The smallest share the gap formula is evaluated at; a race never played counts as this. */
const MIN_OFF_RACE_SHARE = 0.01
/** The largest gap the formula can give, which is also the gap for a race never played. */
const MAX_OFF_RACE_GAP = -140
/**
 * Random's gap below the main race for players who rarely play Random. It's much smaller than a
 * locked off-race's, since Random lands on the main race a third of the time and hides the race from
 * the opponent.
 */
const OCCASIONAL_RANDOM_GAP = -35
/** At or above this share of a player's games, Random shows no gap below their main race. */
const REGULAR_RANDOM_SHARE = 0.1
/**
 * How much players differ from the share-based gap, in rating points. Some players are nearly as
 * good on their off-races and some are far worse, so a race seeded from another adds this much
 * uncertainty to its source's.
 */
const OFF_RACE_SKILL_SPREAD = 130
/** Uncertainty values are capped at the same value as a brand new player's. */
const MAX_UNCERTAINTY = 350

/**
 * The share of a change to the anchor race's rating that each of the player's other race ratings
 * also takes. General skill (mechanics, macro, game sense) carries across races, so a player who
 * climbs on their main race is likely better on their others too. Changes from off-race games are
 * not passed to the anchor: they mostly say something about that race, and passing them on would
 * let off-race losses drag the main race down.
 */
export const ANCHOR_COUPLING = 0.25

/**
 * The most uncertainty the matchmaker is told about for a player who has finished placements in the
 * mode. The matchmaker matches on `rating - uncertainty`, and a race seeded from another has a large
 * uncertainty, which on top of the race's lower rating would match an established player against
 * opponents far too weak for them. Rating updates still use the full uncertainty.
 */
const PLACED_MATCHMAKING_UNCERTAINTY_CAP = 100

/** Returns the expected rating gap between a player's main race and `race`, given its share. */
export function offRaceGap(race: RaceChar, share: number): number {
  if (race === 'r') {
    return share < REGULAR_RANDOM_SHARE ? OCCASIONAL_RANDOM_GAP : 0
  }

  const gap =
    OFF_RACE_GAP_INTERCEPT + OFF_RACE_GAP_SLOPE * Math.log(Math.max(share, MIN_OFF_RACE_SHARE))
  return Math.max(MAX_OFF_RACE_GAP, gap)
}

function seededUncertainty(sourceUncertainty: number): number {
  return Math.min(
    MAX_UNCERTAINTY,
    Math.sqrt(
      sourceUncertainty * sourceUncertainty + OFF_RACE_SKILL_SPREAD * OFF_RACE_SKILL_SPREAD,
    ),
  )
}

/** A player's ranked games on one race since the last MMR reset, as used for seeding. */
export interface RaceHistory {
  games: number
  lastPlayedDate: Date
}

/**
 * Splits a player's single mode rating into race ratings, using their history on each race since
 * the last MMR reset. Used for a player whose mode rating predates race ratings.
 *
 * The main race is their most-played locked race (Random if they've only played Random). Every
 * other race they've played is seeded below the main race by `offRaceGap` for its share of their
 * games. The single rating was earned on all of those races together, so it sits at roughly the
 * share-weighted mean of the race skills; the main race is placed so that the mean of the seeded
 * ratings works out to the single rating. Races the player has never played get no row, and are
 * seeded when first played.
 */
export function seedRaceRatingsFromHistory(
  mmr: Readonly<MatchmakingRating>,
  history: ReadonlyMap<RaceChar, RaceHistory>,
): RaceRating[] {
  const played = Array.from(history.entries()).filter(([, h]) => h.games > 0)
  const totalGames = played.reduce((sum, [, h]) => sum + h.games, 0)
  if (!totalGames) {
    return []
  }

  const locked = played.filter(([race]) => race !== 'r')
  const [mainRace] = (locked.length ? locked : played).reduce((best, entry) =>
    entry[1].games > best[1].games ? entry : best,
  )

  const gaps = new Map(
    played.map(([race, h]) => [
      race,
      race === mainRace ? 0 : offRaceGap(race, h.games / totalGames),
    ]),
  )
  let weightedGap = 0
  for (const [race, h] of played) {
    weightedGap += (h.games / totalGames) * gaps.get(race)!
  }
  const mainRating = mmr.rating - weightedGap

  return played.map(([race, h]) => ({
    userId: mmr.userId,
    matchmakingType: mmr.matchmakingType,
    seasonId: mmr.seasonId,
    race,
    rating: Math.max(0, mainRating + gaps.get(race)!),
    uncertainty: race === mainRace ? mmr.uncertainty : seededUncertainty(mmr.uncertainty),
    volatility: mmr.volatility,
    lifetimeGames: h.games,
    lastPlayedDate: h.lastPlayedDate,
  }))
}

/** Returns how many games a player has played as each race this season, from their mode rating. */
function seasonGamesOnRace(stats: Readonly<RaceStats>, race: RaceChar): number {
  switch (race) {
    case 'p':
      return stats.pWins + stats.pLosses
    case 't':
      return stats.tWins + stats.tLosses
    case 'z':
      return stats.zWins + stats.zLosses
    case 'r':
      return stats.rWins + stats.rLosses
    default:
      return assertUnreachable(race)
  }
}

/**
 * Returns the race whose rating the player is shown with and whose level their points follow: their
 * main race, meaning the race they've played the most this season (`seasonStats`, counted the same
 * way as the race shown next to their name on the ladder, so the two always agree). Only races that
 * have finished placements count, and it's `undefined` if none has.
 *
 * The current anchor keeps its place on a tie, which also carries it into a new season until the
 * player has played there. Without a current anchor, a tie goes to the race with more games since
 * the last MMR reset.
 */
export function pickAnchorRace(
  ratings: ReadonlyArray<Readonly<RaceRating>>,
  seasonStats: Readonly<RaceStats>,
  currentAnchor: RaceChar | undefined,
): RaceChar | undefined {
  const eligible = ratings.filter(r => r.lifetimeGames >= NUM_PLACEMENT_MATCHES)
  if (!eligible.length) {
    return undefined
  }

  const games = (r: Readonly<RaceRating>) => seasonGamesOnRace(seasonStats, r.race)
  const best = eligible.reduce((a, b) =>
    games(b) > games(a) || (games(b) === games(a) && b.lifetimeGames > a.lifetimeGames) ? b : a,
  )
  const current = eligible.find(r => r.race === currentAnchor)
  return current && games(current) >= games(best) ? current.race : best.race
}

/**
 * Creates a rating for a race the player has no rating on yet, from where they stand now:
 *
 * - From their anchor race if they have one, or else their most-played race, placed below it by the
 *   gap for a race never played and with extra uncertainty. A player who climbed from 1500 to 1900 on
 *   one race starts their next race near 1760, not at a 1500 left over from account creation.
 * - From the mode rating itself if they have no race ratings at all: a brand new player's 1500 start,
 *   or an older rating with no race history behind it.
 *
 * Inactivity is applied to the source first, so the seed starts as current as of `now`.
 */
export function seedRaceRating(
  race: RaceChar,
  mmr: Readonly<MatchmakingRating>,
  ratings: ReadonlyArray<Readonly<RaceRating>>,
  now: Date,
): RaceRating {
  const base = {
    userId: mmr.userId,
    matchmakingType: mmr.matchmakingType,
    seasonId: mmr.seasonId,
    race,
    lifetimeGames: 0,
    lastPlayedDate: now,
  }

  const source =
    ratings.find(r => r.race === mmr.anchorRace) ??
    (ratings.length
      ? ratings.reduce((a, b) => (b.lifetimeGames > a.lifetimeGames ? b : a))
      : undefined)
  if (!source) {
    const adjusted = adjustMatchmakingRatingForInactivity(mmr, now)
    return {
      ...base,
      rating: adjusted.rating,
      uncertainty: adjusted.uncertainty,
      volatility: adjusted.volatility,
    }
  }

  const adjusted = adjustMatchmakingRatingForInactivity(source, now)
  return {
    ...base,
    rating: Math.max(0, adjusted.rating + offRaceGap(race, 0)),
    uncertainty: seededUncertainty(adjusted.uncertainty),
    volatility: adjusted.volatility,
  }
}

/**
 * Returns the player's inactivity-adjusted rating on `race`, seeding one in memory if they have none
 * yet (see `seedRaceRating`).
 */
export function getCurrentRaceRating(
  race: RaceChar,
  mmr: Readonly<MatchmakingRating>,
  ratings: ReadonlyArray<Readonly<RaceRating>>,
  now: Date,
): RaceRating {
  const existing = ratings.find(r => r.race === race)
  return existing
    ? adjustMatchmakingRatingForInactivity(existing, now)
    : seedRaceRating(race, mmr, ratings, now)
}

/**
 * Returns the uncertainty to send the matchmaker for a race rating (see
 * `PLACED_MATCHMAKING_UNCERTAINTY_CAP`).
 */
export function matchmakingUncertainty(
  mmr: Readonly<MatchmakingRating>,
  rating: Readonly<RaceRating>,
): number {
  return mmr.lifetimeGames >= NUM_PLACEMENT_MATCHES
    ? Math.min(rating.uncertainty, PLACED_MATCHMAKING_UNCERTAINTY_CAP)
    : rating.uncertainty
}
