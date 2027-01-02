import { beforeEach, describe, expect, test, vi } from 'vitest'
import {
  GameConfigPlayer,
  GameSource,
  LobbyGameConfig,
  MatchmakingGameConfig,
} from '../../../common/games/configuration'
import { GameType } from '../../../common/games/game-type'
import { GameRecord } from '../../../common/games/games'
import { makeMatchupString } from '../../../common/games/matchups'
import {
  GameClientAllianceState,
  GameClientResult,
  GameResultErrorCode,
  RawGameResultsReport,
  ReconciledPlayerResult,
  StoredRawGameResults,
} from '../../../common/games/results'
import { makeLeagueId } from '../../../common/leagues/leagues'
import { makeSbMapId } from '../../../common/maps'
import {
  makeSeasonId,
  MATCHMAKING_SEASON_FINALIZED_TIME_MS,
  MatchmakingSeason,
  MatchmakingType,
} from '../../../common/matchmaking'
import { AssignedRaceChar } from '../../../common/races'
import { asMockedFunction } from '../../../common/testing/mocks'
import { makeSbUserId, SbUserId } from '../../../common/users/sb-user-id'
import { updateRankings } from '../ladder/rankings'
import { updateLeaderboards } from '../leagues/leaderboard'
import {
  ActiveLeagueUser,
  getActiveLeaguesForUsersWithLock,
  getLeagueUserChangesForGame,
  updateLeagueUser,
} from '../leagues/league-models'
import {
  createInitialMatchmakingRating,
  DEFAULT_MATCHMAKING_RATING,
  getMatchmakingRatingChangesForGame,
  getMatchmakingRatingsWithLock,
  insertMatchmakingRatingChange,
  MatchmakingRating,
  updateMatchmakingRating,
} from '../matchmaking/models'
import { getDesyncEventsForGame } from '../models/game-desync-events'
import { getGameLobbyViolation, recordGameLobbyViolation } from '../models/game-lobby-violations'
import { getReplayViolationUserIds } from '../models/game-replay-violations'
import {
  areAllHumansAccountedFor,
  GameUserTimeEvidence,
  getCurrentReportedResults,
  getDepartureTimesForGame,
  getUserGameRecord,
  setReportedResults,
  setUserLobbyViolationResult,
  setUserReconciledResult,
  StoredResultReport,
} from '../models/games-users'
import { checkSessionsAlive, loadConfigFromEnv } from '../netcode-v2/netcode-v2-service'
import { FakeClock } from '../time/testing/fake-clock'
import {
  GameResultsForProgress,
  getCreditedPlayTimes,
  getGameResultsProgress,
} from '../titles/game-progress'
import { MIN_IDENTIFIER_MATCHES } from '../users/client-ids'
import { findConnectedUsers } from '../users/user-identifiers'
import { incrementUserStatsCount, makeCountKeys } from '../users/user-stats-model'
import { GameLifecycleEvents } from './game-lifecycle-events'
import {
  findFullyReportedUnreconciledGames,
  findKnownCompleteUnreconciledGames,
  findUnreconciledGames,
  findUnreconciledV2GamesForProbe,
  getGameRecord,
  lockGameAndCheckReconciled,
  lockGameAndCheckUnavailableForReconciliation,
  lockGameForLobbyViolation,
  lockGameForManualResolution,
  setManuallyResolvedResult,
  setReconciledResult,
} from './game-models'
import GameResultService, {
  getValidationTeams,
  haveAllRequiredReportersReported,
  isResultsExempt,
  SUBMIT_GAME_RESULTS_REQUEST_SCHEMA,
  usedNetcodeV2,
} from './game-result-service'

vi.mock('./game-models', async () => {
  const actual = await vi.importActual<typeof import('./game-models')>('./game-models')
  return {
    ...actual,
    getGameRecord: vi.fn(),
    findUnreconciledGames: vi.fn(),
    findFullyReportedUnreconciledGames: vi.fn(),
    findKnownCompleteUnreconciledGames: vi.fn(),
    findUnreconciledV2GamesForProbe: vi.fn(),
    lockGameAndCheckReconciled: vi.fn(),
    lockGameAndCheckUnavailableForReconciliation: vi.fn(),
    lockGameForLobbyViolation: vi.fn(),
    setGameCancellation: vi.fn(),
    lockGameForManualResolution: vi.fn(),
    setManuallyResolvedResult: vi.fn(),
    setReconciledResult: vi.fn(),
  }
})

vi.mock('../matchmaking/models', async () => {
  const actual =
    await vi.importActual<typeof import('../matchmaking/models')>('../matchmaking/models')
  return {
    ...actual,
    createInitialMatchmakingRating: vi.fn(),
    getMatchmakingRatingsWithLock: vi.fn(),
    getMatchmakingRatingChangesForGame: vi.fn(),
    insertMatchmakingRatingChange: vi.fn(),
    updateMatchmakingRating: vi.fn(),
  }
})

vi.mock('../users/user-identifiers', () => ({
  findConnectedUsers: vi.fn(),
}))

vi.mock('../leagues/league-models', async () => {
  const actual = await vi.importActual<typeof import('../leagues/league-models')>(
    '../leagues/league-models',
  )
  return {
    ...actual,
    getActiveLeaguesForUsersWithLock: vi.fn(),
    getLeagueUserChangesForGame: vi.fn(),
    insertLeagueUserChange: vi.fn(),
    updateLeagueUser: vi.fn(),
  }
})

vi.mock('../ladder/rankings', async () => {
  const actual = await vi.importActual<typeof import('../ladder/rankings')>('../ladder/rankings')
  return {
    ...actual,
    doFullRankingsUpdate: vi.fn(),
    updateRankings: vi.fn(),
  }
})

vi.mock('../leagues/leaderboard', async () => {
  const actual =
    await vi.importActual<typeof import('../leagues/leaderboard')>('../leagues/leaderboard')
  return {
    ...actual,
    updateLeaderboards: vi.fn(),
  }
})

vi.mock('../models/games-users', async () => {
  const actual =
    await vi.importActual<typeof import('../models/games-users')>('../models/games-users')
  return {
    ...actual,
    areAllHumansAccountedFor: vi.fn(),
    getCurrentReportedResults: vi.fn(),
    getDepartureTimesForGame: vi.fn(),
    getUserGameRecord: vi.fn(),
    setReportedResults: vi.fn(),
    setUserLobbyViolationResult: vi.fn(),
    setUserReconciledResult: vi.fn(),
  }
})

vi.mock('../db/transaction', () => ({
  default: vi.fn(async (next: (client: any) => Promise<any>) => next({ query: vi.fn() } as any)),
}))

vi.mock('../models/game-replay-violations', () => ({
  getReplayViolationUserIds: vi.fn(),
}))

const titleProgressService = {
  recordGameResultsInTransaction: vi.fn(),
  announceUnlocks: vi.fn(),
}

beforeEach(() => {
  asMockedFunction(getReplayViolationUserIds).mockResolvedValue([])
  titleProgressService.recordGameResultsInTransaction.mockResolvedValue(new Map())
})

vi.mock('../models/game-lobby-violations', async () => {
  const actual = await vi.importActual<typeof import('../models/game-lobby-violations')>(
    '../models/game-lobby-violations',
  )
  return {
    ...actual,
    findPendingGameLobbyViolations: vi.fn().mockResolvedValue([]),
    getGameLobbyViolation: vi.fn(),
    recordGameLobbyViolation: vi.fn(),
  }
})
vi.mock('../models/game-desync-events', async () => {
  const actual = await vi.importActual<typeof import('../models/game-desync-events')>(
    '../models/game-desync-events',
  )
  return {
    ...actual,
    getDesyncEventsForGame: vi.fn(),
  }
})

vi.mock('../users/user-stats-model', async () => {
  const actual = await vi.importActual<typeof import('../users/user-stats-model')>(
    '../users/user-stats-model',
  )
  return {
    ...actual,
    incrementUserStatsCount: vi.fn(),
  }
})

vi.mock('../netcode-v2/netcode-v2-service', async () => {
  const actual = await vi.importActual<typeof import('../netcode-v2/netcode-v2-service')>(
    '../netcode-v2/netcode-v2-service',
  )
  return {
    ...actual,
    checkSessionsAlive: vi.fn(),
    loadConfigFromEnv: vi.fn(),
  }
})

const p1 = makeSbUserId(1)
const p2 = makeSbUserId(2)
const p3 = makeSbUserId(3)
const humans = [p1, p2]

/**
 * Raw evidence where each listed player holds their own BW slot with the given victory state, no
 * alliances, and everyone still connected. Every player's derived verdict is the state given.
 */
function rawEvidence(
  players: ReadonlyArray<[SbUserId, AssignedRaceChar, GameClientResult]>,
): StoredRawGameResults {
  return {
    version: 2,
    time: 60_000,
    players: players.map(([userId, race, victoryState], i) => ({
      userId,
      bwPlayerId: i,
      stormId: i,
      race,
      victoryState,
      alliances: Array.from({ length: 8 }, () => GameClientAllianceState.Unallied),
    })),
    netPlayers: players.map((_, i) => ({ stormId: i, wasDropped: false, hasQuit: false })),
    localPlayerLoseType: null,
  }
}

/** A stored raw report of `rawEvidence`. */
function rawStoredReport(
  reporter: SbUserId,
  players: ReadonlyArray<[SbUserId, AssignedRaceChar, GameClientResult]>,
): StoredResultReport {
  return { kind: 'raw', reporter, raw: rawEvidence(players) }
}

function matchmakingConfig(
  teams: GameConfigPlayer[][],
  overrides: Partial<MatchmakingGameConfig> = {},
): MatchmakingGameConfig {
  return {
    gameSource: GameSource.Matchmaking,
    gameSourceExtra: { type: MatchmakingType.Match1v1 },
    gameType: GameType.OneVsOne,
    gameSubType: 0,
    teams,
    ...overrides,
  }
}

function lobbyConfig(overrides: Partial<LobbyGameConfig> = {}): LobbyGameConfig {
  return {
    gameSource: GameSource.Lobby,
    gameType: GameType.Melee,
    gameSubType: 0,
    teams: DEFAULT_TEAMS,
    ...overrides,
  }
}

const DEFAULT_TEAMS: GameConfigPlayer[][] = [
  [{ id: p1, race: 't', isComputer: false }],
  [{ id: p2, race: 'z', isComputer: false }],
]

describe('games/game-result-service/getValidationTeams', () => {
  test('validates teams for a matchmaking config without lockedAlliances (legacy record)', () => {
    const config = matchmakingConfig(DEFAULT_TEAMS)
    expect(config.lockedAlliances).toBeUndefined()

    expect(getValidationTeams(config, humans)).toEqual([[p1], [p2]])
  })

  test('validates teams for a matchmaking config with lockedAlliances explicitly true', () => {
    const config = matchmakingConfig(DEFAULT_TEAMS, { lockedAlliances: true })

    expect(getValidationTeams(config, humans)).toEqual([[p1], [p2]])
  })

  test('validates teams for a lobby config with lockedAlliances: true', () => {
    const config = lobbyConfig({ lockedAlliances: true })

    expect(getValidationTeams(config, humans)).toEqual([[p1], [p2]])
  })

  test('does not validate teams for a lobby config without lockedAlliances', () => {
    const config = lobbyConfig()
    expect(config.lockedAlliances).toBeUndefined()

    expect(getValidationTeams(config, humans)).toBe(null)
  })

  test('does not validate teams for a lobby config with lockedAlliances: false', () => {
    const config = lobbyConfig({ lockedAlliances: false })

    expect(getValidationTeams(config, humans)).toBe(null)
  })

  test('does not validate teams for a UMS lobby config, even with lockedAlliances: true', () => {
    const config = lobbyConfig({ gameType: GameType.UseMapSettings, lockedAlliances: true })

    expect(getValidationTeams(config, humans)).toBe(null)
  })

  test('falls back to one-player teams for a locked-alliance FFA melee with no determinable teams', () => {
    const config = matchmakingConfig([
      [
        { id: p1, race: 't', isComputer: false },
        { id: p2, race: 'z', isComputer: false },
        { id: p3, race: 'p', isComputer: false },
      ],
    ])

    expect(getValidationTeams(config, [p1, p2, p3])).toEqual([[p1], [p2], [p3]])
  })
})

describe('games/game-result-service/usedNetcodeV2', () => {
  test('is false for a config without useNetcodeV2 set (legacy record)', () => {
    const config = matchmakingConfig(DEFAULT_TEAMS)
    expect(config.useNetcodeV2).toBeUndefined()

    expect(usedNetcodeV2(config)).toBe(false)
  })

  test('is true for a config with useNetcodeV2 explicitly true', () => {
    const config = matchmakingConfig(DEFAULT_TEAMS, { useNetcodeV2: true })

    expect(usedNetcodeV2(config)).toBe(true)
  })

  test('is false for a config with useNetcodeV2 explicitly false', () => {
    const config = matchmakingConfig(DEFAULT_TEAMS, { useNetcodeV2: false })

    expect(usedNetcodeV2(config)).toBe(false)
  })
})

