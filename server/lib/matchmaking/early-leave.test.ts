import { describe, expect, test } from 'vitest'
import { MS_PER_GAME_FRAME } from '../../../common/games/replay-timestamp'
import {
  GameClientResult,
  ReconciledResult,
  StoredGameResults,
} from '../../../common/games/results'
import { makeSbUserId, SbUserId } from '../../../common/users/sb-user-id'
import { EARLY_LEAVE_THRESHOLD_MS, EarlyLeavePlayer, findEarlyLeavers } from './early-leave'

const A1 = makeSbUserId(1)
const A2 = makeSbUserId(2)
const B1 = makeSbUserId(3)
const B2 = makeSbUserId(4)

const START = new Date('2026-11-01T12:00:00Z')
/** Wall-clock time the game takes to load before game time starts counting. */
const LOAD_MS = 20_000

function atGameTime(ms: number): Date {
  return new Date(Number(START) + LOAD_MS + ms)
}

/** A stored raw report in which `userId` sees themselves in `victoryState`. */
function report(userId: SbUserId, victoryState: GameClientResult): StoredGameResults {
  return {
    version: 2,
    time: 0,
    players: [
      {
        userId,
        bwPlayerId: 0,
        stormId: 0,
        race: 'p',
        victoryState,
        alliances: [0, 0, 0, 0, 0, 0, 0, 0],
      },
    ],
    netPlayers: [],
    localPlayerLoseType: null,
  }
}

/** A player who left the game while it was still going for them, at `ms` of game time. */
function quitter(userId: SbUserId, ms: number, result: ReconciledResult): EarlyLeavePlayer {
  return {
    userId,
    departureKind: 'left',
    departureTime: atGameTime(ms),
    departureLeaveSeq: null,
    relayReportFrame: Math.round(ms / MS_PER_GAME_FRAME),
    report: report(userId, GameClientResult.Playing),
    result,
  }
}

/** A player whose client dropped from the game, recorded at `ms` of game time. */
function dropped(userId: SbUserId, ms: number, result: ReconciledResult): EarlyLeavePlayer {
  return {
    userId,
    departureKind: 'dropped',
    departureTime: atGameTime(ms),
    departureLeaveSeq: null,
    relayReportFrame: null,
    report: null,
    result,
  }
}

/** A player who saw the game through, then left from the end-of-game screen at `ms`. */
function finisher(
  userId: SbUserId,
  ms: number,
  victoryState: GameClientResult.Victory | GameClientResult.Defeat,
): EarlyLeavePlayer {
  return {
    userId,
    departureKind: 'left',
    departureTime: atGameTime(ms + 3_000),
    departureLeaveSeq: null,
    relayReportFrame: Math.round(ms / MS_PER_GAME_FRAME),
    report: report(userId, victoryState),
    result: victoryState === GameClientResult.Victory ? 'win' : 'loss',
  }
}

/** A player who reported finishing and never had a departure recorded. */
function stayer(userId: SbUserId, result: 'win' | 'loss'): EarlyLeavePlayer {
  return {
    userId,
    departureKind: null,
    departureTime: null,
    departureLeaveSeq: null,
    relayReportFrame: null,
    report: report(userId, result === 'win' ? GameClientResult.Victory : GameClientResult.Defeat),
    result,
  }
}

function judge(
  players: EarlyLeavePlayer[],
  {
    gameLengthMs = null,
    reconciled = true,
  }: { gameLengthMs?: number | null; reconciled?: boolean },
): SbUserId[] {
  return findEarlyLeavers({ players, reconciled, gameLengthMs, gameStartTime: START })
}

