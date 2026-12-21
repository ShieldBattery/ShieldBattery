import { DbClient } from '../db'
import { MatchmakingRating, updateMatchmakingRatingAnchor } from './models'
import { getRaceHistory, upsertRaceRatings } from './race-rating-models'
import { hasRaceRatings, RaceRating } from './race-rating-models'
import { pickAnchorRace, seedRaceRatingsFromHistory } from './race-ratings'

/**
 * Whether a mode rating predates race ratings and still needs splitting into them: it's in a
 * race-rated mode, has games behind it, and has neither race ratings nor an anchor yet.
 */
export function needsRaceRatingsFromHistory(
  mmr: Readonly<MatchmakingRating>,
  ratings: ReadonlyArray<RaceRating>,
): boolean {
  return (
    hasRaceRatings(mmr.matchmakingType) &&
    mmr.lifetimeGames > 0 &&
    !mmr.anchorRace &&
    ratings.length === 0
  )
}

/**
 * Splits a mode rating that predates race ratings into race ratings from the player's history (see
 * `seedRaceRatingsFromHistory`), stores them, and points the mode rating at the resulting anchor
 * race. The caller must hold the lock on the `matchmaking_ratings` row, and should check
 * `needsRaceRatingsFromHistory` under that lock first.
 *
 * Returns the updated mode rating and its race ratings. A player with no race history since the last
 * MMR reset gets no race ratings; each race is then seeded from the mode rating when first played.
 */
export async function createRaceRatingsFromHistory(
  client: DbClient,
  mmr: Readonly<MatchmakingRating>,
  now: Date,
): Promise<{ mmr: MatchmakingRating; ratings: RaceRating[] }> {
  const history = await getRaceHistory(client, mmr.userId, mmr.matchmakingType, now)
  const ratings = seedRaceRatingsFromHistory(mmr, history)
  await upsertRaceRatings(client, ratings)

  const anchorRace = pickAnchorRace(ratings, mmr, undefined)
  const anchor = ratings.find(r => r.race === anchorRace)
  if (!anchorRace || !anchor) {
    return { mmr: { ...mmr }, ratings }
  }

  const updated: MatchmakingRating = {
    ...mmr,
    anchorRace,
    rating: anchor.rating,
    uncertainty: anchor.uncertainty,
    volatility: anchor.volatility,
  }
  await updateMatchmakingRatingAnchor(client, {
    userId: mmr.userId,
    matchmakingType: mmr.matchmakingType,
    seasonId: mmr.seasonId,
    anchorRace,
    rating: anchor.rating,
    uncertainty: anchor.uncertainty,
    volatility: anchor.volatility,
  })
  return { mmr: updated, ratings }
}