describe('games/game-result-service/isResultsExempt', () => {
  test('is false for a config without resultsExempt set (legacy record)', () => {
    const config = lobbyConfig()
    expect(config.resultsExempt).toBeUndefined()

    expect(isResultsExempt(config)).toBe(false)
  })

  test('is true for a config with resultsExempt explicitly true', () => {
    const config = lobbyConfig({ resultsExempt: true })

    expect(isResultsExempt(config)).toBe(true)
  })

  test('is false for a config with resultsExempt explicitly false', () => {
    const config = lobbyConfig({ resultsExempt: false })

    expect(isResultsExempt(config)).toBe(false)
  })
})

describe('games/game-result-service/haveAllRequiredReportersReported', () => {
  test('does NOT consider a 2v2 matchmaking game fully reported when a diverged player reported but a real (non-diverged) reporter is still missing', () => {
    // Regression test for the "count vs identity" bug: p4 is diverged, and its report alone used to
    // be able to satisfy the gate on p3's behalf (both being non-null reports, count-wise), even
    // though p3 (a required, non-diverged reporter) never reported anything.
    const p4 = makeSbUserId(4)
    const allHumans = [p1, p2, p3, p4]
    const diverged = new Set([p4])
    // p1, p2, and p4 (the diverged player) have reported; p3 (required, non-diverged) has not.
    const reported = new Set([p1, p2, p4])

    expect(haveAllRequiredReportersReported(allHumans, diverged, reported)).toBe(false)
  })

  test('considers the game fully reported once the missing non-diverged reporter (p3) reports', () => {
    const p4 = makeSbUserId(4)
    const allHumans = [p1, p2, p3, p4]
    const diverged = new Set([p4])
    // Now p3 has also reported; the diverged player p4 still isn't required.
    const reported = new Set([p1, p2, p3])

    expect(haveAllRequiredReportersReported(allHumans, diverged, reported)).toBe(true)
  })

  test('does not require a diverged player to report at all', () => {
    const p4 = makeSbUserId(4)
    const allHumans = [p1, p2, p3, p4]
    const diverged = new Set([p4])
    const reported = new Set([p1, p2, p3])

    expect(haveAllRequiredReportersReported(allHumans, diverged, reported)).toBe(true)
  })

  test('requires every human when there are no diverged players', () => {
    expect(haveAllRequiredReportersReported([p1, p2], new Set(), new Set([p1]))).toBe(false)
    expect(haveAllRequiredReportersReported([p1, p2], new Set(), new Set([p1, p2]))).toBe(true)
  })
})

describe('games/game-result-service/GameResultService#maybeScheduleKnownCompleteReconcile', () => {
  const GAME_ID = 'game-1'

  let clock: FakeClock
  let service: GameResultService
  let maybeReconcileResults: ReturnType<typeof vi.spyOn>
  let publishReconciledGame: ReturnType<typeof vi.spyOn>

  function makeGameRecord(overrides: Partial<GameRecord> = {}): GameRecord {
    return {
      id: GAME_ID,
      startTime: new Date(0),
      mapId: makeSbMapId('1'),
      config: matchmakingConfig(DEFAULT_TEAMS, { useNetcodeV2: true }),
      disputable: false,
      disputeRequested: false,
      disputeReviewed: false,
      gameLength: null,
      results: null,
      selectedMatchup: null,
      assignedMatchup: null,
      manuallyResolved: false,
      ...overrides,
    }
  }

  beforeEach(() => {
    vi.clearAllMocks()

    clock = new FakeClock()
    clock.setCurrentTime(1_000_000)

    service = new GameResultService(
      { on: vi.fn() } as any,
      { publish: vi.fn() } as any,
      { publish: vi.fn() } as any,
      { scheduleJob: vi.fn(), scheduleImmediateJob: vi.fn(), unscheduleJob: vi.fn() } as any,
      {} as any,
      clock,
      {} as any,
      new GameLifecycleEvents(new FakeClock()),
      titleProgressService as any,
    )

    // `maybeReconcileResults` and `publishReconciledGame` are exercised by their own tests
    // elsewhere; here we only care that this method calls them (via `forceReconcileGame`) at the
    // right time with the right arguments, so we stub their bodies out.
    maybeReconcileResults = vi
      .spyOn(service as any, 'maybeReconcileResults')
      .mockResolvedValue(true)
    publishReconciledGame = vi
      .spyOn(service as any, 'publishReconciledGame')
      .mockResolvedValue(undefined)
  })

  test('force-reconciles immediately once every human is accounted for', async () => {
    const gameRecord = makeGameRecord()
    asMockedFunction(getGameRecord).mockResolvedValue(gameRecord)
    asMockedFunction(areAllHumansAccountedFor).mockResolvedValue(true)

    await service.maybeScheduleKnownCompleteReconcile(GAME_ID)

    expect(maybeReconcileResults).toHaveBeenCalledWith(gameRecord, true)
    expect(publishReconciledGame).toHaveBeenCalledWith(GAME_ID)
  })

  test('each call that passes the gate force-reconciles again — no dedup/delay to skip', async () => {
    const gameRecord = makeGameRecord()
    asMockedFunction(getGameRecord).mockResolvedValue(gameRecord)
    asMockedFunction(areAllHumansAccountedFor).mockResolvedValue(true)

    await service.maybeScheduleKnownCompleteReconcile(GAME_ID)
    expect(maybeReconcileResults).toHaveBeenCalledTimes(1)

    await service.maybeScheduleKnownCompleteReconcile(GAME_ID)
    expect(maybeReconcileResults).toHaveBeenCalledTimes(2)
  })

  test('no-ops for a game whose config never used netcode v2', async () => {
    const gameRecord = makeGameRecord({ config: matchmakingConfig(DEFAULT_TEAMS) })
    asMockedFunction(getGameRecord).mockResolvedValue(gameRecord)

    await service.maybeScheduleKnownCompleteReconcile(GAME_ID)

    expect(areAllHumansAccountedFor).not.toHaveBeenCalled()
    expect(maybeReconcileResults).not.toHaveBeenCalled()
  })

  test('no-ops for a results-exempt game (contains computer players)', async () => {
    const gameRecord = makeGameRecord({
      config: matchmakingConfig(DEFAULT_TEAMS, { useNetcodeV2: true, resultsExempt: true }),
    })
    asMockedFunction(getGameRecord).mockResolvedValue(gameRecord)

    await service.maybeScheduleKnownCompleteReconcile(GAME_ID)

    expect(areAllHumansAccountedFor).not.toHaveBeenCalled()
    expect(maybeReconcileResults).not.toHaveBeenCalled()
  })

  test('no-ops for a game that already has reconciled results', async () => {
    const gameRecord = makeGameRecord({ results: [] })
    asMockedFunction(getGameRecord).mockResolvedValue(gameRecord)

    await service.maybeScheduleKnownCompleteReconcile(GAME_ID)

    expect(areAllHumansAccountedFor).not.toHaveBeenCalled()
    expect(maybeReconcileResults).not.toHaveBeenCalled()
  })

  test('no-ops when some human still has neither a report nor a departure', async () => {
    const gameRecord = makeGameRecord()
    asMockedFunction(getGameRecord).mockResolvedValue(gameRecord)
    asMockedFunction(areAllHumansAccountedFor).mockResolvedValue(false)

    await service.maybeScheduleKnownCompleteReconcile(GAME_ID)

    expect(maybeReconcileResults).not.toHaveBeenCalled()
  })

  test('resolves quietly (never throws) when the game cannot be found', async () => {
    asMockedFunction(getGameRecord).mockResolvedValue(undefined)

    await expect(service.maybeScheduleKnownCompleteReconcile(GAME_ID)).resolves.toBeUndefined()
    expect(maybeReconcileResults).not.toHaveBeenCalled()
  })

  test('resolves quietly (never throws) when checking eligibility fails unexpectedly', async () => {
    const gameRecord = makeGameRecord()
    asMockedFunction(getGameRecord).mockResolvedValue(gameRecord)
    asMockedFunction(areAllHumansAccountedFor).mockRejectedValue(new Error('db exploded'))

    await expect(service.maybeScheduleKnownCompleteReconcile(GAME_ID)).resolves.toBeUndefined()
    expect(maybeReconcileResults).not.toHaveBeenCalled()
  })
})

describe('games/game-result-service/GameResultService#forceReconcileGame', () => {
  const GAME_ID = 'game-1'

  let clock: FakeClock
  let service: GameResultService
  let gameLifecycleEvents: GameLifecycleEvents
  let maybeReconcileResults: ReturnType<typeof vi.spyOn>
  let publishReconciledGame: ReturnType<typeof vi.spyOn>

  function makeGameRecord(overrides: Partial<GameRecord> = {}): GameRecord {
    return {
      id: GAME_ID,
      startTime: new Date(0),
      mapId: makeSbMapId('1'),
      config: matchmakingConfig(DEFAULT_TEAMS, { useNetcodeV2: true }),
      disputable: false,
      disputeRequested: false,
      disputeReviewed: false,
      gameLength: null,
      results: null,
      selectedMatchup: null,
      assignedMatchup: null,
      manuallyResolved: false,
      ...overrides,
    }
  }

  beforeEach(() => {
    vi.clearAllMocks()

    clock = new FakeClock()
    clock.setCurrentTime(1_000_000)

    gameLifecycleEvents = new GameLifecycleEvents(new FakeClock())
    service = new GameResultService(
      { on: vi.fn() } as any,
      { publish: vi.fn() } as any,
      { publish: vi.fn() } as any,
      { scheduleJob: vi.fn(), scheduleImmediateJob: vi.fn(), unscheduleJob: vi.fn() } as any,
      {} as any,
      clock,
      {} as any,
      gameLifecycleEvents,
      titleProgressService as any,
    )

    maybeReconcileResults = vi.spyOn(service as any, 'maybeReconcileResults')
    publishReconciledGame = vi
      .spyOn(service as any, 'publishReconciledGame')
      .mockResolvedValue(undefined)
  })

  test('force-reconciles and publishes when reconciliation commits, emitting gameEnded once', async () => {
    const gameRecord = makeGameRecord()
    asMockedFunction(getGameRecord).mockResolvedValue(gameRecord)
    maybeReconcileResults.mockResolvedValue(true)
    const listener = vi.fn()
    gameLifecycleEvents.on('gameEnded', listener)

    await service.forceReconcileGame(GAME_ID)

    expect(maybeReconcileResults).toHaveBeenCalledWith(gameRecord, true)
    expect(publishReconciledGame).toHaveBeenCalledWith(GAME_ID)
    expect(listener).toHaveBeenCalledTimes(1)
    expect(listener).toHaveBeenCalledWith({ gameId: GAME_ID })
  })

  test('does not publish when reconciliation does not commit', async () => {
    const gameRecord = makeGameRecord()
    asMockedFunction(getGameRecord).mockResolvedValue(gameRecord)
    maybeReconcileResults.mockResolvedValue(false)

    await service.forceReconcileGame(GAME_ID)

    expect(publishReconciledGame).not.toHaveBeenCalled()
  })

  test('no-ops for a results-exempt game (contains computer players), still emitting gameEnded', async () => {
    const gameRecord = makeGameRecord({
      config: matchmakingConfig(DEFAULT_TEAMS, { resultsExempt: true }),
    })
    asMockedFunction(getGameRecord).mockResolvedValue(gameRecord)
    const listener = vi.fn()
    gameLifecycleEvents.on('gameEnded', listener)

    await service.forceReconcileGame(GAME_ID)

    expect(maybeReconcileResults).not.toHaveBeenCalled()
    expect(publishReconciledGame).not.toHaveBeenCalled()
    expect(listener).toHaveBeenCalledWith({ gameId: GAME_ID })
  })

  test('resolves quietly (never throws) when the game cannot be found, still emitting gameEnded', async () => {
    asMockedFunction(getGameRecord).mockResolvedValue(undefined)
    const listener = vi.fn()
    gameLifecycleEvents.on('gameEnded', listener)

    await expect(service.forceReconcileGame(GAME_ID)).resolves.toBeUndefined()
    expect(publishReconciledGame).not.toHaveBeenCalled()
    // The emit happens before the game lookup, so a missing game still signals the end of it.
    expect(listener).toHaveBeenCalledWith({ gameId: GAME_ID })
  })

  test('resolves quietly (never throws) when reconciliation fails unexpectedly', async () => {
    const gameRecord = makeGameRecord()
    asMockedFunction(getGameRecord).mockResolvedValue(gameRecord)
    maybeReconcileResults.mockRejectedValue(new Error('db exploded'))

    await expect(service.forceReconcileGame(GAME_ID)).resolves.toBeUndefined()
    expect(publishReconciledGame).not.toHaveBeenCalled()
  })
})

