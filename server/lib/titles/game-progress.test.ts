import { describe, expect, test } from 'vitest'
import { GameType } from '../../../common/games/game-type'
import { makeMatchupString } from '../../../common/games/matchups'
import { MS_PER_GAME_FRAME } from '../../../common/games/replay-timestamp'
import {
  makeSeasonId,
  MatchmakingSeason,
  MatchmakingType,
  NUM_PLACEMENT_MATCHES,
} from '../../../common/matchmaking'
import { LONG_WIN_MIN_MS } from '../../../common/progress'
import { TitleDivision } from '../../../common/titles'
import { makeSbUserId, SbUserId } from '../../../common/users/sb-user-id'
import {
  GameResultsForProgress,
  getCreditedPlayTimes,
  getGameProgress,
  getGameResultsProgress,
  getOpponentRatingGap,
  getRankedWinsMetric,
  getRatedDivision,
  getRatedGameProgress,
  getRatedWinFeats,
  getRecordedGameProgress,
  ProgressObservations,
} from './game-progress'

const DAY_MS = 24 * 60 * 60 * 1000

const SEASON: MatchmakingSeason = {
  id: makeSeasonId(1),
  startDate: new Date('2026-07-01T00:00:00Z'),
  name: 'Season 1',
  resetMmr: false,
  divisionTableVersion: 2,
}

describe('server/lib/titles/game-progress#getGameProgress', () => {
  test('gives nothing for a game with an unknown result', () => {
    expect(
      getGameProgress({ gameType: GameType.UseMapSettings, result: 'unknown', playedMs: 5000 }),
    ).toEqual({})
  })

  test('gives only msPlayed for an ordinary game', () => {
    expect(getGameProgress({ gameType: GameType.Melee, result: 'loss', playedMs: 5000 })).toEqual({
      msPlayed: 5000,
    })
  })

  test('gives msPlayed only when it is positive', () => {
    expect(getGameProgress({ gameType: GameType.Melee, result: 'win', playedMs: 0 })).toEqual({})
  })

  test.each(['win', 'loss', 'draw'] as const)('counts a UMS game that ended in a %s', result => {
    expect(getGameProgress({ gameType: GameType.UseMapSettings, result, playedMs: 100 })).toEqual({
      msPlayed: 100,
      umsGames: 1,
    })
  })

  test('counts a free for all win', () => {
    expect(
      getGameProgress({ gameType: GameType.FreeForAll, result: 'win', playedMs: 100 }),
    ).toEqual({ msPlayed: 100, ffaWins: 1 })
  })

  test('does not count a free for all loss or draw as a win', () => {
    expect(
      getGameProgress({ gameType: GameType.FreeForAll, result: 'loss', playedMs: 100 }),
    ).toEqual({ msPlayed: 100 })
    expect(
      getGameProgress({ gameType: GameType.FreeForAll, result: 'draw', playedMs: 100 }),
    ).toEqual({ msPlayed: 100 })
  })

  test('does not count a win in another game type as a free for all win', () => {
    expect(getGameProgress({ gameType: GameType.OneVsOne, result: 'win', playedMs: 100 })).toEqual({
      msPlayed: 100,
    })
  })
})

describe('server/lib/titles/game-progress#getRecordedGameProgress', () => {
  test('counts a game for a loss', () => {
    expect(getRecordedGameProgress('z', 'loss')).toEqual({ gamesPlayed: 1 })
  })

  test.each([
    ['p', 'raceWinsP'],
    ['t', 'raceWinsT'],
    ['z', 'raceWinsZ'],
    ['r', 'raceWinsR'],
  ] as const)('counts a win with %s toward %s', (race, metric) => {
    expect(getRecordedGameProgress(race, 'win')).toEqual({ gamesPlayed: 1, [metric]: 1 })
  })
})

describe('server/lib/titles/game-progress#getRatedDivision', () => {
  const base = {
    matchmakingType: MatchmakingType.Match1v1,
    points: 7600,
    lifetimeGames: NUM_PLACEMENT_MATCHES,
    changeDate: new Date(Number(SEASON.startDate) + DAY_MS),
  }

  test('is undefined while the player is still in placements', () => {
    expect(
      getRatedDivision({ ...base, lifetimeGames: NUM_PLACEMENT_MATCHES - 1 }, SEASON, undefined),
    ).toBeUndefined()
  })

  test('is a division at exactly the number of placement matches', () => {
    expect(getRatedDivision(base, SEASON, undefined)).toBe(TitleDivision.Diamond)
  })

  test('accounts for the bonus pool raising division bounds later in a season', () => {
    const lateInSeason = new Date(Number(SEASON.startDate) + 70 * DAY_MS)
    expect(getRatedDivision({ ...base, changeDate: lateInSeason }, SEASON, undefined)).toBe(
      TitleDivision.Gold,
    )
  })

  test('uses the team division bounds for team modes', () => {
    const solo = getRatedDivision(base, SEASON, undefined)
    const team = getRatedDivision(
      { ...base, matchmakingType: MatchmakingType.Match2v2, points: 2000 },
      SEASON,
      undefined,
    )
    expect(solo).toBe(TitleDivision.Diamond)
    expect(team).toBe(TitleDivision.Bronze)
  })
})

