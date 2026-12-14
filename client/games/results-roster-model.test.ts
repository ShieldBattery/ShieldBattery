import { describe, expect, test } from 'vitest'
import { GameConfigPlayer, GameSource } from '../../common/games/configuration'
import { GameType } from '../../common/games/game-type'
import { GameRecordJson } from '../../common/games/games'
import { ReconciledPlayerResult } from '../../common/games/results'
import {
  MatchmakingDivision,
  MatchmakingType,
  PublicMatchmakingRatingChangeJson,
} from '../../common/matchmaking'
import { makeSbUserId, SbUserId } from '../../common/users/sb-user-id'
import {
  getPlacementMatch,
  getRosterColumns,
  getRosterLayout,
  getRosterTeams,
  getTeamResult,
  hasRankBadgeColumn,
} from './results-roster-model'

function human(id: number, race: GameConfigPlayer['race'] = 'p'): GameConfigPlayer {
  return { id: makeSbUserId(id), race, isComputer: false }
}

function computer(race: GameConfigPlayer['race'] = 'z'): GameConfigPlayer {
  return { id: makeSbUserId(0), race, isComputer: true }
}

function makeGame({
  gameType = GameType.TopVsBottom,
  gameSource = GameSource.Lobby,
  teams,
  results = null,
  canceledAt,
  disputable = false,
  resultsExempt,
}: {
  gameType?: GameType
  gameSource?: GameSource
  teams: GameConfigPlayer[][]
  results?: Array<[SbUserId, ReconciledPlayerResult]> | null
  canceledAt?: number
  disputable?: boolean
  resultsExempt?: boolean
}): GameRecordJson {
  return {
    id: 'game',
    startTime: 0,
    config: {
      gameSource,
      gameSourceExtra: undefined,
      gameType,
      gameSubType: 0,
      teams,
      resultsExempt,
    },
    results,
    canceledAt,
    disputable,
  } as unknown as GameRecordJson
}

function result(
  id: number,
  r: ReconciledPlayerResult['result'],
  race: ReconciledPlayerResult['race'] = 'p',
): [SbUserId, ReconciledPlayerResult] {
  return [makeSbUserId(id), { result: r, race, apm: 100 }]
}

describe('client/games/results-roster-model/getTeamResult', () => {
  test('is the result every player on the team shares', () => {
    expect(getTeamResult(['win', 'win'])).toBe('win')
    expect(getTeamResult(['loss', 'loss', 'loss'])).toBe('loss')
    expect(getTeamResult(['draw'])).toBe('draw')
  })

  test('leaves out players without a result', () => {
    expect(getTeamResult(['win', undefined])).toBe('win')
    expect(getTeamResult(['unknown', 'loss'])).toBe('loss')
  })

  test('is undefined when the players disagree or none has a result', () => {
    expect(getTeamResult(['win', 'loss'])).toBeUndefined()
    expect(getTeamResult(['win', 'draw'])).toBeUndefined()
    expect(getTeamResult(['unknown', undefined])).toBeUndefined()
    expect(getTeamResult([])).toBeUndefined()
  })
})

describe('client/games/results-roster-model/getPlacementMatch', () => {
  test("is the number of the placement match a rating change's game was", () => {
    expect(getPlacementMatch({ lifetimeGames: 1 })).toBe(1)
    expect(getPlacementMatch({ lifetimeGames: 3 })).toBe(3)
    expect(getPlacementMatch({ lifetimeGames: 4 })).toBe(4)
  })

  test('is undefined from the fifth match on, whose rating is real', () => {
    expect(getPlacementMatch({ lifetimeGames: 5 })).toBeUndefined()
    expect(getPlacementMatch({ lifetimeGames: 40 })).toBeUndefined()
  })
})

describe('client/games/results-roster-model/getRosterLayout', () => {
  test('uses panels for a one on one between two players', () => {
    expect(
      getRosterLayout(
        makeGame({ gameType: GameType.OneVsOne, teams: [[human(1), human(2)]] }).config,
      ),
    ).toBe('oneVsOne')
    expect(
      getRosterLayout(
        makeGame({ gameType: GameType.OneVsOne, teams: [[human(1)], [human(2)]] }).config,
      ),
    ).toBe('oneVsOne')
  })

  test('uses a table per team for team games', () => {
    expect(
      getRosterLayout(
        makeGame({
          gameType: GameType.TopVsBottom,
          teams: [
            [human(1), human(2)],
            [human(3), human(4)],
          ],
        }).config,
      ),
    ).toBe('teams')
    // Two single-player teams aren't a one on one unless the game type is
    expect(
      getRosterLayout(
        makeGame({ gameType: GameType.TopVsBottom, teams: [[human(1)], [human(2)]] }).config,
      ),
    ).toBe('teams')
  })

  test('uses a single table otherwise', () => {
    expect(
      getRosterLayout(
        makeGame({ gameType: GameType.FreeForAll, teams: [[human(1), human(2), human(3)]] }).config,
      ),
    ).toBe('players')
    expect(
      getRosterLayout(makeGame({ gameType: GameType.Melee, teams: [[human(1), human(2)]] }).config),
    ).toBe('players')
  })
})

