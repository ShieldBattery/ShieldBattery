import { describe, expect, test } from 'vitest'
import { GameType } from '../../common/games/game-type'
import { GameRecordJson } from '../../common/games/games'
import { GameClientResult, LocalGamePlayerResult } from '../../common/games/results'
import { LeagueJson, makeLeagueId } from '../../common/leagues/leagues'
import {
  getAllDivisionsWithBounds,
  getDivisionContext,
  makeSeasonId,
  MatchmakingDivision,
  MatchmakingSeasonJson,
  MatchmakingType,
  PublicMatchmakingRatingChangeJson,
} from '../../common/matchmaking'
import { makeSbUserId } from '../../common/users/sb-user-id'
import { PostGameState } from './post-game-atoms'
import {
  getBarFraction,
  getPostGameLengthMs,
  getPostGameOutcome,
  getPostGameSides,
  getPostGameStanding,
  getRankDigit,
  getRankDigitPosition,
  getRankLeadingZeros,
  getRankSpin,
  getStandingChange,
  isPostGameRecordDisputed,
  splitLeagueCells,
} from './post-game-view'

const SELF = makeSbUserId(1)
const TEAMMATE = makeSbUserId(2)
const OPPONENT = makeSbUserId(3)
const OPPONENT_2 = makeSbUserId(4)

const SEASON: MatchmakingSeasonJson = {
  id: makeSeasonId(1),
  name: 'Test Season',
  startDate: Date.UTC(2026, 0, 1),
  resetMmr: false,
  divisionTableVersion: 2,
}
const AT = new Date(Date.UTC(2026, 0, 1))
const DIVISIONS = getAllDivisionsWithBounds(true, getDivisionContext(AT, SEASON))
const CHAMPION = DIVISIONS.findIndex(d => d[0] === MatchmakingDivision.Champion)
const CHAMPION_LOW = DIVISIONS[CHAMPION][1]

function local(result: GameClientResult): LocalGamePlayerResult {
  return {
    result,
    race: 'p',
    apm: 100,
    stats: {
      unitsProduced: 0,
      unitsKilled: 0,
      unitsLost: 0,
      mineralsGathered: 0,
      gasGathered: 0,
      workerKills: 0,
      workerLosses: 0,
      apm: 100,
    },
  }
}

function makePostGame(overrides: Partial<PostGameState> = {}): PostGameState {
  return {
    gameId: 'game',
    gameType: GameType.OneVsOne,
    matchmakingType: MatchmakingType.Match1v1,
    mapName: 'Fighting Spirit',
    selfId: SELF,
    // A ranked 1v1 puts both players in one team
    players: [
      { userId: SELF, name: 'self', race: 'p', teamId: 0 },
      { userId: OPPONENT, name: 'opponent', race: 'z', teamId: 0 },
    ],
    exitedNormally: true,
    revealPlayed: false,
    statsRevealPlayed: false,
    ...overrides,
  }
}

const TEAM_PLAYERS: PostGameState['players'] = [
  { userId: OPPONENT, name: 'opponent', race: 'z', teamId: 1 },
  { userId: TEAMMATE, name: 'teammate', race: 't', teamId: 0 },
  { userId: OPPONENT_2, name: 'opponent 2', race: 'z', teamId: 1 },
  { userId: SELF, name: 'self', race: 'p', teamId: 0 },
]

function makeGame(overrides: Partial<GameRecordJson> = {}) {
  return {
    results: null,
    disputable: false,
    canceledAt: null,
    gameLength: null,
    ...overrides,
  } satisfies Partial<GameRecordJson>
}

function makeChange(
  overrides: Partial<PublicMatchmakingRatingChangeJson> = {},
): PublicMatchmakingRatingChangeJson {
  return {
    userId: SELF,
    matchmakingType: MatchmakingType.Match1v1,
    gameId: 'game',
    changeDate: Number(AT),
    outcome: 'win',
    rating: 1500,
    ratingChange: 14,
    points: 1000,
    pointsChange: 24,
    bonusUsed: 0,
    bonusUsedChange: 0,
    lifetimeGames: 20,
    ...overrides,
  }
}

