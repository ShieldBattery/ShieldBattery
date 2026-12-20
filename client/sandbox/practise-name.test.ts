import { describe, expect, test } from 'vitest'
import { momentTime, replayName } from './practise-name'

describe('client/sandbox/practise-name', () => {
  test('reads a moment as a game clock does', () => {
    // 12:34 of game time is 754 seconds, 17,953 frames at 42 ms.
    expect(momentTime(17953)).toBe('12:34')
    expect(momentTime(0)).toBe('0:00')
    expect(momentTime(1430)).toBe('1:00')
  })

  test('names a replay by its file, without its folder or extension', () => {
    expect(replayName('C:\\Replays\\LastReplay.rep', ['A', 'B'])).toBe('LastReplay')
    expect(replayName('/home/me/replays/a game.REP', [])).toBe('a game')
    expect(replayName(undefined, [])).toBe('')
  })

  test('names a replay kept under an id by its players', () => {
    const kept = 'C:\\Data\\replays\\3f\\01a29243-efa5-7fea-b802-73cb273df13f.rep'
    expect(replayName(kept, ['Mar Sara', 'claude'])).toBe('Mar Sara vs claude')
    expect(replayName(kept, [])).toBe('')
    expect(replayName(undefined, ['A', 'B'])).toBe('A vs B')
  })
})
