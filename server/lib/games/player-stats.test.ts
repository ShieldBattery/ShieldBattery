import { describe, expect, test } from 'vitest'
import {
  GameClientAllianceState,
  GameClientResult,
  RawPlayerResult,
  ReportedPlayerStats,
  StoredRawGameResults,
} from '../../../common/games/results'
import { makeSbUserId, SbUserId } from '../../../common/users/sb-user-id'
import type { StoredResultReport } from '../models/games-users'
import { MAX_STORED_APM, selectPlayerStats } from './player-stats'

const p1 = makeSbUserId(1)
const p2 = makeSbUserId(2)
const p3 = makeSbUserId(3)
const humans = [p1, p2, p3]

function row(userId: SbUserId | null, bwPlayerId: number): RawPlayerResult {
  return {
    userId,
    bwPlayerId,
    stormId: userId === null ? null : bwPlayerId,
    race: 'z',
    victoryState: GameClientResult.Playing,
    alliances: Array.from({ length: 8 }, () => GameClientAllianceState.Unallied),
  }
}

function stats(unitsProduced: number, apm: number | null): ReportedPlayerStats {
  return {
    unitsProduced,
    unitsKilled: unitsProduced + 1,
    unitsLost: unitsProduced + 2,
    mineralsGathered: unitsProduced * 100,
    gasGathered: unitsProduced * 10,
    workerKills: 3,
    workerLosses: 4,
    apm,
  }
}

/**
 * A version 3 report by `reporter` whose game ran `time` ms, giving each human in `humans` the
 * units produced and APM listed for them.
 */
function v3(
  reporter: SbUserId,
  time: number,
  numbers: Record<number, [unitsProduced: number, apm: number | null]>,
): StoredResultReport {
  return {
    kind: 'raw',
    reporter,
    raw: {
      version: 3,
      time,
      players: humans.map((id, i) => ({ ...row(id, i), ...stats(...numbers[id]) })),
      netPlayers: [],
      localPlayerLoseType: null,
    },
  }
}

function v2(reporter: SbUserId, time: number): StoredResultReport {
  const raw: StoredRawGameResults = {
    version: 2,
    time,
    players: humans.map((id, i) => row(id, i)),
    netPlayers: [],
    localPlayerLoseType: null,
  }
  return { kind: 'raw', reporter, raw }
}

describe('games/player-stats/selectPlayerStats', () => {
  test("takes every player's totals from the longest report", () => {
    const result = selectPlayerStats({
      humans,
      reports: [
        v3(p1, 60_000, { 1: [10, 200], 2: [20, 50], 3: [30, 60] }),
        v3(p2, 180_000, { 1: [11, 70], 2: [21, 120], 3: [31, 90] }),
        v3(p3, 120_000, { 1: [12, 90], 2: [22, 80], 3: [32, 130] }),
      ],
      excludedReporters: new Set(),
    })

    expect(result.get(p1)).toEqual({ version: 1, time: 180_000, ...stats(11, 200) })
    expect(result.get(p2)).toEqual({ version: 1, time: 180_000, ...stats(21, 120) })
    expect(result.get(p3)).toEqual({ version: 1, time: 180_000, ...stats(31, 130) })
  })

  test("takes APM from the player's own report, not from a longer one", () => {
    const result = selectPlayerStats({
      humans,
      reports: [
        // p1 left a minute in: the others' clients divide p1's actions by the whole game
        v3(p1, 60_000, { 1: [10, 240], 2: [20, 50], 3: [30, 60] }),
        v3(p2, 180_000, { 1: [11, 80], 2: [21, 120], 3: [31, 90] }),
      ],
      excludedReporters: new Set(),
    })

    expect(result.get(p1)).toMatchObject({ time: 180_000, unitsProduced: 11, apm: 240 })
  })

  test("ignores a diverged reporter's report, APM included", () => {
    const result = selectPlayerStats({
      humans,
      reports: [
        v3(p1, 120_000, { 1: [10, 100], 2: [20, 110], 3: [30, 120] }),
        v3(p2, 900_000, { 1: [99, 999], 2: [99, 999], 3: [99, 999] }),
        v3(p3, 110_000, { 1: [12, 90], 2: [22, 80], 3: [32, 130] }),
      ],
      excludedReporters: new Set([p2]),
    })

    expect(result.get(p1)).toMatchObject({ time: 120_000, unitsProduced: 10, apm: 100 })
    expect(result.get(p3)).toMatchObject({ time: 120_000, unitsProduced: 30, apm: 130 })
    expect(result.get(p2)).toMatchObject({ time: 120_000, unitsProduced: 20, apm: null })
  })

  test('cuts an APM too large to store down to the most the column holds', () => {
    const result = selectPlayerStats({
      humans,
      reports: [v3(p1, 60_000, { 1: [10, 0xffff_ffff], 2: [20, 50], 3: [30, 60] })],
      excludedReporters: new Set(),
    })

    expect(result.get(p1)!.apm).toBe(MAX_STORED_APM)
  })

  test('gives a player with no version 3 report of their own totals but no APM', () => {
    const result = selectPlayerStats({
      humans,
      reports: [v3(p1, 60_000, { 1: [10, 240], 2: [20, 50], 3: [30, 60] }), v2(p2, 180_000), null],
      excludedReporters: new Set(),
    })

    expect(result.get(p2)).toEqual({ version: 1, time: 60_000, ...stats(20, null) })
    expect(result.get(p3)).toEqual({ version: 1, time: 60_000, ...stats(30, null) })
  })

  test('stores nothing for a game with no version 3 report', () => {
    const result = selectPlayerStats({
      humans,
      reports: [v2(p1, 60_000), v2(p2, 90_000), null],
      excludedReporters: new Set(),
    })

    expect(result.size).toBe(0)
  })

  test('stores nothing when every version 3 report was discarded', () => {
    const result = selectPlayerStats({
      humans,
      reports: [v3(p1, 60_000, { 1: [10, 240], 2: [20, 50], 3: [30, 60] }), v2(p2, 90_000)],
      excludedReporters: new Set([p1]),
    })

    expect(result.size).toBe(0)
  })

  test('breaks a tie in length by the lowest reporter ID', () => {
    const reports = [
      v3(p3, 60_000, { 1: [30, 1], 2: [30, 1], 3: [30, 1] }),
      v3(p2, 60_000, { 1: [20, 1], 2: [20, 1], 3: [20, 1] }),
    ]
    const forwards = selectPlayerStats({ humans, reports, excludedReporters: new Set() })
    const backwards = selectPlayerStats({
      humans,
      reports: reports.slice().reverse(),
      excludedReporters: new Set(),
    })

    expect(forwards.get(p1)!.unitsProduced).toBe(20)
    expect(backwards.get(p1)!.unitsProduced).toBe(20)
  })

  test('stores nothing for computers', () => {
    const report = v3(p1, 60_000, { 1: [10, 240], 2: [20, 50], 3: [30, 60] })
    if (report.kind !== 'raw' || report.raw.version !== 3) {
      throw new Error('expected a version 3 report')
    }
    report.raw.players.push({ ...row(null, 3), ...stats(50, null) })

    const result = selectPlayerStats({
      humans: [p1],
      reports: [report],
      excludedReporters: new Set(),
    })

    expect(Array.from(result.keys())).toEqual([p1])
  })
})