describe('client/matchmaking/post-game-view/isPostGameRecordDisputed', () => {
  test('is false until the record turns disputable, then true', () => {
    expect(isPostGameRecordDisputed(undefined)).toBe(false)
    expect(isPostGameRecordDisputed(makeGame())).toBe(false)
    expect(isPostGameRecordDisputed(makeGame({ disputable: true }))).toBe(true)
  })

  test('is false for a canceled game', () => {
    expect(isPostGameRecordDisputed(makeGame({ disputable: true, canceledAt: 1000 }))).toBe(false)
  })
})

describe('client/matchmaking/post-game-view/getPostGameOutcome', () => {
  test('uses the local result until the server has one', () => {
    const postGame = makePostGame({
      localResult: {
        gameId: 'game',
        timeMs: 1000,
        playerColors: {},
        results: {
          [SELF]: local(GameClientResult.Victory),
          [OPPONENT]: local(GameClientResult.Defeat),
        },
      },
    })
    expect(getPostGameOutcome(postGame, undefined)).toBe('victory')
    expect(getPostGameOutcome(postGame, makeGame())).toBe('victory')
  })

  test("prefers the server's result over the local one", () => {
    const postGame = makePostGame({
      localResult: {
        gameId: 'game',
        timeMs: 1000,
        playerColors: {},
        results: { [SELF]: local(GameClientResult.Defeat) },
      },
    })
    const game = makeGame({
      results: [[SELF, { result: 'win', race: 'p', apm: 100 }]],
    })
    expect(getPostGameOutcome(postGame, game)).toBe('victory')
  })

  test('maps server draws and unknown results to a draw', () => {
    const postGame = makePostGame()
    expect(
      getPostGameOutcome(
        postGame,
        makeGame({ results: [[SELF, { result: 'unknown', race: 'p', apm: 0 }]] }),
      ),
    ).toBe('draw')
  })

  test('a disputed game is disputed whatever its results say', () => {
    const game = makeGame({
      disputable: true,
      results: [[SELF, { result: 'win', race: 'p', apm: 100 }]],
    })
    expect(getPostGameOutcome(makePostGame(), game)).toBe('disputed')
  })

  test('a canceled game, or one with no local result yet, has no result', () => {
    expect(getPostGameOutcome(makePostGame(), undefined)).toBe('noResult')
    expect(getPostGameOutcome(makePostGame(), makeGame({ canceledAt: 5 }))).toBe('noResult')
  })

  test('leaving a team game while a teammate plays on is in progress', () => {
    const postGame = makePostGame({
      gameType: GameType.TopVsBottom,
      matchmakingType: MatchmakingType.Match2v2,
      players: TEAM_PLAYERS,
      localResult: {
        gameId: 'game',
        timeMs: 1000,
        playerColors: {},
        results: {
          [SELF]: local(GameClientResult.Defeat),
          [TEAMMATE]: local(GameClientResult.Playing),
          [OPPONENT]: local(GameClientResult.Playing),
          [OPPONENT_2]: local(GameClientResult.Playing),
        },
      },
    })
    expect(getPostGameOutcome(postGame, makeGame())).toBe('inProgress')
    // and flips once the server's result comes in
    expect(
      getPostGameOutcome(
        postGame,
        makeGame({ results: [[SELF, { result: 'win', race: 'p', apm: 100 }]] }),
      ),
    ).toBe('victory')
  })

  test('a defeat with no teammate still playing is a defeat', () => {
    const postGame = makePostGame({
      gameType: GameType.TopVsBottom,
      matchmakingType: MatchmakingType.Match2v2,
      players: TEAM_PLAYERS,
      localResult: {
        gameId: 'game',
        timeMs: 1000,
        playerColors: {},
        results: {
          [SELF]: local(GameClientResult.Disconnected),
          [TEAMMATE]: local(GameClientResult.Defeat),
          [OPPONENT]: local(GameClientResult.Playing),
        },
      },
    })
    expect(getPostGameOutcome(postGame, undefined)).toBe('defeat')
  })

  test('a 1v1 loss is a defeat while the opponent is still in the game', () => {
    const postGame = makePostGame({
      localResult: {
        gameId: 'game',
        timeMs: 1000,
        playerColors: {},
        results: {
          [SELF]: local(GameClientResult.Defeat),
          [OPPONENT]: local(GameClientResult.Playing),
        },
      },
    })
    expect(getPostGameOutcome(postGame, undefined)).toBe('defeat')
  })
})

