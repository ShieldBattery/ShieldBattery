import { describe, expect, test } from 'vitest'
import { GameType } from '../../common/games/game-type'
import {
  GameClientResult,
  GamePlayerStats,
  LocalGamePlayerResult,
  ReportedPlayerStats,
} from '../../common/games/results'
import { MatchmakingType, PublicMatchmakingRatingChangeJson } from '../../common/matchmaking'
import { makeSbUserId, SbUserId } from '../../common/users/sb-user-id'
import { PostGameState } from './post-game-atoms'
import {
  getPostGamePlayerNumbers,
  getPostGamePlayerRatings,
  getPostGameStats,
} from './post-game-stats'

const SELF = makeSbUserId(1)
const TEAMMATE = makeSbUserId(2)
const OPPONENT = makeSbUserId(3)
const OPPONENT_2 = makeSbUserId(4)

function numbers(unitsProduced: number, apm: number | null = 150): ReportedPlayerStats {
  return {
    unitsProduced,
    unitsKilled: unitsProduced + 1,
    unitsLost: unitsProduced + 2,
    mineralsGathered: unitsProduced * 100,
    gasGathered: unitsProduced * 10,
    workerKills: 0,
    workerLosses: 0,
    apm,
  }
}

function stored(unitsProduced: number, apm: number | null = 150): GamePlayerStats {
  return { ...numbers(unitsProduced, apm), version: 1, time: 60_000 }
}

function local(result: GameClientResult, stats: ReportedPlayerStats): LocalGamePlayerResult {
  return { result, race: 'p', apm: stats.apm ?? 0, stats }
}

function makeOneVsOne(overrides: Partial<PostGameState> = {}): PostGameState {
  return {
    gameId: 'game',
    gameType: GameType.OneVsOne,
    matchmakingType: MatchmakingType.Match1v1,
    mapName: 'Fighting Spirit',
    selfId: SELF,
    // A ranked 1v1 puts both players in one team
    players: [
      { userId: SELF, name: 'self', race: 'p', teamId: 0, rating: 1500 },
      { userId: OPPONENT, name: 'opponent', race: 'z', teamId: 0, rating: 1550 },
    ],
    localResult: {
      gameId: 'game',
      timeMs: 1000,
      playerColors: {},
      results: {
        [SELF]: local(GameClientResult.Victory, numbers(10)),
        [OPPONENT]: local(GameClientResult.Defeat, numbers(20)),
      },
    },
    exitedNormally: true,
    revealPlayed: false,
    statsRevealPlayed: false,
    ...overrides,
  }
}

function makeTwoVsTwo(
  localResults: Partial<Record<SbUserId, LocalGamePlayerResult>>,
  ratings: Partial<Record<SbUserId, number>> = {},
): PostGameState {
  return makeOneVsOne({
    gameType: GameType.TopVsBottom,
    matchmakingType: MatchmakingType.Match2v2,
    players: [
      { userId: SELF, name: 'self', race: 'p', teamId: 0, rating: ratings[SELF] },
      { userId: OPPONENT, name: 'opponent', race: 'z', teamId: 1, rating: ratings[OPPONENT] },
      { userId: TEAMMATE, name: 'teammate', race: 't', teamId: 0, rating: ratings[TEAMMATE] },
      {
        userId: OPPONENT_2,
        name: 'opponent 2',
        race: 'z',
        teamId: 1,
        rating: ratings[OPPONENT_2],
      },
    ],
    localResult: {
      gameId: 'game',
      timeMs: 1000,
      playerColors: {},
      results: localResults as Record<string, LocalGamePlayerResult>,
    },
  })
}

/** A 2v2 the user left while their teammate plays on. */
const LEFT_EARLY = makeTwoVsTwo({
  [SELF]: local(GameClientResult.Defeat, numbers(10)),
  [TEAMMATE]: local(GameClientResult.Playing, numbers(11)),
  [OPPONENT]: local(GameClientResult.Playing, numbers(12)),
  [OPPONENT_2]: local(GameClientResult.Playing, numbers(13)),
})

