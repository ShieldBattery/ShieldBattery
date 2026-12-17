import { describe, expect, test } from 'vitest'
import { RaceStats } from '../../common/races'
import { getMostPlayedRace } from './most-played-race'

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

describe('client/users/most-played-race', () => {
  test('returns the race with the most games', () => {
    expect(getMostPlayedRace(makeStats({ zWins: 3, zLosses: 4, tWins: 5, pLosses: 1 }))).toBe('z')
  })

  test('has no share threshold', () => {
    expect(getMostPlayedRace(makeStats({ tWins: 3, pWins: 2, zWins: 2, rWins: 2 }))).toBe('t')
  })

  test('breaks ties in the order p, t, z, r', () => {
    expect(getMostPlayedRace(makeStats({ pWins: 2, tWins: 2, zWins: 2, rWins: 2 }))).toBe('p')
    expect(getMostPlayedRace(makeStats({ tWins: 2, zWins: 2, rWins: 2 }))).toBe('t')
    expect(getMostPlayedRace(makeStats({ zLosses: 2, rWins: 2 }))).toBe('z')
    expect(getMostPlayedRace(makeStats({ rWins: 2, zWins: 1 }))).toBe('r')
  })

  test('counts Random as its own race', () => {
    expect(getMostPlayedRace(makeStats({ rWins: 4, rLosses: 3, tWins: 6 }))).toBe('r')
  })

  test('returns undefined for a player with no games', () => {
    expect(getMostPlayedRace(makeStats())).toBeUndefined()
  })

  test('does not count the race a Random game was assigned', () => {
    expect(
      getMostPlayedRace(makeStats({ rWins: 1, rPWins: 1, rPLosses: 5, rTWins: 4, tWins: 2 })),
    ).toBe('t')
    expect(getMostPlayedRace(makeStats({ rPWins: 3, rTLosses: 2, rZWins: 9 }))).toBeUndefined()
  })
})