describe('games/game-result-service/GameResultService#submitGameResults', () => {
  const GAME_ID = 'game-submit-1'

  let clock: FakeClock
  let service: GameResultService
  let gameLifecycleEvents: GameLifecycleEvents
  let loggerStub: { info: ReturnType<typeof vi.fn>; error: ReturnType<typeof vi.fn> }

  function makeGameRecord(overrides: Partial<GameRecord> = {}): GameRecord {
    return {
      id: GAME_ID,
      startTime: new Date(0),
      mapId: makeSbMapId('1'),
      config: matchmakingConfig(DEFAULT_TEAMS),
      disputable: false,
      disputeRequested: false,
      disputeReviewed: false,
      gameLength: null,
      results: null,
      selectedMatchup: null,
      assignedMatchup: null,
      manuallyResolved: false,
      ...overrides,
    }
  }

  function makeReport(): RawGameResultsReport {
    return {
      userId: p1,
      resultCode: 'abc123abc123',
      ...rawEvidence([
        [p1, 't', GameClientResult.Victory],
        [p2, 'z', GameClientResult.Defeat],
      ]),
    }
  }

  beforeEach(() => {
    vi.clearAllMocks()

    clock = new FakeClock()
    clock.setCurrentTime(1_000_000)

    gameLifecycleEvents = new GameLifecycleEvents(new FakeClock())
    service = new GameResultService(
      { on: vi.fn() } as any,
      { publish: vi.fn() } as any,
      { publish: vi.fn() } as any,
      { scheduleJob: vi.fn(), scheduleImmediateJob: vi.fn(), unscheduleJob: vi.fn() } as any,
      {} as any,
      clock,
      {} as any,
      gameLifecycleEvents,
      titleProgressService as any,
    )

    // The reconcile/publish chain this kicks off fire-and-forget is exercised by
    // `#maybeReconcileResults`'s own tests; here we only care that a stored report signals the
    // reporter's own end, so stub the chain out to a no-op.
    vi.spyOn(service as any, 'maybeReconcileResults').mockResolvedValue(false)
    vi.spyOn(service as any, 'publishReconciledGame').mockResolvedValue(undefined)

    loggerStub = { info: vi.fn(), error: vi.fn() }

    asMockedFunction(getGameRecord).mockResolvedValue(makeGameRecord())
  })

  test('emits userGameEnded exactly once once the report is stored', async () => {
    asMockedFunction(getUserGameRecord).mockResolvedValue({
      userId: p1,
      gameId: GAME_ID,
      resultCode: 'abc123abc123',
      reportedResults: null,
    } as any)
    asMockedFunction(setReportedResults).mockResolvedValue(true)
    const listener = vi.fn()
    gameLifecycleEvents.on('userGameEnded', listener)

    await service.submitGameResults({
      gameId: GAME_ID,
      report: makeReport(),
      logger: loggerStub as any,
    })

    expect(listener).toHaveBeenCalledTimes(1)
    expect(listener).toHaveBeenCalledWith({ gameId: GAME_ID, userId: p1 })
  })

  test('stores what made the client leave the game along with its report', async () => {
    asMockedFunction(getUserGameRecord).mockResolvedValue({
      userId: p1,
      gameId: GAME_ID,
      resultCode: 'abc123abc123',
      reportedResults: null,
    } as any)
    asMockedFunction(setReportedResults).mockResolvedValue(true)

    await service.submitGameResults({
      gameId: GAME_ID,
      report: { ...makeReport(), endCause: 'graphicsDeviceLost' },
      logger: loggerStub as any,
    })

    expect(setReportedResults).toHaveBeenCalledWith(
      expect.objectContaining({
        reportedResults: expect.objectContaining({ endCause: 'graphicsDeviceLost' }),
      }),
    )
  })

  test('throws AlreadyReported and emits nothing for a record that already has reported results', async () => {
    asMockedFunction(getUserGameRecord).mockResolvedValue({
      userId: p1,
      gameId: GAME_ID,
      resultCode: 'abc123abc123',
      reportedResults: { userId: p1 },
    } as any)
    const listener = vi.fn()
    gameLifecycleEvents.on('userGameEnded', listener)

    await expect(
      service.submitGameResults({
        gameId: GAME_ID,
        report: makeReport(),
        logger: loggerStub as any,
      }),
    ).rejects.toMatchObject({ code: GameResultErrorCode.AlreadyReported })
    expect(setReportedResults).not.toHaveBeenCalled()
    expect(listener).not.toHaveBeenCalled()
  })

  test('throws AlreadyReported and emits nothing when a concurrent duplicate report wins the write', async () => {
    asMockedFunction(getUserGameRecord).mockResolvedValue({
      userId: p1,
      gameId: GAME_ID,
      resultCode: 'abc123abc123',
      reportedResults: null,
    } as any)
    asMockedFunction(setReportedResults).mockResolvedValue(false)
    const listener = vi.fn()
    gameLifecycleEvents.on('userGameEnded', listener)

    await expect(
      service.submitGameResults({
        gameId: GAME_ID,
        report: makeReport(),
        logger: loggerStub as any,
      }),
    ).rejects.toMatchObject({ code: GameResultErrorCode.AlreadyReported })
    expect(listener).not.toHaveBeenCalled()
  })

  test('throws NotFound and emits nothing for a resultCode that does not match the stored record', async () => {
    asMockedFunction(getUserGameRecord).mockResolvedValue({
      userId: p1,
      gameId: GAME_ID,
      resultCode: 'a-different-code',
      reportedResults: null,
    } as any)
    const listener = vi.fn()
    gameLifecycleEvents.on('userGameEnded', listener)

    await expect(
      service.submitGameResults({
        gameId: GAME_ID,
        report: makeReport(),
        logger: loggerStub as any,
      }),
    ).rejects.toMatchObject({ code: GameResultErrorCode.NotFound })
    expect(setReportedResults).not.toHaveBeenCalled()
    expect(listener).not.toHaveBeenCalled()
  })
})

describe('games/game-result-service/GameResultService periodic sweep — netcode-v2 liveness probe', () => {
  const GAME_ID_ALIVE = 'game-alive'
  const GAME_ID_GONE = 'game-gone'

  const FAKE_CONFIG = {
    coordinatorUrl: 'http://coordinator.example',
    tenant: 'sb-dev',
    relayServerName: 'localhost',
    rollback: false,
    periodicEvidence: false,
  }

  let clock: FakeClock
  let service: GameResultService
  let forceReconcileGame: ReturnType<typeof vi.spyOn>
  let sweepCallback: () => Promise<void>

  beforeEach(() => {
    vi.clearAllMocks()

    clock = new FakeClock()
    clock.setCurrentTime(1_000_000)

    // The sweep also runs the legacy/known-complete loops before the probe; stub them out to
    // empty so this block only exercises the probe's own behavior.
    asMockedFunction(findUnreconciledGames).mockResolvedValue([])
    asMockedFunction(findFullyReportedUnreconciledGames).mockResolvedValue([])
    asMockedFunction(findKnownCompleteUnreconciledGames).mockResolvedValue([])
    asMockedFunction(findUnreconciledV2GamesForProbe).mockResolvedValue([])

    const jobScheduler = {
      scheduleJob: vi.fn(
        (_name: string, _start: Date, _interval: number, cb: () => Promise<void>) => {
          sweepCallback = cb
        },
      ),
      unscheduleJob: vi.fn(),
    }

    service = new GameResultService(
      { on: vi.fn() } as any,
      { publish: vi.fn() } as any,
      { publish: vi.fn() } as any,
      jobScheduler as any,
      {} as any,
      clock,
      {} as any,
      new GameLifecycleEvents(new FakeClock()),
      titleProgressService as any,
    )

    forceReconcileGame = vi.spyOn(service, 'forceReconcileGame').mockResolvedValue(undefined)
  })

  test('skips the probe entirely when netcode v2 is not configured', async () => {
    asMockedFunction(loadConfigFromEnv).mockReturnValue(undefined)

    await sweepCallback()

    expect(findUnreconciledV2GamesForProbe).not.toHaveBeenCalled()
    expect(checkSessionsAlive).not.toHaveBeenCalled()
  })

  test('does not call the coordinator when there are no probe candidates', async () => {
    asMockedFunction(loadConfigFromEnv).mockReturnValue(FAKE_CONFIG)
    asMockedFunction(findUnreconciledV2GamesForProbe).mockResolvedValue([])

    await sweepCallback()

    expect(checkSessionsAlive).not.toHaveBeenCalled()
    expect(forceReconcileGame).not.toHaveBeenCalled()
  })

  test('force-reconciles games whose session is gone/unknown, skips ones still alive', async () => {
    asMockedFunction(loadConfigFromEnv).mockReturnValue(FAKE_CONFIG)
    asMockedFunction(findUnreconciledV2GamesForProbe).mockResolvedValue([
      { gameId: GAME_ID_ALIVE, session: 1 },
      { gameId: GAME_ID_GONE, session: 2 },
    ])
    asMockedFunction(checkSessionsAlive).mockResolvedValue(new Set([1]))

    await sweepCallback()

    expect(checkSessionsAlive).toHaveBeenCalledWith([1, 2])
    expect(forceReconcileGame).toHaveBeenCalledTimes(1)
    expect(forceReconcileGame).toHaveBeenCalledWith(GAME_ID_GONE)
  })

  test('logs and continues (does not throw) if the coordinator liveness check fails', async () => {
    asMockedFunction(loadConfigFromEnv).mockReturnValue(FAKE_CONFIG)
    asMockedFunction(findUnreconciledV2GamesForProbe).mockResolvedValue([
      { gameId: GAME_ID_GONE, session: 2 },
    ])
    asMockedFunction(checkSessionsAlive).mockRejectedValue(new Error('coordinator down'))

    await expect(sweepCallback()).resolves.toBeUndefined()
    expect(forceReconcileGame).not.toHaveBeenCalled()
  })
})

describe('SUBMIT_GAME_RESULTS_REQUEST_SCHEMA', () => {
  const rawReport = (netPlayerCount: number) => ({
    version: 2,
    userId: makeSbUserId(1),
    resultCode: 'abc123',
    time: 60_000,
    players: [
      {
        userId: makeSbUserId(1),
        bwPlayerId: 0,
        // Players share the storm id space with observers, so a player's storm id can exceed 7
        stormId: 8,
        race: 'z',
        victoryState: 3,
        alliances: [1, 0, 0, 0, 0, 0, 0, 0],
      },
    ],
    netPlayers: Array.from({ length: netPlayerCount }, (_, stormId) => ({
      stormId,
      wasDropped: false,
      hasQuit: stormId > 0,
    })),
    localPlayerLoseType: null,
  })

  test('accepts a report covering the full 12-slot storm id space', () => {
    const { error } = SUBMIT_GAME_RESULTS_REQUEST_SCHEMA.validate(rawReport(12))
    expect(error).toBeUndefined()
  })

  test('rejects more net player rows than the storm id space holds', () => {
    const { error } = SUBMIT_GAME_RESULTS_REQUEST_SCHEMA.validate(rawReport(13))
    expect(error).toBeDefined()
  })

  test('accepts what ended the game for the client, if it is a known cause', () => {
    const validate = (endCause: string) =>
      SUBMIT_GAME_RESULTS_REQUEST_SCHEMA.validate({ ...rawReport(12), endCause })
    expect(validate('graphicsDeviceLost').error).toBeUndefined()
    expect(validate('boredom').error).toBeDefined()
  })

  test('rejects a digested report of per-player verdicts', () => {
    const { error } = SUBMIT_GAME_RESULTS_REQUEST_SCHEMA.validate({
      userId: makeSbUserId(1),
      resultCode: 'abc123',
      time: 60_000,
      playerResults: [[makeSbUserId(1), { result: GameClientResult.Victory, race: 'z', apm: 100 }]],
    })
    expect(error).toBeDefined()
  })
})

describe('games/game-result-service/GameResultService#maybeReconcileResults', () => {
  const GAME_ID = 'game-reconcile-1'

  let clock: FakeClock
  let service: GameResultService

  function makeLobbyGameRecord(): GameRecord {
    return {
      id: GAME_ID,
      startTime: new Date(0),
      mapId: makeSbMapId('1'),
      config: lobbyConfig({ lockedAlliances: true }),
      disputable: false,
      disputeRequested: false,
      disputeReviewed: false,
      gameLength: null,
      results: null,
      selectedMatchup: null,
      assignedMatchup: null,
      manuallyResolved: false,
    }
  }

  function report(reporter: SbUserId): StoredResultReport {
    return rawStoredReport(reporter, [
      [p1, 't', GameClientResult.Victory],
      [p2, 'z', GameClientResult.Defeat],
    ])
  }

  beforeEach(() => {
    vi.clearAllMocks()

    clock = new FakeClock()
    clock.setCurrentTime(1_000_000)

    service = new GameResultService(
      { on: vi.fn() } as any,
      { publish: vi.fn() } as any,
      { publish: vi.fn() } as any,
      { scheduleJob: vi.fn(), scheduleImmediateJob: vi.fn(), unscheduleJob: vi.fn() } as any,
      { getSeasonForDate: vi.fn().mockResolvedValue([{ id: 1 }, undefined]) } as any,
      clock,
      {} as any,
      new GameLifecycleEvents(new FakeClock()),
      titleProgressService as any,
    )
  })

  test('a stale snapshot cannot re-apply result side effects after a reconcile committed', async () => {
    // Simulates the DB state the games row lock serializes on: the first committed reconcile
    // flips it, and every later lock-and-check observes the committed value.
    let reconciledInDb = false
    asMockedFunction(lockGameAndCheckUnavailableForReconciliation).mockImplementation(
      async () => reconciledInDb,
    )
    asMockedFunction(setReconciledResult).mockImplementation(async () => {
      reconciledInDb = true
    })
    asMockedFunction(getCurrentReportedResults).mockResolvedValue([report(p1), report(p2)])
    asMockedFunction(getDesyncEventsForGame).mockResolvedValue([])
    asMockedFunction(setUserReconciledResult).mockResolvedValue(undefined as any)
    asMockedFunction(incrementUserStatsCount).mockResolvedValue(undefined as any)

    // Two triggers (e.g. a result submission's fire-and-forget reconcile and the relay's
    // known-complete force-reconcile) each capture an unreconciled snapshot before either
    // transaction commits.
    const staleRecord = makeLobbyGameRecord()

    const first = await (service as any).maybeReconcileResults(staleRecord)
    expect(first).toBe(true)
    const statsCallsAfterFirst = asMockedFunction(incrementUserStatsCount).mock.calls.length
    expect(statsCallsAfterFirst).toBeGreaterThan(0)

    const second = await (service as any).maybeReconcileResults(staleRecord)
    expect(second).toBe(false)
    expect(asMockedFunction(incrementUserStatsCount).mock.calls.length).toBe(statsCallsAfterFirst)
  })

  test('refuses to reconcile from a digested report', async () => {
    asMockedFunction(getCurrentReportedResults).mockResolvedValue([
      report(p1),
      {
        kind: 'legacy',
        reporter: p2,
        time: 60_000,
        playerResults: [
          [p1, { result: GameClientResult.Defeat, race: 't', apm: 100 }],
          [p2, { result: GameClientResult.Victory, race: 'z', apm: 100 }],
        ],
      },
    ])
    asMockedFunction(getDesyncEventsForGame).mockResolvedValue([])
    asMockedFunction(lockGameAndCheckUnavailableForReconciliation).mockResolvedValue(false)

    await expect((service as any).maybeReconcileResults(makeLobbyGameRecord())).rejects.toThrow()
    expect(setReconciledResult).not.toHaveBeenCalled()
  })
})