/** A 2v2 that was over for everyone when the user's game process reported. */
const FINISHED_2V2 = makeTwoVsTwo(
  {
    [SELF]: local(GameClientResult.Victory, numbers(10)),
    [TEAMMATE]: local(GameClientResult.Victory, numbers(11, null)),
    [OPPONENT]: local(GameClientResult.Defeat, numbers(12)),
    [OPPONENT_2]: local(GameClientResult.Defeat, numbers(13)),
  },
  { [SELF]: 1500, [TEAMMATE]: 1600, [OPPONENT]: 1700 },
)

function change(
  userId: SbUserId,
  rating: number,
  lifetimeGames: number,
): PublicMatchmakingRatingChangeJson {
  return {
    userId,
    matchmakingType: MatchmakingType.Match2v2,
    gameId: 'game',
    changeDate: 0,
    outcome: 'win',
    rating,
    ratingChange: 10,
    points: 1000,
    pointsChange: 20,
    bonusUsed: 0,
    bonusUsedChange: 0,
    lifetimeGames,
  }
}

describe('client/matchmaking/post-game-stats/getPostGamePlayerNumbers', () => {
  test("a finished game's report gives every player's numbers", () => {
    expect(getPostGamePlayerNumbers(makeOneVsOne(), undefined)).toEqual(
      new Map([
        [SELF, numbers(10)],
        [OPPONENT, numbers(20)],
      ]),
    )
  })

  test("while the user's team plays on, the report gives only the user's own numbers", () => {
    expect(getPostGamePlayerNumbers(LEFT_EARLY, undefined)).toEqual(new Map([[SELF, numbers(10)]]))
  })

  test('a team game over for everyone gives every player their numbers from the report', () => {
    expect([...getPostGamePlayerNumbers(FINISHED_2V2, undefined).keys()]).toEqual([
      SELF,
      OPPONENT,
      TEAMMATE,
      OPPONENT_2,
    ])
  })

  test('stored numbers win over the report, for each player they are stored for', () => {
    const storedStats = new Map([
      [SELF, stored(50)],
      [OPPONENT, stored(60)],
    ])
    expect(getPostGamePlayerNumbers(LEFT_EARLY, storedStats)).toEqual(
      new Map([
        [SELF, stored(50)],
        [OPPONENT, stored(60)],
      ]),
    )
    expect(getPostGamePlayerNumbers(makeOneVsOne(), new Map([[OPPONENT, stored(60)]]))).toEqual(
      new Map<SbUserId, ReportedPlayerStats>([
        [SELF, numbers(10)],
        [OPPONENT, stored(60)],
      ]),
    )
  })

  test('without a report, only stored numbers are known', () => {
    expect(getPostGamePlayerNumbers(makeOneVsOne({ localResult: undefined }), undefined).size).toBe(
      0,
    )
    expect(
      getPostGamePlayerNumbers(
        makeOneVsOne({ localResult: undefined }),
        new Map([[OPPONENT, stored(60)]]),
      ),
    ).toEqual(new Map([[OPPONENT, stored(60)]]))
  })
})

describe('client/matchmaking/post-game-stats/getPostGamePlayerRatings', () => {
  test('uses the MMR going into the game until the rating changes are known', () => {
    const postGame = makeTwoVsTwo({}, { [SELF]: 1500, [OPPONENT]: 1700 })
    expect(getPostGamePlayerRatings(postGame, undefined)).toEqual(
      new Map([
        [SELF, 1500],
        [OPPONENT, 1700],
        [TEAMMATE, null],
        [OPPONENT_2, null],
      ]),
    )
  })

  test("switches to each player's MMR after the game once their change is known", () => {
    const postGame = makeTwoVsTwo({}, { [SELF]: 1500, [OPPONENT]: 1700, [TEAMMATE]: 1600 })
    const changes = new Map([
      [SELF, change(SELF, 1514, 30)],
      // Still in placement after this game
      [TEAMMATE, change(TEAMMATE, 0, 4)],
      // Placed by this game
      [OPPONENT_2, change(OPPONENT_2, 1450, 5)],
    ])
    expect(getPostGamePlayerRatings(postGame, changes)).toEqual(
      new Map([
        [SELF, 1514],
        [OPPONENT, 1700],
        [TEAMMATE, null],
        [OPPONENT_2, 1450],
      ]),
    )
  })

  test('a change with a rating but too few games is still a placement', () => {
    const postGame = makeTwoVsTwo({})
    expect(
      getPostGamePlayerRatings(postGame, new Map([[SELF, change(SELF, 1500, 3)]])).get(SELF),
    ).toBeNull()
  })
})