describe('client/matchmaking/post-game-view/getPostGameStanding', () => {
  const before = { points: DIVISIONS[7][1] + 100, lifetimeGames: 20, season: SEASON }

  test('shows the pre-game standing while confirming, then the change', () => {
    const postGame = makePostGame({ preGameStanding: before })
    const confirming = getPostGameStanding({
      postGame,
      outcome: 'victory',
      hasServerResult: false,
      mmrChange: undefined,
      season: SEASON,
      at: AT,
    })
    expect(confirming).toMatchObject({
      kind: 'confirming',
      before: {
        division: DIVISIONS[7][0],
        step: { kind: 'bar', from: before.points, to: before.points },
      },
    })

    const changed = getPostGameStanding({
      postGame,
      outcome: 'victory',
      hasServerResult: true,
      mmrChange: makeChange({ points: before.points + 24, pointsChange: 24 }),
      season: SEASON,
      at: AT,
    })
    expect(changed.kind).toBe('changed')
  })

  test('falls back to the pre-game rank badge without a pre-game standing', () => {
    const postGame = makePostGame({
      players: [
        { userId: SELF, name: 'self', race: 'p', teamId: 0, division: MatchmakingDivision.Gold2 },
        { userId: OPPONENT, name: 'opponent', race: 'z', teamId: 0 },
      ],
    })
    expect(
      getPostGameStanding({
        postGame,
        outcome: 'defeat',
        hasServerResult: false,
        mmrChange: undefined,
        season: undefined,
        at: AT,
      }),
    ).toEqual({ kind: 'confirming', before: { division: MatchmakingDivision.Gold2 } })
  })

  test('each outcome without a standing change has its own state', () => {
    const postGame = makePostGame({ preGameStanding: before })
    const standingFor = (outcome: Parameters<typeof getPostGameStanding>[0]['outcome']) =>
      getPostGameStanding({
        postGame,
        outcome,
        hasServerResult: true,
        mmrChange: undefined,
        season: SEASON,
        at: AT,
      }).kind

    expect(standingFor('inProgress')).toBe('pending')
    expect(standingFor('disputed')).toBe('disputed')
    expect(standingFor('noResult')).toBe('none')
    expect(standingFor('draw')).toBe('unchanged')
  })

  test("a Champion's standing before the result shows their rank and points, never a bar", () => {
    const points = CHAMPION_LOW + 734
    const standingFor = (rank?: number) =>
      getPostGameStanding({
        postGame: makePostGame({
          preGameStanding: { points, lifetimeGames: 40, season: SEASON, rank },
        }),
        outcome: 'inProgress',
        hasServerResult: false,
        mmrChange: undefined,
        season: SEASON,
        at: AT,
      })

    expect(standingFor(14)).toEqual({
      kind: 'pending',
      before: {
        division: MatchmakingDivision.Champion,
        step: {
          kind: 'champion',
          division: MatchmakingDivision.Champion,
          from: points,
          to: points,
          rank: { from: 14, to: 14 },
        },
      },
    })
    expect(standingFor(undefined)).toEqual({
      kind: 'pending',
      before: {
        division: MatchmakingDivision.Champion,
        step: {
          kind: 'champion',
          division: MatchmakingDivision.Champion,
          from: points,
          to: points,
        },
      },
    })
  })

  test("passes the viewer's ladder rank into the change", () => {
    const start = CHAMPION_LOW + 734
    const standing = getPostGameStanding({
      postGame: makePostGame({
        viewerStanding: {
          season: SEASON,
          leagues: [],
          leagueChanges: [],
          ladderRank: { before: 14, after: 12 },
        },
      }),
      outcome: 'victory',
      hasServerResult: true,
      mmrChange: makeChange({ points: start + 48, pointsChange: 48 }),
      season: SEASON,
      at: AT,
    })
    expect(standing.kind === 'changed' && standing.standing.steps).toEqual([
      expect.objectContaining({ kind: 'champion', rank: { from: 14, to: 12 } }),
    ])
  })

  test('shows placement progress while confirming a placement match', () => {
    const postGame = makePostGame({
      preGameStanding: { points: 100, lifetimeGames: 2, season: SEASON },
    })
    expect(
      getPostGameStanding({
        postGame,
        outcome: 'victory',
        hasServerResult: false,
        mmrChange: undefined,
        season: SEASON,
        at: AT,
      }),
    ).toEqual({
      kind: 'confirming',
      before: { division: MatchmakingDivision.Unrated, placementsPlayed: 2 },
    })
  })
})