describe('games/game-result-service/GameResultService lobby violations', () => {
  const GAME_ID = 'game-lobby-violation-1'
  const SEASON: MatchmakingSeason = {
    id: makeSeasonId(1),
    name: 'Season 1',
    startDate: new Date(0),
    resetMmr: true,
    divisionTableVersion: 2,
  }

  function makeGame(config = matchmakingConfig(DEFAULT_TEAMS)): GameRecord {
    return {
      id: GAME_ID,
      startTime: new Date(0),
      mapId: makeSbMapId('1'),
      config,
      disputable: false,
      disputeRequested: false,
      disputeReviewed: false,
      gameLength: null,
      results: null,
      selectedMatchup: null,
      assignedMatchup: null,
      canceledAt: new Date(1_000),
      cancellationReason: 'gameAnomaly',
      manuallyResolved: false,
    }
  }

  function makeMmr(
    userId: SbUserId,
    matchmakingType = MatchmakingType.Match1v1,
  ): MatchmakingRating {
    return {
      ...DEFAULT_MATCHMAKING_RATING,
      userId,
      matchmakingType,
      seasonId: SEASON.id,
    }
  }

  let service: GameResultService

  beforeEach(() => {
    vi.clearAllMocks()
    service = new GameResultService(
      { on: vi.fn() } as any,
      { publish: vi.fn() } as any,
      { publish: vi.fn() } as any,
      { scheduleJob: vi.fn(), scheduleImmediateJob: vi.fn(), unscheduleJob: vi.fn() } as any,
      { getSeasonForDate: vi.fn().mockResolvedValue([SEASON, undefined]) } as any,
      new FakeClock(),
      {} as any,
      new GameLifecycleEvents(new FakeClock()),
      titleProgressService as any,
    )
    vi.spyOn(service as any, 'publishReconciledGame').mockResolvedValue(undefined)
    asMockedFunction(recordGameLobbyViolation).mockResolvedValue({ inserted: true, userId: p1 })
    asMockedFunction(setReconciledResult).mockResolvedValue(undefined)
    asMockedFunction(setUserLobbyViolationResult).mockResolvedValue(undefined)
    asMockedFunction(incrementUserStatsCount).mockResolvedValue(undefined as any)
    asMockedFunction(insertMatchmakingRatingChange).mockResolvedValue(undefined as any)
    asMockedFunction(updateMatchmakingRating).mockResolvedValue(undefined as any)
    asMockedFunction(updateRankings).mockResolvedValue(undefined)
    asMockedFunction(updateLeaderboards).mockResolvedValue(undefined)
    asMockedFunction(getActiveLeaguesForUsersWithLock).mockResolvedValue(new Map())
    asMockedFunction(updateLeagueUser).mockResolvedValue(undefined as any)
  })

  test('penalizes only the 1v1 offender and leaves the opponent unknown', async () => {
    const game = makeGame()
    asMockedFunction(lockGameForLobbyViolation).mockResolvedValue({
      config: game.config,
      results: null,
      setupResolutionFinal: false,
      canceledAt: game.canceledAt!,
      cancellationReason: 'gameAnomaly',
    })
    asMockedFunction(getGameLobbyViolation).mockResolvedValue({
      gameId: GAME_ID,
      userId: p1,
      detectedAt: new Date(1_000),
      identifiers: [],
    })
    asMockedFunction(getGameRecord).mockResolvedValue(game)
    asMockedFunction(lockGameAndCheckReconciled).mockResolvedValue(false)
    asMockedFunction(getMatchmakingRatingsWithLock).mockResolvedValue([makeMmr(p1), makeMmr(p2)])

    await service.applyStagedLobbyViolationEffects(GAME_ID)
    expect(insertMatchmakingRatingChange).toHaveBeenCalledTimes(1)
    expect(insertMatchmakingRatingChange).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ userId: p1, outcome: 'loss' }),
    )
    expect(updateMatchmakingRating).toHaveBeenCalledTimes(1)
    expect(setUserLobbyViolationResult).toHaveBeenCalledWith(expect.anything(), p1, GAME_ID, 'loss')
    expect(setUserLobbyViolationResult).toHaveBeenCalledWith(
      expect.anything(),
      p2,
      GAME_ID,
      'unknown',
    )
    expect(incrementUserStatsCount).toHaveBeenCalled()
    expect(incrementUserStatsCount).toHaveBeenCalledWith(expect.anything(), p1, 't_losses')
    expect(incrementUserStatsCount).not.toHaveBeenCalledWith(
      expect.anything(),
      p2,
      expect.anything(),
    )
  })

  test('calculates against the full team roster but persists only the offender effect', async () => {
    const p4 = makeSbUserId(4)
    const teams: GameConfigPlayer[][] = [
      [
        { id: p1, race: 't', isComputer: false },
        { id: p2, race: 'z', isComputer: false },
      ],
      [
        { id: p3, race: 'p', isComputer: false },
        { id: p4, race: 'r', isComputer: false },
      ],
    ]
    const game = makeGame({
      ...matchmakingConfig(teams),
      gameSourceExtra: { type: MatchmakingType.Match2v2, parties: [] },
      gameType: GameType.TopVsBottom,
    })
    asMockedFunction(lockGameForLobbyViolation).mockResolvedValue({
      config: game.config,
      results: null,
      setupResolutionFinal: false,
      canceledAt: game.canceledAt!,
      cancellationReason: 'gameAnomaly',
    })
    asMockedFunction(getGameLobbyViolation).mockResolvedValue({
      gameId: GAME_ID,
      userId: p4,
      detectedAt: new Date(1_000),
      identifiers: [],
    })
    asMockedFunction(getGameRecord).mockResolvedValue(game)
    asMockedFunction(lockGameAndCheckReconciled).mockResolvedValue(false)
    asMockedFunction(getMatchmakingRatingsWithLock).mockResolvedValue([
      makeMmr(p1, MatchmakingType.Match2v2),
      makeMmr(p2, MatchmakingType.Match2v2),
      makeMmr(p3, MatchmakingType.Match2v2),
      makeMmr(p4, MatchmakingType.Match2v2),
    ])

    await service.applyStagedLobbyViolationEffects(GAME_ID)

    expect(getMatchmakingRatingsWithLock).toHaveBeenCalledWith(
      expect.anything(),
      [p1, p2, p3, p4],
      MatchmakingType.Match2v2,
      SEASON.id,
    )
    expect(insertMatchmakingRatingChange).toHaveBeenCalledTimes(1)
    expect(insertMatchmakingRatingChange).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ userId: p4, outcome: 'loss' }),
    )
    expect(incrementUserStatsCount).toHaveBeenCalledWith(expect.anything(), p4, 'r_losses')
    expect(incrementUserStatsCount).not.toHaveBeenCalledWith(expect.anything(), p4, 'r_p_losses')
  })

  test('does not apply effects twice when a retry observes the completed result', async () => {
    const game = makeGame()
    asMockedFunction(lockGameForLobbyViolation).mockResolvedValue({
      config: game.config,
      results: null,
      setupResolutionFinal: false,
      canceledAt: game.canceledAt!,
      cancellationReason: 'gameAnomaly',
    })
    asMockedFunction(getGameLobbyViolation).mockResolvedValue({
      gameId: GAME_ID,
      userId: p1,
      detectedAt: new Date(1_000),
      identifiers: [],
    })
    asMockedFunction(getGameRecord).mockResolvedValue(game)
    asMockedFunction(lockGameAndCheckReconciled)
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true)
    asMockedFunction(getMatchmakingRatingsWithLock).mockResolvedValue([makeMmr(p1), makeMmr(p2)])

    await service.applyStagedLobbyViolationEffects(GAME_ID)
    await service.applyStagedLobbyViolationEffects(GAME_ID)
    expect(insertMatchmakingRatingChange).toHaveBeenCalledTimes(1)
    expect(incrementUserStatsCount).toHaveBeenCalledTimes(1)
  })

  test('stages a violation with the identifiers it was given', async () => {
    const game = makeGame()
    asMockedFunction(lockGameForLobbyViolation).mockResolvedValue({
      config: game.config,
      results: null,
      setupResolutionFinal: false,
      canceledAt: null,
      cancellationReason: null,
    })

    await expect(
      service.stageLobbyViolationIntent(GAME_ID, p1, new Date(1_000), [[1, 'abcd']]),
    ).resolves.toBe(true)
    expect(recordGameLobbyViolation).toHaveBeenCalledWith(expect.anything(), {
      gameId: GAME_ID,
      userId: p1,
      detectedAt: new Date(1_000),
      identifiers: [[1, 'abcd']],
    })
  })

  test("doesn't accept staging for a player when another's violation is already recorded", async () => {
    const game = makeGame()
    asMockedFunction(lockGameForLobbyViolation).mockResolvedValue({
      config: game.config,
      results: null,
      setupResolutionFinal: false,
      canceledAt: game.canceledAt!,
      cancellationReason: 'gameAnomaly',
    })
    asMockedFunction(recordGameLobbyViolation).mockResolvedValue({ inserted: false, userId: p1 })

    await expect(service.stageLobbyViolationIntent(GAME_ID, p2, new Date(1_000), [])).resolves.toBe(
      false,
    )
    await expect(service.stageLobbyViolationIntent(GAME_ID, p1, new Date(1_000), [])).resolves.toBe(
      true,
    )
  })
})
describe('games/game-result-service/GameResultService#resolveGameManually', () => {
  const GAME_ID = 'game-manual-1'
  const ADMIN_ID = makeSbUserId(99)
  const p4 = makeSbUserId(4)

  const SEASON: MatchmakingSeason = {
    id: makeSeasonId(1),
    name: 'Season 1',
    startDate: new Date(0),
    resetMmr: true,
    divisionTableVersion: 2,
  }

  /** The stored results a disputed 1v1 leaves behind: races and APM known, outcomes not. */
  const DISPUTED_1V1_RESULTS: Array<[SbUserId, ReconciledPlayerResult]> = [
    [p1, { result: 'unknown', race: 't', apm: 120 }],
    [p2, { result: 'unknown', race: 'z', apm: 80 }],
  ]

  const TEAM_TEAMS: GameConfigPlayer[][] = [
    [
      { id: p1, race: 't', isComputer: false },
      { id: p2, race: 'z', isComputer: false },
    ],
    [
      { id: p3, race: 'p', isComputer: false },
      { id: p4, race: 't', isComputer: false },
    ],
  ]

  const DISPUTED_2V2_RESULTS: Array<[SbUserId, ReconciledPlayerResult]> = [
    [p1, { result: 'unknown', race: 't', apm: 120 }],
    [p2, { result: 'unknown', race: 'z', apm: 80 }],
    [p3, { result: 'unknown', race: 'p', apm: 200 }],
    [p4, { result: 'unknown', race: 't', apm: 90 }],
  ]

  /** A 1v1 where p1 picked random, so only the reports can say what they actually played. */
  const RANDOM_PICK_TEAMS: GameConfigPlayer[][] = [
    [{ id: p1, race: 'r', isComputer: false }],
    [{ id: p2, race: 'z', isComputer: false }],
  ]

  /** A stored (already digested) report claiming each listed player played the given race. */
  function reportWithRaces(
    reporter: SbUserId,
    races: Array<[SbUserId, AssignedRaceChar]>,
  ): StoredResultReport {
    return {
      kind: 'legacy',
      reporter,
      time: 60_000,
      playerResults: races.map(([id, race]) => [
        id,
        { result: GameClientResult.Playing, race, apm: 100 },
      ]),
    }
  }

  /** The matchup argument `setManuallyResolvedResult` was called with. */
  function resolvedMatchup() {
    return asMockedFunction(setManuallyResolvedResult).mock.calls[0][3]
  }

  /** The same claim in the raw (v2) report form, which the server digests itself. */
  function rawReportWithRaces(
    reporter: SbUserId,
    races: Array<[SbUserId, AssignedRaceChar]>,
  ): StoredResultReport {
    return {
      kind: 'raw',
      reporter,
      raw: {
        version: 2,
        time: 60_000,
        players: races.map(([id, race], i) => ({
          userId: id,
          bwPlayerId: i,
          stormId: i,
          race,
          victoryState: id === reporter ? GameClientResult.Victory : GameClientResult.Defeat,
          alliances: Array.from({ length: 8 }, () => GameClientAllianceState.Unallied),
        })),
        netPlayers: races.map((_, i) => ({ stormId: i, wasDropped: false, hasQuit: false })),
        localPlayerLoseType: null,
      },
    }
  }

  /** The per-player results `setManuallyResolvedResult` was called with. */
  function resolvedResults() {
    return asMockedFunction(setManuallyResolvedResult).mock.calls[0][2]
  }

  const LEAGUE_ID = makeLeagueId('league-1')

  function makeLeagueUser(
    userId: SbUserId,
    overrides: Partial<ActiveLeagueUser> = {},
  ): ActiveLeagueUser {
    return {
      leagueId: LEAGUE_ID,
      leagueStartAt: new Date(0),
      leagueEndAt: new Date(4 * 7 * 24 * 60 * 60 * 1000),
      userId,
      isBanned: false,
      points: 0,
      pointsConverged: false,
      wins: 0,
      losses: 0,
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

  let clock: FakeClock
  let service: GameResultService
  let getSeasonForDate: ReturnType<typeof vi.fn>
  let publishReconciledGame: ReturnType<typeof vi.spyOn>

  function makeDisputedGame(overrides: Partial<GameRecord> = {}): GameRecord {
    return {
      id: GAME_ID,
      startTime: new Date(0),
      mapId: makeSbMapId('1'),
      config: lobbyConfig({ lockedAlliances: true }),
      disputable: true,
      disputeRequested: false,
      disputeReviewed: false,
      gameLength: 60_000,
      results: DISPUTED_1V1_RESULTS,
      selectedMatchup: null,
      assignedMatchup: null,
      manuallyResolved: false,
      ...overrides,
    }
  }

  function makeMmr(
    userId: SbUserId,
    overrides: Partial<MatchmakingRating> = {},
  ): MatchmakingRating {
    return {
      ...DEFAULT_MATCHMAKING_RATING,
      userId,
      matchmakingType: MatchmakingType.Match1v1,
      seasonId: SEASON.id,
      ...overrides,
    }
  }

  const resolve = (results: Array<{ userId: SbUserId; result: 'win' | 'loss' | 'draw' }>) =>
    service.resolveGameManually({ gameId: GAME_ID, results, resolvedBy: ADMIN_ID })

  beforeEach(() => {
    vi.clearAllMocks()

    clock = new FakeClock()
    clock.setCurrentTime(1_000_000)

    getSeasonForDate = vi.fn().mockResolvedValue([SEASON, undefined])
    service = new GameResultService(
      { on: vi.fn() } as any,
      { publish: vi.fn() } as any,
      { publish: vi.fn() } as any,
      { scheduleJob: vi.fn(), scheduleImmediateJob: vi.fn(), unscheduleJob: vi.fn() } as any,
      { getSeasonForDate } as any,
      clock,
      {} as any,
      new GameLifecycleEvents(new FakeClock()),
      titleProgressService as any,
    )
    // Publishing is covered by the reconcile path's own callers; here we only care that a committed
    // resolution triggers it.
    publishReconciledGame = vi
      .spyOn(service as any, 'publishReconciledGame')
      .mockResolvedValue(undefined)

    asMockedFunction(getGameRecord).mockResolvedValue(makeDisputedGame())
    asMockedFunction(lockGameForManualResolution).mockResolvedValue({
      disputable: true,
      results: DISPUTED_1V1_RESULTS,
    })
    asMockedFunction(setManuallyResolvedResult).mockResolvedValue(undefined)
    asMockedFunction(getCurrentReportedResults).mockResolvedValue([])
    asMockedFunction(setUserReconciledResult).mockResolvedValue(undefined as any)
    asMockedFunction(incrementUserStatsCount).mockResolvedValue(undefined as any)
    asMockedFunction(getActiveLeaguesForUsersWithLock).mockResolvedValue(new Map())
    asMockedFunction(updateLeagueUser).mockResolvedValue(undefined as any)
    asMockedFunction(insertMatchmakingRatingChange).mockResolvedValue(undefined as any)
    asMockedFunction(updateMatchmakingRating).mockResolvedValue(undefined as any)
    asMockedFunction(updateRankings).mockResolvedValue(undefined)
    asMockedFunction(updateLeaderboards).mockResolvedValue(undefined)
    asMockedFunction(updateRankings).mockResolvedValue(undefined)
    asMockedFunction(updateLeaderboards).mockResolvedValue(undefined)
  })

  test('rewrites a custom game outcome, keeping each player race and apm', async () => {
    const resolved = makeDisputedGame({
      disputable: false,
      disputeReviewed: true,
      manuallyResolved: true,
    })
    asMockedFunction(getGameRecord)
      .mockResolvedValueOnce(makeDisputedGame())
      .mockResolvedValueOnce(resolved)

    const result = await resolve([
      { userId: p1, result: 'win' },
      { userId: p2, result: 'loss' },
    ])

    expect(setUserReconciledResult).toHaveBeenCalledWith(expect.anything(), p1, GAME_ID, {
      result: 'win',
      race: 't',
      apm: 120,
    })
    expect(setUserReconciledResult).toHaveBeenCalledWith(expect.anything(), p2, GAME_ID, {
      result: 'loss',
      race: 'z',
      apm: 80,
    })

    // The games row is rewritten by the manual-resolution write, not the reconcile one — so the
    // game keeps its length.
    expect(setReconciledResult).not.toHaveBeenCalled()
    expect(setManuallyResolvedResult).toHaveBeenCalledWith(
      expect.anything(),
      GAME_ID,
      new Map([
        [p1, { result: 'win', race: 't', apm: 120 }],
        [p2, { result: 'loss', race: 'z', apm: 80 }],
      ]),
      makeMatchupString('t-z'),
      ADMIN_ID,
      new Date(clock.now()),
    )

    // A custom game has no ratings at stake, but its win/loss counters (skipped while disputed) do
    // get applied now.
    for (const key of makeCountKeys('t', 't', 'win')) {
      expect(incrementUserStatsCount).toHaveBeenCalledWith(expect.anything(), p1, key)
    }
    for (const key of makeCountKeys('z', 'z', 'loss')) {
      expect(incrementUserStatsCount).toHaveBeenCalledWith(expect.anything(), p2, key)
    }
    expect(getMatchmakingRatingsWithLock).not.toHaveBeenCalled()
    expect(updateRankings).not.toHaveBeenCalled()

    expect(result.ratingsApplied).toBe(false)
    expect(result.game).toEqual(resolved)
    expect(publishReconciledGame).toHaveBeenCalledWith(GAME_ID)
  })

  test('assigns the matchup from the config when no player picked random', async () => {
    asMockedFunction(getGameRecord).mockResolvedValue(
      makeDisputedGame({
        config: lobbyConfig({ teams: TEAM_TEAMS, lockedAlliances: true }),
        results: DISPUTED_2V2_RESULTS,
      }),
    )
    asMockedFunction(lockGameForManualResolution).mockResolvedValue({
      disputable: true,
      results: DISPUTED_2V2_RESULTS,
    })

    await resolve([
      { userId: p1, result: 'win' },
      { userId: p2, result: 'win' },
      { userId: p3, result: 'loss' },
      { userId: p4, result: 'loss' },
    ])

    expect(resolvedMatchup()).toBe(makeMatchupString('pt-tz'))
    // A picked race is what the player got, so no report needs consulting for it.
    expect(getCurrentReportedResults).not.toHaveBeenCalled()
  })

  test('assigns the matchup using a random player race that every report agrees on', async () => {
    asMockedFunction(getGameRecord).mockResolvedValue(
      makeDisputedGame({
        config: lobbyConfig({ teams: RANDOM_PICK_TEAMS, lockedAlliances: true }),
      }),
    )
    asMockedFunction(getCurrentReportedResults).mockResolvedValue([
      reportWithRaces(p1, [
        [p1, 'p'],
        [p2, 'z'],
      ]),
      reportWithRaces(p2, [
        [p1, 'p'],
        [p2, 'z'],
      ]),
    ])

    await resolve([
      { userId: p1, result: 'win' },
      { userId: p2, result: 'loss' },
    ])

    expect(resolvedMatchup()).toBe(makeMatchupString('p-z'))
  })

  test('leaves the matchup unassigned when a random player is in no report at all', async () => {
    asMockedFunction(getGameRecord).mockResolvedValue(
      makeDisputedGame({
        config: lobbyConfig({ teams: RANDOM_PICK_TEAMS, lockedAlliances: true }),
      }),
    )
    asMockedFunction(getCurrentReportedResults).mockResolvedValue([
      reportWithRaces(p2, [[p2, 'z']]),
      null,
    ])

    await resolve([
      { userId: p1, result: 'win' },
      { userId: p2, result: 'loss' },
    ])

    expect(resolvedMatchup()).toBeNull()
  })

  test('leaves the matchup unassigned when reports disagree on a random player race', async () => {
    asMockedFunction(getGameRecord).mockResolvedValue(
      makeDisputedGame({
        config: lobbyConfig({ teams: RANDOM_PICK_TEAMS, lockedAlliances: true }),
      }),
    )
    asMockedFunction(getCurrentReportedResults).mockResolvedValue([
      reportWithRaces(p1, [
        [p1, 'p'],
        [p2, 'z'],
      ]),
      reportWithRaces(p2, [
        [p1, 't'],
        [p2, 'z'],
      ]),
    ])

    await resolve([
      { userId: p1, result: 'win' },
      { userId: p2, result: 'loss' },
    ])

    expect(resolvedMatchup()).toBeNull()
  })

  test('derives the matchup from raw (v2) reports the same way it does from digested ones', async () => {
    asMockedFunction(getGameRecord).mockResolvedValue(
      makeDisputedGame({
        config: lobbyConfig({ teams: RANDOM_PICK_TEAMS, lockedAlliances: true }),
      }),
    )
    asMockedFunction(getCurrentReportedResults).mockResolvedValue([
      rawReportWithRaces(p1, [
        [p1, 'p'],
        [p2, 'z'],
      ]),
      rawReportWithRaces(p2, [
        [p1, 'p'],
        [p2, 'z'],
      ]),
    ])

    await resolve([
      { userId: p1, result: 'win' },
      { userId: p2, result: 'loss' },
    ])

    expect(resolvedMatchup()).toBe(makeMatchupString('p-z'))
  })

  test('leaves the stored races alone when a race cannot be established', async () => {
    asMockedFunction(getGameRecord).mockResolvedValue(
      makeDisputedGame({
        config: lobbyConfig({ teams: RANDOM_PICK_TEAMS, lockedAlliances: true }),
      }),
    )
    // p1 picked random and appears in no report, so the race reconciliation stored for them is a
    // placeholder rather than something the reports back up.
    asMockedFunction(getCurrentReportedResults).mockResolvedValue([
      rawReportWithRaces(p2, [[p2, 'z']]),
      null,
    ])

    await resolve([
      { userId: p1, result: 'win' },
      { userId: p2, result: 'loss' },
    ])

    expect(resolvedMatchup()).toBeNull()
    expect(resolvedResults()).toEqual(
      new Map([
        [p1, { result: 'win', race: 't', apm: 120 }],
        [p2, { result: 'loss', race: 'z', apm: 80 }],
      ]),
    )
  })

  test('writes the derived races into the stored results alongside the matchup', async () => {
    // Every player picked a specific race, so the config settles all of them — but the stored
    // results claim p1 played protoss, which the config says they couldn't have.
    const storedResults: Array<[SbUserId, ReconciledPlayerResult]> = [
      [p1, { result: 'unknown', race: 'p', apm: 120 }],
      [p2, { result: 'unknown', race: 'z', apm: 80 }],
    ]
    asMockedFunction(getGameRecord).mockResolvedValue(
      makeDisputedGame({ config: lobbyConfig({ lockedAlliances: true }), results: storedResults }),
    )
    asMockedFunction(lockGameForManualResolution).mockResolvedValue({
      disputable: true,
      results: storedResults,
    })

    await resolve([
      { userId: p1, result: 'win' },
      { userId: p2, result: 'loss' },
    ])

    expect(resolvedMatchup()).toBe(makeMatchupString('t-z'))
    expect(resolvedResults()).toEqual(
      new Map([
        [p1, { result: 'win', race: 't', apm: 120 }],
        [p2, { result: 'loss', race: 'z', apm: 80 }],
      ]),
    )
    expect(setUserReconciledResult).toHaveBeenCalledWith(expect.anything(), p1, GAME_ID, {
      result: 'win',
      race: 't',
      apm: 120,
    })
  })

  test('applies rating, points and ranking changes for a 1v1 matchmaking game', async () => {
    asMockedFunction(getGameRecord).mockResolvedValue(
      makeDisputedGame({ config: matchmakingConfig(DEFAULT_TEAMS) }),
    )
    asMockedFunction(getMatchmakingRatingsWithLock).mockResolvedValue([makeMmr(p1), makeMmr(p2)])

    const result = await resolve([
      { userId: p1, result: 'win' },
      { userId: p2, result: 'loss' },
    ])

    expect(getMatchmakingRatingsWithLock).toHaveBeenCalledWith(
      expect.anything(),
      [p1, p2],
      MatchmakingType.Match1v1,
      SEASON.id,
    )

    expect(insertMatchmakingRatingChange).toHaveBeenCalledTimes(2)
    expect(insertMatchmakingRatingChange).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ userId: p1, gameId: GAME_ID, outcome: 'win' }),
    )
    expect(insertMatchmakingRatingChange).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ userId: p2, gameId: GAME_ID, outcome: 'loss' }),
    )

    const updatedRatings = asMockedFunction(updateMatchmakingRating).mock.calls.map(
      ([, mmr]) => mmr,
    )
    const winner = updatedRatings.find(mmr => mmr.userId === p1)!
    const loser = updatedRatings.find(mmr => mmr.userId === p2)!
    expect(winner.rating).toBeGreaterThan(DEFAULT_MATCHMAKING_RATING.rating)
    expect(winner.wins).toBe(1)
    expect(winner.tWins).toBe(1)
    expect(loser.rating).toBeLessThan(DEFAULT_MATCHMAKING_RATING.rating)
    expect(loser.losses).toBe(1)
    expect(loser.zLosses).toBe(1)

    expect(updateRankings).toHaveBeenCalledWith(expect.anything(), [winner, loser])
    expect(result.ratingsApplied).toBe(true)
  })

  test('dates the rating activity from the end of the game, not the resolution', async () => {
    asMockedFunction(getGameRecord).mockResolvedValue(
      makeDisputedGame({
        config: matchmakingConfig(DEFAULT_TEAMS),
        startTime: new Date(500_000),
        gameLength: 60_000,
      }),
    )
    asMockedFunction(getMatchmakingRatingsWithLock).mockResolvedValue([makeMmr(p1), makeMmr(p2)])

    await resolve([
      { userId: p1, result: 'win' },
      { userId: p2, result: 'loss' },
    ])

    const updatedRatings = asMockedFunction(updateMatchmakingRating).mock.calls.map(
      ([, mmr]) => mmr,
    )
    expect(updatedRatings).toHaveLength(2)
    for (const mmr of updatedRatings) {
      expect(mmr.lastPlayedDate).toEqual(new Date(560_000))
    }

    // The rating itself genuinely changes when the game is resolved, so the change stays dated
    // from the resolution.
    expect(insertMatchmakingRatingChange).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ userId: p1, changeDate: new Date(clock.now()) }),
    )
  })

  test('keeps a rating activity date that is already newer than the resolved game', async () => {
    asMockedFunction(getGameRecord).mockResolvedValue(
      makeDisputedGame({
        config: matchmakingConfig(DEFAULT_TEAMS),
        startTime: new Date(500_000),
        gameLength: 60_000,
      }),
    )
    asMockedFunction(getMatchmakingRatingsWithLock).mockResolvedValue([
      makeMmr(p1, { lastPlayedDate: new Date(900_000) }),
      makeMmr(p2),
    ])

    await resolve([
      { userId: p1, result: 'win' },
      { userId: p2, result: 'loss' },
    ])

    const updatedRatings = asMockedFunction(updateMatchmakingRating).mock.calls.map(
      ([, mmr]) => mmr,
    )
    expect(updatedRatings.find(mmr => mmr.userId === p1)!.lastPlayedDate).toEqual(new Date(900_000))
    expect(updatedRatings.find(mmr => mmr.userId === p2)!.lastPlayedDate).toEqual(new Date(560_000))
  })

  test('clamps an activity date that a reported game length would push into the future', async () => {
    asMockedFunction(getGameRecord).mockResolvedValue(
      makeDisputedGame({
        config: matchmakingConfig(DEFAULT_TEAMS),
        startTime: new Date(500_000),
        // A client-reported length that would end the game long after it was resolved.
        gameLength: 1_000_000_000,
      }),
    )
    asMockedFunction(getMatchmakingRatingsWithLock).mockResolvedValue([makeMmr(p1), makeMmr(p2)])

    await resolve([
      { userId: p1, result: 'win' },
      { userId: p2, result: 'loss' },
    ])

    const updatedRatings = asMockedFunction(updateMatchmakingRating).mock.calls.map(
      ([, mmr]) => mmr,
    )
    expect(updatedRatings).toHaveLength(2)
    for (const mmr of updatedRatings) {
      expect(mmr.lastPlayedDate).toEqual(new Date(clock.now()))
    }
  })

  test('dates the rating activity from the game start when the length is unknown', async () => {
    asMockedFunction(getGameRecord).mockResolvedValue(
      makeDisputedGame({
        config: matchmakingConfig(DEFAULT_TEAMS),
        startTime: new Date(500_000),
        gameLength: null,
      }),
    )
    asMockedFunction(getMatchmakingRatingsWithLock).mockResolvedValue([makeMmr(p1), makeMmr(p2)])

    await resolve([
      { userId: p1, result: 'win' },
      { userId: p2, result: 'loss' },
    ])

    const updatedRatings = asMockedFunction(updateMatchmakingRating).mock.calls.map(
      ([, mmr]) => mmr,
    )
    expect(updatedRatings).toHaveLength(2)
    for (const mmr of updatedRatings) {
      expect(mmr.lastPlayedDate).toEqual(new Date(500_000))
    }
  })

  test('dates league activity from the end of the game, including a never-played membership', async () => {
    asMockedFunction(getGameRecord).mockResolvedValue(
      makeDisputedGame({
        config: matchmakingConfig(DEFAULT_TEAMS),
        startTime: new Date(500_000),
        gameLength: 60_000,
      }),
    )
    asMockedFunction(getMatchmakingRatingsWithLock).mockResolvedValue([makeMmr(p1), makeMmr(p2)])
    asMockedFunction(getActiveLeaguesForUsersWithLock).mockResolvedValue(
      new Map([
        // p1 has never played in the league, p2 already has a newer game applied.
        [p1, [makeLeagueUser(p1)]],
        [p2, [makeLeagueUser(p2, { lastPlayedDate: new Date(900_000) })]],
      ]),
    )

    await resolve([
      { userId: p1, result: 'win' },
      { userId: p2, result: 'loss' },
    ])

    const updatedLeagueUsers = asMockedFunction(updateLeagueUser).mock.calls.map(
      ([leagueUser]) => leagueUser,
    )
    expect(updatedLeagueUsers).toHaveLength(2)
    expect(updatedLeagueUsers.find(l => l.userId === p1)!.lastPlayedDate).toEqual(new Date(560_000))
    expect(updatedLeagueUsers.find(l => l.userId === p2)!.lastPlayedDate).toEqual(new Date(900_000))
  })

  test('records the resolution without rating changes once the season is finalized', async () => {
    clock.setCurrentTime(100_000_000)
    getSeasonForDate.mockResolvedValue([SEASON, new Date(0)])
    asMockedFunction(getGameRecord).mockResolvedValue(
      makeDisputedGame({ config: matchmakingConfig(DEFAULT_TEAMS) }),
    )

    const result = await resolve([
      { userId: p1, result: 'win' },
      { userId: p2, result: 'loss' },
    ])

    expect(getMatchmakingRatingsWithLock).not.toHaveBeenCalled()
    expect(updateRankings).not.toHaveBeenCalled()
    expect(setManuallyResolvedResult).toHaveBeenCalled()
    expect(result.ratingsApplied).toBe(false)
  })

  test('throws NotFound when the game does not exist', async () => {
    asMockedFunction(getGameRecord).mockResolvedValue(undefined)

    await expect(
      resolve([
        { userId: p1, result: 'win' },
        { userId: p2, result: 'loss' },
      ]),
    ).rejects.toMatchObject({ code: GameResultErrorCode.NotFound })
    expect(lockGameForManualResolution).not.toHaveBeenCalled()
  })

  test('throws NotDisputable for a game that was never disputed or is already resolved', async () => {
    asMockedFunction(lockGameForManualResolution).mockResolvedValue({
      disputable: false,
      results: DISPUTED_1V1_RESULTS,
    })

    await expect(
      resolve([
        { userId: p1, result: 'win' },
        { userId: p2, result: 'loss' },
      ]),
    ).rejects.toMatchObject({ code: GameResultErrorCode.NotDisputable })
    expect(setManuallyResolvedResult).not.toHaveBeenCalled()
    expect(setUserReconciledResult).not.toHaveBeenCalled()
  })

  test('throws NotDisputable for a game with no reconciled results at all', async () => {
    asMockedFunction(lockGameForManualResolution).mockResolvedValue({
      disputable: true,
      results: null,
    })

    await expect(
      resolve([
        { userId: p1, result: 'win' },
        { userId: p2, result: 'loss' },
      ]),
    ).rejects.toMatchObject({ code: GameResultErrorCode.NotDisputable })
  })

  test('throws NotDisputable when the game row is gone', async () => {
    asMockedFunction(lockGameForManualResolution).mockResolvedValue(undefined)

    await expect(
      resolve([
        { userId: p1, result: 'win' },
        { userId: p2, result: 'loss' },
      ]),
    ).rejects.toMatchObject({ code: GameResultErrorCode.NotDisputable })
  })

  test('throws InvalidPlayers when the submitted players do not match the stored ones', async () => {
    await expect(resolve([{ userId: p1, result: 'win' }])).rejects.toMatchObject({
      code: GameResultErrorCode.InvalidPlayers,
    })

    await expect(
      resolve([
        { userId: p1, result: 'win' },
        { userId: p3, result: 'loss' },
      ]),
    ).rejects.toMatchObject({ code: GameResultErrorCode.InvalidPlayers })

    expect(setManuallyResolvedResult).not.toHaveBeenCalled()
  })

  test('throws InvalidResults for an outcome that is not a win, loss or draw', async () => {
    await expect(
      resolve([
        { userId: p1, result: 'unknown' as any },
        { userId: p2, result: 'loss' },
      ]),
    ).rejects.toMatchObject({ code: GameResultErrorCode.InvalidResults })
    expect(setManuallyResolvedResult).not.toHaveBeenCalled()
  })

  test('throws InvalidResults for a draw in a matchmaking game', async () => {
    asMockedFunction(getGameRecord).mockResolvedValue(
      makeDisputedGame({ config: matchmakingConfig(DEFAULT_TEAMS) }),
    )

    await expect(
      resolve([
        { userId: p1, result: 'draw' },
        { userId: p2, result: 'draw' },
      ]),
    ).rejects.toMatchObject({ code: GameResultErrorCode.InvalidResults })
    expect(setManuallyResolvedResult).not.toHaveBeenCalled()
  })

  test('throws InvalidResults when a matchmaking game has more than one winner in 1v1', async () => {
    asMockedFunction(getGameRecord).mockResolvedValue(
      makeDisputedGame({ config: matchmakingConfig(DEFAULT_TEAMS) }),
    )

    await expect(
      resolve([
        { userId: p1, result: 'win' },
        { userId: p2, result: 'win' },
      ]),
    ).rejects.toMatchObject({ code: GameResultErrorCode.InvalidResults })
  })

  test('throws InvalidResults when matchmaking winners span two teams', async () => {
    asMockedFunction(getGameRecord).mockResolvedValue(
      makeDisputedGame({
        config: matchmakingConfig(TEAM_TEAMS, {
          gameSourceExtra: { type: MatchmakingType.Match2v2, parties: [] },
          gameType: GameType.TopVsBottom,
          gameSubType: 2,
        }),
        results: DISPUTED_2V2_RESULTS,
      }),
    )
    asMockedFunction(lockGameForManualResolution).mockResolvedValue({
      disputable: true,
      results: DISPUTED_2V2_RESULTS,
    })

    await expect(
      resolve([
        { userId: p1, result: 'win' },
        { userId: p2, result: 'loss' },
        { userId: p3, result: 'win' },
        { userId: p4, result: 'loss' },
      ]),
    ).rejects.toMatchObject({ code: GameResultErrorCode.InvalidResults })
    expect(setManuallyResolvedResult).not.toHaveBeenCalled()
  })
})

