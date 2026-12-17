import { beforeEach, describe, expect, Mock, test, vi } from 'vitest'

const { getGameRecord, getDepartureEvidenceForGame, getDesyncEventsForGame, loggerError } =
  vi.hoisted(() => ({
    getGameRecord: vi.fn(),
    getDepartureEvidenceForGame: vi.fn(),
    getDesyncEventsForGame: vi.fn(),
    loggerError: vi.fn(),
  }))

vi.mock('tsyringe', () => ({
  container: { resolve: vi.fn() },
  singleton: () => (target: unknown) => target,
  injectable: () => (target: unknown) => target,
  inject: () => () => {},
  delay: (next: unknown) => next,
}))
vi.mock('../logging/logger', () => ({ default: { error: loggerError, info: vi.fn() } }))
vi.mock('../games/game-models', () => ({ getGameRecord }))
vi.mock('../models/games-users', () => ({ getDepartureEvidenceForGame }))
vi.mock('../models/game-desync-events', () => ({ getDesyncEventsForGame }))
vi.mock('./matchmaking-service', () => ({ MatchmakingService: class {} }))
vi.mock('./matchmaking-ban-service', () => ({ MatchmakingBanService: class {} }))
vi.mock('../notifications/notification-service', () => ({ default: class {} }))

import { GameSource } from '../../../common/games/configuration'
import { GameClientResult } from '../../../common/games/results'
import { NotificationType } from '../../../common/notifications'
import { makeSbUserId, SbUserId } from '../../../common/users/sb-user-id'
import { GameLifecycleEvents } from '../games/game-lifecycle-events'
import { GameUserDepartureEvidence } from '../models/games-users'
import { EarlyLeavePenaltyService } from './early-leave-penalty-service'

const GAME_ID = '11111111-2222-4333-8444-555555555555'
const QUITTER = makeSbUserId(1)
const WINNER = makeSbUserId(2)
const START = new Date('2026-11-01T12:00:00Z')
const IDENTIFIERS = [[1, 'a'.repeat(64)]] as any

function makeGame(overrides: Record<string, unknown> = {}) {
  return {
    id: GAME_ID,
    startTime: START,
    config: {
      gameSource: GameSource.Matchmaking,
      teams: [
        [
          { id: QUITTER, race: 'p', isComputer: false },
          { id: WINNER, race: 'z', isComputer: false },
        ],
      ],
    },
    disputable: false,
    gameLength: 31_000,
    results: [
      [QUITTER, { result: 'loss', race: 'p', apm: 0 }],
      [WINNER, { result: 'win', race: 'z', apm: 0 }],
    ],
    canceledAt: null,
    manuallyResolved: false,
    ...overrides,
  }
}

function rawReport(userId: SbUserId, victoryState: GameClientResult) {
  return {
    version: 2,
    time: 0,
    players: [{ userId, bwPlayerId: 0, stormId: 0, race: 'p', victoryState, alliances: [] }],
    netPlayers: [],
    localPlayerLoseType: null,
  }
}

/** A 1v1 the first player quit 30 seconds in, which the second then left from victory. */
function quitEvidence(quitter = QUITTER, winner = WINNER): GameUserDepartureEvidence[] {
  return [
    {
      userId: quitter,
      departureKind: 'left',
      departureTime: new Date(Number(START) + 50_000),
      departureLeaveSeq: null,
      relayReportFrame: 714,
      reportedResults: rawReport(quitter, GameClientResult.Playing) as any,
      result: 'loss',
    },
    {
      userId: winner,
      departureKind: 'left',
      departureTime: new Date(Number(START) + 53_000),
      departureLeaveSeq: null,
      relayReportFrame: 738,
      reportedResults: rawReport(winner, GameClientResult.Victory) as any,
      result: 'win',
    },
  ]
}

/** The same 1v1 before it has reconciled, so neither player has a result yet. */
function unreconciledEvidence(): GameUserDepartureEvidence[] {
  return quitEvidence().map(e => ({ ...e, result: null }))
}