describe('client/matchmaking/post-game-view/getStandingChange', () => {
  test('a change within a division is one step from the old points to the new', () => {
    const start = DIVISIONS[7][1] + 100
    const standing = getStandingChange(
      makeChange({ points: start + 24, pointsChange: 24 }),
      SEASON,
      [],
    )
    expect(standing.label).toBe('division')
    expect(standing.steps).toEqual([
      expect.objectContaining({ division: DIVISIONS[7][0], from: start, to: start + 24 }),
    ])
    expect(standing.bonusSplit).toBeUndefined()
  })

  test('a promotion fills the old division, then restarts the new one with the overflow', () => {
    const boundary = DIVISIONS[8][1]
    const standing = getStandingChange(
      makeChange({ points: boundary + 14, pointsChange: 24 }),
      SEASON,
      [],
    )
    expect(standing.label).toBe('promoted')
    expect(standing.steps).toEqual([
      expect.objectContaining({ division: DIVISIONS[7][0], from: boundary - 10, to: boundary }),
      expect.objectContaining({ division: DIVISIONS[8][0], from: boundary, to: boundary + 14 }),
    ])
  })

  test('a demotion is the mirror of a promotion', () => {
    const boundary = DIVISIONS[8][1]
    const standing = getStandingChange(
      makeChange({ points: boundary - 16, pointsChange: -22, ratingChange: -15 }),
      SEASON,
      [],
    )
    expect(standing.label).toBe('demoted')
    expect(standing.steps).toEqual([
      expect.objectContaining({ division: DIVISIONS[8][0], from: boundary + 6, to: boundary }),
      expect.objectContaining({ division: DIVISIONS[7][0], from: boundary, to: boundary - 16 }),
    ])
  })

  test('placement matches have no division steps', () => {
    const standing = getStandingChange(
      makeChange({ points: 240, pointsChange: 80, lifetimeGames: 3, rating: 0, ratingChange: 0 }),
      SEASON,
      [],
    )
    expect(standing.placementMatch).toBe(3)
    expect(standing.steps).toEqual([])
  })

  test('the fifth placement match reveals the division the user placed in', () => {
    const points = DIVISIONS[4][1] + 146
    const standing = getStandingChange(
      makeChange({ points, pointsChange: 96, lifetimeGames: 5 }),
      SEASON,
      [],
    )
    expect(standing.label).toBe('placed')
    expect(standing.placementMatch).toBeUndefined()
    expect(standing.steps.map(s => s.division)).toEqual([
      MatchmakingDivision.Unrated,
      DIVISIONS[4][0],
    ])
    expect(standing.steps[1]).toMatchObject({ from: points - 96, to: points })
  })

  test('a Champion moves their rank and points total instead of filling a bar', () => {
    const start = CHAMPION_LOW + 734
    const standing = getStandingChange(
      makeChange({ points: start + 48, pointsChange: 48 }),
      SEASON,
      [],
      { before: 14, after: 12 },
    )
    expect(standing.label).toBe('division')
    expect(standing.steps).toEqual([
      {
        kind: 'champion',
        division: MatchmakingDivision.Champion,
        from: start,
        to: start + 48,
        rank: { from: 14, to: 12 },
      },
    ])
  })

  test("a Champion without a known rank shows only the points total's change", () => {
    const start = CHAMPION_LOW + 734
    const standing = getStandingChange(
      makeChange({ points: start - 44, pointsChange: -44, ratingChange: -19 }),
      SEASON,
      [],
    )
    expect(standing.steps).toEqual([
      { kind: 'champion', division: MatchmakingDivision.Champion, from: start, to: start - 44 },
    ])
  })

  test('a promotion to Champion arrives at the rank the user ended with', () => {
    const standing = getStandingChange(
      makeChange({ points: CHAMPION_LOW + 20, pointsChange: 48 }),
      SEASON,
      [],
      { before: 170, after: 158 },
    )
    expect(standing.label).toBe('promoted')
    expect(standing.steps).toEqual([
      expect.objectContaining({
        kind: 'bar',
        division: DIVISIONS[CHAMPION - 1][0],
        from: CHAMPION_LOW - 28,
        to: CHAMPION_LOW,
      }),
      {
        kind: 'champion',
        division: MatchmakingDivision.Champion,
        from: CHAMPION_LOW,
        to: CHAMPION_LOW + 20,
        rank: { from: 158, to: 158 },
      },
    ])
  })

  test('a demotion from Champion leaves from the rank the user started with', () => {
    const standing = getStandingChange(
      makeChange({ points: CHAMPION_LOW - 24, pointsChange: -44, ratingChange: -19 }),
      SEASON,
      [],
      { before: 161, after: 175 },
    )
    expect(standing.label).toBe('demoted')
    expect(standing.steps).toEqual([
      {
        kind: 'champion',
        division: MatchmakingDivision.Champion,
        from: CHAMPION_LOW + 20,
        to: CHAMPION_LOW,
        rank: { from: 161, to: 161 },
      },
      expect.objectContaining({
        kind: 'bar',
        division: DIVISIONS[CHAMPION - 1][0],
        from: CHAMPION_LOW,
        to: CHAMPION_LOW - 24,
      }),
    ])
  })

  test('splits the points into base and bonus when bonus points were used', () => {
    const standing = getStandingChange(
      makeChange({ pointsChange: 0, bonusUsedChange: 14, ratingChange: -15 }),
      SEASON,
      [],
    )
    expect(standing.bonusSplit).toEqual({ base: -14, bonus: 14 })
  })
})