describe('games/game-result-service replay violations', () => {
  const GAME_ID = 'replay-violation-results'
  const SEASON: MatchmakingSeason = {
    id: makeSeasonId(1),
    name: 'Season 1',
    startDate: new Date(0),
    resetMmr: true,
    divisionTableVersion: 2,
  }
  const p4 = makeSbUserId(4)
  let service: GameResultService
  let game: GameRecord

  function setReports(winners: ReadonlySet<SbUserId>) {
    const players = game.config.teams.flat()
    asMockedFunction(getCurrentReportedResults).mockResolvedValue(
      players.map(player =>
        rawStoredReport(
          player.id,
          players.map(p => [
            p.id,
            p.race === 'r' ? 'p' : p.race,
            winners.has(p.id) ? GameClientResult.Victory : GameClientResult.Defeat,
          ]),
        ),
      ),
    )
    asMockedFunction(getMatchmakingRatingsWithLock).mockResolvedValue(
      players.map((p, index) => ({
        ...DEFAULT_MATCHMAKING_RATING,
        userId: p.id,
        matchmakingType:
          game.config.gameSource === GameSource.Matchmaking
            ? game.config.gameSourceExtra.type
            : MatchmakingType.Match1v1,
        seasonId: SEASON.id,
        rating: 1000 + index * 200,
      })),
    )
  }

  function storedOutcomes() {
    const [, , reconciled] = asMockedFunction(setReconciledResult).mock.calls.at(-1)!
    return new Map(Array.from(reconciled.results, ([id, result]) => [id, result.result]))
  }

  beforeEach(() => {
    vi.clearAllMocks()
    const clock = new FakeClock()
    clock.setCurrentTime(1_000_000)
    service = new GameResultService(
      { on: vi.fn() } as any,
      { publish: vi.fn() } as any,
      { publish: vi.fn() } as any,
      { scheduleJob: vi.fn(), scheduleImmediateJob: vi.fn(), unscheduleJob: vi.fn() } as any,
      { getSeasonForDate: vi.fn().mockResolvedValue([SEASON, undefined]) } as any,
      clock,
      {} as any,
      new GameLifecycleEvents(new FakeClock()),
      titleProgressService as any,
    )
    game = {
      id: GAME_ID,
      startTime: new Date(0),
      mapId: makeSbMapId('1'),
      config: matchmakingConfig(DEFAULT_TEAMS),
      disputable: false,
      disputeRequested: false,
      disputeReviewed: false,
      gameLength: null,
      results: null,
      selectedMatchup: null,
      assignedMatchup: null,
      manuallyResolved: false,
    }
    asMockedFunction(getGameRecord).mockImplementation(async () => game)
    asMockedFunction(lockGameAndCheckUnavailableForReconciliation).mockResolvedValue(false)
    asMockedFunction(lockGameAndCheckReconciled).mockResolvedValue(false)
    asMockedFunction(setReconciledResult).mockResolvedValue(undefined)
    asMockedFunction(getDesyncEventsForGame).mockResolvedValue([])
    asMockedFunction(getDepartureTimesForGame).mockResolvedValue(new Map())
    asMockedFunction(getMatchmakingRatingChangesForGame).mockResolvedValue([])
    asMockedFunction(getLeagueUserChangesForGame).mockResolvedValue([])
    asMockedFunction(getActiveLeaguesForUsersWithLock).mockResolvedValue(new Map())
    asMockedFunction(updateRankings).mockResolvedValue(undefined)
    asMockedFunction(updateLeaderboards).mockResolvedValue(undefined)
    setReports(new Set([p1]))
  })

  test('preserves an innocent winner and the offender loss', async () => {
    asMockedFunction(getReplayViolationUserIds).mockResolvedValue([p2])
    await service.forceReconcileGame(GAME_ID)

    expect(storedOutcomes()).toEqual(
      new Map([
        [p1, 'win'],
        [p2, 'loss'],
      ]),
    )
    expect(insertMatchmakingRatingChange).toHaveBeenCalledTimes(2)
    expect(setUserReconciledResult).toHaveBeenCalledWith(
      expect.anything(),
      p1,
      GAME_ID,
      expect.objectContaining({ result: 'win' }),
    )
  })

  test('reads a violation committed before the game lock and prevents an innocent loss', async () => {
    let lockedClient: unknown
    asMockedFunction(lockGameAndCheckUnavailableForReconciliation).mockImplementation(
      async client => {
        lockedClient = client
        asMockedFunction(getReplayViolationUserIds).mockResolvedValue([p1])
        return false
      },
    )
    await service.forceReconcileGame(GAME_ID)

    expect(getReplayViolationUserIds).toHaveBeenCalledWith(lockedClient, GAME_ID)
    expect(storedOutcomes()).toEqual(
      new Map([
        [p1, 'unknown'],
        [p2, 'unknown'],
      ]),
    )
    expect(insertMatchmakingRatingChange).not.toHaveBeenCalled()
    expect(updateMatchmakingRating).not.toHaveBeenCalled()
    expect(updateLeagueUser).not.toHaveBeenCalled()
    expect(incrementUserStatsCount).not.toHaveBeenCalled()
    for (const id of [p1, p2]) {
      expect(setUserReconciledResult).toHaveBeenCalledWith(
        lockedClient,
        id,
        GAME_ID,
        expect.objectContaining({ result: 'unknown' }),
      )
    }
  })

  test('preserves a winning teammate with the same rating calculation as the complete game', async () => {
    game.config = matchmakingConfig(
      [
        [
          { id: p1, race: 't', isComputer: false },
          { id: p2, race: 'z', isComputer: false },
        ],
        [
          { id: p3, race: 'p', isComputer: false },
          { id: p4, race: 't', isComputer: false },
        ],
      ],
      { gameSourceExtra: { type: MatchmakingType.Match2v2, parties: [] } },
    )
    setReports(new Set([p1, p2]))
    await service.forceReconcileGame(GAME_ID)
    const earnedChange = asMockedFunction(insertMatchmakingRatingChange).mock.calls.find(
      ([, change]) => change.userId === p2,
    )![1]
    vi.clearAllMocks()
    asMockedFunction(getReplayViolationUserIds).mockResolvedValue([p1])
    await service.forceReconcileGame(GAME_ID)

    expect(storedOutcomes()).toEqual(
      new Map([
        [p1, 'unknown'],
        [p2, 'win'],
        [p3, 'unknown'],
        [p4, 'unknown'],
      ]),
    )
    expect(insertMatchmakingRatingChange).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      earnedChange,
    )
    expect(getMatchmakingRatingsWithLock).toHaveBeenCalledWith(
      expect.anything(),
      [p1, p2, p3, p4],
      MatchmakingType.Match2v2,
      SEASON.id,
    )
    expect(asMockedFunction(incrementUserStatsCount).mock.calls.every(([, id]) => id === p2)).toBe(
      true,
    )
  })

  test('a disputed result becomes terminal unknown without a guessed matchup', async () => {
    asMockedFunction(getReplayViolationUserIds).mockResolvedValue([p1])
    asMockedFunction(getCurrentReportedResults).mockResolvedValue([])
    await service.forceReconcileGame(GAME_ID)

    expect(setReconciledResult).toHaveBeenCalledWith(
      expect.anything(),
      GAME_ID,
      expect.objectContaining({ disputed: false }),
      null,
    )
    expect(storedOutcomes()).toEqual(
      new Map([
        [p1, 'unknown'],
        [p2, 'unknown'],
      ]),
    )
    expect(insertMatchmakingRatingChange).not.toHaveBeenCalled()
    expect(incrementUserStatsCount).not.toHaveBeenCalled()
  })

  test.each([p1, p2])(
    'manual resolution observes violations under its lock for offender %s',
    async offender => {
      game.disputable = true
      game.results = [
        [p1, { result: 'unknown', race: 't', apm: 100 }],
        [p2, { result: 'unknown', race: 'z', apm: 100 }],
      ]
      let lockedClient: unknown
      asMockedFunction(lockGameForManualResolution).mockImplementation(async client => {
        lockedClient = client
        asMockedFunction(getReplayViolationUserIds).mockResolvedValue([offender])
        return { disputable: true, results: game.results }
      })
      const { ratingsApplied } = await service.resolveGameManually({
        gameId: GAME_ID,
        results: [
          { userId: p1, result: 'win' },
          { userId: p2, result: 'loss' },
        ],
        resolvedBy: p3,
      })

      expect(getReplayViolationUserIds).toHaveBeenCalledWith(lockedClient, GAME_ID)
      expect(ratingsApplied).toBe(offender === p2)
      const outcomes = asMockedFunction(setManuallyResolvedResult).mock.calls[0][2]
      expect(outcomes.get(p1)!.result).toBe(offender === p2 ? 'win' : 'unknown')
      expect(outcomes.get(p2)!.result).toBe(offender === p2 ? 'loss' : 'unknown')
      for (const [id, result] of outcomes) {
        expect(setUserReconciledResult).toHaveBeenCalledWith(lockedClient, id, GAME_ID, result)
      }
    },
  )

  test('lobby penalties cannot charge a different player than onlyUserId', async () => {
    game.canceledAt = new Date(1000)
    game.cancellationReason = 'gameAnomaly'
    asMockedFunction(getGameLobbyViolation).mockResolvedValue({
      gameId: GAME_ID,
      userId: p2,
      detectedAt: new Date(1000),
      identifiers: [],
    })
    asMockedFunction(getReplayViolationUserIds).mockResolvedValue([p1])
    await service.applyStagedLobbyViolationEffects(GAME_ID)

    expect(storedOutcomes()).toEqual(
      new Map([
        [p1, 'unknown'],
        [p2, 'unknown'],
      ]),
    )
    expect(insertMatchmakingRatingChange).not.toHaveBeenCalled()
    expect(incrementUserStatsCount).not.toHaveBeenCalled()
  })
})