describe('client/matchmaking/post-game-stats/getPostGameStats', () => {
  test('shows nothing without any numbers', () => {
    expect(
      getPostGameStats({
        postGame: makeOneVsOne({ localResult: undefined }),
        outcome: 'noResult',
        storedStats: undefined,
      }),
    ).toEqual({ kind: 'none' })
  })

  test("shows only the user's own numbers while their team plays on", () => {
    expect(
      getPostGameStats({
        postGame: LEFT_EARLY,
        outcome: 'inProgress',
        storedStats: undefined,
        ratings: new Map([[SELF, 1500]]),
      }),
    ).toEqual({ kind: 'own', stats: numbers(10) })
  })

  test('compares a 1v1 on totals, APM and MMR', () => {
    const postGame = makeOneVsOne()
    const result = getPostGameStats({
      postGame,
      outcome: 'victory',
      storedStats: undefined,
      ratings: getPostGamePlayerRatings(postGame, undefined),
    })
    expect(result.kind).toBe('compare')
    const rows = result.kind === 'compare' ? result.rows : []
    expect(rows.map(r => [r.stat, r.average])).toEqual([
      ['unitsProduced', false],
      ['unitsKilled', false],
      ['mineralsGathered', false],
      ['gasGathered', false],
      ['apm', false],
      ['mmr', false],
    ])
    expect(rows[0].values).toEqual(
      new Map([
        [SELF, 10],
        [OPPONENT, 20],
      ]),
    )
    expect(rows[5].values).toEqual(
      new Map([
        [SELF, 1500],
        [OPPONENT, 1550],
      ]),
    )
  })

  test('averages APM and MMR in a team game, keeping players without a value apart', () => {
    const result = getPostGameStats({
      postGame: FINISHED_2V2,
      outcome: 'victory',
      storedStats: undefined,
      ratings: getPostGamePlayerRatings(FINISHED_2V2, undefined),
    })
    const rows = result.kind === 'compare' ? result.rows : []
    const apm = rows.find(r => r.stat === 'apm')!
    expect(apm.average).toBe(true)
    expect(apm.values.get(TEAMMATE)).toBeNull()
    expect(apm.values.get(SELF)).toBe(150)

    const mmr = rows.find(r => r.stat === 'mmr')!
    expect(mmr.average).toBe(true)
    expect(mmr.values).toEqual(
      new Map([
        [SELF, 1500],
        [OPPONENT, 1700],
        [TEAMMATE, 1600],
        [OPPONENT_2, null],
      ]),
    )
  })

  test("splits the MMR bar by the MMR going into the game, once it's changed", () => {
    const postGame = makeOneVsOne()
    const result = getPostGameStats({
      postGame,
      outcome: 'victory',
      storedStats: undefined,
      ratings: getPostGamePlayerRatings(
        postGame,
        new Map([
          [SELF, change(SELF, 1520, 30)],
          [OPPONENT, change(OPPONENT, 1530, 30)],
        ]),
      ),
    })
    const rows = result.kind === 'compare' ? result.rows : []
    const mmr = rows.find(r => r.stat === 'mmr')!
    expect(mmr.values).toEqual(
      new Map([
        [SELF, 1520],
        [OPPONENT, 1530],
      ]),
    )
    expect(mmr.winChanceRatings).toEqual(
      new Map([
        [SELF, 1500],
        [OPPONENT, 1550],
      ]),
    )
  })

  test('splits the MMR bar by the MMR shown when a side had none going into the game', () => {
    const postGame = makeTwoVsTwo(FINISHED_2V2.localResult!.results, { [SELF]: 1500 })
    const result = getPostGameStats({
      postGame,
      outcome: 'victory',
      storedStats: undefined,
      ratings: getPostGamePlayerRatings(postGame, new Map([[OPPONENT, change(OPPONENT, 1450, 5)]])),
    })
    const rows = result.kind === 'compare' ? result.rows : []
    const mmr = rows.find(r => r.stat === 'mmr')!
    expect(mmr.winChanceRatings).toBe(mmr.values)
    expect(mmr.values.get(OPPONENT)).toBe(1450)
  })

  test('leaves out MMR when a side has no rated player', () => {
    const postGame = makeTwoVsTwo(FINISHED_2V2.localResult!.results, {
      [SELF]: 1500,
      [TEAMMATE]: 1600,
    })
    const result = getPostGameStats({
      postGame,
      outcome: 'victory',
      storedStats: undefined,
      ratings: getPostGamePlayerRatings(postGame, undefined),
    })
    const rows = result.kind === 'compare' ? result.rows : []
    expect(rows.map(r => r.stat)).not.toContain('mmr')
    expect(rows).toHaveLength(5)
  })

  test('leaves out MMR when the caller gives no ratings', () => {
    const result = getPostGameStats({
      postGame: makeOneVsOne(),
      outcome: 'victory',
      storedStats: undefined,
    })
    const rows = result.kind === 'compare' ? result.rows : []
    expect(rows.map(r => r.stat)).not.toContain('mmr')
  })

  test("compares the sides once the game's numbers are stored, after leaving early", () => {
    const storedStats = new Map([
      [SELF, stored(50)],
      [TEAMMATE, stored(51)],
      [OPPONENT, stored(52)],
      [OPPONENT_2, stored(53)],
    ])
    const result = getPostGameStats({
      postGame: LEFT_EARLY,
      outcome: 'defeat',
      storedStats,
    })
    const rows = result.kind === 'compare' ? result.rows : []
    expect(rows[0].values).toEqual(
      new Map([
        [SELF, 50],
        [TEAMMATE, 51],
        [OPPONENT, 52],
        [OPPONENT_2, 53],
      ]),
    )
  })

  test("a team game with results but only the user's own numbers shows only those", () => {
    const result = getPostGameStats({
      postGame: LEFT_EARLY,
      outcome: 'victory',
      storedStats: undefined,
      ratings: getPostGamePlayerRatings(LEFT_EARLY, undefined),
    })
    expect(result).toEqual({ kind: 'own', stats: numbers(10) })
  })

  test("a team game is compared once another player's numbers are stored", () => {
    const result = getPostGameStats({
      postGame: LEFT_EARLY,
      outcome: 'victory',
      storedStats: new Map([[OPPONENT, stored(52)]]),
    })
    expect(result.kind).toBe('compare')
    const rows = result.kind === 'compare' ? result.rows : []
    expect(rows[0].values).toEqual(
      new Map([
        [SELF, 10],
        [OPPONENT, 52],
      ]),
    )
  })

  test("a 1v1 is compared with only the user's own numbers known", () => {
    const postGame = makeOneVsOne({
      localResult: {
        gameId: 'game',
        timeMs: 1000,
        playerColors: {},
        results: { [SELF]: local(GameClientResult.Victory, numbers(10)) },
      },
    })
    const result = getPostGameStats({ postGame, outcome: 'victory', storedStats: undefined })
    expect(result.kind).toBe('compare')
    const rows = result.kind === 'compare' ? result.rows : []
    expect(rows[0].values).toEqual(new Map([[SELF, 10]]))
  })
})
