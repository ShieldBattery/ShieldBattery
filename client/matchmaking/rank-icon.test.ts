import { describe, expect, test } from 'vitest'
import { MatchmakingDivision } from '../../common/matchmaking'
import { championArtOverflows, getChampionRank, getChampionTier } from './rank-icon'

describe('client/matchmaking/rank-icon getChampionRank', () => {
  test.each([
    [MatchmakingDivision.Champion, 1, 1],
    [MatchmakingDivision.Champion, 150, 150],
    [MatchmakingDivision.Champion, 0, undefined],
    [MatchmakingDivision.Champion, -1, undefined],
    [MatchmakingDivision.Champion, undefined, undefined],
    [MatchmakingDivision.Diamond3, 1, undefined],
    [undefined, 1, undefined],
  ])('division %s with rank %s gives %s', (division, rank, expected) => {
    expect(getChampionRank(division, rank)).toBe(expected)
  })
})

describe('client/matchmaking/rank-icon getChampionTier', () => {
  test.each([
    [1, '1'],
    [2, '2'],
    [3, '3'],
    [4, 'top10'],
    [10, 'top10'],
    [11, 'top50'],
    [50, 'top50'],
    [51, 'top100'],
    [100, 'top100'],
    [101, undefined],
    [undefined, undefined],
  ])('rank %s has tier %s', (rank, tier) => {
    expect(getChampionTier(rank)).toBe(tier)
  })
})

describe('client/matchmaking/rank-icon championArtOverflows', () => {
  test.each([
    [1, true],
    [3, true],
    [10, true],
    [50, true],
    [51, false],
    [100, false],
    [101, false],
    [-1, false],
    [undefined, false],
  ])('rank %s overflows: %s', (rank, overflows) => {
    expect(championArtOverflows(MatchmakingDivision.Champion, rank)).toBe(overflows)
  })

  test('other divisions never overflow', () => {
    expect(championArtOverflows(MatchmakingDivision.Diamond3, 1)).toBe(false)
  })
})
