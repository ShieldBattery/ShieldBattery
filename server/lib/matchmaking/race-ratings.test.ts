import { describe, expect, test } from 'vitest'
import { makeSeasonId, MatchmakingType, NUM_PLACEMENT_MATCHES } from '../../../common/matchmaking'
import { RaceChar } from '../../../common/races'
import { makeSbUserId } from '../../../common/users/sb-user-id'
import { DEFAULT_MATCHMAKING_RATING, MatchmakingRating } from './models'
import { hasRaceRatings, RaceHistory, RaceRating } from './race-rating-models'
import {
  getCurrentRaceRating,
  matchmakingUncertainty,
  offRaceGap,
  pickAnchorRace,
  seedRaceRating,
  seedRaceRatingsFromHistory,
} from './race-ratings'

const NOW = new Date('2026-11-29T00:00:00.000Z')
const USER = makeSbUserId(1)
const SEASON = makeSeasonId(11)

function modeRating(data: Partial<MatchmakingRating> = {}): MatchmakingRating {
  return {
    ...DEFAULT_MATCHMAKING_RATING,
    userId: USER,
    matchmakingType: MatchmakingType.Match1v1,
    seasonId: SEASON,
    lastPlayedDate: NOW,
    ...data,
  }
}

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
    lastPlayedDate: NOW,
    ...data,
  }
}

function history(entries: Array<[RaceChar, number]>): Map<RaceChar, RaceHistory> {
  return new Map(entries.map(([race, games]) => [race, { games, lastPlayedDate: NOW }]))
}

describe('matchmaking/race-ratings/hasRaceRatings', () => {
  test('only modes with one player per side are race-rated', () => {
    expect(hasRaceRatings(MatchmakingType.Match1v1)).toBe(true)
    expect(hasRaceRatings(MatchmakingType.Match1v1Fastest)).toBe(true)
    expect(hasRaceRatings(MatchmakingType.Match2v2)).toBe(false)
    expect(hasRaceRatings(MatchmakingType.Match3v3Bgh)).toBe(false)
  })
})

describe('matchmaking/race-ratings/offRaceGap', () => {
  test('a rarely played race is far below the main race and an often played one is close', () => {
    expect(offRaceGap('t', 0.02)).toBeCloseTo(-123, 0)
    expect(offRaceGap('t', 0.1)).toBeCloseTo(-80, 0)
    expect(offRaceGap('t', 0.45)).toBeCloseTo(-40, 0)
  })

  test('a race never played gets the largest gap', () => {
    expect(offRaceGap('z', 0)).toBe(-140)
  })

  test('even a race played as often as the main race stays a little below it', () => {
    expect(offRaceGap('p', 0.5)).toBeCloseTo(-37, 0)
  })

  test('Random is only below the main race for players who rarely play it', () => {
    expect(offRaceGap('r', 0)).toBe(-35)
    expect(offRaceGap('r', 0.05)).toBe(-35)
    expect(offRaceGap('r', 0.1)).toBe(0)
  })
})

