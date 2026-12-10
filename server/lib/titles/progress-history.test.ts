import { beforeEach, describe, expect, test, vi } from 'vitest'
import { GameType } from '../../../common/games/game-type'
import { makeMatchupString } from '../../../common/games/matchups'
import { MS_PER_GAME_FRAME } from '../../../common/games/replay-timestamp'
import {
  makeSeasonId,
  MatchmakingSeason,
  MatchmakingType,
  NUM_PLACEMENT_MATCHES,
} from '../../../common/matchmaking'
import {
  combineProgress,
  PROGRESS_METRICS,
  ProgressMetric,
  ProgressValues,
} from '../../../common/progress'
import { asMockedFunction } from '../../../common/testing/mocks'
import { TitleDivision } from '../../../common/titles'
import { makeSbUserId, SbUserId } from '../../../common/users/sb-user-id'
import { getLeagueWinsInUserRange } from '../leagues/league-models'
import { MatchmakingSeasonsService } from '../matchmaking/matchmaking-seasons'
import {
  countSeasonsPlayedByUsers,
  getRatedWinsInUserRange,
  getRatingChangeHistoryPage,
  RatingChangeHistoryRow,
} from '../matchmaking/models'
import {
  GameUserTimeEvidence,
  getPlayedGameHistoryPage,
  PlayedGameHistoryRow,
} from '../models/games-users'
import { FakeClock } from '../time/testing/fake-clock'
import { getLifetimeRaceRecordsInUserRange } from '../users/user-stats-model'
import {
  GameResultsForProgress,
  getGameResultsProgress,
  PlayerResultForProgress,
  ProgressObservations,
} from './game-progress'
import {
  addPlayedGameHistory,
  addRatingChangeHistory,
  deriveProgressBatchFromHistory,
  getLifetimeRecordProgress,
  getPlayedGameHistoryProgress,
  getRatedWinsProgress,
  mergeDerivedProgress,
  METRICS_DERIVED_FROM_HISTORY,
} from './progress-history'
import { lockUserProgress, replaceUserProgress } from './progress-models'

vi.mock('./progress-models', () => ({
  lockUserProgress: vi.fn(),
  replaceUserProgress: vi.fn(),
}))
vi.mock('../matchmaking/models', () => ({
  countSeasonsPlayedByUsers: vi.fn(),
  getRatedWinsInUserRange: vi.fn(),
  getRatingChangeHistoryPage: vi.fn(),
}))
vi.mock('../models/games-users', () => ({
  getPlayedGameHistoryPage: vi.fn(),
}))
vi.mock('../users/user-stats-model', () => ({
  getLifetimeRaceRecordsInUserRange: vi.fn(),
}))
vi.mock('../leagues/league-models', () => ({
  getLeagueWinsInUserRange: vi.fn(),
}))

const MINUTE_MS = 60 * 1000
const DAY_MS = 24 * 60 * MINUTE_MS

const SEASON_A: MatchmakingSeason = {
  id: makeSeasonId(1),
  startDate: new Date('2026-07-01T00:00:00Z'),
  name: 'Season A',
  resetMmr: false,
  divisionTableVersion: 2,
}
const SEASON_B: MatchmakingSeason = {
  id: makeSeasonId(2),
  startDate: new Date('2026-10-01T00:00:00Z'),
  name: 'Season B',
  resetMmr: false,
  divisionTableVersion: 2,
}

const user1 = makeSbUserId(1)
const user2 = makeSbUserId(2)
const user3 = makeSbUserId(3)
const user4 = makeSbUserId(4)
const user5 = makeSbUserId(5)
const user6 = makeSbUserId(6)

function makeSeasonsService(): MatchmakingSeasonsService {
  const service = new MatchmakingSeasonsService(new FakeClock())
  vi.spyOn(service, 'getAllSeasons').mockResolvedValue([SEASON_B, SEASON_A])
  return service
}

