import { describe, expect, test } from 'vitest'
import { GetBatchGameResultsResponse } from '../../common/games/games'
import { ReplayLibraryEntry } from '../../common/replays-library'
import { makeSbUserId } from '../../common/users/sb-user-id'
import { applyReplayResults, toReplayGameResults } from './replay-results'

const NOW = 1_800_000_000_000
const HOUR_MS = 60 * 60 * 1000

describe('client/replays/replay-results/toReplayGameResults', () => {
  function convert(response: GetBatchGameResultsResponse['games'], startedAgoMs = HOUR_MS) {
    return toReplayGameResults(new Map([['a', NOW - startedAgoMs]]), { games: response }, NOW)
  }

  test('passes on the players with a result', () => {
    const results: GetBatchGameResultsResponse['games'][number]['results'] = [
      [makeSbUserId(1), { result: 'win', race: 'p', apm: 200 }],
      [makeSbUserId(2), { result: 'loss', race: 't', apm: 200 }],
      [makeSbUserId(3), { result: 'unknown', race: 'z', apm: 200 }],
    ]
    expect(convert([{ id: 'a', results }])).toEqual([
      {
        gameId: 'a',
        results: [
          { userId: 1, result: 'win' },
          { userId: 2, result: 'loss' },
        ],
      },
    ])
  })

  test('a game the server has no record of is left to its replay', () => {
    expect(convert([])).toEqual([{ gameId: 'a' }])
  })

  test('a recent game without results is waited for, and an old one is left to its replay', () => {
    expect(convert([{ id: 'a', results: null }])).toEqual([])
    expect(convert([{ id: 'a', results: null }], 25 * HOUR_MS)).toEqual([{ gameId: 'a' }])
  })
})

describe('client/replays/replay-results/applyReplayResults', () => {
  const entries = [{ id: 1 }, { id: 2 }] as ReplayLibraryEntry[]

  test('fills in the entries the results are for', () => {
    const playerResults = [{ slot: 0, result: 'win' as const }]
    const applied = applyReplayResults(entries, [{ replayId: 2, playerResults }])
    expect(applied).toEqual([{ id: 1 }, { id: 2, playerResults }])
    expect(applied[0]).toBe(entries[0])
  })

  test('keeps the same array when no entry is affected', () => {
    expect(applyReplayResults(entries, [{ replayId: 3, playerResults: [] }])).toBe(entries)
  })
})
