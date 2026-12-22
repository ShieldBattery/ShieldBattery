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
  LONG_WIN_MIN_MS,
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
  findUsersWithComebackInUserRange,
  getModesWonInSeasonInUserRange,
  getRatedWinsInUserRange,
  getRatedWinTotalsInUserRange,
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
  getCreditedPlayTimes,
  getGameResultsProgress,
  PlayerResultForProgress,
  ProgressObservations,
} from './game-progress'
import {
  addPlayedGameHistory,
  addRatingChangeHistory,
  deriveProgressBatchFromHistory,
  getHistorySources,
  getLifetimeRecordProgress,
  getMetricsToDerive,
  getPlayedGameHistoryProgress,
  getRatedWinsProgress,
  getRatingChangeHistoryProgress,
  HistorySource,
  mergeDerivedProgress,
  METRIC_HISTORY,
  MetricHistoryMap,
  PROGRESS_HISTORY_VERSION,
} from './progress-history'
import { lockUserProgress, replaceUserProgress } from './progress-models'

vi.mock('./progress-models', () => ({
  lockUserProgress: vi.fn(),
  replaceUserProgress: vi.fn(),
}))
vi.mock('../matchmaking/models', () => ({
  countSeasonsPlayedByUsers: vi.fn(),
  findUsersWithComebackInUserRange: vi.fn(),
  getModesWonInSeasonInUserRange: vi.fn(),
  getRatedWinsInUserRange: vi.fn(),
  getRatedWinTotalsInUserRange: vi.fn(),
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
    playedMs: null,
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

/** Returns a history map in which only the metrics in `entries` are derived. */
function makeHistoryMap(entries: Partial<MetricHistoryMap>): MetricHistoryMap {
  return {
    ...(Object.fromEntries(Object.keys(PROGRESS_METRICS).map(m => [m, undefined])) as Record<
      ProgressMetric,
      undefined
    >),
    ...entries,
  }
}

describe('server/lib/titles/progress-history#getMetricsToDerive', () => {
  const versions = makeHistoryMap({
    gamesPlayed: { version: 1, source: 'lifetimeRecords' },
    msPlayed: { version: 1, source: 'playedGames' },
    umsGames: { version: 1, source: 'playedGames' },
    chatDays: { version: 2, source: 'chatDays' },
  })

  test('gives every metric with a version to a database that has derived nothing', () => {
    expect(getMetricsToDerive(0, versions).sort()).toEqual(
      ['chatDays', 'gamesPlayed', 'msPlayed', 'umsGames'].sort(),
    )
  })

  test('gives only the metrics with a newer version than the stored one', () => {
    expect(getMetricsToDerive(1, versions)).toEqual(['chatDays'])
  })

  test('gives nothing to a database at the newest version', () => {
    expect(getMetricsToDerive(2, versions)).toEqual([])
  })

  test('never gives a metric without a version', () => {
    expect(getMetricsToDerive(0, versions)).not.toContain('leagueWins')
    expect(getMetricsToDerive(-1, versions)).not.toContain('leagueWins')
  })

  test('the version a database is brought up to is the newest any metric is derived in', () => {
    const inUse = Object.values<MetricHistoryMap[ProgressMetric]>(METRIC_HISTORY).flatMap(h =>
      h ? [h.version] : [],
    )
    expect(PROGRESS_HISTORY_VERSION).toBe(Math.max(...inUse))
    expect(getMetricsToDerive(PROGRESS_HISTORY_VERSION)).toEqual([])
  })

  test('every metric states how it is derived from history', () => {
    expect(Object.keys(METRIC_HISTORY).sort()).toEqual(Object.keys(PROGRESS_METRICS).sort())
  })
})

describe('server/lib/titles/progress-history#getHistorySources', () => {
  const history = makeHistoryMap({
    gamesPlayed: { version: 1, source: 'lifetimeRecords' },
    raceWinsP: { version: 1, source: 'lifetimeRecords' },
    umsGames: { version: 2, source: 'playedGames' },
  })

  test('gives the source of every metric, once each', () => {
    expect(getHistorySources(['gamesPlayed', 'umsGames', 'raceWinsP'], history)).toEqual(
      new Set(['lifetimeRecords', 'playedGames']),
    )
  })

  test('gives nothing for a metric history does not produce', () => {
    expect(getHistorySources(['chatDays'], history)).toEqual(new Set())
    expect(getHistorySources(['chatDays', 'umsGames'], history)).toEqual(new Set(['playedGames']))
  })

  test('gives nothing for no metrics', () => {
    expect(getHistorySources([], history)).toEqual(new Set())
  })
})

describe('server/lib/titles/progress-history#mergeDerivedProgress', () => {
  const ALL_METRICS = Object.keys(PROGRESS_METRICS) as ProgressMetric[]

  test('sets sum metrics to the derived value', () => {
    expect(mergeDerivedProgress({ gamesPlayed: 10 }, { gamesPlayed: 4 }, ALL_METRICS)).toEqual({
      gamesPlayed: 4,
    })
    expect(mergeDerivedProgress({ gamesPlayed: 4 }, { gamesPlayed: 10 }, ALL_METRICS)).toEqual({
      gamesPlayed: 10,
    })
  })

  test('removes a sum metric that derives to 0', () => {
    expect(
      mergeDerivedProgress({ gamesPlayed: 10, chatDays: 3 }, { chatDays: 3 }, ALL_METRICS),
    ).toEqual({ chatDays: 3 })
  })

  test('never lowers a max metric', () => {
    expect(mergeDerivedProgress({ peakDivision: 5 }, { peakDivision: 3 }, ALL_METRICS)).toEqual({
      peakDivision: 5,
    })
    expect(mergeDerivedProgress({ peakDivision: 5 }, {}, ALL_METRICS)).toEqual({ peakDivision: 5 })
    expect(mergeDerivedProgress({ peakDivision: 3 }, { peakDivision: 5 }, ALL_METRICS)).toEqual({
      peakDivision: 5,
    })
    expect(mergeDerivedProgress({}, { rankedSeasons: 2 }, ALL_METRICS)).toEqual({
      rankedSeasons: 2,
    })
  })

  test('leaves keys that are not metrics as they are', () => {
    const stored = { gamesPlayed: 1, someRetiredMetric: 7 } as ProgressValues
    expect(mergeDerivedProgress(stored, {}, ALL_METRICS)).toEqual({ someRetiredMetric: 7 })
  })

  test('keeps every metric that is not being derived as stored, whatever was derived for it', () => {
    const stored: ProgressValues = { gamesPlayed: 10, ffaWins: 3, peakDivision: 5 }
    const derived: ProgressValues = { gamesPlayed: 2, peakDivision: 7, umsGames: 4, msPlayed: 9 }

    expect(mergeDerivedProgress(stored, derived, ['umsGames', 'peakDivision'])).toEqual({
      gamesPlayed: 10,
      ffaWins: 3,
      peakDivision: 7,
      umsGames: 4,
    })
    expect(mergeDerivedProgress(stored, { peakDivision: 2 }, ['umsGames'])).toEqual(stored)
    expect(mergeDerivedProgress(stored, derived, [])).toEqual(stored)
  })

  test("keeps a count of days that includes ones history doesn't hold", () => {
    // 500 days were counted as they happened, but history only holds messages from 120 of them.
    const stored: ProgressValues = { chatDays: 500 }
    const derived: ProgressValues = { chatDays: 120 }

    expect(mergeDerivedProgress(stored, derived, ['gamesPlayed'])).toEqual({ chatDays: 500 })
    // Deriving the metric again replaces what was counted with what history holds.
    expect(mergeDerivedProgress(stored, derived, ['chatDays'])).toEqual({ chatDays: 120 })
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

/**
 * Returns the progress recording a game's results observes, and the time it credits each player
 * with (which is stored alongside the game's history rows).
 */
async function recordLive(
  game: RecordedGame,
  seasons: MatchmakingSeasonsService,
): Promise<{
  progress: ReadonlyMap<SbUserId, Readonly<ProgressValues>>
  playedMsByUser: ReadonlyMap<SbUserId, number>
}> {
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
              selectedRace: 'p',
              points: p.rated.points,
              lifetimeGames: p.rated.lifetimeGames,
              changeDate: game.appliedAt,
              firstGameOfSeason: false,
              firstWinOfSeason: false,
              opponentRatingGap: undefined,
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
  const playedMsByUser = getCreditedPlayTimes(results, evidence)
  return { progress: getGameResultsProgress(results, playedMsByUser, new Map()), playedMsByUser }
}

/**
 * Returns the rows a game leaves in `games_users`. `playedMsByUser` is the time stored for each
 * player when the results were applied, or `undefined` for a game whose credited time wasn't stored.
 */
function playedGameRows(
  game: RecordedGame,
  playedMsByUser?: ReadonlyMap<SbUserId, number>,
): PlayedGameHistoryRow[] {
  return game.players.map(p => ({
    userId: p.userId,
    gameId: game.id,
    result: p.result,
    gameType: game.gameType,
    gameStartTime: game.start,
    gameLengthMs: game.lengthMs,
    playedMs: playedMsByUser?.get(p.userId) ?? null,
    relayReportFrame: p.relayReportFrame ?? null,
    departureTime: p.departureTime ?? null,
  }))
}

/** Returns the rating changes a game leaves. `playedMsByUser` is as for `playedGameRows`. */
function ratingChangeRows(
  game: RecordedGame,
  playedMsByUser?: ReadonlyMap<SbUserId, number>,
): RatingChangeHistoryRow[] {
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
            playedMs: playedMsByUser?.get(p.userId) ?? null,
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
      // A win where the winner's time is bounded by the game's length.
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

  test.each([
    ['with the time credited when the results were applied', true],
    // Every game in the fixture had its results applied after its reported length had passed, so
    // the evidence alone gives the same time recording credited.
    ["for games whose credited time wasn't stored", false],
  ])('every per-row metric comes out the same for every user, %s', async (_, storeTime) => {
    const seasons = makeSeasonsService()

    const live = new Map<SbUserId, ProgressValues>()
    const playedRows: PlayedGameHistoryRow[] = []
    const ratingRows: RatingChangeHistoryRow[] = []
    for (const game of games) {
      const { progress, playedMsByUser } = await recordLive(game, seasons)
      for (const [userId, observed] of progress) {
        const total = live.get(userId) ?? {}
        live.set(userId, { ...total, ...combineProgress(total, observed) })
      }
      const stored = storeTime ? playedMsByUser : undefined
      playedRows.push(...playedGameRows(game, stored))
      ratingRows.push(...ratingChangeRows(game, stored))
    }

    const history = new ProgressObservations()
    addPlayedGameHistory(history, playedRows)
    await addRatingChangeHistory(history, ratingRows, date => seasons.getSeasonForDate(date))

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
    const { progress: live } = await recordLive(game, seasons)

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

describe('server/lib/titles/progress-history: time credited when results were applied', () => {
  const START = new Date(Number(SEASON_A.startDate) + 20 * DAY_MS)
  const APPLIED_AT = new Date(Number(START) + 5 * MINUTE_MS)

  // A player the relay recorded no report for and no departure of, in a game reported as 6 minutes
  // long whose results were applied 5 minutes after it started.
  const game: RecordedGame = {
    id: 'cutShort',
    gameType: GameType.Melee,
    start: START,
    lengthMs: 6 * MINUTE_MS,
    appliedAt: APPLIED_AT,
    matchup: null,
    players: [{ userId: user1, result: 'loss' }],
  }

  test('history gives what recording credited when that was stored', async () => {
    const { progress, playedMsByUser } = await recordLive(game, makeSeasonsService())
    // The time that had passed when the results were applied bounds the reported length.
    expect(playedMsByUser.get(user1)).toBe(5 * MINUTE_MS)
    expect(progress.get(user1)).toEqual({ msPlayed: 5 * MINUTE_MS })

    const [row] = playedGameRows(game, playedMsByUser)
    expect(row.playedMs).toBe(5 * MINUTE_MS)
    expect(getPlayedGameHistoryProgress(row)).toEqual({ msPlayed: 5 * MINUTE_MS })
  })

  test("history works the time out from the evidence for a game whose credited time wasn't stored", () => {
    // The row doesn't hold when the game's results were applied, so the reported length is the
    // only bound left.
    const [row] = playedGameRows(game)
    expect(getPlayedGameHistoryProgress(row)).toEqual({ msPlayed: 6 * MINUTE_MS })
  })

  test('a stored time of 0 is used rather than worked out again', () => {
    const [row] = playedGameRows({
      ...game,
      players: [{ userId: user1, result: 'loss', relayReportFrame: 1000 }],
    })
    expect(getPlayedGameHistoryProgress(row)).toEqual({ msPlayed: 1000 * MS_PER_GAME_FRAME })
    expect(getPlayedGameHistoryProgress({ ...row, playedMs: 0 })).toEqual({})
  })

  test('a rating change judges long wins by the stored time over the evidence', () => {
    const [row] = ratingChangeRows({
      ...game,
      lengthMs: 2 * LONG_WIN_MIN_MS,
      appliedAt: new Date(Number(START) + 3 * LONG_WIN_MIN_MS),
      matchup: 'p-z',
      players: [
        {
          userId: user1,
          result: 'win',
          relayReportFrame: Math.round((LONG_WIN_MIN_MS + MINUTE_MS) / MS_PER_GAME_FRAME),
          rated: { points: 7600, lifetimeGames: NUM_PLACEMENT_MATCHES + 5 },
        },
      ],
    })
    expect(getRatingChangeHistoryProgress(row, SEASON_A, undefined)).toHaveProperty(
      'rankedLongWins',
      1,
    )

    const fromStored = getRatingChangeHistoryProgress(
      { ...row, playedMs: LONG_WIN_MIN_MS },
      SEASON_A,
      undefined,
    )
    expect(fromStored).not.toHaveProperty('rankedLongWins')
  })
})

describe('server/lib/titles/progress-history#deriveProgressBatchFromHistory', () => {
  const seasons = makeSeasonsService()
  const getSeasonForDate = (date: Date) => seasons.getSeasonForDate(date)
  const midA = new Date(Number(SEASON_A.startDate) + 20 * DAY_MS)
  const ALL_DERIVED = getMetricsToDerive(0)

  function playedRow(userId: SbUserId, gameNumber: number): PlayedGameHistoryRow {
    return {
      userId,
      gameId: `game-${gameNumber}`,
      result: 'win',
      gameType: GameType.FreeForAll,
      gameStartTime: midA,
      gameLengthMs: 1000,
      playedMs: null,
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
      playedMs: null,
      relayReportFrame: null,
      departureTime: null,
    }
  }

  beforeEach(() => {
    vi.clearAllMocks()
    asMockedFunction(lockUserProgress).mockResolvedValue(
      new Map([
        [user1, {}],
        [user2, { gamesPlayed: 1, chatDays: 5 }],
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
    asMockedFunction(getRatedWinTotalsInUserRange).mockResolvedValue([])
    asMockedFunction(getModesWonInSeasonInUserRange).mockResolvedValue(new Map())
    asMockedFunction(findUsersWithComebackInUserRange).mockResolvedValue([])
  })

  test('reads each batch source for the range of users the batch covers', async () => {
    const client = {} as any
    await deriveProgressBatchFromHistory(client, {
      metrics: ALL_DERIVED,
      afterUserId: undefined,
      userIds: [user1, user2],
      chatDays: new Map(),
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

  /**
   * Makes every source of history give user1 something, so that deriving every metric gives user1
   * a positive value for each.
   */
  function mockRichHistory() {
    asMockedFunction(getPlayedGameHistoryPage).mockResolvedValue([
      playedRow(user1, 1),
      { ...playedRow(user1, 2), gameType: GameType.UseMapSettings },
    ])
    asMockedFunction(getRatingChangeHistoryPage).mockResolvedValue([
      ratingRow(user1, 3),
      { ...ratingRow(user1, 4), gameLengthMs: 70 * MINUTE_MS, changeDate: new Date(2e12) },
    ])
    asMockedFunction(getRatedWinTotalsInUserRange).mockResolvedValue([
      { userId: user1, upsetWins: 1, rematchWins: 2, mapsWon: 3, hasRandomHatTrick: true },
    ])
    asMockedFunction(getModesWonInSeasonInUserRange).mockResolvedValue(new Map([[user1, 4]]))
    asMockedFunction(findUsersWithComebackInUserRange).mockResolvedValue([user1])
  }

  /** Derives `metrics` for user1 and user2 and returns what was stored for user1. */
  async function deriveUser1(
    metrics: ReadonlyArray<ProgressMetric>,
    lookUpSeason = getSeasonForDate,
  ): Promise<ProgressValues> {
    await deriveProgressBatchFromHistory({} as any, {
      metrics,
      afterUserId: undefined,
      userIds: [user1, user2],
      chatDays: new Map([[user1, { days: 9, lastDay: 20_000 }]]),
      getSeasonForDate: lookUpSeason,
    })
    const written = asMockedFunction(replaceUserProgress).mock.calls.at(-1)![1]
    return written.find(w => w.userId === user1)?.metrics ?? {}
  }

  test('produces every history-derived metric', async () => {
    mockRichHistory()

    const user1Metrics = await deriveUser1(ALL_DERIVED)
    expect(ALL_DERIVED.filter(m => !((user1Metrics[m] ?? 0) > 0))).toEqual([])
    expect(user1Metrics).toMatchObject({
      gamesPlayed: 5,
      rankedWins1v1: 3,
      rankedWins2v2: 2,
      rankedWinsBgh: 5,
      rankedSeasons: 2,
      leagueWins: 6,
      rankedUpsetWins: 1,
      rankedRematchWins: 2,
      rankedMapsWon: 3,
      rankedRandomHatTrick: 1,
      rankedModesInSeason: 4,
      rankedComeback: 1,
      chatDays: 9,
      lastChatDay: 20_000,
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
        [user2, { gamesPlayed: 1, raceWinsP: 1, chatDays: 5, lastChatDay: 20_000 }],
      ]),
    )

    await deriveProgressBatchFromHistory({} as any, {
      metrics: ALL_DERIVED,
      afterUserId: undefined,
      userIds: [user1, user2],
      chatDays: new Map([[user2, { days: 5, lastDay: 20_000 }]]),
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
      metrics: ALL_DERIVED,
      afterUserId: undefined,
      userIds: [user1, user2],
      chatDays: new Map(),
      getSeasonForDate,
    })

    const calls = asMockedFunction(getPlayedGameHistoryPage).mock.calls
    expect(calls.map(c => c[1].after)).toEqual([undefined, fullPage[4999]])
    const written = asMockedFunction(replaceUserProgress).mock.calls[0][1]
    expect(written.find(w => w.userId === user1)?.metrics.ffaWins).toBe(5000)
    expect(written.find(w => w.userId === user2)?.metrics.ffaWins).toBe(1)
  })

  test('changes only the metrics it is given', async () => {
    asMockedFunction(lockUserProgress).mockResolvedValue(
      new Map([
        [user1, { gamesPlayed: 40, ffaWins: 7, chatDays: 500, peakDivision: 2 }],
        [user2, { gamesPlayed: 1, chatDays: 5 }],
      ]),
    )
    asMockedFunction(getPlayedGameHistoryPage).mockResolvedValue([
      { ...playedRow(user1, 1), gameType: GameType.UseMapSettings },
      { ...playedRow(user1, 2), gameType: GameType.UseMapSettings },
      playedRow(user1, 3),
    ])
    asMockedFunction(getRatingChangeHistoryPage).mockResolvedValue([ratingRow(user1, 4)])

    await deriveProgressBatchFromHistory({} as any, {
      metrics: ['umsGames'],
      afterUserId: undefined,
      userIds: [user1, user2],
      chatDays: new Map([[user1, { days: 120, lastDay: 20_000 }]]),
      getSeasonForDate,
    })

    expect(replaceUserProgress).toHaveBeenCalledExactlyOnceWith(expect.anything(), [
      {
        userId: user1,
        metrics: { gamesPlayed: 40, ffaWins: 7, chatDays: 500, peakDivision: 2, umsGames: 2 },
      },
    ])
  })

  test('does nothing when given no metrics', async () => {
    await deriveProgressBatchFromHistory({} as any, {
      metrics: [],
      afterUserId: undefined,
      userIds: [user1, user2],
      chatDays: new Map([[user1, { days: 9, lastDay: 20_000 }]]),
      getSeasonForDate,
    })

    expect(lockUserProgress).not.toHaveBeenCalled()
    expect(getLifetimeRaceRecordsInUserRange).not.toHaveBeenCalled()
    expect(getRatedWinsInUserRange).not.toHaveBeenCalled()
    expect(countSeasonsPlayedByUsers).not.toHaveBeenCalled()
    expect(getLeagueWinsInUserRange).not.toHaveBeenCalled()
    expect(getPlayedGameHistoryPage).not.toHaveBeenCalled()
    expect(getRatingChangeHistoryPage).not.toHaveBeenCalled()
    expect(getRatedWinTotalsInUserRange).not.toHaveBeenCalled()
    expect(getModesWonInSeasonInUserRange).not.toHaveBeenCalled()
    expect(findUsersWithComebackInUserRange).not.toHaveBeenCalled()
    expect(replaceUserProgress).not.toHaveBeenCalled()
  })

  /** Every model function a source of history is read with. */
  const READS = {
    getLifetimeRaceRecordsInUserRange,
    getPlayedGameHistoryPage,
    getRatedWinsInUserRange,
    getRatingChangeHistoryPage,
    countSeasonsPlayedByUsers,
    getLeagueWinsInUserRange,
    getRatedWinTotalsInUserRange,
    getModesWonInSeasonInUserRange,
    findUsersWithComebackInUserRange,
  }
  type ReadName = keyof typeof READS

  /** The model functions that read each source of history. */
  const SOURCE_READS: Readonly<Record<HistorySource, ReadonlyArray<ReadName>>> = {
    lifetimeRecords: ['getLifetimeRaceRecordsInUserRange'],
    playedGames: ['getPlayedGameHistoryPage'],
    ratedWins: ['getRatedWinsInUserRange'],
    ratingChanges: ['getRatingChangeHistoryPage'],
    seasonsPlayed: ['countSeasonsPlayedByUsers'],
    leagueWins: ['getLeagueWinsInUserRange'],
    ratedWinTotals: ['getRatedWinTotalsInUserRange'],
    modesWon: ['getModesWonInSeasonInUserRange'],
    comebacks: ['findUsersWithComebackInUserRange'],
    // Read once for every user before any batch, and passed in.
    chatDays: [],
  }

  /** The metrics `METRIC_HISTORY` says `source` produces. */
  function metricsFrom(source: HistorySource): ProgressMetric[] {
    return (Object.keys(METRIC_HISTORY) as ProgressMetric[]).filter(
      m => METRIC_HISTORY[m]?.source === source,
    )
  }

  test('every source of history a metric names is listed with the reads it makes', () => {
    const named = Object.values<MetricHistoryMap[ProgressMetric]>(METRIC_HISTORY).flatMap(h =>
      h ? [h.source] : [],
    )
    expect(named.filter(source => !Object.hasOwn(SOURCE_READS, source))).toEqual([])
  })

  test.each(Object.keys(SOURCE_READS) as HistorySource[])(
    'reads only %s to derive the metrics that come from it',
    async source => {
      mockRichHistory()
      const lookUpSeason = vi.fn(getSeasonForDate)
      const metrics = metricsFrom(source)
      expect(metrics).not.toEqual([])

      await deriveUser1(metrics, lookUpSeason)

      const called = (Object.keys(READS) as ReadName[]).filter(
        name => asMockedFunction(READS[name]).mock.calls.length > 0,
      )
      expect(called.sort()).toEqual([...SOURCE_READS[source]].sort())
      // Seasons are only looked up for rating changes.
      expect(lookUpSeason.mock.calls.length > 0).toBe(source === 'ratingChanges')
    },
  )

  test.each(Object.keys(SOURCE_READS) as HistorySource[])(
    'derives the metrics that come from %s alone to what deriving everything gives them',
    async source => {
      mockRichHistory()
      const everything = await deriveUser1(ALL_DERIVED)

      const metrics = metricsFrom(source)
      const alone = await deriveUser1(metrics)

      const pick = (values: Readonly<ProgressValues>) =>
        Object.fromEntries(metrics.map(m => [m, values[m] ?? 0]))
      expect(pick(alone)).toEqual(pick(everything))
      expect(Object.values(pick(alone)).every(v => v > 0)).toBe(true)
    },
  )
})