describe('matchmaking/race-ratings/seedRaceRatingsFromHistory', () => {
  test('splits a mode rating into the main race and the races played less', () => {
    const ratings = seedRaceRatingsFromHistory(
      modeRating({ rating: 1800, uncertainty: 60 }),
      history([
        ['p', 264],
        ['t', 36],
      ]),
    )

    const p = ratings.find(r => r.race === 'p')!
    const t = ratings.find(r => r.race === 't')!
    // Terran at 12% of games is about 75 below Protoss, and the two average back to 1800.
    expect(p.rating).toBeCloseTo(1809, 0)
    expect(t.rating).toBeCloseTo(1734, 0)
    expect(0.88 * p.rating + 0.12 * t.rating).toBeCloseTo(1800)
    expect(p.uncertainty).toBe(60)
    expect(t.uncertainty).toBeCloseTo(Math.sqrt(60 * 60 + 130 * 130))
    expect([p.lifetimeGames, t.lifetimeGames]).toEqual([264, 36])
  })

  test('leaves races the player has never played without a rating', () => {
    const ratings = seedRaceRatingsFromHistory(modeRating(), history([['z', 20]]))
    expect(ratings.map(r => r.race)).toEqual(['z'])
  })

  test('keeps a Random-only player at their mode rating', () => {
    const [random] = seedRaceRatingsFromHistory(
      modeRating({ rating: 1650, uncertainty: 80 }),
      history([['r', 40]]),
    )
    expect(random).toMatchObject({ race: 'r', rating: 1650, uncertainty: 80 })
  })

  test('shifts Random when it will be the anchor', () => {
    const ratings = seedRaceRatingsFromHistory(
      modeRating({ rating: 1600 }),
      history([
        ['r', 60],
        ['z', 40],
      ]),
    )
    const z = ratings.find(r => r.race === 'z')!
    const r = ratings.find(r => r.race === 'r')!
    expect(r.rating).toBeGreaterThan(1600)
    expect(z.rating).toBeLessThan(1600)
    expect(0.6 * r.rating + 0.4 * z.rating).toBeCloseTo(1600)
    expect(r.uncertainty).toBe(DEFAULT_MATCHMAKING_RATING.uncertainty)
  })

  test('picks the main race from locked games while no race has finished placements', () => {
    const ratings = seedRaceRatingsFromHistory(
      modeRating({ rating: 1600 }),
      history([
        ['r', 3],
        ['z', 2],
      ]),
    )
    const z = ratings.find(r => r.race === 'z')!
    const r = ratings.find(r => r.race === 'r')!
    expect(r.rating).toBe(z.rating)
    expect(z.uncertainty).toBe(DEFAULT_MATCHMAKING_RATING.uncertainty)
  })

  test('shifts the race played most this season, which becomes the anchor', () => {
    // Zerg has the most games since the last reset, but Protoss has the most this season.
    const mmr = modeRating({ rating: 1800, pWins: 20, pLosses: 10, zWins: 6, zLosses: 4 })
    const ratings = seedRaceRatingsFromHistory(
      mmr,
      history([
        ['z', 200],
        ['p', 40],
      ]),
    )

    const p = ratings.find(r => r.race === 'p')!
    const z = ratings.find(r => r.race === 'z')!
    expect(pickAnchorRace(ratings, mmr, undefined)).toBe('p')
    expect(p.rating).toBeGreaterThan(1800)
    expect(z.rating).toBeLessThan(1800)
    expect(p.uncertainty).toBe(mmr.uncertainty)
    expect((200 * z.rating + 40 * p.rating) / 240).toBeCloseTo(1800)
  })

  test('creates nothing for a player with no history', () => {
    expect(seedRaceRatingsFromHistory(modeRating(), new Map())).toEqual([])
  })
})

describe('matchmaking/race-ratings/pickAnchorRace', () => {
  function seasonGames(games: Partial<Record<RaceChar, number>>) {
    return modeRating({
      pWins: games.p ?? 0,
      tWins: games.t ?? 0,
      zWins: games.z ?? 0,
      rWins: games.r ?? 0,
    })
  }

  test('picks the race played most this season, not the highest rated one', () => {
    expect(
      pickAnchorRace(
        [raceRating('p', { rating: 1700 }), raceRating('t', { rating: 1900 })],
        seasonGames({ p: 30, t: 10 }),
        undefined,
      ),
    ).toBe('p')
  })

  test('counts Random as a race, like the race shown on the ladder', () => {
    expect(
      pickAnchorRace([raceRating('p'), raceRating('r')], seasonGames({ p: 10, r: 12 }), 'p'),
    ).toBe('r')
  })

  test('ignores races still in placements', () => {
    const ratings = [
      raceRating('p', { lifetimeGames: NUM_PLACEMENT_MATCHES - 1 }),
      raceRating('z', { lifetimeGames: NUM_PLACEMENT_MATCHES }),
    ]
    expect(pickAnchorRace(ratings, seasonGames({ p: 4, z: 1 }), undefined)).toBe('z')
    expect(pickAnchorRace([ratings[0]], seasonGames({ p: 4 }), undefined)).toBeUndefined()
  })

  test('keeps the current anchor on a tie, including a new season with no games yet', () => {
    const ratings = [raceRating('p'), raceRating('t', { lifetimeGames: 400 })]
    expect(pickAnchorRace(ratings, seasonGames({ p: 8, t: 8 }), 'p')).toBe('p')
    expect(pickAnchorRace(ratings, seasonGames({}), 'p')).toBe('p')
    expect(pickAnchorRace(ratings, seasonGames({ p: 8, t: 9 }), 'p')).toBe('t')
  })

  test('breaks a tie without a current anchor by games since the last reset', () => {
    expect(
      pickAnchorRace(
        [raceRating('p', { lifetimeGames: 40 }), raceRating('z', { lifetimeGames: 90 })],
        seasonGames({}),
        undefined,
      ),
    ).toBe('z')
  })
})