describe('client/matchmaking/post-game-view/getRankSpin', () => {
  function landedDigits(from: number, to: number) {
    const { places, duration } = getRankSpin(from, to)
    return places.map(p => getRankDigit(getRankDigitPosition(p, duration))).join('')
  }

  test('turns each changed place a full revolution plus the difference, toward the move', () => {
    expect(getRankSpin(14, 12)).toEqual({
      places: [
        { from: 1, to: 1, end: 0 },
        { from: 4, to: -8, end: 0.9 },
      ],
      duration: 0.9,
    })
    expect(getRankSpin(12, 15)).toEqual({
      places: [
        { from: 1, to: 1, end: 0 },
        { from: 2, to: 15, end: 0.9 },
      ],
      duration: 0.9,
    })
  })

  test('lands the highest changed place first and each lower one after it', () => {
    const { places, duration } = getRankSpin(103, 98)
    expect(places.map(p => p.end)).toEqual([0.9, 1.15, 1.4])
    expect(duration).toBe(1.4)
  })

  test('keeps the longer number of places, with a leading 0 for the shorter rank', () => {
    expect(getRankSpin(103, 98).places.map(p => getRankDigit(p.from))).toEqual([1, 0, 3])
    expect(landedDigits(103, 98)).toBe('098')
    expect(landedDigits(98, 103)).toBe('103')
    expect(landedDigits(14, 12)).toBe('12')
    expect(landedDigits(9, 10)).toBe('10')
  })

  test('starts at the old rank and eases into each landing', () => {
    const [, ones] = getRankSpin(14, 12).places
    expect(getRankDigitPosition(ones, 0)).toBe(4)
    expect(getRankDigitPosition(ones, 0.45)).toBeLessThan(4 + (-8 - 4) / 2)
    expect(getRankDigitPosition(ones, 2)).toBe(-8)
  })

  test('counts the leading places that show 0, never the last one', () => {
    const climb = getRankSpin(103, 98)
    expect(getRankLeadingZeros(climb.places, 0)).toBe(0)
    expect(getRankLeadingZeros(climb.places, climb.duration)).toBe(1)
    const fall = getRankSpin(98, 103)
    expect(getRankLeadingZeros(fall.places, 0)).toBe(1)
    expect(getRankLeadingZeros(fall.places, fall.duration)).toBe(0)
    expect(getRankLeadingZeros(getRankSpin(0, 0).places, 0)).toBe(0)
  })

  test('a rank that holds has nothing to spin', () => {
    expect(getRankSpin(57, 57).duration).toBe(0)
  })
})

