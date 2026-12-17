import { describe, expect, test } from 'vitest'
import { LadderPlayer } from '../../common/ladder/ladder'
import {
  makeSeasonId,
  MatchmakingDivision,
  MatchmakingSeasonJson,
  MatchmakingType,
} from '../../common/matchmaking'
import { RaceStats } from '../../common/races'
import { makeSbUserId } from '../../common/users/sb-user-id'
import {
  getPastSeasonsByType,
  getRaceSharePercent,
  getRaceShares,
  getWinRatePercent,
  MAX_PAST_SEASONS,
} from './profile-sections'

const NO_GAMES: RaceStats = {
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
}

describe('client/users/profile-sections/getRaceShares', () => {
  test('counts Random as its own race, not by the race it was assigned', () => {
    const shares = getRaceShares({
      ...NO_GAMES,
      zWins: 30,
      zLosses: 30,
      rWins: 20,
      rLosses: 20,
      rPWins: 20,
      rPLosses: 20,
    })
    expect(shares).toEqual([
      { race: 'z', games: 60, share: 0.6 },
      { race: 'r', games: 40, share: 0.4 },
    ])
  })

  test('orders races by games, most first, and leaves out races without games', () => {
    const shares = getRaceShares({ ...NO_GAMES, pWins: 1, tWins: 5, tLosses: 5, zLosses: 3 })
    expect(shares.map(s => s.race)).toEqual(['t', 'z', 'p'])
  })

  test('returns a single race for a player who only plays one race', () => {
    expect(getRaceShares({ ...NO_GAMES, tWins: 4, tLosses: 2 })).toHaveLength(1)
  })

  test('returns nothing for a player with no games', () => {
    expect(getRaceShares(NO_GAMES)).toEqual([])
  })
})

describe('client/users/profile-sections/getRaceSharePercent', () => {
  test('rounds to a whole number', () => {
    expect(getRaceSharePercent(0.784)).toBe(78)
    expect(getRaceSharePercent(0.125)).toBe(13)
    expect(getRaceSharePercent(1)).toBe(100)
  })

  test('reads a share that rounds below 1% as less than one', () => {
    expect(getRaceSharePercent(0.004)).toBe('lessThanOne')
    expect(getRaceSharePercent(0.005)).toBe(1)
  })
})

function makeSeason(id: number): MatchmakingSeasonJson {
  return {
    id: makeSeasonId(id),
    // Seasons are given out of order to make sure they get sorted by date, not by id or position.
    startDate: Date.UTC(2020, id, 1),
    endDate: Date.UTC(2020, id + 1, 1),
    name: `Season ${id}`,
    resetMmr: false,
    divisionTableVersion: 2,
  }
}

function makeEntry(
  matchmakingType: MatchmakingType,
  seasonId: number,
  props: Partial<LadderPlayer> = {},
): LadderPlayer {
  return {
    rank: 10,
    userId: makeSbUserId(1),
    matchmakingType,
    seasonId: makeSeasonId(seasonId),
    rating: 1500,
    points: 1200,
    bonusUsed: 0,
    lifetimeGames: 20,
    wins: 10,
    losses: 10,
    lastPlayedDate: 0,
    ...NO_GAMES,
    ...props,
  }
}

const NOW = new Date(Date.UTC(2030, 0, 1))

describe('client/users/profile-sections/getPastSeasonsByType', () => {
  test('keeps the most recent seasons of each type, oldest first', () => {
    const seasonIds = [3, 9, 1, 7, 5, 8, 2, 4]
    const result = getPastSeasonsByType(
      seasonIds.map(id => makeEntry(MatchmakingType.Match1v1, id)),
      seasonIds.map(makeSeason),
      NOW,
    )
    expect(result).toHaveLength(1)
    expect(result[0].entries).toHaveLength(MAX_PAST_SEASONS)
    expect(result[0].entries.map(e => e.season.name)).toEqual([
      'Season 3',
      'Season 4',
      'Season 5',
      'Season 7',
      'Season 8',
      'Season 9',
    ])
  })

  test('lists types in the canonical order, whatever order the history is in', () => {
    const result = getPastSeasonsByType(
      [
        makeEntry(MatchmakingType.Match3v3Bgh, 1),
        makeEntry(MatchmakingType.Match2v2, 1),
        makeEntry(MatchmakingType.Match1v1, 1),
      ],
      [makeSeason(1)],
      NOW,
    )
    expect(result.map(r => r.matchmakingType)).toEqual([
      MatchmakingType.Match1v1,
      MatchmakingType.Match2v2,
      MatchmakingType.Match3v3Bgh,
    ])
  })

  test('leaves out Unrated entries, entries for unknown seasons and types left empty', () => {
    const result = getPastSeasonsByType(
      [
        makeEntry(MatchmakingType.Match1v1, 1),
        makeEntry(MatchmakingType.Match1v1, 2, { points: 0, wins: 0, losses: 0 }),
        makeEntry(MatchmakingType.Match1v1, 99),
        makeEntry(MatchmakingType.Match2v2, 2, { points: 0, wins: 0, losses: 0 }),
      ],
      [makeSeason(1), makeSeason(2)],
      NOW,
    )
    expect(result).toHaveLength(1)
    expect(result[0].matchmakingType).toBe(MatchmakingType.Match1v1)
    expect(result[0].entries.map(e => e.season.name)).toEqual(['Season 1'])
    expect(result[0].entries[0].division).not.toBe(MatchmakingDivision.Unrated)
  })
})

describe('client/users/profile-sections/getWinRatePercent', () => {
  test('rounds to a whole percentage', () => {
    expect(getWinRatePercent(24, 19)).toBe(56)
    expect(getWinRatePercent(7, 3)).toBe(70)
    expect(getWinRatePercent(1, 2)).toBe(33)
    expect(getWinRatePercent(2, 1)).toBe(67)
  })

  test('is 0 with no games', () => {
    expect(getWinRatePercent(0, 0)).toBe(0)
  })
})