describe('games/game-result-service ratings missing for the season of the game', () => {
  const GAME_ID = 'game-season-boundary-1'
  const SEASON_START = new Date(500_000)
  const OLD_SEASON: MatchmakingSeason = {
    id: makeSeasonId(1),
    name: 'Season 1',
    startDate: new Date(0),
    resetMmr: true,
    divisionTableVersion: 2,
  }
  const SEASON: MatchmakingSeason = {
    id: makeSeasonId(2),
    name: 'Season 2',
    startDate: SEASON_START,
    resetMmr: false,
    divisionTableVersion: 2,
  }

  let service: GameResultService
  let game: GameRecord
  let seasonEnd: Date | undefined

  function makeMmr(userId: SbUserId, rating: number): MatchmakingRating {
    return {
      ...DEFAULT_MATCHMAKING_RATING,
      userId,
      matchmakingType: MatchmakingType.Match1v1,
      seasonId: SEASON.id,
      rating,
    }
  }

  beforeEach(() => {
    vi.clearAllMocks()
    const clock = new FakeClock()
    clock.setCurrentTime(1_000_000)
    seasonEnd = undefined
    service = new GameResultService(
      { on: vi.fn() } as any,
      { publish: vi.fn() } as any,
      { publish: vi.fn() } as any,
      { scheduleJob: vi.fn(), scheduleImmediateJob: vi.fn(), unscheduleJob: vi.fn() } as any,
      {
        getSeasonForDate: vi.fn(async (date: Date) =>
          date < SEASON_START ? [OLD_SEASON, SEASON_START] : [SEASON, seasonEnd],
        ),
      } as any,
      clock,
      {} as any,
      new GameLifecycleEvents(new FakeClock()),
      titleProgressService as any,
    )
    vi.spyOn(service as any, 'publishReconciledGame').mockResolvedValue(undefined)
    game = {
      id: GAME_ID,
      startTime: new Date(Number(SEASON_START) + 1),
      mapId: makeSbMapId('1'),
      config: matchmakingConfig(DEFAULT_TEAMS),
      disputable: false,
      disputeRequested: false,
      disputeReviewed: false,
      gameLength: null,
      results: null,
      selectedMatchup: null,
      assignedMatchup: null,
      manuallyResolved: false,
    }
    asMockedFunction(getGameRecord).mockImplementation(async () => game)
    asMockedFunction(lockGameAndCheckUnavailableForReconciliation).mockResolvedValue(false)
    asMockedFunction(getDesyncEventsForGame).mockResolvedValue([])
    asMockedFunction(getDepartureTimesForGame).mockResolvedValue(new Map())
    asMockedFunction(getActiveLeaguesForUsersWithLock).mockResolvedValue(new Map())
    asMockedFunction(getCurrentReportedResults).mockResolvedValue(
      [p1, p2].map(reporter =>
        rawStoredReport(reporter, [
          [p1, 't', GameClientResult.Victory],
          [p2, 'z', GameClientResult.Defeat],
        ]),
      ),
    )
    asMockedFunction(findConnectedUsers).mockImplementation(async userId =>
      userId === p2 ? [p3] : [],
    )
    asMockedFunction(createInitialMatchmakingRating).mockImplementation(async userId =>
      makeMmr(userId, 1800),
    )
  })

  test('creates only the missing ratings and applies the result to them', async () => {
    asMockedFunction(getMatchmakingRatingsWithLock).mockResolvedValue([makeMmr(p1, 1700)])

    await service.forceReconcileGame(GAME_ID)

    expect(findConnectedUsers).toHaveBeenCalledExactlyOnceWith(
      p2,
      MIN_IDENTIFIER_MATCHES,
      expect.anything(),
    )
    expect(createInitialMatchmakingRating).toHaveBeenCalledExactlyOnceWith(
      p2,
      MatchmakingType.Match1v1,
      SEASON,
      [p3],
      expect.anything(),
    )

    const updates = asMockedFunction(updateMatchmakingRating).mock.calls.map(([, mmr]) => mmr)
    expect(updates).toHaveLength(2)
    const winner = updates.find(mmr => mmr.userId === p1)!
    const loser = updates.find(mmr => mmr.userId === p2)!
    expect(winner).toMatchObject({ seasonId: SEASON.id, numGamesPlayed: 1, wins: 1 })
    expect(winner.rating).toBeGreaterThan(1700)
    expect(loser).toMatchObject({ seasonId: SEASON.id, numGamesPlayed: 1, losses: 1 })
    expect(loser.rating).toBeLessThan(1800)
    expect(setReconciledResult).toHaveBeenCalledOnce()
  })

  test('creates ratings for every player if none of them have one', async () => {
    asMockedFunction(getMatchmakingRatingsWithLock).mockResolvedValue([])

    await service.forceReconcileGame(GAME_ID)

    expect(
      asMockedFunction(createInitialMatchmakingRating).mock.calls.map(([userId]) => userId),
    ).toEqual([p1, p2])
    expect(insertMatchmakingRatingChange).toHaveBeenCalledTimes(2)
  })

  test('creates no ratings if everyone already has one', async () => {
    asMockedFunction(getMatchmakingRatingsWithLock).mockResolvedValue([
      makeMmr(p1, 1700),
      makeMmr(p2, 1700),
    ])

    await service.forceReconcileGame(GAME_ID)

    expect(createInitialMatchmakingRating).not.toHaveBeenCalled()
    expect(insertMatchmakingRatingChange).toHaveBeenCalledTimes(2)
  })

  test('creates no ratings in a season that has been finalized', async () => {
    seasonEnd = new Date(Number(SEASON_START) + 2)
    ;(service as any).clock.setCurrentTime(
      Number(seasonEnd) + MATCHMAKING_SEASON_FINALIZED_TIME_MS + 1,
    )
    asMockedFunction(getMatchmakingRatingsWithLock).mockResolvedValue([])

    await service.forceReconcileGame(GAME_ID)

    expect(createInitialMatchmakingRating).not.toHaveBeenCalled()
    expect(setReconciledResult).toHaveBeenCalledOnce()
  })
})