describe('server/lib/titles/game-progress#getOpponentRatingGap', () => {
  const own = { userId: makeSbUserId(1), rating: 1500, lifetimeGames: NUM_PLACEMENT_MATCHES }
  const opponent = { userId: makeSbUserId(2), rating: 1700, lifetimeGames: NUM_PLACEMENT_MATCHES }

  test("is how much higher the opponent's rating is", () => {
    const ratings = [own, opponent]
    expect(getOpponentRatingGap(own.userId, MatchmakingType.Match1v1, ratings)).toBe(200)
    expect(getOpponentRatingGap(opponent.userId, MatchmakingType.Match1v1, ratings)).toBe(-200)
  })

  test('is undefined while either player is still in placements', () => {
    const inPlacements = { lifetimeGames: NUM_PLACEMENT_MATCHES - 1 }
    for (const ratings of [
      [{ ...own, ...inPlacements }, opponent],
      [own, { ...opponent, ...inPlacements }],
    ]) {
      expect(getOpponentRatingGap(own.userId, MatchmakingType.Match1v1, ratings)).toBeUndefined()
    }
  })

  test('is undefined in a team mode', () => {
    expect(
      getOpponentRatingGap(own.userId, MatchmakingType.Match2v2, [own, opponent]),
    ).toBeUndefined()
  })
})

describe('server/lib/titles/game-progress#getRatedGameProgress', () => {
  const win = {
    outcome: 'win' as const,
    playedMs: 10 * 60 * 1000,
    assignedMatchup: makeMatchupString('p-z'),
    division: undefined,
  }

  test.each([
    [MatchmakingType.Match1v1, 'rankedWins1v1'],
    [MatchmakingType.Match2v2, 'rankedWins2v2'],
    [MatchmakingType.Match2v2Bgh, 'rankedWinsBgh'],
    [MatchmakingType.Match3v3Bgh, 'rankedWinsBgh'],
  ])('a %s win increments %s', (matchmakingType, metric) => {
    expect(getRatedGameProgress({ ...win, matchmakingType })).toEqual({ [metric]: 1 })
  })

  test.each([
    MatchmakingType.Match2v2Hunters,
    MatchmakingType.Match3v3Hunters,
    MatchmakingType.Match1v1Fastest,
    MatchmakingType.Match2v2Fastest,
    MatchmakingType.Match3v3Fastest,
  ])('a %s win increments none of the mode metrics', matchmakingType => {
    const progress = getRatedGameProgress({ ...win, matchmakingType })
    expect(progress).not.toHaveProperty('rankedWins1v1')
    expect(progress).not.toHaveProperty('rankedWins2v2')
    expect(progress).not.toHaveProperty('rankedWinsBgh')
  })

  test('a loss yields only the peak division', () => {
    expect(
      getRatedGameProgress({
        ...win,
        matchmakingType: MatchmakingType.Match1v1,
        outcome: 'loss',
        playedMs: 1000,
        assignedMatchup: makeMatchupString('z-z'),
        division: TitleDivision.Gold,
      }),
    ).toEqual({ peakDivision: TitleDivision.Gold })
  })

  test('a loss out of placements with no division yields nothing', () => {
    expect(
      getRatedGameProgress({ ...win, matchmakingType: MatchmakingType.Match1v1, outcome: 'loss' }),
    ).toEqual({})
  })

  test('a win includes the peak division when there is one', () => {
    expect(
      getRatedGameProgress({
        ...win,
        matchmakingType: MatchmakingType.Match1v1,
        division: TitleDivision.Silver,
      }),
    ).toEqual({ rankedWins1v1: 1, peakDivision: TitleDivision.Silver })
  })

  describe('long wins', () => {
    const type = MatchmakingType.Match1v1

    test('a win with an unknown length of 0 is not a long win', () => {
      const progress = getRatedGameProgress({ ...win, matchmakingType: type, playedMs: 0 })
      expect(progress).not.toHaveProperty('rankedLongWins')
    })

    test('a win strictly above the long limit is a long win', () => {
      expect(
        getRatedGameProgress({ ...win, matchmakingType: type, playedMs: LONG_WIN_MIN_MS + 1 }),
      ).toHaveProperty('rankedLongWins', 1)
    })

    test('a win at the long limit is not a long win', () => {
      expect(
        getRatedGameProgress({ ...win, matchmakingType: type, playedMs: LONG_WIN_MIN_MS }),
      ).not.toHaveProperty('rankedLongWins')
    })

    test('a win of ordinary length is not a long win', () => {
      expect(getRatedGameProgress({ ...win, matchmakingType: type })).not.toHaveProperty(
        'rankedLongWins',
      )
    })
  })

  describe('mirror wins', () => {
    test.each(['p-p', 't-t', 'z-z'])('a solo %s win is a mirror win', matchup => {
      expect(
        getRatedGameProgress({
          ...win,
          matchmakingType: MatchmakingType.Match1v1,
          assignedMatchup: makeMatchupString(matchup),
        }),
      ).toHaveProperty('rankedMirrorWins', 1)
    })

    test('a win against another race is not a mirror win', () => {
      expect(
        getRatedGameProgress({ ...win, matchmakingType: MatchmakingType.Match1v1 }),
      ).not.toHaveProperty('rankedMirrorWins')
    })

    test('a win with an unknown matchup is not a mirror win', () => {
      for (const assignedMatchup of [null, undefined]) {
        expect(
          getRatedGameProgress({
            ...win,
            matchmakingType: MatchmakingType.Match1v1,
            assignedMatchup,
          }),
        ).not.toHaveProperty('rankedMirrorWins')
      }
    })

    test('a team mode win is not a mirror win', () => {
      expect(
        getRatedGameProgress({
          ...win,
          matchmakingType: MatchmakingType.Match2v2,
          assignedMatchup: makeMatchupString('z-z'),
        }),
      ).not.toHaveProperty('rankedMirrorWins')
    })
  })
})