describe('client/games/results-roster-model/getRosterColumns', () => {
  const teams = [[human(1)], [human(2)]]
  const results = [result(1, 'win'), result(2, 'loss')]

  test('shows points and MMR for a ranked game with results', () => {
    expect(
      getRosterColumns(makeGame({ gameSource: GameSource.Matchmaking, teams, results }), false),
    ).toBe('ranked')
  })

  test('shows each result for a custom game, and for a disputed one', () => {
    expect(getRosterColumns(makeGame({ teams, results }), false)).toBe('result')
    expect(
      getRosterColumns(
        makeGame({ gameSource: GameSource.Matchmaking, teams, results, disputable: true }),
        false,
      ),
    ).toBe('result')
  })

  test('shows nothing for games without an outcome to show', () => {
    expect(getRosterColumns(makeGame({ teams }), false)).toBe('none')
    expect(getRosterColumns(makeGame({ teams, results, canceledAt: 1 }), false)).toBe('none')
    expect(getRosterColumns(makeGame({ teams, resultsExempt: true }), false)).toBe('none')
    expect(
      getRosterColumns(makeGame({ gameSource: GameSource.Matchmaking, teams, results }), true),
    ).toBe('none')
  })
})

describe('client/games/results-roster-model/getRosterTeams', () => {
  const change: PublicMatchmakingRatingChangeJson = {
    userId: makeSbUserId(1),
    matchmakingType: MatchmakingType.Match2v2,
    gameId: 'game',
    changeDate: 0,
    outcome: 'win',
    rating: 1600,
    ratingChange: 12,
    points: 1984,
    pointsChange: 24,
    bonusUsed: 0,
    bonusUsedChange: 0,
    lifetimeGames: 30,
  }
  const lookups = {
    getUser: (id: SbUserId) =>
      id === makeSbUserId(1) ? { name: 'one', avatarUrl: 'a' } : undefined,
    ratingChanges: new Map([[change.userId, change]]),
    divisions: new Map([[change.userId, MatchmakingDivision.Gold1]]),
  }

  test('joins results, rating changes and divisions to the players, in team order', () => {
    const teams = getRosterTeams(
      makeGame({
        teams: [[human(1, 'r'), computer()], [human(2)]],
        results: [result(1, 'win', 't'), result(2, 'loss'), result(9, 'loss')],
      }),
      lookups,
    )

    expect(teams).toHaveLength(2)
    expect(teams[0][0]).toEqual({
      key: '1',
      userId: makeSbUserId(1),
      name: 'one',
      avatarUrl: 'a',
      race: 't',
      pickedRandom: true,
      result: 'win',
      ratingChange: change,
      division: MatchmakingDivision.Gold1,
    })
    expect(teams[0][1]).toEqual({
      key: 'computer-0-1',
      name: '',
      race: 'z',
      pickedRandom: false,
    })
    expect(teams[1][0]).toMatchObject({ userId: makeSbUserId(2), name: '', result: 'loss' })
    // The result for a user who isn't in the game is dropped
    expect(teams.flat()).toHaveLength(3)
  })

  test('shows the picked race in a canceled game', () => {
    const [[player]] = getRosterTeams(
      makeGame({ teams: [[human(1, 'r')]], results: [result(1, 'win', 't')], canceledAt: 1 }),
      lookups,
    )
    expect(player.race).toBe('r')
    expect(player.pickedRandom).toBe(false)
  })

  test("leaves out a disputed game's results", () => {
    const [[player]] = getRosterTeams(
      makeGame({ teams: [[human(1)]], results: [result(1, 'win')], disputable: true }),
      lookups,
    )
    expect(player.result).toBeUndefined()
  })

  test('keeps the assigned race of a Random pick in a disputed game', () => {
    const [[player]] = getRosterTeams(
      makeGame({ teams: [[human(1, 'r')]], results: [result(1, 'win', 't')], disputable: true }),
      lookups,
    )
    expect(player.race).toBe('t')
    expect(player.pickedRandom).toBe(true)
    expect(player.result).toBeUndefined()
  })
})

describe('client/games/results-roster-model/hasRankBadgeColumn', () => {
  const teams = [[human(1)], [human(2)]]
  const changes = new Map([[makeSbUserId(1), {}]])

  test('is true for a ranked game with rating changes', () => {
    expect(
      hasRankBadgeColumn(makeGame({ gameSource: GameSource.Matchmaking, teams }), changes),
    ).toBe(true)
  })

  test('is false for a ranked game without rating changes', () => {
    const game = makeGame({ gameSource: GameSource.Matchmaking, teams })
    expect(hasRankBadgeColumn(game, undefined)).toBe(false)
    expect(hasRankBadgeColumn(game, new Map())).toBe(false)
  })

  test('is false for an unranked game', () => {
    expect(hasRankBadgeColumn(makeGame({ teams }), changes)).toBe(false)
  })
})