describe('server/lib/titles/progress-history#getLifetimeRecordProgress', () => {
  test('counts every win and loss as a game, and wins by selected race', () => {
    expect(
      getLifetimeRecordProgress({
        userId: user1,
        pWins: 3,
        pLosses: 2,
        tWins: 0,
        tLosses: 1,
        zWins: 4,
        zLosses: 0,
        rWins: 1,
        rLosses: 1,
      }),
    ).toEqual({ gamesPlayed: 12, raceWinsP: 3, raceWinsZ: 4, raceWinsR: 1 })
  })
})

describe('server/lib/titles/progress-history#getRatedWinsProgress', () => {
  test('counts wins toward the mode they were won in', () => {
    expect(getRatedWinsProgress(MatchmakingType.Match1v1, 7)).toEqual({ rankedWins1v1: 7 })
    expect(getRatedWinsProgress(MatchmakingType.Match3v3Bgh, 2)).toEqual({ rankedWinsBgh: 2 })
  })

  test('counts nothing for a mode without a wins metric, or for no wins', () => {
    expect(getRatedWinsProgress(MatchmakingType.Match1v1Fastest, 7)).toEqual({})
    expect(getRatedWinsProgress(MatchmakingType.Match1v1, 0)).toEqual({})
  })
})

describe('server/lib/titles/progress-history#getPlayedGameHistoryProgress', () => {
  const row: PlayedGameHistoryRow = {
    userId: user1,
    gameId: 'game',
    result: 'win',
    gameType: GameType.Melee,
    gameStartTime: SEASON_A.startDate,
    gameLengthMs: null,
    relayReportFrame: null,
    departureTime: new Date(Number(SEASON_A.startDate) + 5 * MINUTE_MS),
  }

  test('treats an unknown length like a length of 0', () => {
    expect(getPlayedGameHistoryProgress(row)).toEqual(
      getPlayedGameHistoryProgress({ ...row, gameLengthMs: 0 }),
    )
    expect(getPlayedGameHistoryProgress(row)).toEqual({})
  })

  test("uses the relay's frame when there is one", () => {
    expect(getPlayedGameHistoryProgress({ ...row, relayReportFrame: 1000 })).toEqual({
      msPlayed: 1000 * MS_PER_GAME_FRAME,
    })
  })
})

describe('server/lib/titles/progress-history#mergeDerivedProgress', () => {
  test('sets sum metrics to the derived value', () => {
    expect(mergeDerivedProgress({ gamesPlayed: 10 }, { gamesPlayed: 4 })).toEqual({
      gamesPlayed: 4,
    })
    expect(mergeDerivedProgress({ gamesPlayed: 4 }, { gamesPlayed: 10 })).toEqual({
      gamesPlayed: 10,
    })
  })

  test('removes a sum metric that derives to 0', () => {
    expect(mergeDerivedProgress({ gamesPlayed: 10, chatMessages: 3 }, { chatMessages: 3 })).toEqual(
      { chatMessages: 3 },
    )
  })

  test('never lowers a max metric', () => {
    expect(mergeDerivedProgress({ peakDivision: 5 }, { peakDivision: 3 })).toEqual({
      peakDivision: 5,
    })
    expect(mergeDerivedProgress({ peakDivision: 5 }, {})).toEqual({ peakDivision: 5 })
    expect(mergeDerivedProgress({ peakDivision: 3 }, { peakDivision: 5 })).toEqual({
      peakDivision: 5,
    })
    expect(mergeDerivedProgress({}, { rankedSeasons: 2 })).toEqual({ rankedSeasons: 2 })
  })

  test('leaves keys that are not history-derived metrics as they are', () => {
    const stored = { gamesPlayed: 1, someRetiredMetric: 7 } as ProgressValues
    expect(mergeDerivedProgress(stored, {})).toEqual({ someRetiredMetric: 7 })
  })

  test('every metric states whether it is derived from history', () => {
    expect(Object.keys(METRICS_DERIVED_FROM_HISTORY).sort()).toEqual(
      Object.keys(PROGRESS_METRICS).sort(),
    )
  })
})

/**
 * A game as the database records it once its results have been applied, from which both what
 * recording its results observes and the history rows it leaves behind are built.
 */