describe('server/lib/titles/game-progress#getRankedWinsMetric', () => {
  test.each([
    [MatchmakingType.Match1v1, 'rankedWins1v1'],
    [MatchmakingType.Match2v2, 'rankedWins2v2'],
    [MatchmakingType.Match2v2Bgh, 'rankedWinsBgh'],
    [MatchmakingType.Match3v3Bgh, 'rankedWinsBgh'],
    [MatchmakingType.Match1v1Fastest, undefined],
    [MatchmakingType.Match2v2Fastest, undefined],
    [MatchmakingType.Match3v3Fastest, undefined],
    [MatchmakingType.Match2v2Hunters, undefined],
    [MatchmakingType.Match3v3Hunters, undefined],
  ])('maps %s to %s', (matchmakingType, metric) => {
    expect(getRankedWinsMetric(matchmakingType)).toBe(metric)
  })
})

describe('server/lib/titles/game-progress#getRatedWinFeats', () => {
  test('gives feats in a mode that has no wins metric', () => {
    expect(
      getRatedWinFeats({
        matchmakingType: MatchmakingType.Match1v1Fastest,
        playedMs: LONG_WIN_MIN_MS + 1,
        assignedMatchup: makeMatchupString('t-t'),
      }),
    ).toEqual({ rankedLongWins: 1, rankedMirrorWins: 1 })
  })

  test('gives nothing for an ordinary win against another race', () => {
    expect(
      getRatedWinFeats({
        matchmakingType: MatchmakingType.Match1v1,
        playedMs: 10 * 60 * 1000,
        assignedMatchup: makeMatchupString('p-z'),
      }),
    ).toEqual({})
  })
})

