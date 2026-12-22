import { beforeEach, describe, expect, test, vi } from 'vitest'
import { GameType } from '../../../common/games/game-type'
import { makeSeasonId, MatchmakingType } from '../../../common/matchmaking'
import { QUICK_WIN_MAX_MS, UPSET_RATING_GAP } from '../../../common/progress'
import { asMockedFunction } from '../../../common/testing/mocks'
import { makeSbUserId, SbUserId } from '../../../common/users/sb-user-id'
import { EARLY_LEAVE_THRESHOLD_MS } from '../matchmaking/early-leave'
import {
  countModesWonInSeason,
  findUsersWithoutOtherWinOnMap,
  getLatestRatedGames,
  RatedGameSummary,
} from '../matchmaking/models'
import {
  findUsersReturnedFromBreak,
  GameUserDepartureEvidence,
  getDepartureEvidenceForGame,
} from '../models/games-users'
import { GameResultsForProgress, PlayerResultForProgress } from './game-progress'
import { getRatedWinRelationFeats, isRandomHatTrick, isRematchWin } from './rated-win-feats'

vi.mock('../matchmaking/models', () => ({
  countModesWonInSeason: vi.fn(),
  findUsersWithoutOtherWinOnMap: vi.fn(),
  getLatestRatedGames: vi.fn(),
}))
vi.mock('../models/games-users', () => ({
  findUsersReturnedFromBreak: vi.fn(),
  getDepartureEvidenceForGame: vi.fn(),
}))

const winner = makeSbUserId(1)
const loser = makeSbUserId(2)
const other = makeSbUserId(3)
const START = new Date('2026-07-10T00:00:00Z')

function game(overrides: Partial<RatedGameSummary> = {}): RatedGameSummary {
  return {
    outcome: 'win',
    selectedRace: 'r',
    assignedRace: 'p',
    otherUserIds: [loser],
    ...overrides,
  }
}

describe('server/lib/titles/rated-win-feats#isRematchWin', () => {
  test('is a win right after a loss to the same opponent', () => {
    expect(isRematchWin([game(), game({ outcome: 'loss' })])).toBe(true)
  })

  test('is not one against another opponent, after a win, or without an earlier game', () => {
    expect(isRematchWin([game(), game({ outcome: 'loss', otherUserIds: [other] })])).toBe(false)
    expect(isRematchWin([game(), game()])).toBe(false)
    expect(isRematchWin([game({ outcome: 'loss' }), game({ outcome: 'loss' })])).toBe(false)
    expect(isRematchWin([game()])).toBe(false)
    expect(isRematchWin([])).toBe(false)
  })
})

describe('server/lib/titles/rated-win-feats#isRandomHatTrick', () => {
  const [p, t, z] = [
    game({ assignedRace: 'p' }),
    game({ assignedRace: 't' }),
    game({ assignedRace: 'z' }),
  ]

  test('is three wins as Random with each race once, in any order', () => {
    expect(isRandomHatTrick([p, t, z])).toBe(true)
    expect(isRandomHatTrick([z, p, t])).toBe(true)
  })

  test('is not one with a repeated or unknown race, a loss, a picked race, or too few games', () => {
    expect(isRandomHatTrick([p, t, t])).toBe(false)
    expect(isRandomHatTrick([p, t, game({ assignedRace: null })])).toBe(false)
    expect(isRandomHatTrick([p, t, { ...z, outcome: 'loss' }])).toBe(false)
    expect(isRandomHatTrick([p, t, { ...z, selectedRace: 'z' }])).toBe(false)
    expect(isRandomHatTrick([p, t])).toBe(false)
  })
})

