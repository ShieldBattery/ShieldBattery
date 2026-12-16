import { describe, expect, test } from 'vitest'
import { championArtOverflows, getChampionTier } from './rank-icon'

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
    [0, undefined],
    [-1, undefined],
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
    expect(championArtOverflows(rank)).toBe(overflows)
  })
})