describe('server/lib/titles/game-progress#getCreditedPlayTimes', () => {
  const user1 = makeSbUserId(1)
  const user2 = makeSbUserId(2)
  const START = new Date(Number(SEASON.startDate) + DAY_MS)
  const LENGTH_MS = 10 * 60 * 1000

  const baseResults: GameResultsForProgress = {
    gameId: 'some-game',
    gameType: GameType.OneVsOne,
    gameStartTime: START,
    gameLengthMs: LENGTH_MS,
    appliedAt: new Date(Number(START) + 2 * LENGTH_MS),
    assignedMatchup: makeMatchupString('p-z'),
    season: SEASON,
    seasonEnd: undefined,
    players: [
      { userId: user1, result: 'win', leagueWins: 0 },
      { userId: user2, result: 'loss', leagueWins: 0 },
    ],
  }

  test("uses the relay's frame over every bound", () => {
    expect(
      getCreditedPlayTimes(
        { ...baseResults, gameLengthMs: 60_000 },
        new Map([
          [user1, { relayReportFrame: 9_000, departureTime: new Date(Number(START) + 30_000) }],
        ]),
      ).get(user1),
    ).toBe(9_000 * MS_PER_GAME_FRAME)
  })

  test("credits the game's length to a player with no other evidence", () => {
    expect(new Map(getCreditedPlayTimes(baseResults, new Map()))).toEqual(
      new Map([
        [user1, LENGTH_MS],
        [user2, LENGTH_MS],
      ]),
    )
  })

  test('bounds the time of a player with no frame by their earlier departure', () => {
    const credited = getCreditedPlayTimes(
      baseResults,
      new Map([
        [user1, { relayReportFrame: null, departureTime: new Date(Number(START) + 90_000) }],
      ]),
    )

    expect(credited.get(user1)).toBe(90_000)
    expect(credited.get(user2)).toBe(LENGTH_MS)
  })

  test('bounds a reported length by the time that had passed when the results were applied', () => {
    expect(
      getCreditedPlayTimes(
        {
          ...baseResults,
          gameLengthMs: 2 * LONG_WIN_MIN_MS,
          appliedAt: new Date(Number(START) + LENGTH_MS),
        },
        new Map(),
      ).get(user1),
    ).toBe(LENGTH_MS)
  })

  test("credits 0 when the game's length is unknown and there's no frame", () => {
    expect(
      getCreditedPlayTimes(
        { ...baseResults, gameLengthMs: 0 },
        new Map([
          [user1, { relayReportFrame: null, departureTime: new Date(Number(START) + 90_000) }],
        ]),
      ).get(user1),
    ).toBe(0)
  })

  test('gives no entry to a user who is not one of the players', () => {
    const credited = getCreditedPlayTimes(
      { ...baseResults, players: [{ userId: user1, result: 'win', leagueWins: 0 }] },
      new Map([[user2, { relayReportFrame: 9_000, departureTime: null }]]),
    )

    expect([...credited.keys()]).toEqual([user1])
  })
})

