import { describe, expect, test } from 'vitest'
import { LadderPlayer } from '../../common/ladder/ladder'
import { makeSeasonId, MatchmakingDivision, MatchmakingType } from '../../common/matchmaking'
import { makeSbUserId } from '../../common/users/sb-user-id'
import {
  fitLaddersToSlots,
  getLadderSlotCount,
  getProfileLadders,
  hasLadderRank,
  isInPlacements,
} from './profile-ranks'

const DIVISION_CONTEXT = { bonusPool: 0 }

function makePlayer(
  matchmakingType: MatchmakingType,
  props: Partial<LadderPlayer> = {},
): LadderPlayer {
  return {
    rank: 10,
    userId: makeSbUserId(1),
    matchmakingType,
    seasonId: makeSeasonId(1),
    rating: 1500,
    points: 1200,
    bonusUsed: 0,
    lifetimeGames: 20,
    wins: 10,
    losses: 10,
    lastPlayedDate: 0,
    pWins: 0,
    pLosses: 0,
    tWins: 0,
    tLosses: 0,
    zWins: 0,
    zLosses: 0,
    rWins: 0,
    rLosses: 0,
    rPWins: 0,
    rPLosses: 0,
    rTWins: 0,
    rTLosses: 0,
    rZWins: 0,
    rZLosses: 0,
    ...props,
  }
}

describe('client/users/profile-ranks/getProfileLadders', () => {
  test('orders ladders by games played, most first', () => {
    const ladders = getProfileLadders(
      {
        [MatchmakingType.Match1v1]: makePlayer(MatchmakingType.Match1v1, { wins: 3, losses: 2 }),
        [MatchmakingType.Match2v2]: makePlayer(MatchmakingType.Match2v2, { wins: 30, losses: 20 }),
        [MatchmakingType.Match3v3Bgh]: makePlayer(MatchmakingType.Match3v3Bgh, {
          wins: 10,
          losses: 1,
        }),
      },
      DIVISION_CONTEXT,
    )

    expect(ladders.map(l => l.matchmakingType)).toEqual([
      MatchmakingType.Match2v2,
      MatchmakingType.Match3v3Bgh,
      MatchmakingType.Match1v1,
    ])
  })

  test('leaves out ladders without games and Unrated divisions', () => {
    const ladders = getProfileLadders(
      {
        [MatchmakingType.Match1v1]: makePlayer(MatchmakingType.Match1v1),
        [MatchmakingType.Match2v2]: makePlayer(MatchmakingType.Match2v2, {
          wins: 0,
          losses: 0,
          points: 0,
        }),
      },
      DIVISION_CONTEXT,
    )

    expect(ladders).toHaveLength(1)
    expect(ladders[0].matchmakingType).toBe(MatchmakingType.Match1v1)
    expect(ladders[0].division).not.toBe(MatchmakingDivision.Unrated)
  })

  test('returns no ladders for an empty ladder record', () => {
    expect(getProfileLadders({}, DIVISION_CONTEXT)).toEqual([])
  })
})

describe('client/users/profile-ranks/getLadderSlotCount', () => {
  test('fits six columns at 1440 with 80px insets', () => {
    expect(getLadderSlotCount(1440 - 160)).toBe(6)
  })

  test('fits four columns in the minimum window with 40px insets', () => {
    expect(getLadderSlotCount(1024 - 80)).toBe(4)
  })

  test('counts a column that fits exactly without a trailing gap', () => {
    expect(getLadderSlotCount(152 * 3 + 48 * 2)).toBe(3)
    expect(getLadderSlotCount(152 * 3 + 48 * 2 - 1)).toBe(2)
  })

  test('never returns less than one', () => {
    expect(getLadderSlotCount(0)).toBe(1)
  })
})

describe('client/users/profile-ranks/fitLaddersToSlots', () => {
  test('shows every ladder when they fit', () => {
    expect(fitLaddersToSlots([1, 2, 3, 4], 4)).toEqual({ shown: [1, 2, 3, 4], hasMore: false })
  })

  test('gives the last slot to the "All ladders" link when they do not fit', () => {
    expect(fitLaddersToSlots([1, 2, 3, 4, 5], 4)).toEqual({ shown: [1, 2, 3], hasMore: true })
  })
})

describe('client/users/profile-ranks/isInPlacements', () => {
  test('is true until the placement matches are played', () => {
    expect(isInPlacements({ lifetimeGames: 4 })).toBe(true)
    expect(isInPlacements({ lifetimeGames: 5 })).toBe(false)
  })
})

describe('client/users/profile-ranks/hasLadderRank', () => {
  test('is false for the server value of a player missing from the ranking', () => {
    expect(hasLadderRank({ rank: -1 })).toBe(false)
    expect(hasLadderRank({ rank: 0 })).toBe(false)
    expect(hasLadderRank({ rank: 1 })).toBe(true)
  })
})