interface RecordedGame {
  id: string
  gameType: GameType
  start: Date
  lengthMs: number
  appliedAt: Date
  matchup: string | null
  players: Array<{
    userId: SbUserId
    result: 'win' | 'loss' | 'draw'
    relayReportFrame?: number
    departureTime?: Date
    rated?: { points: number; lifetimeGames: number }
  }>
}

async function recordLive(
  game: RecordedGame,
  seasons: MatchmakingSeasonsService,
): Promise<ReadonlyMap<SbUserId, Readonly<ProgressValues>>> {
  const [season, seasonEnd] = await seasons.getSeasonForDate(game.start)
  const results: GameResultsForProgress = {
    gameId: game.id,
    gameType: game.gameType,
    gameStartTime: game.start,
    gameLengthMs: game.lengthMs,
    appliedAt: game.appliedAt,
    assignedMatchup: game.matchup !== null ? makeMatchupString(game.matchup) : null,
    season,
    seasonEnd,
    players: game.players.map((p): PlayerResultForProgress => ({
      userId: p.userId,
      result: p.result,
      leagueWins: 0,
      rated:
        p.rated && p.result !== 'draw'
          ? {
              matchmakingType: MatchmakingType.Match1v1,
              outcome: p.result,
              points: p.rated.points,
              lifetimeGames: p.rated.lifetimeGames,
              changeDate: game.appliedAt,
              firstGameOfSeason: false,
            }
          : undefined,
    })),
  }
  const evidence = new Map<SbUserId, GameUserTimeEvidence>(
    game.players.map(p => [
      p.userId,
      { relayReportFrame: p.relayReportFrame ?? null, departureTime: p.departureTime ?? null },
    ]),
  )
  return getGameResultsProgress(results, evidence, new Map())
}

function playedGameRows(game: RecordedGame): PlayedGameHistoryRow[] {
  return game.players.map(p => ({
    userId: p.userId,
    gameId: game.id,
    result: p.result,
    gameType: game.gameType,
    gameStartTime: game.start,
    gameLengthMs: game.lengthMs,
    relayReportFrame: p.relayReportFrame ?? null,
    departureTime: p.departureTime ?? null,
  }))
}

function ratingChangeRows(game: RecordedGame): RatingChangeHistoryRow[] {
  return game.players.flatMap(p =>
    p.rated && p.result !== 'draw'
      ? [
          {
            userId: p.userId,
            matchmakingType: MatchmakingType.Match1v1,
            gameId: game.id,
            changeDate: game.appliedAt,
            outcome: p.result,
            points: p.rated.points,
            lifetimeGames: p.rated.lifetimeGames,
            gameStartTime: game.start,
            gameLengthMs: game.lengthMs,
            assignedMatchup: game.matchup !== null ? makeMatchupString(game.matchup) : null,
            relayReportFrame: p.relayReportFrame ?? null,
            departureTime: p.departureTime ?? null,
          },
        ]
      : [],
  )
}

/** The metrics derived from history one game row at a time. */
const PER_ROW_METRICS: ReadonlyArray<ProgressMetric> = [
  'msPlayed',
  'umsGames',
  'ffaWins',
  'rankedQuickWins',
  'rankedLongWins',
  'rankedMirrorWins',
  'peakDivision',
]

