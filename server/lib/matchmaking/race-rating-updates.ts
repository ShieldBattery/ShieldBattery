import { RaceChar, RaceStats } from '../../../common/races'
import { SbUserId } from '../../../common/users/sb-user-id'
import { DbClient } from '../db'
import { createRaceRatingsFromHistory, needsRaceRatingsFromHistory } from './ensure-race-ratings'
import { MatchmakingRating, MatchmakingRatingChange } from './models'
import { getRaceRatings } from './race-rating-models'
import { RaceRating } from './race-rating-models'
import { ANCHOR_COUPLING, pickAnchorRace, seedRaceRating } from './race-ratings'
import { adjustMatchmakingRatingForInactivity, PointsAnchor } from './rating'

/** One player's race ratings going into a game in a race-rated mode. */
export interface PlayerGameRaceRatings {
  /** The player's mode rating, after any splitting into race ratings. */
  mmr: MatchmakingRating
  /** The player's race ratings before the game, not including a race seeded for this game. */
  ratings: RaceRating[]
  /** The race the player played. */
  race: RaceChar
  /** The rating for `race` going into the game, seeded if the player had none. */
  played: RaceRating
}

/**
 * Loads and locks the race ratings of the players in a game, splitting any mode rating that predates
 * race ratings, and seeds a rating for any race being played for the first time. The caller must
 * already hold the locks on the players' `matchmaking_ratings` rows (`mmrs`).
 */
export async function lockRaceRatingsForGame(
  client: DbClient,
  mmrs: ReadonlyArray<MatchmakingRating>,
  races: ReadonlyMap<SbUserId, RaceChar>,
  now: Date,
): Promise<Map<SbUserId, PlayerGameRaceRatings>> {
  const [first] = mmrs
  const locked = await getRaceRatings(
    client,
    mmrs.map(m => m.userId),
    first.matchmakingType,
    first.seasonId,
    { forUpdate: true },
  )

  const result = new Map<SbUserId, PlayerGameRaceRatings>()
  for (const original of mmrs) {
    let mmr = original
    let ratings = locked.filter(r => r.userId === mmr.userId)
    if (needsRaceRatingsFromHistory(mmr, ratings)) {
      ;({ mmr, ratings } = await createRaceRatingsFromHistory(client, mmr, now))
    }

    const race = races.get(mmr.userId)!
    const played = ratings.find(r => r.race === race) ?? seedRaceRating(race, mmr, ratings, now)
    result.set(mmr.userId, { mmr, ratings, race, played })
  }
  return result
}

/**
 * Returns the inputs to `calculateChangedRatings` for a race-rated game: each player's mode rating
 * with the rating of the race they played in place of the mode's, and the anchor ratings their
 * points follow.
 */
export function toRaceRatedInputs(
  players: ReadonlyMap<SbUserId, PlayerGameRaceRatings>,
  now: Date,
): { mmrs: MatchmakingRating[]; pointsAnchors: Map<SbUserId, PointsAnchor> } {
  const mmrs: MatchmakingRating[] = []
  const pointsAnchors = new Map<SbUserId, PointsAnchor>()
  for (const { mmr, ratings, played } of players.values()) {
    mmrs.push({
      ...mmr,
      rating: played.rating,
      uncertainty: played.uncertainty,
      volatility: played.volatility,
      lastPlayedDate: played.lastPlayedDate,
    })

    const anchor = ratings.find(r => r.race === mmr.anchorRace)
    if (anchor) {
      const adjusted = adjustMatchmakingRatingForInactivity(anchor, now)
      pointsAnchors.set(mmr.userId, {
        rating: adjusted.rating,
        uncertainty: adjusted.uncertainty,
      })
    }
  }
  return { mmrs, pointsAnchors }
}

/**
 * Applies a game's rating change to a player's race ratings: the played race takes the change, the
 * other races follow a share of it if the played race was the anchor (`ANCHOR_COUPLING`), and the
 * anchor is chosen again.
 *
 * Returns the race ratings to write, the rating change with its race fields filled in, and the values
 * the mode rating should now mirror: the anchor race's, or the played race's while the player has no
 * anchor.
 */
export function applyRaceRatingChange(
  player: Readonly<PlayerGameRaceRatings>,
  change: Readonly<MatchmakingRatingChange>,
  gameEndDate: Date,
): {
  ratingsToWrite: RaceRating[]
  change: MatchmakingRatingChange
  modeRating: Pick<MatchmakingRating, 'rating' | 'uncertainty' | 'volatility' | 'anchorRace'>
} {
  const { mmr, ratings, race, played } = player
  const updatedPlayed: RaceRating = {
    ...played,
    rating: change.rating,
    uncertainty: change.uncertainty,
    volatility: change.volatility,
    lifetimeGames: played.lifetimeGames + 1,
    // Never rewind past a newer game that has already been applied.
    lastPlayedDate: new Date(Math.max(Number(played.lastPlayedDate), Number(gameEndDate))),
  }

  const coupledRatingChange = mmr.anchorRace === race ? ANCHOR_COUPLING * change.ratingChange : 0
  const others = ratings
    .filter(r => r.race !== race)
    .map(r =>
      coupledRatingChange ? { ...r, rating: Math.max(0, r.rating + coupledRatingChange) } : r,
    )
  const all = [updatedPlayed, ...others]

  // The anchor is the most-played race this season, and the mode rating's counts don't include this
  // game yet.
  const playedThisGame = (r: RaceChar) => (r === race ? 1 : 0)
  const seasonStats: RaceStats = {
    ...mmr,
    pWins: mmr.pWins + playedThisGame('p'),
    tWins: mmr.tWins + playedThisGame('t'),
    zWins: mmr.zWins + playedThisGame('z'),
    rWins: mmr.rWins + playedThisGame('r'),
  }
  const anchorRace = pickAnchorRace(all, seasonStats, mmr.anchorRace)
  const display = all.find(r => r.race === anchorRace) ?? updatedPlayed

  return {
    ratingsToWrite: coupledRatingChange ? all : [updatedPlayed],
    change: {
      ...change,
      race,
      displayRating: display.rating,
      coupledRatingChange,
    },
    modeRating: {
      rating: display.rating,
      uncertainty: display.uncertainty,
      volatility: display.volatility,
      anchorRace,
    },
  }
}