describe('matchmaking/early-leave-penalty-service', () => {
  let events: GameLifecycleEvents
  let matchmakingService: {
    getStartedGameIdentifiers: ReturnType<typeof vi.fn>
    takeStartedGameIdentifiers: ReturnType<typeof vi.fn>
    enforceExclusion: ReturnType<typeof vi.fn>
  }
  let banService: {
    applyGamePenalty: Mock<(userId: SbUserId, ...rest: unknown[]) => Promise<unknown>>
    acknowledgeGamePenaltyEnforced: ReturnType<typeof vi.fn>
  }
  let notificationService: { addNotification: ReturnType<typeof vi.fn> }
  let calls: string[]
  let service: EarlyLeavePenaltyService

  beforeEach(() => {
    vi.clearAllMocks()
    calls = []
    events = new GameLifecycleEvents({ now: () => 0 } as any)
    matchmakingService = {
      getStartedGameIdentifiers: vi.fn().mockReturnValue(undefined),
      takeStartedGameIdentifiers: vi.fn().mockReturnValue(undefined),
      enforceExclusion: vi.fn(async (userId: SbUserId) => {
        calls.push(`enforce ${userId}`)
      }),
    }
    banService = {
      applyGamePenalty: vi.fn(async (userId: SbUserId) => {
        calls.push(`apply ${userId}`)
        return { penalty: 'lossAndBan', needsEnforcement: true, bannedUntil: 5_000 }
      }),
      acknowledgeGamePenaltyEnforced: vi.fn(async (_gameId: string, userId: SbUserId) => {
        calls.push(`acknowledge ${userId}`)
      }),
    }
    notificationService = {
      addNotification: vi.fn(async ({ userId }: { userId: SbUserId }) => {
        calls.push(`notify ${userId}`)
      }),
    }
    getGameRecord.mockResolvedValue(makeGame())
    getDepartureEvidenceForGame.mockResolvedValue(quitEvidence())
    getDesyncEventsForGame.mockResolvedValue([])

    service = new EarlyLeavePenaltyService(
      events,
      matchmakingService as any,
      banService as any,
      notificationService as any,
    )
  })

  test('bans, notifies, and enforces against a 1v1 quitter only', async () => {
    await service.penalizeEarlyLeavers(GAME_ID, new Map([[QUITTER, IDENTIFIERS]]))

    expect(banService.applyGamePenalty).toHaveBeenCalledExactlyOnceWith(
      QUITTER,
      IDENTIFIERS,
      GAME_ID,
      'leftEarly',
    )
    expect(notificationService.addNotification).toHaveBeenCalledExactlyOnceWith({
      userId: QUITTER,
      data: { type: NotificationType.MatchmakingBan, bannedUntil: 5_000, reason: 'leftEarly' },
    })
    expect(calls).toEqual([
      `apply ${QUITTER}`,
      `notify ${QUITTER}`,
      `enforce ${QUITTER}`,
      `acknowledge ${QUITTER}`,
    ])
  })

  test('only notifies a warning, which has no live state to change', async () => {
    banService.applyGamePenalty.mockResolvedValue({
      penalty: 'lossAndWarning',
      needsEnforcement: true,
    })

    await service.penalizeEarlyLeavers(GAME_ID)

    expect(notificationService.addNotification).toHaveBeenCalledExactlyOnceWith({
      userId: QUITTER,
      data: { type: NotificationType.MatchmakingBan, bannedUntil: undefined, reason: 'leftEarly' },
    })
    expect(matchmakingService.enforceExclusion).not.toHaveBeenCalled()
    expect(banService.acknowledgeGamePenaltyEnforced).toHaveBeenCalledWith(GAME_ID, QUITTER)
  })

  test('bans by account when the identifiers are no longer known', async () => {
    await service.penalizeEarlyLeavers(GAME_ID)

    expect(banService.applyGamePenalty).toHaveBeenCalledWith(QUITTER, [], GAME_ID, 'leftEarly')
  })

  test('leaves a penalty another caller is enforcing to it', async () => {
    banService.applyGamePenalty.mockResolvedValue({
      penalty: 'lossAndBan',
      needsEnforcement: false,
    })

    await service.penalizeEarlyLeavers(GAME_ID)

    expect(notificationService.addNotification).not.toHaveBeenCalled()
    expect(matchmakingService.enforceExclusion).not.toHaveBeenCalled()
    expect(banService.acknowledgeGamePenaltyEnforced).not.toHaveBeenCalled()
  })

  test.each([
    ['a custom game', { config: { ...makeGame().config, gameSource: GameSource.Lobby } }],
    ['a disputed game', { disputable: true }],
    ['a lobby violation', { canceledAt: new Date(), cancellationReason: 'gameAnomaly' }],
    ['a manually resolved game', { manuallyResolved: true }],
  ])("doesn't judge %s", async (_name, overrides) => {
    getGameRecord.mockResolvedValue(makeGame(overrides))

    await service.penalizeEarlyLeavers(GAME_ID)

    expect(getDepartureEvidenceForGame).not.toHaveBeenCalled()
    expect(banService.applyGamePenalty).not.toHaveBeenCalled()
  })

  test("doesn't look for desyncs in a game with results", async () => {
    await service.penalizeEarlyLeavers(GAME_ID)

    expect(getDesyncEventsForGame).not.toHaveBeenCalled()
    expect(banService.applyGamePenalty).toHaveBeenCalledOnce()
  })

  test('judges a game without results yet', async () => {
    getGameRecord.mockResolvedValue(makeGame({ results: null, gameLength: null }))
    getDepartureEvidenceForGame.mockResolvedValue(unreconciledEvidence())

    await service.penalizeEarlyLeavers(GAME_ID)

    expect(getDesyncEventsForGame).toHaveBeenCalledWith(GAME_ID)
    expect(banService.applyGamePenalty).toHaveBeenCalledExactlyOnceWith(
      QUITTER,
      [],
      GAME_ID,
      'leftEarly',
    )
  })

  test("doesn't judge a desynced game without results yet", async () => {
    getGameRecord.mockResolvedValue(makeGame({ results: null, gameLength: null }))
    getDepartureEvidenceForGame.mockResolvedValue(unreconciledEvidence())
    getDesyncEventsForGame.mockResolvedValue([{ gameId: GAME_ID, syncOrdinal: 1 }])

    await service.penalizeEarlyLeavers(GAME_ID)

    expect(getDepartureEvidenceForGame).not.toHaveBeenCalled()
    expect(banService.applyGamePenalty).not.toHaveBeenCalled()
  })

  test("ignores the evidence of players who aren't human players in the game", async () => {
    const STRANGER = makeSbUserId(9)
    getDepartureEvidenceForGame.mockResolvedValue([
      // Departed before the quitter, which would exempt them if it counted
      { ...quitEvidence(STRANGER)[0], departureTime: START, relayReportFrame: 1 },
      ...quitEvidence(),
    ])

    await service.penalizeEarlyLeavers(GAME_ID)

    expect(banService.applyGamePenalty).toHaveBeenCalledExactlyOnceWith(
      QUITTER,
      [],
      GAME_ID,
      'leftEarly',
    )
  })

  test("orders departures by the relay's sequence numbers over when they were recorded", async () => {
    const TEAMMATE = makeSbUserId(3)
    const OPPONENT = makeSbUserId(4)
    getGameRecord.mockResolvedValue(
      makeGame({
        config: {
          gameSource: GameSource.Matchmaking,
          teams: [
            [
              { id: QUITTER, race: 'p', isComputer: false },
              { id: TEAMMATE, race: 'p', isComputer: false },
            ],
            [
              { id: WINNER, race: 'z', isComputer: false },
              { id: OPPONENT, race: 'z', isComputer: false },
            ],
          ],
        },
        results: null,
        gameLength: null,
      }),
    )
    const stillPlaying = (userId: SbUserId): GameUserDepartureEvidence => ({
      userId,
      departureKind: null,
      departureTime: null,
      departureLeaveSeq: null,
      relayReportFrame: null,
      reportedResults: null,
      result: null,
    })
    getDepartureEvidenceForGame.mockResolvedValue([
      // The relay decided the teammate's drop first, but its webhook was recorded after the quit's
      {
        userId: TEAMMATE,
        departureKind: 'dropped',
        departureTime: new Date(Number(START) + 60_000),
        departureLeaveSeq: 1,
        relayReportFrame: null,
        reportedResults: null,
        result: null,
      },
      {
        ...unreconciledEvidence()[0],
        departureTime: new Date(Number(START) + 30_000),
        departureLeaveSeq: 2,
        relayReportFrame: 146,
      },
      stillPlaying(WINNER),
      stillPlaying(OPPONENT),
    ])

    await service.penalizeEarlyLeavers(GAME_ID)

    expect(banService.applyGamePenalty).toHaveBeenCalledExactlyOnceWith(
      TEAMMATE,
      [],
      GAME_ID,
      'leftEarly',
    )
  })

  test('penalizes leavers one at a time, carrying on past a failure', async () => {
    const OTHER_QUITTER = makeSbUserId(3)
    getGameRecord.mockResolvedValue(
      makeGame({
        config: {
          gameSource: GameSource.Matchmaking,
          teams: [
            [
              { id: QUITTER, race: 'p', isComputer: false },
              { id: OTHER_QUITTER, race: 'p', isComputer: false },
            ],
            [{ id: WINNER, race: 'z', isComputer: false }],
          ],
        },
      }),
    )
    // Both quitters dropped at the same moment, so neither left before the other
    const drop = (userId: SbUserId): GameUserDepartureEvidence => ({
      userId,
      departureKind: 'dropped',
      departureTime: new Date(Number(START) + 40_000),
      departureLeaveSeq: null,
      relayReportFrame: null,
      reportedResults: null,
      result: 'loss',
    })
    getDepartureEvidenceForGame.mockResolvedValue([
      drop(QUITTER),
      drop(OTHER_QUITTER),
      { ...quitEvidence()[1], departureTime: new Date(Number(START) + 45_000) },
    ])

    let releaseFirst!: () => void
    const firstReleased = new Promise<void>(resolve => (releaseFirst = resolve))
    banService.applyGamePenalty.mockImplementationOnce(async (userId: SbUserId) => {
      calls.push(`apply ${userId}`)
      await firstReleased
      throw new Error('ban failed')
    })

    const penalizing = service.penalizeEarlyLeavers(GAME_ID)
    await vi.waitFor(() => expect(calls).toEqual([`apply ${QUITTER}`]))
    releaseFirst()
    await penalizing

    expect(calls).toEqual([
      `apply ${QUITTER}`,
      `apply ${OTHER_QUITTER}`,
      `notify ${OTHER_QUITTER}`,
      `enforce ${OTHER_QUITTER}`,
      `acknowledge ${OTHER_QUITTER}`,
    ])
    expect(loggerError).toHaveBeenCalledTimes(1)
  })

  describe('on departure', () => {
    beforeEach(() => {
      // A game matchmaking remembers, though without any identifiers for its players
      matchmakingService.getStartedGameIdentifiers.mockReturnValue(new Map())
      getGameRecord.mockResolvedValue(makeGame({ results: null, gameLength: null }))
      getDepartureEvidenceForGame.mockResolvedValue(unreconciledEvidence())
    })

    test('judges a remembered game with no identifiers for its players', async () => {
      events.emit('userDeparted', { gameId: GAME_ID, userId: QUITTER })

      await vi.waitFor(() =>
        expect(banService.applyGamePenalty).toHaveBeenCalledExactlyOnceWith(
          QUITTER,
          [],
          GAME_ID,
          'leftEarly',
        ),
      )
    })

    test("doesn't judge a game matchmaking doesn't remember as started", async () => {
      matchmakingService.getStartedGameIdentifiers.mockReturnValue(undefined)

      events.emit('userDeparted', { gameId: GAME_ID, userId: QUITTER })
      await Promise.resolve()

      expect(getGameRecord).not.toHaveBeenCalled()
      expect(banService.applyGamePenalty).not.toHaveBeenCalled()
    })

    test('reads the identifiers remembered for the game without forgetting them', async () => {
      matchmakingService.getStartedGameIdentifiers.mockReturnValue(
        new Map([[QUITTER, IDENTIFIERS]]),
      )

      events.emit('userDeparted', { gameId: GAME_ID, userId: QUITTER })

      expect(matchmakingService.getStartedGameIdentifiers).toHaveBeenCalledWith(GAME_ID)
      expect(matchmakingService.takeStartedGameIdentifiers).not.toHaveBeenCalled()
      await vi.waitFor(() =>
        expect(calls).toEqual([
          `apply ${QUITTER}`,
          `notify ${QUITTER}`,
          `enforce ${QUITTER}`,
          `acknowledge ${QUITTER}`,
        ]),
      )
      expect(banService.applyGamePenalty).toHaveBeenCalledWith(
        QUITTER,
        IDENTIFIERS,
        GAME_ID,
        'leftEarly',
      )
    })

    test("doesn't penalize again when the game later reconciles", async () => {
      // A penalty already issued for the game is reported as already enforced
      banService.applyGamePenalty.mockImplementation(async (userId: SbUserId) => {
        const first = !calls.includes(`apply ${userId}`)
        calls.push(`apply ${userId}`)
        return first
          ? { penalty: 'lossAndBan', needsEnforcement: true, bannedUntil: 5_000 }
          : { penalty: 'lossAndBan', needsEnforcement: false }
      })

      events.emit('userDeparted', { gameId: GAME_ID, userId: QUITTER })
      await vi.waitFor(() => expect(banService.acknowledgeGamePenaltyEnforced).toHaveBeenCalled())

      getGameRecord.mockResolvedValue(makeGame())
      getDepartureEvidenceForGame.mockResolvedValue(quitEvidence())
      events.emit('gameReconciled', { gameId: GAME_ID })
      await vi.waitFor(() => expect(banService.applyGamePenalty).toHaveBeenCalledTimes(2))

      expect(calls).toEqual([
        `apply ${QUITTER}`,
        `notify ${QUITTER}`,
        `enforce ${QUITTER}`,
        `acknowledge ${QUITTER}`,
        `apply ${QUITTER}`,
      ])
    })

    test('logs a failure rather than throwing it into the emitter', async () => {
      matchmakingService.getStartedGameIdentifiers.mockImplementation(() => {
        throw new Error('broken')
      })

      expect(() => events.emit('userDeparted', { gameId: GAME_ID, userId: QUITTER })).not.toThrow()
      expect(loggerError).toHaveBeenCalledTimes(1)
    })
  })

  describe('on reconciliation', () => {
    test('takes the identifiers remembered for the game and uses them', async () => {
      matchmakingService.takeStartedGameIdentifiers.mockReturnValue(
        new Map([[QUITTER, IDENTIFIERS]]),
      )

      events.emit('gameReconciled', { gameId: GAME_ID })

      expect(matchmakingService.takeStartedGameIdentifiers).toHaveBeenCalledWith(GAME_ID)
      await vi.waitFor(() =>
        expect(banService.applyGamePenalty).toHaveBeenCalledWith(
          QUITTER,
          IDENTIFIERS,
          GAME_ID,
          'leftEarly',
        ),
      )
    })

    test('penalizes a drop only the game length shows was early', async () => {
      // Recorded on the wall clock after a long load, the drop looks too late until the game's
      // length bounds it
      const evidence = (result: 'loss' | null): GameUserDepartureEvidence[] => [
        {
          userId: QUITTER,
          departureKind: 'dropped',
          departureTime: new Date(Number(START) + 90_000),
          departureLeaveSeq: null,
          relayReportFrame: null,
          reportedResults: null,
          result,
        },
        {
          userId: WINNER,
          departureKind: null,
          departureTime: null,
          departureLeaveSeq: null,
          relayReportFrame: null,
          reportedResults: null,
          result: result && 'win',
        },
      ]
      matchmakingService.getStartedGameIdentifiers.mockReturnValue(new Map())
      getGameRecord.mockResolvedValue(makeGame({ results: null, gameLength: null }))
      getDepartureEvidenceForGame.mockResolvedValue(evidence(null))

      events.emit('userDeparted', { gameId: GAME_ID, userId: QUITTER })
      await vi.waitFor(() => expect(getDepartureEvidenceForGame).toHaveBeenCalledTimes(1))
      expect(banService.applyGamePenalty).not.toHaveBeenCalled()

      getGameRecord.mockResolvedValue(makeGame({ gameLength: 30_000 }))
      getDepartureEvidenceForGame.mockResolvedValue(evidence('loss'))
      events.emit('gameReconciled', { gameId: GAME_ID })

      await vi.waitFor(() =>
        expect(banService.applyGamePenalty).toHaveBeenCalledExactlyOnceWith(
          QUITTER,
          [],
          GAME_ID,
          'leftEarly',
        ),
      )
    })

    test("judges a game matchmaking doesn't remember", async () => {
      events.emit('userDeparted', { gameId: GAME_ID, userId: QUITTER })
      events.emit('gameReconciled', { gameId: GAME_ID })

      await vi.waitFor(() =>
        expect(banService.applyGamePenalty).toHaveBeenCalledExactlyOnceWith(
          QUITTER,
          [],
          GAME_ID,
          'leftEarly',
        ),
      )
      expect(getGameRecord).toHaveBeenCalledOnce()
    })

    test("forgets a game's identifiers even when it isn't judged", async () => {
      getGameRecord.mockResolvedValue(makeGame({ disputable: true }))

      events.emit('gameReconciled', { gameId: GAME_ID })

      expect(matchmakingService.takeStartedGameIdentifiers).toHaveBeenCalledWith(GAME_ID)
      await vi.waitFor(() => expect(getGameRecord).toHaveBeenCalled())
      expect(banService.applyGamePenalty).not.toHaveBeenCalled()
    })

    test('logs a failure rather than throwing it into the emitter', async () => {
      getGameRecord.mockRejectedValue(new Error('db unavailable'))

      expect(() => events.emit('gameReconciled', { gameId: GAME_ID })).not.toThrow()
      await vi.waitFor(() => expect(loggerError).toHaveBeenCalledTimes(1))

      matchmakingService.takeStartedGameIdentifiers.mockImplementation(() => {
        throw new Error('broken')
      })
      expect(() => events.emit('gameReconciled', { gameId: GAME_ID })).not.toThrow()
      expect(loggerError).toHaveBeenCalledTimes(2)
    })
  })
})