describe('matchmaking/early-leave', () => {
  test('penalizes a 1v1 quitter but not the winner who left the victory screen', () => {
    expect(
      judge([quitter(A1, 30_000, 'loss'), finisher(B1, 30_100, GameClientResult.Victory)], {
        gameLengthMs: 30_100,
      }),
    ).toEqual([A1])
  })

  test('penalizes only the first of two 1v1 players who both abandon early', () => {
    expect(
      judge([quitter(B1, 40_000, 'win'), quitter(A1, 30_000, 'loss')], { gameLengthMs: 40_000 }),
    ).toEqual([A1])
  })

  test("doesn't penalize a second leaver on the other team", () => {
    expect(
      judge(
        [
          quitter(A1, 10_000, 'loss'),
          stayer(A2, 'loss'),
          quitter(B1, 30_000, 'win'),
          stayer(B2, 'win'),
        ],
        { gameLengthMs: 900_000 },
      ),
    ).toEqual([A1])
  })

  test("doesn't penalize a second leaver on the same team", () => {
    expect(
      judge(
        [
          quitter(A1, 20_000, 'loss'),
          quitter(A2, 50_000, 'loss'),
          finisher(B1, 60_000, GameClientResult.Victory),
          finisher(B2, 60_000, GameClientResult.Victory),
        ],
        { gameLengthMs: 60_000 },
      ),
    ).toEqual([A1])
  })

  test("doesn't penalize leaving after an eliminated player left", () => {
    expect(
      judge(
        [
          finisher(B1, 30_000, GameClientResult.Defeat),
          stayer(B2, 'loss'),
          quitter(A1, 40_000, 'win'),
          stayer(A2, 'win'),
        ],
        { gameLengthMs: 900_000 },
      ),
    ).toEqual([])
  })

  test('penalizes an early abandoner whose team went on to win', () => {
    expect(
      judge(
        [
          quitter(A1, 20_000, 'win'),
          stayer(A2, 'win'),
          finisher(B1, 900_000, GameClientResult.Defeat),
          finisher(B2, 900_000, GameClientResult.Defeat),
        ],
        { gameLengthMs: 900_000 },
      ),
    ).toEqual([A1])
  })

  test('penalizes the first abandoner of a game without results yet', () => {
    expect(
      judge(
        [
          { ...quitter(A1, 10_000, 'loss'), result: null },
          { ...quitter(B1, 30_000, 'win'), result: null },
        ],
        { reconciled: false },
      ),
    ).toEqual([A1])
  })

  test('only requires a win or loss once the game has reconciled', () => {
    const players = [{ ...dropped(A1, 10_000, 'loss'), result: null }, stayer(B1, 'win')]

    expect(judge(players, { reconciled: false })).toEqual([A1])
    expect(judge(players, { reconciled: true, gameLengthMs: 10_000 })).toEqual([])
  })

  test("doesn't penalize a player without a win or loss", () => {
    for (const result of ['unknown', 'draw', null] as const) {
      expect(
        judge([{ ...dropped(A1, 10_000, 'loss'), result }, stayer(B1, 'win')], {
          gameLengthMs: 30_000,
        }),
      ).toEqual([])
    }
  })

  test('orders a departure without a frame by when it was recorded', () => {
    // The dropped player's leave can only be timed by the wall clock, but that's enough to show they
    // left before the quitter
    expect(
      judge(
        [
          dropped(A2, 5_000, 'loss'),
          stayer(A1, 'loss'),
          quitter(B1, 20_000, 'win'),
          stayer(B2, 'win'),
        ],
        { gameLengthMs: 900_000 },
      ),
    ).toEqual([A2])
  })

  test('orders departures recorded at the same time by their frames', () => {
    expect(
      judge(
        [
          { ...quitter(A1, 10_000, 'loss'), departureTime: atGameTime(30_000) },
          { ...quitter(B1, 20_000, 'win'), departureTime: atGameTime(30_000) },
        ],
        { gameLengthMs: 30_000 },
      ),
    ).toEqual([A1])
  })

  test('penalizes neither player when their orderings contradict each other', () => {
    expect(
      judge(
        [
          { ...quitter(A1, 20_000, 'loss'), departureTime: atGameTime(10_000) },
          { ...quitter(B1, 10_000, 'win'), departureTime: atGameTime(20_000) },
        ],
        { gameLengthMs: 30_000 },
      ),
    ).toEqual([])
  })

  test("orders departures by the relay's sequence numbers over when they were recorded", () => {
    // The first drop's webhook was recorded after the second's, as a late or retried delivery would be
    const players = [
      { ...dropped(A1, 30_000, 'loss'), departureLeaveSeq: 1 },
      { ...dropped(B1, 20_000, 'loss'), departureLeaveSeq: 2 },
    ]

    expect(judge(players, { gameLengthMs: 30_000 })).toEqual([A1])
    expect(
      judge(
        players.map(p => ({ ...p, departureLeaveSeq: null })),
        { gameLengthMs: 30_000 },
      ),
    ).toEqual([B1])
  })

  test('orders by when departures were recorded unless both have a sequence number', () => {
    expect(
      judge(
        [{ ...dropped(A1, 30_000, 'loss'), departureLeaveSeq: 1 }, dropped(B1, 20_000, 'loss')],
        { gameLengthMs: 30_000 },
      ),
    ).toEqual([B1])
  })

  test('penalizes neither player when their departures share a sequence number', () => {
    expect(
      judge(
        [
          { ...dropped(A1, 10_000, 'loss'), departureLeaveSeq: 3 },
          { ...dropped(B1, 20_000, 'loss'), departureLeaveSeq: 3 },
        ],
        { gameLengthMs: 20_000 },
      ),
    ).toEqual([])
  })

  test('penalizes neither player when sequence numbers and frames contradict each other', () => {
    expect(
      judge(
        [
          { ...quitter(A1, 10_000, 'loss'), departureLeaveSeq: 2 },
          { ...quitter(B1, 20_000, 'win'), departureLeaveSeq: 1 },
        ],
        { gameLengthMs: 30_000 },
      ),
    ).toEqual([])
  })

  test("doesn't penalize a quitter whose teammate was dropped before the game got going", () => {
    // A teammate who never finished loading is dropped, and the other quits 6 seconds of game time
    // later. Recorded wall-clock offsets are from a production game.
    const players = (reconciled: boolean): EarlyLeavePlayer[] => [
      {
        userId: A2,
        departureKind: 'dropped',
        departureTime: new Date(Number(START) + 66_401),
        departureLeaveSeq: 1,
        relayReportFrame: null,
        report: null,
        result: reconciled ? 'loss' : null,
      },
      {
        userId: A1,
        departureKind: 'left',
        departureTime: new Date(Number(START) + 72_833),
        departureLeaveSeq: 2,
        relayReportFrame: 146,
        report: report(A1, GameClientResult.Playing),
        result: reconciled ? 'loss' : null,
      },
      { ...stayer(B1, 'win'), result: reconciled ? 'win' : null },
      { ...stayer(B2, 'win'), result: reconciled ? 'win' : null },
    ]

    expect(judge(players(false), { reconciled: false })).toEqual([A2])
    expect(judge(players(true), { gameLengthMs: 10_000 })).toEqual([A2])
  })

  test('penalizes every player who left at the same moment', () => {
    expect(
      judge([dropped(A1, 10_000, 'loss'), dropped(B1, 10_000, 'loss')], { gameLengthMs: 10_000 }),
    ).toEqual([A1, B1])
  })

  test("doesn't penalize the next leaver after a first leaver past the threshold", () => {
    // Timed by the wall clock, which includes loading, the drop is past the threshold, while the
    // quitter's frame puts their later leave under it
    expect(
      judge(
        [
          { ...dropped(A1, EARLY_LEAVE_THRESHOLD_MS - LOAD_MS + 5_000, 'loss'), result: null },
          { ...quitter(B1, EARLY_LEAVE_THRESHOLD_MS - 5_000, 'win'), result: null },
        ],
        { reconciled: false },
      ),
    ).toEqual([])
  })

  test('penalizes a 1v1 drop bounded by a short game length', () => {
    // The drop's wall-clock bound includes loading, so the game's length is the tighter bound, and
    // the winner's own frame-derived time lands just under it
    expect(
      judge([dropped(A1, 29_000, 'loss'), finisher(B1, 29_958, GameClientResult.Victory)], {
        gameLengthMs: 30_000,
      }),
    ).toEqual([A1])
  })

  test('bounds a drop in a long team game by its wall-clock departure', () => {
    const players = (dropMs: number) => [
      dropped(A1, dropMs, 'loss'),
      stayer(A2, 'loss'),
      stayer(B1, 'win'),
      stayer(B2, 'win'),
    ]

    // The departure is recorded `LOAD_MS` after the game time it happened at
    expect(
      judge(players(EARLY_LEAVE_THRESHOLD_MS - LOAD_MS - 1), { gameLengthMs: 1_200_000 }),
    ).toEqual([A1])
    expect(judge(players(EARLY_LEAVE_THRESHOLD_MS - LOAD_MS), { gameLengthMs: 1_200_000 })).toEqual(
      [],
    )
  })

  test('penalizes leaving just under the threshold but not at it', () => {
    // A drop ends the game for a 1v1, so the game's length is when it happened
    const run = (gameLengthMs: number) =>
      judge([dropped(A1, gameLengthMs, 'loss'), stayer(B1, 'win')], { gameLengthMs })

    expect(run(EARLY_LEAVE_THRESHOLD_MS)).toEqual([])
    expect(run(EARLY_LEAVE_THRESHOLD_MS - 1)).toEqual([A1])
  })

  test('times a leave by the frame the relay recorded it at', () => {
    const run = (frame: number) =>
      judge([{ ...quitter(A1, 0, 'loss'), relayReportFrame: frame }, stayer(B1, 'win')], {
        gameLengthMs: 900_000,
      })
    const lastFrameUnder = Math.ceil(EARLY_LEAVE_THRESHOLD_MS / MS_PER_GAME_FRAME) - 1

    expect(run(lastFrameUnder)).toEqual([A1])
    expect(run(lastFrameUnder + 1)).toEqual([])
  })

  test("doesn't penalize a player whose own report shows them eliminated", () => {
    expect(
      judge([finisher(A1, 30_000, GameClientResult.Defeat), stayer(B1, 'win')], {
        gameLengthMs: 30_000,
      }),
    ).toEqual([])
  })

  test("doesn't penalize a player with a legacy report", () => {
    expect(
      judge(
        [
          {
            ...quitter(A1, 30_000, 'loss'),
            report: { time: 30_000, playerResults: [] },
          },
          stayer(B1, 'win'),
        ],
        { gameLengthMs: 30_000 },
      ),
    ).toEqual([])
  })
})