describe('server/lib/titles/game-progress#getGameResultsProgress', () => {
  const user1 = makeSbUserId(1)
  const user2 = makeSbUserId(2)
  const START = new Date(Number(SEASON.startDate) + DAY_MS)
  const LENGTH_MS = 10 * 60 * 1000

  const baseResults: GameResultsForProgress = {
    gameId: 'some-game',
    gameType: GameType.OneVsOne,
    gameStartTime: START,
    gameLengthMs: LENGTH_MS,
    appliedAt: new Date(Number(START) + 2 * LENGTH_MS),
    assignedMatchup: makeMatchupString('p-z'),
    season: SEASON,
    seasonEnd: undefined,
    players: [],
  }

  const rated = {
    matchmakingType: MatchmakingType.Match1v1,
    outcome: 'win' as const,
    selectedRace: 'p' as const,
    points: 7600,
    lifetimeGames: NUM_PLACEMENT_MATCHES,
    changeDate: START,
    firstGameOfSeason: false,
    firstWinOfSeason: false,
    opponentRatingGap: undefined,
  }

  const noPlayedMs = new Map<SbUserId, number>()
  const noSeasons = new Map()

  function playedMsFor(...entries: Array<[SbUserId, number]>) {
    return new Map<SbUserId, number>(entries)
  }

  test('gives nothing when no player counts', () => {
    expect(getGameResultsProgress(baseResults, noPlayedMs, noSeasons).size).toBe(0)
  })

  test("gives a player with only a result the game's general progress", () => {
    const progress = getGameResultsProgress(
      {
        ...baseResults,
        gameType: GameType.FreeForAll,
        players: [
          { userId: user1, result: 'win', leagueWins: 0 },
          { userId: user2, result: 'unknown', leagueWins: 0 },
        ],
      },
      playedMsFor([user1, LENGTH_MS], [user2, LENGTH_MS]),
      noSeasons,
    )

    expect(new Map(progress)).toEqual(
      new Map([
        [user1, { msPlayed: LENGTH_MS, ffaWins: 1 }],
        [user2, {}],
      ]),
    )
  })

  test('combines every kind of progress a player made', () => {
    const progress = getGameResultsProgress(
      {
        ...baseResults,
        players: [
          {
            userId: user1,
            result: 'win',
            lifetimeRecord: { selectedRace: 'p', result: 'win' },
            rated: { ...rated, firstGameOfSeason: true },
            leagueWins: 2,
          },
        ],
      },
      playedMsFor([user1, LENGTH_MS]),
      new Map([[user1, 3]]),
    )

    expect(progress.get(user1)).toEqual({
      msPlayed: LENGTH_MS,
      gamesPlayed: 1,
      raceWinsP: 1,
      rankedWins1v1: 1,
      peakDivision: TitleDivision.Diamond,
      rankedSeasons: 3,
      leagueWins: 2,
    })
  })

  test("observes rankedSeasons only for a player's first rated game of the season", () => {
    const progress = getGameResultsProgress(
      {
        ...baseResults,
        players: [
          {
            userId: user1,
            result: 'win',
            rated: { ...rated, firstGameOfSeason: true },
            leagueWins: 0,
          },
          {
            userId: user2,
            result: 'loss',
            rated: { ...rated, outcome: 'loss', firstGameOfSeason: false },
            leagueWins: 0,
          },
        ],
      },
      noPlayedMs,
      new Map([
        [user1, 2],
        [user2, 5],
      ]),
    )

    expect(progress.get(user1)).toHaveProperty('rankedSeasons', 2)
    expect(progress.get(user2)).not.toHaveProperty('rankedSeasons')
  })

  test('gives no rated progress to a player whose rating was not changed', () => {
    const progress = getGameResultsProgress(
      {
        ...baseResults,
        players: [
          {
            userId: user1,
            result: 'win',
            lifetimeRecord: { selectedRace: 't', result: 'win' },
            leagueWins: 0,
          },
        ],
      },
      playedMsFor([user1, LENGTH_MS]),
      noSeasons,
    )

    expect(progress.get(user1)).toEqual({ msPlayed: LENGTH_MS, gamesPlayed: 1, raceWinsT: 1 })
  })

  test("judges long wins by each player's credited time, not the game's length", () => {
    const progress = getGameResultsProgress(
      {
        ...baseResults,
        players: [
          { userId: user1, result: 'win', rated, leagueWins: 0 },
          { userId: user2, result: 'win', rated, leagueWins: 0 },
        ],
      },
      playedMsFor([user1, LONG_WIN_MIN_MS], [user2, LONG_WIN_MIN_MS + 1]),
      noSeasons,
    )

    expect(progress.get(user1)).toHaveProperty('msPlayed', LONG_WIN_MIN_MS)
    expect(progress.get(user1)).not.toHaveProperty('rankedLongWins')
    expect(progress.get(user2)).toHaveProperty('msPlayed', LONG_WIN_MIN_MS + 1)
    expect(progress.get(user2)).toHaveProperty('rankedLongWins', 1)
  })

  test('treats a player without a credited time as having an unknown time', () => {
    const progress = getGameResultsProgress(
      {
        ...baseResults,
        players: [{ userId: user1, result: 'win', rated, leagueWins: 0 }],
      },
      noPlayedMs,
      noSeasons,
    )

    expect(progress.get(user1)).not.toHaveProperty('msPlayed')
    expect(progress.get(user1)).not.toHaveProperty('rankedLongWins')
  })
})

describe('server/lib/titles/game-progress#ProgressObservations', () => {
  const userA = makeSbUserId(1)
  const userB = makeSbUserId(2)

  test('adds sum metrics and takes the maximum of max metrics per user', () => {
    const observations = new ProgressObservations()
    observations
      .add(userA, { gamesPlayed: 1, peakDivision: 3 })
      .add(userA, { gamesPlayed: 2, peakDivision: 2 })
      .add(userA, { peakDivision: 5 })
      .add(userB, { gamesPlayed: 4 })

    expect(observations.size).toBe(2)
    expect(observations.toMap().get(userA)).toEqual({ gamesPlayed: 3, peakDivision: 5 })
    expect(observations.toMap().get(userB)).toEqual({ gamesPlayed: 4 })
  })

  test('set replaces values, including ones that count increases', () => {
    const observations = new ProgressObservations()
    observations.add(userA, { gamesPlayed: 2, lastChatDay: 10 })
    observations.set(userA, { lastChatDay: 12, chatDays: 7 })

    expect(observations.toMap().get(userA)).toEqual({
      gamesPlayed: 2,
      lastChatDay: 12,
      chatDays: 7,
    })
  })

  test('take returns everything collected and empties it', () => {
    const observations = new ProgressObservations()
    observations.add(userA, { leagueWins: 1 })

    const taken = observations.take()
    expect(taken.get(userA)).toEqual({ leagueWins: 1 })
    expect(observations.size).toBe(0)
    expect(observations.take().size).toBe(0)

    observations.add(userA, { leagueWins: 1 })
    expect(observations.toMap().get(userA)).toEqual({ leagueWins: 1 })
  })
})
