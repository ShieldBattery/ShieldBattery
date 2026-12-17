import { describe, expect, test } from 'vitest'
import { RaceStats } from '../../common/races'
import { getProfileHeroStats } from './profile-hero-stats'

function makeStats(overrides: Partial<RaceStats> = {}): RaceStats {
  return {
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
    ...overrides,
  }
}

describe('client/users/profile-hero-stats', () => {
  test('returns nothing for a player with no games', () => {
    expect(getProfileHeroStats(makeStats())).toBeUndefined()
  })

  test('sums wins and losses over the four selected races', () => {
    expect(
      getProfileHeroStats(
        makeStats({
          pWins: 1,
          pLosses: 2,
          tWins: 3,
          tLosses: 4,
          zWins: 500,
          zLosses: 400,
          rWins: 6,
          rLosses: 7,
        }),
      ),
    ).toEqual({ mainRace: 'z', wins: 510, losses: 413, games: 923, winRate: 510 / 923 })
  })

  test("doesn't add the assigned races of Random games in again", () => {
    expect(
      getProfileHeroStats(
        makeStats({
          rWins: 10,
          rLosses: 5,
          rPWins: 4,
          rPLosses: 1,
          rTWins: 3,
          rTLosses: 2,
          rZWins: 3,
          rZLosses: 2,
        }),
      ),
    ).toEqual({ mainRace: 'r', wins: 10, losses: 5, games: 15, winRate: 10 / 15 })
  })

  test('picks the most played race as the main race, even without a majority', () => {
    const stats = getProfileHeroStats(
      makeStats({ pWins: 30, tWins: 25, zWins: 25, rWins: 20, pLosses: 0 }),
    )
    expect(stats?.mainRace).toBe('p')
    expect(stats?.games).toBe(100)
  })

  test('handles a player who has only lost', () => {
    expect(getProfileHeroStats(makeStats({ tLosses: 3 }))).toEqual({
      mainRace: 't',
      wins: 0,
      losses: 3,
      games: 3,
      winRate: 0,
    })
  })
})
