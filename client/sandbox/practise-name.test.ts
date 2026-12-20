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
    expect(replayName('C:\\Replays\\LastReplay.rep')).toBe('LastReplay')
    expect(replayName('/home/me/replays/a game.REP')).toBe('a game')
    expect(replayName(undefined)).toBe('')
  })
})