describe('server/lib/titles/rated-win-feats#getRatedWinRelationFeats', () => {
  const client = {} as any
  type Rated = NonNullable<PlayerResultForProgress['rated']>

  function results(rated: Partial<Rated> = {}): GameResultsForProgress {
    const base: Rated = {
      matchmakingType: MatchmakingType.Match1v1,
      outcome: 'win',
      selectedRace: 'p',
      points: 1000,
      lifetimeGames: 50,
      changeDate: START,
      firstGameOfSeason: false,
      firstWinOfSeason: false,
      opponentRatingGap: undefined,
      ...rated,
    }
    return {
      gameId: 'some-game',
      gameType: GameType.OneVsOne,
      gameStartTime: START,
      gameLengthMs: 3 * 60 * 1000,
      appliedAt: new Date(Number(START) + 4 * 60 * 1000),
      assignedMatchup: undefined,
      season: {
        id: makeSeasonId(1),
        startDate: new Date('2026-07-01T00:00:00Z'),
        name: 'Season 1',
        resetMmr: false,
        divisionTableVersion: 2,
      },
      seasonEnd: undefined,
      players: [
        { userId: winner, result: 'win', rated: base, leagueWins: 0 },
        { userId: loser, result: 'loss', rated: { ...base, outcome: 'loss' }, leagueWins: 0 },
      ],
    }
  }

  function departure(
    userId: SbUserId,
    result: 'win' | 'loss',
    leftAfterMs: number,
  ): GameUserDepartureEvidence {
    return {
      userId,
      departureKind: 'quit' as GameUserDepartureEvidence['departureKind'],
      departureTime: new Date(Number(START) + leftAfterMs),
      departureLeaveSeq: null,
      relayReportFrame: null,
      reportedResults: null,
      result,
    }
  }

  async function feats(r: GameResultsForProgress, playedMs = 10 * 60 * 1000) {
    const progress = await getRatedWinRelationFeats(
      client,
      r,
      new Map([
        [winner, playedMs],
        [loser, playedMs],
      ]),
    )
    return Object.fromEntries(progress.toMap())
  }

  beforeEach(() => {
    vi.resetAllMocks()
    asMockedFunction(findUsersWithoutOtherWinOnMap).mockResolvedValue([])
    asMockedFunction(findUsersReturnedFromBreak).mockResolvedValue([])
    asMockedFunction(getLatestRatedGames).mockResolvedValue([])
    asMockedFunction(getDepartureEvidenceForGame).mockResolvedValue([])
  })

  test('reads nothing for a game nobody won rating for', async () => {
    const r = results()
    expect(await feats({ ...r, players: [r.players[1]] })).toEqual({})
    expect(findUsersWithoutOtherWinOnMap).not.toHaveBeenCalled()
    expect(findUsersReturnedFromBreak).not.toHaveBeenCalled()
  })

  test('an ordinary win gives nothing', async () => {
    expect(await feats(results())).toEqual({})
    expect(getDepartureEvidenceForGame).not.toHaveBeenCalled()
    expect(countModesWonInSeason).not.toHaveBeenCalled()
  })

  test('counts a quick win strictly below the limit, with a known time', async () => {
    expect(await feats(results(), QUICK_WIN_MAX_MS - 1)).toEqual({
      [winner]: { rankedQuickWins: 1 },
    })
    expect(await feats(results(), QUICK_WIN_MAX_MS)).toEqual({})
    expect(await feats(results(), 0)).toEqual({})
  })

  test('counts no quick win when the loser abandoned the game right away', async () => {
    asMockedFunction(getDepartureEvidenceForGame).mockResolvedValue([
      departure(loser, 'loss', EARLY_LEAVE_THRESHOLD_MS - 1),
    ])
    expect(await feats(results(), QUICK_WIN_MAX_MS - 1)).toEqual({})
    expect(getDepartureEvidenceForGame).toHaveBeenCalledWith('some-game', client)
  })

  test('counts a quick win when the loser held out longer, or only a winner left', async () => {
    asMockedFunction(getDepartureEvidenceForGame).mockResolvedValue([
      departure(loser, 'loss', EARLY_LEAVE_THRESHOLD_MS),
    ])
    expect(await feats(results(), QUICK_WIN_MAX_MS - 1)).toHaveProperty(`${winner}`)

    asMockedFunction(getDepartureEvidenceForGame).mockResolvedValue([departure(other, 'win', 1000)])
    expect(await feats(results(), QUICK_WIN_MAX_MS - 1)).toHaveProperty(`${winner}`)
  })

  test('counts a new map and a comeback', async () => {
    asMockedFunction(findUsersWithoutOtherWinOnMap).mockResolvedValue([winner])
    asMockedFunction(findUsersReturnedFromBreak).mockResolvedValue([winner])

    expect(await feats(results())).toEqual({ [winner]: { rankedMapsWon: 1, rankedComeback: 1 } })
    expect(findUsersWithoutOtherWinOnMap).toHaveBeenCalledWith(client, [winner], 'some-game')
    expect(findUsersReturnedFromBreak).toHaveBeenCalledWith(client, [winner], START)
  })

  test('counts modes won in only after the first win of the season in one', async () => {
    asMockedFunction(countModesWonInSeason).mockResolvedValue(new Map([[winner, 3]]))
    expect(await feats(results({ firstWinOfSeason: true }))).toEqual({
      [winner]: { rankedModesInSeason: 3 },
    })
    expect(countModesWonInSeason).toHaveBeenCalledWith(client, [winner], makeSeasonId(1))
  })

  test('counts an upset from the rating gap up', async () => {
    expect(await feats(results({ opponentRatingGap: UPSET_RATING_GAP }))).toEqual({
      [winner]: { rankedUpsetWins: 1 },
    })
    expect(await feats(results({ opponentRatingGap: UPSET_RATING_GAP - 1 }))).toEqual({})
  })

  test('counts a rematch win in a solo mode only', async () => {
    asMockedFunction(getLatestRatedGames).mockResolvedValue([game(), game({ outcome: 'loss' })])
    expect(await feats(results())).toEqual({ [winner]: { rankedRematchWins: 1 } })
    expect(await feats(results({ matchmakingType: MatchmakingType.Match2v2 }))).toEqual({})
  })

  test('counts a hat trick across every mode, for a player who picked Random', async () => {
    asMockedFunction(getLatestRatedGames).mockResolvedValue([
      game({ assignedRace: 'p' }),
      game({ assignedRace: 't' }),
      game({ assignedRace: 'z' }),
    ])
    const team = { matchmakingType: MatchmakingType.Match2v2 }
    expect(await feats(results({ ...team, selectedRace: 'r' }))).toEqual({
      [winner]: { rankedRandomHatTrick: 1 },
    })
    expect(getLatestRatedGames).toHaveBeenCalledExactlyOnceWith(client, {
      userId: winner,
      startedBy: START,
      limit: 3,
    })
  })
})