describe('server/lib/titles/progress-history: history matches what recording results counts', () => {
  const PAST_PLACEMENTS = NUM_PLACEMENT_MATCHES + 5
  const midA = new Date(Number(SEASON_A.startDate) + 20 * DAY_MS)
  const at = (base: Date, ms: number) => new Date(Number(base) + ms)
  const frames = (ms: number) => Math.round(ms / MS_PER_GAME_FRAME)

  const games: RecordedGame[] = [
    {
      // A rated 1v1 win and loss.
      id: 'rated',
      gameType: GameType.OneVsOne,
      start: midA,
      lengthMs: 20 * MINUTE_MS,
      appliedAt: at(midA, 22 * MINUTE_MS),
      matchup: 'p-z',
      players: [
        {
          userId: user1,
          result: 'win',
          relayReportFrame: frames(20 * MINUTE_MS),
          rated: { points: 7600, lifetimeGames: PAST_PLACEMENTS },
        },
        {
          userId: user2,
          result: 'loss',
          relayReportFrame: frames(19 * MINUTE_MS),
          rated: { points: 4000, lifetimeGames: PAST_PLACEMENTS },
        },
      ],
    },
    {
      // A rated mirror, won by a player still in placements.
      id: 'mirror',
      gameType: GameType.OneVsOne,
      start: at(midA, DAY_MS),
      lengthMs: 12 * MINUTE_MS,
      appliedAt: at(midA, DAY_MS + 13 * MINUTE_MS),
      matchup: 'p-p',
      players: [
        {
          userId: user2,
          result: 'win',
          relayReportFrame: frames(12 * MINUTE_MS),
          rated: { points: 3000, lifetimeGames: 2 },
        },
        {
          userId: user1,
          result: 'loss',
          relayReportFrame: frames(11 * MINUTE_MS),
          rated: { points: 7500, lifetimeGames: PAST_PLACEMENTS },
        },
      ],
    },
    {
      // A quick win, where the winner's time is bounded by the game's length.
      id: 'quick',
      gameType: GameType.OneVsOne,
      start: at(midA, 2 * DAY_MS),
      lengthMs: 3 * MINUTE_MS,
      appliedAt: at(midA, 2 * DAY_MS + 4 * MINUTE_MS),
      matchup: 't-z',
      players: [
        { userId: user3, result: 'win', rated: { points: 2000, lifetimeGames: PAST_PLACEMENTS } },
        {
          userId: user4,
          result: 'loss',
          departureTime: at(midA, 2 * DAY_MS + 2 * MINUTE_MS),
          rated: { points: 2500, lifetimeGames: PAST_PLACEMENTS },
        },
      ],
    },
    {
      // A long win.
      id: 'long',
      gameType: GameType.OneVsOne,
      start: at(midA, 3 * DAY_MS),
      lengthMs: 70 * MINUTE_MS,
      appliedAt: at(midA, 3 * DAY_MS + 75 * MINUTE_MS),
      matchup: 't-p',
      players: [
        {
          userId: user4,
          result: 'win',
          relayReportFrame: frames(70 * MINUTE_MS),
          rated: { points: 2600, lifetimeGames: PAST_PLACEMENTS },
        },
        {
          userId: user3,
          result: 'loss',
          relayReportFrame: frames(69 * MINUTE_MS),
          rated: { points: 1900, lifetimeGames: PAST_PLACEMENTS },
        },
      ],
    },
    {
      id: 'ums',
      gameType: GameType.UseMapSettings,
      start: at(midA, 4 * DAY_MS),
      lengthMs: 30 * MINUTE_MS,
      appliedAt: at(midA, 4 * DAY_MS + 31 * MINUTE_MS),
      matchup: null,
      players: [
        { userId: user1, result: 'win', relayReportFrame: frames(30 * MINUTE_MS) },
        { userId: user5, result: 'loss', relayReportFrame: frames(30 * MINUTE_MS) },
      ],
    },
    {
      id: 'ffa',
      gameType: GameType.FreeForAll,
      start: at(midA, 5 * DAY_MS),
      lengthMs: 25 * MINUTE_MS,
      appliedAt: at(midA, 5 * DAY_MS + 26 * MINUTE_MS),
      matchup: null,
      players: [
        { userId: user5, result: 'win', relayReportFrame: frames(25 * MINUTE_MS) },
        { userId: user6, result: 'loss', relayReportFrame: frames(10 * MINUTE_MS) },
        { userId: user3, result: 'loss' },
      ],
    },
    {
      // A team game where one player, who the relay recorded no report for, left early.
      id: 'team',
      gameType: GameType.TopVsBottom,
      start: at(midA, 6 * DAY_MS),
      lengthMs: 18 * MINUTE_MS,
      appliedAt: at(midA, 6 * DAY_MS + 20 * MINUTE_MS),
      matchup: null,
      players: [
        { userId: user3, result: 'win', relayReportFrame: frames(18 * MINUTE_MS) },
        { userId: user4, result: 'win', relayReportFrame: frames(18 * MINUTE_MS) },
        { userId: user5, result: 'loss', relayReportFrame: frames(17 * MINUTE_MS) },
        { userId: user6, result: 'loss', departureTime: at(midA, 6 * DAY_MS + 90_000) },
      ],
    },
    {
      id: 'draw',
      gameType: GameType.Melee,
      start: at(midA, 7 * DAY_MS),
      lengthMs: 15 * MINUTE_MS,
      appliedAt: at(midA, 7 * DAY_MS + 16 * MINUTE_MS),
      matchup: null,
      players: [
        { userId: user1, result: 'draw' },
        { userId: user2, result: 'draw' },
      ],
    },
    {
      // Started at the end of one season, with its results applied in the next.
      id: 'crossSeason',
      gameType: GameType.OneVsOne,
      start: at(SEASON_B.startDate, -20 * MINUTE_MS),
      lengthMs: 19 * MINUTE_MS,
      appliedAt: at(SEASON_B.startDate, 30_000),
      matchup: 'z-t',
      players: [
        {
          userId: user5,
          result: 'win',
          relayReportFrame: frames(19 * MINUTE_MS),
          rated: { points: 5700, lifetimeGames: PAST_PLACEMENTS },
        },
        {
          userId: user6,
          result: 'loss',
          relayReportFrame: frames(18 * MINUTE_MS),
          rated: { points: 1000, lifetimeGames: PAST_PLACEMENTS },
        },
      ],
    },
  ]

  test('every per-row metric comes out the same for every user', async () => {
    const seasons = makeSeasonsService()

    const live = new Map<SbUserId, ProgressValues>()
    for (const game of games) {
      for (const [userId, observed] of await recordLive(game, seasons)) {
        const total = live.get(userId) ?? {}
        live.set(userId, { ...total, ...combineProgress(total, observed) })
      }
    }

    const history = new ProgressObservations()
    addPlayedGameHistory(history, games.flatMap(playedGameRows))
    await addRatingChangeHistory(history, games.flatMap(ratingChangeRows), date =>
      seasons.getSeasonForDate(date),
    )

    const pick = (values: Readonly<ProgressValues> | undefined) =>
      Object.fromEntries(PER_ROW_METRICS.map(m => [m, values?.[m] ?? 0]))
    const users = [user1, user2, user3, user4, user5, user6]
    expect(new Map(users.map(id => [id, pick(history.toMap().get(id))]))).toEqual(
      new Map(users.map(id => [id, pick(live.get(id))])),
    )

    // The fixture exercises every per-row rule.
    const all = history.toMap()
    expect(all.get(user1)?.rankedMirrorWins).toBeUndefined()
    expect(all.get(user2)?.rankedMirrorWins).toBe(1)
    expect(all.get(user3)?.rankedQuickWins).toBe(1)
    expect(all.get(user4)?.rankedLongWins).toBe(1)
    expect(all.get(user1)?.umsGames).toBe(1)
    expect(all.get(user5)?.umsGames).toBe(1)
    expect(all.get(user5)?.ffaWins).toBe(1)
    expect(all.get(user6)?.msPlayed).toBe(
      (frames(10 * MINUTE_MS) + frames(18 * MINUTE_MS)) * MS_PER_GAME_FRAME + 90_000,
    )
    expect(all.get(user1)?.peakDivision).toBe(TitleDivision.Platinum)
  })

  test('a change applied in the next season is placed in the season the game started in', async () => {
    const seasons = makeSeasonsService()
    const game = games.find(g => g.id === 'crossSeason')!

    const history = new ProgressObservations()
    await addRatingChangeHistory(history, ratingChangeRows(game), date =>
      seasons.getSeasonForDate(date),
    )
    const live = await recordLive(game, seasons)

    expect(history.toMap().get(user5)?.peakDivision).toBe(TitleDivision.Silver)
    expect(live.get(user5)?.peakDivision).toBe(TitleDivision.Silver)

    // The season the change is dated in would have given a different division.
    const inSeasonB = new ProgressObservations()
    await addRatingChangeHistory(inSeasonB, ratingChangeRows(game), () =>
      Promise.resolve([SEASON_B, undefined]),
    )
    expect(inSeasonB.toMap().get(user5)?.peakDivision).toBe(TitleDivision.Gold)
  })
})