describe('client/matchmaking/post-game-view/misc', () => {
  test('bar fractions are clamped to the bar', () => {
    const step = { low: 100, high: 200 }
    expect(getBarFraction(step, 150)).toBe(0.5)
    expect(getBarFraction(step, 50)).toBe(0)
    expect(getBarFraction(step, 250)).toBe(1)
  })

  test('past six leagues, the sixth cell holds the rest', () => {
    const leagues = [1, 2, 3, 4, 5, 6, 7, 8]
    expect(splitLeagueCells(leagues)).toEqual({ shown: [1, 2, 3, 4, 5], overflow: [6, 7, 8] })
    expect(splitLeagueCells(leagues.slice(0, 6))).toEqual({
      shown: [1, 2, 3, 4, 5, 6],
      overflow: [],
    })
  })

  test("puts the user's team first, with the user leading it", () => {
    const [own, other] = getPostGameSides(
      makePostGame({ gameType: GameType.TopVsBottom, players: TEAM_PLAYERS }),
    )
    expect(own.map(p => p.userId)).toEqual([SELF, TEAMMATE])
    expect(other.map(p => p.userId)).toEqual([OPPONENT, OPPONENT_2])
  })

  test('in a 1v1 each player is their own side, though both share a team', () => {
    const [own, other] = getPostGameSides(
      makePostGame({
        players: [
          { userId: OPPONENT, name: 'opponent', race: 'z', teamId: 0 },
          { userId: SELF, name: 'self', race: 'p', teamId: 0 },
        ],
      }),
    )
    expect(own.map(p => p.userId)).toEqual([SELF])
    expect(other.map(p => p.userId)).toEqual([OPPONENT])
  })

  test("uses the server's game length once the game has results", () => {
    const postGame = makePostGame({
      localResult: { gameId: 'game', timeMs: 500, results: {}, playerColors: {} },
    })
    expect(getPostGameLengthMs(postGame, makeGame())).toBe(500)
    expect(
      getPostGameLengthMs(
        postGame,
        makeGame({ gameLength: 900, results: [[SELF, { result: 'win', race: 'p', apm: 1 }]] }),
      ),
    ).toBe(900)
  })

  test('orders league changes by when the leagues started', () => {
    const league = (id: string, startAt: number): LeagueJson => ({
      id: makeLeagueId(id),
      name: id,
      description: id,
      matchmakingType: MatchmakingType.Match1v1,
      signupsAfter: 0,
      startAt,
      endAt: startAt + 1,
    })
    const leagues = [league('late', 2), league('early', 1)]
    const standing = getPostGameStanding({
      postGame: makePostGame({
        viewerStanding: {
          season: SEASON,
          leagues,
          leagueChanges: leagues.map((l, i) => ({
            userId: SELF,
            leagueId: l.id,
            gameId: 'game',
            changeDate: 0,
            outcome: 'win',
            points: 10,
            pointsChange: i + 1,
          })),
        },
      }),
      outcome: 'victory',
      hasServerResult: true,
      mmrChange: makeChange(),
      season: SEASON,
      at: AT,
    })
    expect(standing.kind === 'changed' && standing.standing.leagues.map(l => l.league.id)).toEqual([
      'early',
      'late',
    ])
  })
})
