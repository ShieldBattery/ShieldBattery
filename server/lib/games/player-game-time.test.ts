import { describe, expect, test } from 'vitest'
import { MS_PER_GAME_FRAME } from '../../../common/games/replay-timestamp'
import { getPlayerGameTimeMs, PlayerGameTimeEvidence } from './player-game-time'

const START = new Date('2026-12-01T00:00:00Z')

function at(msAfterStart: number): Date {
  return new Date(Number(START) + msAfterStart)
}

const nothingKnown: PlayerGameTimeEvidence = {
  relayReportFrame: null,
  departureTime: null,
  gameStartTime: START,
  gameLengthMs: null,
}

describe('server/lib/games/player-game-time#getPlayerGameTimeMs', () => {
  test("uses the relay's frame over every bound", () => {
    expect(
      getPlayerGameTimeMs({
        relayReportFrame: 1000,
        departureTime: at(10),
        gameStartTime: START,
        gameLengthMs: 5,
        endedBy: at(20),
      }),
    ).toBe(1000 * MS_PER_GAME_FRAME)
  })

  test('uses a frame of 0 rather than any bound', () => {
    expect(getPlayerGameTimeMs({ ...nothingKnown, relayReportFrame: 0, gameLengthMs: 5000 })).toBe(
      0,
    )
  })

  test("uses the game's length when it's the only bound", () => {
    expect(getPlayerGameTimeMs({ ...nothingKnown, gameLengthMs: 600_000 })).toBe(600_000)
  })

  test('uses a departure recorded before the reported length ran out', () => {
    expect(
      getPlayerGameTimeMs({ ...nothingKnown, gameLengthMs: 600_000, departureTime: at(90_000) }),
    ).toBe(90_000)
  })

  test("uses the departure when the game's length isn't known", () => {
    expect(getPlayerGameTimeMs({ ...nothingKnown, departureTime: at(90_000) })).toBe(90_000)
  })

  test('caps a reported length longer than the time that had passed by endedBy', () => {
    expect(
      getPlayerGameTimeMs({ ...nothingKnown, gameLengthMs: 10 * 3_600_000, endedBy: at(120_000) }),
    ).toBe(120_000)
  })

  test('keeps a reported length shorter than every wall-clock bound', () => {
    expect(
      getPlayerGameTimeMs({
        ...nothingKnown,
        gameLengthMs: 60_000,
        departureTime: at(90_000),
        endedBy: at(120_000),
      }),
    ).toBe(60_000)
  })

  test('is never negative', () => {
    expect(getPlayerGameTimeMs({ ...nothingKnown, relayReportFrame: -10 })).toBe(0)
    expect(getPlayerGameTimeMs({ ...nothingKnown, gameLengthMs: -5000 })).toBe(0)
    expect(getPlayerGameTimeMs({ ...nothingKnown, departureTime: at(-5000) })).toBe(0)
  })

  test('is undefined when there is no frame and no bound', () => {
    expect(getPlayerGameTimeMs(nothingKnown)).toBeUndefined()
    expect(getPlayerGameTimeMs({ ...nothingKnown, gameLengthMs: undefined })).toBeUndefined()
  })
})