describe('server/lib/titles/progress-history#deriveProgressBatchFromHistory', () => {
  const seasons = makeSeasonsService()
  const getSeasonForDate = (date: Date) => seasons.getSeasonForDate(date)
  const midA = new Date(Number(SEASON_A.startDate) + 20 * DAY_MS)

  function playedRow(userId: SbUserId, gameNumber: number): PlayedGameHistoryRow {
    return {
      userId,
      gameId: `game-${gameNumber}`,
      result: 'win',
      gameType: GameType.FreeForAll,
      gameStartTime: midA,
      gameLengthMs: 1000,
      relayReportFrame: null,
      departureTime: null,
    }
  }

  function ratingRow(userId: SbUserId, gameNumber: number): RatingChangeHistoryRow {
    return {
      userId,
      matchmakingType: MatchmakingType.Match1v1,
      gameId: `game-${gameNumber}`,
      changeDate: new Date(Number(midA) + 3 * MINUTE_MS),
      outcome: 'win',
      points: 7600,
      lifetimeGames: NUM_PLACEMENT_MATCHES + 1,
      gameStartTime: midA,
      gameLengthMs: 2 * MINUTE_MS,
      assignedMatchup: makeMatchupString('z-z'),
      relayReportFrame: null,
      departureTime: null,
    }
  }

  beforeEach(() => {
    vi.clearAllMocks()
    asMockedFunction(lockUserProgress).mockResolvedValue(
      new Map([
        [user1, {}],
        [user2, { gamesPlayed: 1, chatMessages: 5 }],
      ]),
    )
    asMockedFunction(getLifetimeRaceRecordsInUserRange).mockResolvedValue([
      {
        userId: user1,
        pWins: 1,
        pLosses: 1,
        tWins: 1,
        tLosses: 0,
        zWins: 1,
        zLosses: 0,
        rWins: 1,
        rLosses: 0,
      },
      {
        userId: user2,
        pWins: 1,
        pLosses: 0,
        tWins: 0,
        tLosses: 0,
        zWins: 0,
        zLosses: 0,
        rWins: 0,
        rLosses: 0,
      },
    ])
    asMockedFunction(getRatedWinsInUserRange).mockResolvedValue([
      { userId: user1, matchmakingType: MatchmakingType.Match1v1, wins: 3 },
      { userId: user1, matchmakingType: MatchmakingType.Match2v2, wins: 2 },
      { userId: user1, matchmakingType: MatchmakingType.Match2v2Bgh, wins: 1 },
      { userId: user1, matchmakingType: MatchmakingType.Match3v3Bgh, wins: 4 },
    ])
    asMockedFunction(countSeasonsPlayedByUsers).mockResolvedValue(new Map([[user1, 2]]))
    asMockedFunction(getLeagueWinsInUserRange).mockResolvedValue(new Map([[user1, 6]]))
    asMockedFunction(getPlayedGameHistoryPage).mockResolvedValue([])
    asMockedFunction(getRatingChangeHistoryPage).mockResolvedValue([])
  })

  test('reads each batch source for the range of users the batch covers', async () => {
    const client = {} as any
    await deriveProgressBatchFromHistory(client, {
      afterUserId: undefined,
      userIds: [user1, user2],
      chatMessages: new Map(),
      getSeasonForDate,
    })

    expect(lockUserProgress).toHaveBeenCalledWith(client, [user1, user2])
    expect(getLifetimeRaceRecordsInUserRange).toHaveBeenCalledWith(client, undefined, user2)
    expect(getRatedWinsInUserRange).toHaveBeenCalledWith(client, undefined, user2)
    expect(countSeasonsPlayedByUsers).toHaveBeenCalledWith(client, [user1, user2])
    expect(getLeagueWinsInUserRange).toHaveBeenCalledWith(client, undefined, user2)
    expect(getPlayedGameHistoryPage).toHaveBeenCalledWith(client, {
      afterUserId: undefined,
      lastUserId: user2,
      after: undefined,
      limit: 5000,
    })
  })

  test('produces every history-derived metric', async () => {
    asMockedFunction(getPlayedGameHistoryPage).mockResolvedValue([
      playedRow(user1, 1),
      { ...playedRow(user1, 2), gameType: GameType.UseMapSettings },
    ])
    asMockedFunction(getRatingChangeHistoryPage).mockResolvedValue([
      ratingRow(user1, 3),
      { ...ratingRow(user1, 4), gameLengthMs: 70 * MINUTE_MS, changeDate: new Date(2e12) },
    ])

    await deriveProgressBatchFromHistory({} as any, {
      afterUserId: undefined,
      userIds: [user1, user2],
      chatMessages: new Map([[user1, 9]]),
      getSeasonForDate,
    })

    const written = asMockedFunction(replaceUserProgress).mock.calls[0][1]
    const user1Metrics = written.find(w => w.userId === user1)!.metrics
    const derivedMetrics = (Object.keys(METRICS_DERIVED_FROM_HISTORY) as ProgressMetric[]).filter(
      m => METRICS_DERIVED_FROM_HISTORY[m],
    )
    expect(derivedMetrics.filter(m => !((user1Metrics[m] ?? 0) > 0))).toEqual([])
    expect(user1Metrics).toMatchObject({
      gamesPlayed: 5,
      rankedWins1v1: 3,
      rankedWins2v2: 2,
      rankedWinsBgh: 5,
      rankedSeasons: 2,
      leagueWins: 6,
      chatMessages: 9,
      ffaWins: 1,
      umsGames: 1,
    })
  })

  test('writes only the users whose progress changed', async () => {
    asMockedFunction(getLifetimeRaceRecordsInUserRange).mockResolvedValue([
      {
        userId: user2,
        pWins: 1,
        pLosses: 0,
        tWins: 0,
        tLosses: 0,
        zWins: 0,
        zLosses: 0,
        rWins: 0,
        rLosses: 0,
      },
    ])
    asMockedFunction(getRatedWinsInUserRange).mockResolvedValue([])
    asMockedFunction(countSeasonsPlayedByUsers).mockResolvedValue(new Map())
    asMockedFunction(getLeagueWinsInUserRange).mockResolvedValue(new Map())
    asMockedFunction(lockUserProgress).mockResolvedValue(
      new Map([
        [user1, {}],
        [user2, { gamesPlayed: 1, raceWinsP: 1, chatMessages: 5 }],
      ]),
    )

    await deriveProgressBatchFromHistory({} as any, {
      afterUserId: undefined,
      userIds: [user1, user2],
      chatMessages: new Map([[user2, 5]]),
      getSeasonForDate,
    })

    expect(replaceUserProgress).toHaveBeenCalledWith(expect.anything(), [])
  })

  test('reads a per-game source a page at a time, after the last row of the page before', async () => {
    const fullPage = Array.from({ length: 5000 }, (_, i) => playedRow(user1, i))
    asMockedFunction(getPlayedGameHistoryPage)
      .mockResolvedValueOnce(fullPage)
      .mockResolvedValueOnce([playedRow(user2, 1)])

    await deriveProgressBatchFromHistory({} as any, {
      afterUserId: undefined,
      userIds: [user1, user2],
      chatMessages: new Map(),
      getSeasonForDate,
    })

    const calls = asMockedFunction(getPlayedGameHistoryPage).mock.calls
    expect(calls.map(c => c[1].after)).toEqual([undefined, fullPage[4999]])
    const written = asMockedFunction(replaceUserProgress).mock.calls[0][1]
    expect(written.find(w => w.userId === user1)?.metrics.ffaWins).toBe(5000)
    expect(written.find(w => w.userId === user2)?.metrics.ffaWins).toBe(1)
  })
})
