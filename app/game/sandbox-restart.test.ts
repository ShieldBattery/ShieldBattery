import { describe, expect, test } from 'vitest'
import { readSandboxRestart } from './sandbox-restart'

const REQUEST = {
  slots: [
    { slot: 0, race: 't', startLocation: 2 },
    { slot: 1, race: 'z' },
  ],
  cheats: ['fastBuild', 'revealMap'],
  inFront: true,
  carriedOver: { speed: 8, paused: true, view: [64, 128] },
}

describe('app/game/sandbox-restart/readSandboxRestart', () => {
  test('reads what the game sent, whatever it carries over', () => {
    expect(readSandboxRestart(REQUEST)).toEqual({ ...REQUEST, cheats: ['revealMap', 'fastBuild'] })
  })

  test('leaves out players and cheats it does not know', () => {
    expect(
      readSandboxRestart({
        ...REQUEST,
        slots: [null, { slot: 0, race: 'r' }, { slot: -1, race: 't' }, REQUEST.slots[1]],
        cheats: ['revealMap', 'winTheGame', 3],
      }),
    ).toMatchObject({ slots: [REQUEST.slots[1]], cheats: ['revealMap'] })
  })

  test('leaves out a start location no map can have', () => {
    for (const startLocation of [8, -1, 1.5, null]) {
      expect(
        readSandboxRestart({ ...REQUEST, slots: [{ slot: 0, race: 'p', startLocation }] })?.slots,
      ).toEqual([{ slot: 0, race: 'p' }])
    }
  })

  test.each([
    ['nothing', undefined],
    ['no players', { ...REQUEST, slots: undefined }],
    ['no cheats', { ...REQUEST, cheats: 'revealMap' }],
    ['no word on the window', { ...REQUEST, inFront: 1 }],
    ['nothing carried over', { ...REQUEST, carriedOver: null }],
  ])('refuses a request with %s', (_, payload) => {
    expect(readSandboxRestart(payload)).toBeUndefined()
  })
})
