import { describe, expect, test } from 'vitest'
import { makeSeasonId, MatchmakingType } from '../../../common/matchmaking'
import { makeSbUserId } from '../../../common/users/sb-user-id'
import {
  DEFAULT_MATCHMAKING_RATING,
  MatchmakingRating,
  pickRatingSeed,
  RatingSeedCandidate,
} from './models'

const PLAYER = makeSbUserId(1)
const OTHER = makeSbUserId(2)
const ANOTHER = makeSbUserId(3)

function rated(
  season: number,
  userId: MatchmakingRating['userId'],
  rating: number,
  { resetMmr = false, numGamesPlayed = 10 } = {},
): RatingSeedCandidate & { rating: MatchmakingRating } {
  return {
    seasonId: makeSeasonId(season),
    resetMmr,
    rating: {
      ...DEFAULT_MATCHMAKING_RATING,
      userId,
      matchmakingType: MatchmakingType.Match2v2,
      seasonId: makeSeasonId(season),
      rating,
      numGamesPlayed,
      lifetimeGames: numGamesPlayed,
    },
  }
}

function unrated(season: number, { resetMmr = false } = {}): RatingSeedCandidate {
  return { seasonId: makeSeasonId(season), resetMmr }
}

describe('matchmaking/models/pickRatingSeed', () => {
  test("uses the player's own rating over a lower one from the current season", () => {
    const own = rated(2, PLAYER, 1812)
    expect(pickRatingSeed(PLAYER, [rated(3, OTHER, 1420), own])).toBe(own.rating)
  })

  test("uses the player's own rating over a higher one from the current season", () => {
    const own = rated(2, PLAYER, 1400)
    expect(pickRatingSeed(PLAYER, [rated(3, OTHER, 1800), own])).toBe(own.rating)
  })

  test("uses the player's own rating over a more recently played one from the same season", () => {
    const own = rated(2, PLAYER, 1812)
    expect(pickRatingSeed(PLAYER, [unrated(3), rated(2, OTHER, 1420), own])).toBe(own.rating)
  })

  test("uses the player's most recent rating, even if they skipped seasons", () => {
    const own = rated(2, PLAYER, 1812)
    const candidates = [rated(4, OTHER, 1420), unrated(3), own, rated(1, PLAYER, 1600)]
    expect(pickRatingSeed(PLAYER, candidates)).toBe(own.rating)
  })

  test('uses the most recent connected rating if the player has none', () => {
    const connected = rated(3, OTHER, 1800)
    const candidates = [connected, rated(3, ANOTHER, 2000), rated(2, OTHER, 1700)]
    expect(pickRatingSeed(PLAYER, candidates)).toBe(connected.rating)
  })

  test("skips the player's own ratings that have no games played", () => {
    const unplayed = rated(2, PLAYER, 1500, { numGamesPlayed: 0 })
    const own = rated(1, PLAYER, 1812)
    const connected = rated(1, OTHER, 1900)

    expect(pickRatingSeed(PLAYER, [unrated(3), unplayed, own])).toBe(own.rating)
    expect(pickRatingSeed(PLAYER, [unrated(3), unplayed, connected])).toBe(connected.rating)
    expect(pickRatingSeed(PLAYER, [unrated(3), unplayed])).toBeUndefined()
  })

  test('returns nothing if there are no ratings', () => {
    expect(pickRatingSeed(PLAYER, [])).toBeUndefined()
    expect(pickRatingSeed(PLAYER, [unrated(2), unrated(1)])).toBeUndefined()
  })

  test('only uses ratings from the current season if it resets MMR', () => {
    const own = rated(2, PLAYER, 1812)
    const connected = rated(3, OTHER, 1420, { resetMmr: true })

    expect(pickRatingSeed(PLAYER, [unrated(3, { resetMmr: true }), own])).toBeUndefined()
    expect(pickRatingSeed(PLAYER, [connected, own])).toBe(connected.rating)
  })

  test('uses ratings from a past reset season, but nothing older', () => {
    const connected = rated(2, OTHER, 1420, { resetMmr: true })
    const own = rated(2, PLAYER, 1812, { resetMmr: true })
    const beforeReset = rated(1, PLAYER, 2000)

    expect(pickRatingSeed(PLAYER, [unrated(3), connected, own, beforeReset])).toBe(own.rating)
    expect(pickRatingSeed(PLAYER, [unrated(3), connected, beforeReset])).toBe(connected.rating)
    expect(
      pickRatingSeed(PLAYER, [unrated(3), unrated(2, { resetMmr: true }), beforeReset]),
    ).toBeUndefined()
  })
})