describe('games/game-result-service title progress', () => {
  const GAME_ID = 'title-progress-game'
  const SEASON: MatchmakingSeason = {
    id: makeSeasonId(1),
    name: 'Season 1',
    startDate: new Date(0),
    resetMmr: true,
    divisionTableVersion: 2,
  }
  const FRAME_MS = 42
  // Both players were in the game for longer than a quick win and shorter than a long win.
  const P1_FRAMES = 10_000
  const P2_FRAMES = 9_000
  const UNLOCKS = new Map([[p1, ['established' as const]]])

  let service: GameResultService
  let game: GameRecord

  function makeMmr(userId: SbUserId, numGamesPlayed = 0): MatchmakingRating {
    return {
      ...DEFAULT_MATCHMAKING_RATING,
      userId,
      matchmakingType: MatchmakingType.Match1v1,
      seasonId: SEASON.id,
      numGamesPlayed,
    }
  }

  function setReports(victoryStates: Array<[SbUserId, GameClientResult]>) {
    const players: Array<[SbUserId, AssignedRaceChar]> = [
      [p1, 't'],
      [p2, 'z'],
    ]
    asMockedFunction(getCurrentReportedResults).mockResolvedValue(
      players.map(([reporter]) =>
        rawStoredReport(
          reporter,
          players.map(([id, race]) => [id, race, victoryStates.find(([s]) => s === id)![1]]),
        ),
      ),
    )
  }

  let timeEvidence: Map<SbUserId, GameUserTimeEvidence>
  let seasonsPlayed: number

  /** The facts given to the title progress service by its most recent call. */
  function recordedFacts(): GameResultsForProgress {
    return titleProgressService.recordGameResultsInTransaction.mock.calls.at(-1)![1]
  }

  /**
   * The progress the facts given to the title progress service by its most recent call amount to,
   * with `timeEvidence` as the game's record and every player having played `seasonsPlayed`
   * seasons.
   */
  function recordedObservations() {
    const facts = recordedFacts()
    return new Map(
      getGameResultsProgress(
        facts,
        getCreditedPlayTimes(facts, timeEvidence),
        new Map(facts.players.map(p => [p.userId, seasonsPlayed])),
      ),
    )
  }

  beforeEach(() => {
    vi.clearAllMocks()
    const clock = new FakeClock()
    clock.setCurrentTime(1_000_000)
    service = new GameResultService(
      { on: vi.fn() } as any,
      { publish: vi.fn() } as any,
      { publish: vi.fn() } as any,
      { scheduleJob: vi.fn(), scheduleImmediateJob: vi.fn(), unscheduleJob: vi.fn() } as any,
      { getSeasonForDate: vi.fn().mockResolvedValue([SEASON, undefined]) } as any,
      clock,
      {} as any,
      new GameLifecycleEvents(new FakeClock()),
      titleProgressService as any,
    )
    vi.spyOn(service as any, 'publishReconciledGame').mockResolvedValue(undefined)
    game = {
      id: GAME_ID,
      startTime: new Date(0),
      mapId: makeSbMapId('1'),
      config: matchmakingConfig(DEFAULT_TEAMS),
      disputable: false,
      disputeRequested: false,
      disputeReviewed: false,
      gameLength: 600_000,
      results: null,
      selectedMatchup: null,
      assignedMatchup: null,
      manuallyResolved: false,
    }
    titleProgressService.recordGameResultsInTransaction.mockResolvedValue(UNLOCKS)
    timeEvidence = new Map([
      [p1, { relayReportFrame: P1_FRAMES, departureTime: null }],
      [p2, { relayReportFrame: P2_FRAMES, departureTime: null }],
    ])
    seasonsPlayed = 1
    asMockedFunction(getGameRecord).mockImplementation(async () => game)
    asMockedFunction(lockGameAndCheckUnavailableForReconciliation).mockResolvedValue(false)
    asMockedFunction(lockGameAndCheckReconciled).mockResolvedValue(false)
    asMockedFunction(setReconciledResult).mockResolvedValue(undefined)
    asMockedFunction(setManuallyResolvedResult).mockResolvedValue(undefined)
    asMockedFunction(setUserLobbyViolationResult).mockResolvedValue(undefined)
    asMockedFunction(getDesyncEventsForGame).mockResolvedValue([])
    asMockedFunction(getDepartureTimesForGame).mockResolvedValue(new Map())
    asMockedFunction(getMatchmakingRatingChangesForGame).mockResolvedValue([])
    asMockedFunction(getLeagueUserChangesForGame).mockResolvedValue([])
    asMockedFunction(getActiveLeaguesForUsersWithLock).mockResolvedValue(new Map())
    asMockedFunction(getMatchmakingRatingsWithLock).mockResolvedValue([makeMmr(p1), makeMmr(p2)])
    asMockedFunction(insertMatchmakingRatingChange).mockResolvedValue(undefined as any)
    asMockedFunction(updateMatchmakingRating).mockResolvedValue(undefined as any)
    asMockedFunction(incrementUserStatsCount).mockResolvedValue(undefined as any)
    asMockedFunction(updateRankings).mockResolvedValue(undefined)
    asMockedFunction(updateLeaderboards).mockResolvedValue(undefined)
    asMockedFunction(recordGameLobbyViolation).mockResolvedValue({ inserted: true, userId: p1 })
    setReports([
      [p1, GameClientResult.Victory],
      [p2, GameClientResult.Defeat],
    ])
  })

  describe('reconciling a rated 1v1 game', () => {
    test('records what each player made of the game', async () => {
      await service.forceReconcileGame(GAME_ID)

      expect(recordedObservations()).toEqual(
        new Map([
          [
            p1,
            {
              gamesPlayed: 1,
              raceWinsT: 1,
              rankedWins1v1: 1,
              msPlayed: P1_FRAMES * FRAME_MS,
              rankedSeasons: 1,
            },
          ],
          [p2, { gamesPlayed: 1, msPlayed: P2_FRAMES * FRAME_MS, rankedSeasons: 1 }],
        ]),
      )
    })

    test('gives the facts of the game and of each player', async () => {
      await service.forceReconcileGame(GAME_ID)

      const facts = recordedFacts()
      expect(facts).toMatchObject({
        gameId: GAME_ID,
        gameType: game.config.gameType,
        gameStartTime: game.startTime,
        // The raw evidence in these reports says the game lasted a minute.
        gameLengthMs: 60_000,
        appliedAt: new Date(1_000_000),
        season: SEASON,
        seasonEnd: undefined,
      })
      expect(facts.players).toEqual([
        {
          userId: p1,
          result: 'win',
          leagueWins: 0,
          lifetimeRecord: { selectedRace: 't', result: 'win' },
          rated: expect.objectContaining({
            matchmakingType: MatchmakingType.Match1v1,
            outcome: 'win',
            firstGameOfSeason: true,
          }),
        },
        {
          userId: p2,
          result: 'loss',
          leagueWins: 0,
          lifetimeRecord: { selectedRace: 'z', result: 'loss' },
          rated: expect.objectContaining({
            matchmakingType: MatchmakingType.Match1v1,
            outcome: 'loss',
            firstGameOfSeason: true,
          }),
        },
      ])
    })

    test("observes rankedSeasons only for a player's first game of the season", async () => {
      asMockedFunction(getMatchmakingRatingsWithLock).mockResolvedValue([
        makeMmr(p1),
        makeMmr(p2, 7),
      ])
      seasonsPlayed = 4

      await service.forceReconcileGame(GAME_ID)

      const observations = recordedObservations()
      expect(observations.get(p1)).toHaveProperty('rankedSeasons', 4)
      expect(observations.get(p2)).not.toHaveProperty('rankedSeasons')
    })

    test('bounds the time of a player the relay recorded no frame for by their departure', async () => {
      timeEvidence = new Map([
        [p1, { relayReportFrame: null, departureTime: new Date(30_000) }],
        [p2, { relayReportFrame: null, departureTime: null }],
      ])

      await service.forceReconcileGame(GAME_ID)

      // The raw evidence in these reports says the game lasted a minute.
      expect(recordedObservations().get(p1)).toHaveProperty('msPlayed', 30_000)
      expect(recordedObservations().get(p2)).toHaveProperty('msPlayed', 60_000)
    })

    test('announces the unlocks it recorded once the transaction has committed', async () => {
      await service.forceReconcileGame(GAME_ID)

      expect(titleProgressService.announceUnlocks).toHaveBeenCalledExactlyOnceWith(UNLOCKS)
    })

    test('records no observations for a disputed reconcile', async () => {
      setReports([
        [p1, GameClientResult.Victory],
        [p2, GameClientResult.Victory],
      ])

      await service.forceReconcileGame(GAME_ID)

      expect(setReconciledResult).toHaveBeenCalled()
      expect(recordedFacts().players).toEqual([])
    })
  })

  describe('lobby violations', () => {
    beforeEach(() => {
      game.canceledAt = new Date(1_000)
      game.cancellationReason = 'gameAnomaly'
      game.gameLength = null
      asMockedFunction(lockGameForLobbyViolation).mockResolvedValue({
        config: game.config,
        results: null,
        setupResolutionFinal: false,
        canceledAt: game.canceledAt,
        cancellationReason: 'gameAnomaly',
      })
      asMockedFunction(getGameLobbyViolation).mockResolvedValue({
        gameId: GAME_ID,
        userId: p1,
        detectedAt: new Date(1_000),
        identifiers: [],
      })
    })

    test('records observations only for the offender', async () => {
      await service.applyStagedLobbyViolationEffects(GAME_ID)

      expect(recordedObservations()).toEqual(
        new Map([[p1, { gamesPlayed: 1, msPlayed: P1_FRAMES * FRAME_MS, rankedSeasons: 1 }]]),
      )
    })

    test('announces the unlocks it recorded', async () => {
      await service.applyStagedLobbyViolationEffects(GAME_ID)

      expect(titleProgressService.announceUnlocks).toHaveBeenCalledExactlyOnceWith(UNLOCKS)
    })
  })

  describe('manual resolution', () => {
    const ADMIN_ID = makeSbUserId(99)

    beforeEach(() => {
      game.disputable = true
      game.results = [
        [p1, { result: 'unknown', race: 't', apm: 100 }],
        [p2, { result: 'unknown', race: 'z', apm: 100 }],
      ]
      asMockedFunction(lockGameForManualResolution).mockResolvedValue({
        disputable: true,
        results: game.results,
      })
    })

    function resolve() {
      return service.resolveGameManually({
        gameId: GAME_ID,
        results: [
          { userId: p1, result: 'win' },
          { userId: p2, result: 'loss' },
        ],
        resolvedBy: ADMIN_ID,
      })
    }

    test('records observations for the resolved results', async () => {
      await resolve()

      expect(recordedObservations()).toEqual(
        new Map([
          [
            p1,
            {
              gamesPlayed: 1,
              raceWinsT: 1,
              rankedWins1v1: 1,
              msPlayed: P1_FRAMES * FRAME_MS,
              rankedSeasons: 1,
            },
          ],
          [p2, { gamesPlayed: 1, msPlayed: P2_FRAMES * FRAME_MS, rankedSeasons: 1 }],
        ]),
      )
    })

    test('announces the unlocks it recorded', async () => {
      await resolve()

      expect(titleProgressService.announceUnlocks).toHaveBeenCalledExactlyOnceWith(UNLOCKS)
    })
  })
})
