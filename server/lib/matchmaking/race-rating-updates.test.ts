import { describe, expect, test } from 'vitest'
import { makeSeasonId, MatchmakingType } from '../../../common/matchmaking'
import { RaceChar } from '../../../common/races'
import { makeSbUserId } from '../../../common/users/sb-user-id'
import { DEFAULT_MATCHMAKING_RATING, MatchmakingRating, MatchmakingRatingChange } from './models'
import { RaceRating } from './race-rating-models'
import { applyRaceRatingChange, PlayerGameRaceRatings } from './race-rating-updates'
import { ANCHOR_COUPLING } from './race-ratings'

const PLAYED_AT = new Date('2026-11-20T00:00:00.000Z')
const GAME_END = new Date('2026-11-29T00:00:00.000Z')
const USER = makeSbUserId(1)
const SEASON = makeSeasonId(11)

function raceRating(race: RaceChar, data: Partial<RaceRating> = {}): RaceRating {
  return {
    userId: USER,
    matchmakingType: MatchmakingType.Match1v1,
    seasonId: SEASON,
    race,
    rating: 1500,
    uncertainty: 60,
    volatility: 0.06,
    lifetimeGames: 50,
    lastPlayedDate: PLAYED_AT,
    ...data,
  }
}

// This season: 40 games as Protoss, 10 as Terran.
function modeRating(anchorRace: RaceChar | undefined): MatchmakingRating {
  return {
    ...DEFAULT_MATCHMAKING_RATING,
    userId: USER,
    matchmakingType: MatchmakingType.Match1v1,
    seasonId: SEASON,
    anchorRace,
    pWins: 25,
    pLosses: 15,
    tWins: 6,
    tLosses: 4,
  }
}

function change(data: Pick<MatchmakingRatingChange, 'rating' | 'ratingChange'>) {
  return {
    userId: USER,
    matchmakingType: MatchmakingType.Match1v1,
    gameId: 'game',
    changeDate: GAME_END,
    outcome: 'win',
    uncertainty: 58,
    uncertaintyChange: -2,
    volatility: 0.06,
    volatilityChange: 0,
    points: 7000,
    pointsChange: 40,
    pointsConverged: true,
    bonusUsed: 0,
    bonusUsedChange: 0,
    probability: 0.5,
    lifetimeGames: 101,
    ...data,
  } satisfies MatchmakingRatingChange
}

function player(
  anchorRace: RaceChar | undefined,
  ratings: RaceRating[],
  race: RaceChar,
  played?: RaceRating,
  mmr: MatchmakingRating = modeRating(anchorRace),
): PlayerGameRaceRatings {
  return {
    mmr,
    ratings,
    race,
    played: played ?? ratings.find(r => r.race === race)!,
  }
}

describe('matchmaking/race-rating-updates/applyRaceRatingChange', () => {
  const p = raceRating('p', { rating: 1900 })
  const t = raceRating('t', { rating: 1760 })

  test('moves the other races by a share of a change to the anchor race', () => {
    const applied = applyRaceRatingChange(
      player('p', [p, t], 'p'),
      change({ rating: 1920, ratingChange: 20 }),
      GAME_END,
    )

    expect(applied.ratingsToWrite).toHaveLength(2)
    const writtenT = applied.ratingsToWrite.find(r => r.race === 't')!
    expect(writtenT.rating).toBeCloseTo(1760 + 20 * ANCHOR_COUPLING)
    expect(writtenT.lifetimeGames).toBe(t.lifetimeGames)
    expect(applied.change).toMatchObject({
      race: 'p',
      displayRating: 1920,
      coupledRatingChange: 20 * ANCHOR_COUPLING,
    })
    expect(applied.modeRating).toMatchObject({ rating: 1920, anchorRace: 'p' })
  })

  test('leaves the anchor and the displayed rating alone after an off-race game', () => {
    const applied = applyRaceRatingChange(
      player('p', [p, t], 't'),
      change({ rating: 1740, ratingChange: -20 }),
      GAME_END,
    )

    expect(applied.ratingsToWrite.map(r => r.race)).toEqual(['t'])
    expect(applied.ratingsToWrite[0]).toMatchObject({
      rating: 1740,
      uncertainty: 58,
      lifetimeGames: t.lifetimeGames + 1,
      lastPlayedDate: GAME_END,
    })
    expect(applied.change).toMatchObject({ race: 't', displayRating: 1900, coupledRatingChange: 0 })
    expect(applied.modeRating).toMatchObject({ rating: 1900, anchorRace: 'p' })
  })

  test('keeps the main race as the anchor even when an off-race is rated higher', () => {
    const applied = applyRaceRatingChange(
      player('p', [p, raceRating('t', { rating: 2000 })], 't'),
      change({ rating: 2020, ratingChange: 20 }),
      GAME_END,
    )

    expect(applied.modeRating).toMatchObject({ rating: 1900, anchorRace: 'p' })
  })

  test('hands the anchor to an off-race once this game makes it the most played', () => {
    const tied = { ...modeRating('p'), tWins: 25, tLosses: 15 }
    const applied = applyRaceRatingChange(
      player('p', [p, t], 't', undefined, tied),
      change({ rating: 1770, ratingChange: 10 }),
      GAME_END,
    )

    expect(applied.modeRating).toMatchObject({ rating: 1770, anchorRace: 't' })
    expect(applied.change.displayRating).toBe(1770)
  })

  test('stores a race played for the first time', () => {
    const seeded = raceRating('z', { rating: 1760, uncertainty: 145, lifetimeGames: 0 })
    const applied = applyRaceRatingChange(
      player('p', [p], 'z', seeded),
      change({ rating: 1790, ratingChange: 30 }),
      GAME_END,
    )

    expect(applied.ratingsToWrite).toEqual([
      expect.objectContaining({ race: 'z', rating: 1790, lifetimeGames: 1 }),
    ])
    expect(applied.modeRating).toMatchObject({ rating: 1900, anchorRace: 'p' })
  })

  test('mirrors the played race while the player has no anchor', () => {
    const placing = raceRating('t', { rating: 1500, uncertainty: 300, lifetimeGames: 1 })
    const applied = applyRaceRatingChange(
      player(undefined, [placing], 't'),
      change({ rating: 1580, ratingChange: 80 }),
      GAME_END,
    )

    expect(applied.change.coupledRatingChange).toBe(0)
    expect(applied.modeRating).toMatchObject({ rating: 1580, anchorRace: undefined })
  })

  test('never rewinds the played race past a newer game', () => {
    const newer = new Date('2026-12-05T00:00:00.000Z')
    const applied = applyRaceRatingChange(
      player('p', [raceRating('p', { rating: 1900, lastPlayedDate: newer })], 'p'),
      change({ rating: 1910, ratingChange: 10 }),
      GAME_END,
    )
    expect(applied.ratingsToWrite[0].lastPlayedDate).toEqual(newer)
  })
})