describe('matchmaking/race-ratings/seedRaceRating', () => {
  test('starts a new race from the anchor, not from where the account began', () => {
    const t = raceRating('t', { rating: 1900, uncertainty: 65 })
    const p = seedRaceRating('p', modeRating({ anchorRace: 't' }), [t], NOW)

    expect(p.rating).toBe(1760)
    expect(p.uncertainty).toBeCloseTo(Math.sqrt(65 * 65 + 130 * 130))
    expect(p.lifetimeGames).toBe(0)
  })

  test('starts from the most-played race when there is no anchor yet', () => {
    const ratings = [
      raceRating('z', { rating: 1700, uncertainty: 300, lifetimeGames: 3 }),
      raceRating('t', { rating: 1550, uncertainty: 320, lifetimeGames: 1 }),
    ]
    const p = seedRaceRating('p', modeRating(), ratings, NOW)

    expect(p.rating).toBe(1560)
    expect(p.uncertainty).toBeCloseTo(Math.sqrt(300 * 300 + 130 * 130))
  })

  test('starts Random closer to the source than a locked race', () => {
    const t = raceRating('t', { rating: 1900 })
    expect(seedRaceRating('r', modeRating({ anchorRace: 't' }), [t], NOW).rating).toBe(1865)
  })

  test('starts from the mode rating when the player has no race ratings', () => {
    const p = seedRaceRating('p', modeRating({ rating: 1640, uncertainty: 90 }), [], NOW)
    expect(p).toMatchObject({ race: 'p', rating: 1640, uncertainty: 90, lifetimeGames: 0 })
  })

  test('adds uncertainty for time the source race went unplayed', () => {
    const fresh = seedRaceRating(
      'p',
      modeRating({ anchorRace: 't' }),
      [raceRating('t', { uncertainty: 60 })],
      NOW,
    )
    const stale = seedRaceRating(
      'p',
      modeRating({ anchorRace: 't' }),
      [raceRating('t', { uncertainty: 60, lastPlayedDate: new Date('2026-06-01T00:00:00.000Z') })],
      NOW,
    )
    expect(stale.uncertainty).toBeGreaterThan(fresh.uncertainty)
  })
})

describe('matchmaking/race-ratings/getCurrentRaceRating', () => {
  test('uses the stored rating for a race that has one', () => {
    const z = raceRating('z', { rating: 1777 })
    expect(getCurrentRaceRating('z', modeRating(), [z], NOW).rating).toBe(1777)
  })

  test('seeds a race that has none', () => {
    const z = raceRating('z', { rating: 1777 })
    expect(getCurrentRaceRating('p', modeRating({ anchorRace: 'z' }), [z], NOW).rating).toBe(1637)
  })
})

describe('matchmaking/race-ratings/matchmakingUncertainty', () => {
  test('caps the uncertainty sent to the matchmaker for players out of placements', () => {
    const seeded = raceRating('p', { uncertainty: 145 })
    expect(matchmakingUncertainty(modeRating({ lifetimeGames: 50 }), seeded)).toBe(100)
    expect(matchmakingUncertainty(modeRating({ lifetimeGames: 2 }), seeded)).toBe(145)
  })
})
