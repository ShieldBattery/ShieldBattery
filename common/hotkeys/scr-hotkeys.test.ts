import { describe, expect, test } from 'vitest'
import { SCR_HOTKEY_ACTIONS, ScrHotkeyAction } from './scr-hotkey-data'
import {
  ALL_SCR_HOTKEY_ACTIONS,
  ALL_SCR_HOTKEY_UNITS,
  applyScrHotkeySettings,
  findScrHotkeyConflicts,
  getScrHotkeyPosition,
  isScrHotkeyBindings,
  parseScrHotkeySettings,
  rebindScrHotkey,
  resolveScrHotkeys,
  SCR_HOTKEY_KEYS,
  ScrHotkeyKeys,
  toScrHotkeyBindings,
} from './scr-hotkeys'

/** Rebinds a command, failing the test if the rebind was blocked. */
function rebind(keys: ScrHotkeyKeys, action: ScrHotkeyAction, key: string) {
  const result = rebindScrHotkey(keys, action, key)
  if (result.kind !== 'rebound') {
    throw new Error(`Rebinding ${action} to ${key} was blocked by ${result.blockedBy}`)
  }
  return result
}

describe('common/hotkeys/scr-hotkeys', () => {
  test('every command a unit shows is a known command', () => {
    for (const unit of ALL_SCR_HOTKEY_UNITS) {
      for (const card of unit.cards) {
        for (const action of card.actions) {
          expect(Object.hasOwn(SCR_HOTKEY_ACTIONS, action)).toBe(true)
        }
      }
    }
  })

  test('no two commands sit on the same spot of a card', () => {
    for (const unit of ALL_SCR_HOTKEY_UNITS) {
      for (const card of unit.cards) {
        const spots = card.actions.map(action => {
          const { x, y } = getScrHotkeyPosition(unit, action)
          return `${x},${y}`
        })
        expect(new Set(spots).size, `${unit.unitId} ${card.kind}`).toBe(spots.length)
      }
    }
  })

  test("SC:R's default keys have no conflicts", () => {
    expect(findScrHotkeyConflicts(resolveScrHotkeys({}))).toEqual(new Map())
  })

  test('reads only the keys that differ from the defaults', () => {
    expect(
      parseScrHotkeySettings({ Hotkeys: 'STR_MOVE=m\nSTR_MAKE_T_MARINE=a\nSTR_STOP=S\n' }),
    ).toEqual({ STR_MAKE_T_MARINE: 'a' })
  })

  test('ignores unknown commands and keys SC:R would not accept', () => {
    expect(
      parseScrHotkeySettings({
        Hotkeys: 'STR_PLAYBACK_HELP_PLAY=p\nSTR_MOVE=1\nSTR_ATTACK=ab\ngarbage\nSTR_HOLD=;',
      }),
    ).toEqual({ STR_HOLD: ';' })
  })

  test.each([undefined, '', '$default', '$NoHotkeys', '$device'])(
    'reads the keys whichever profile is recorded as active (%s)',
    profile => {
      expect(
        parseScrHotkeySettings({
          Hotkeys: 'STR_MAKE_T_MARINE=a',
          'General settings': {
            'Starcraft-Active Hotkey Profile': profile,
            'Starcraft-Game Custom Hotkeys': false,
          },
        }),
      ).toEqual({ STR_MAKE_T_MARINE: 'a' })
    },
  )

  test('writes every command, keeping unknown lines and other settings', () => {
    const general = { 'Starcraft-Game Speed': 'Fastest' }
    const written = applyScrHotkeySettings(
      {
        Hotkeys: 'STR_PLAYBACK_HELP_PLAY=p\nSTR_MOVE=q',
        'General settings': general,
        Gamma: 100,
      },
      { STR_MAKE_T_MARINE: 'a' },
    )
    expect(written).toMatchObject({ Gamma: 100, 'General settings': general })
    const lines = (written.Hotkeys as string).trim().split('\n')
    expect(lines).toHaveLength(ALL_SCR_HOTKEY_ACTIONS.length + 1)
    expect(lines).toContain('STR_MAKE_T_MARINE=a')
    expect(lines).toContain('STR_MOVE=m')
    expect(lines).toContain('STR_PLAYBACK_HELP_PLAY=p')
    expect(parseScrHotkeySettings(written)).toEqual({ STR_MAKE_T_MARINE: 'a' })
  })

  test('rebinding to a free key changes only that command', () => {
    const { keys, swapped } = rebind(resolveScrHotkeys({}), 'STR_MAKE_T_MARINE', 'z')
    expect(swapped).toEqual([])
    expect(toScrHotkeyBindings(keys)).toEqual({ STR_MAKE_T_MARINE: 'z' })
  })

  test('rebinding to a key used on the same card swaps the two commands', () => {
    // Marines and Firebats are both trained from the Barracks card.
    const { keys, swapped } = rebind(resolveScrHotkeys({}), 'STR_MAKE_T_MARINE', 'f')
    expect(swapped).toEqual(['STR_MAKE_T_FIREBAT'])
    expect(toScrHotkeyBindings(keys)).toEqual({ STR_MAKE_T_MARINE: 'f', STR_MAKE_T_FIREBAT: 'm' })
  })

  test('rebinding leaves commands that never share a card alone', () => {
    // Train Marine (Barracks) and Build Supply Depot (SCV) are never on one card.
    const { keys, swapped } = rebind(resolveScrHotkeys({}), 'STR_MAKE_T_MARINE', 's')
    expect(swapped).toEqual([])
    expect(keys.STR_BLD_DEPOT).toBe('s')
  })

  test('every rebind from the defaults leaves no conflicts, or names what blocks it', () => {
    const defaults = resolveScrHotkeys({})
    const isCorrect = (action: ScrHotkeyAction, key: string) => {
      const result = rebindScrHotkey(defaults, action, key)
      return result.kind === 'rebound'
        ? result.keys[action] === key && findScrHotkeyConflicts(result.keys).size === 0
        : defaults[result.takenBy] === key && defaults[result.blockedBy] === defaults[action]
    }
    const wrong = ALL_SCR_HOTKEY_ACTIONS.flatMap(action =>
      [...SCR_HOTKEY_KEYS].filter(key => !isCorrect(action, key)).map(key => `${action}=${key}`),
    )
    expect(wrong).toEqual([])
  })

  test('commands sharing a key on a card conflict with each other', () => {
    const keys = resolveScrHotkeys({ STR_MAKE_T_MARINE: 'f' })
    expect(findScrHotkeyConflicts(keys)).toEqual(
      new Map([
        ['STR_MAKE_T_FIREBAT', ['STR_MAKE_T_MARINE']],
        ['STR_MAKE_T_MARINE', ['STR_MAKE_T_FIREBAT']],
      ]),
    )
  })

  test('validates stored bindings', () => {
    expect(isScrHotkeyBindings({ STR_MOVE: 'q' })).toBe(true)
    expect(isScrHotkeyBindings({})).toBe(true)
    expect(isScrHotkeyBindings({ STR_MOVE: 'Q' })).toBe(false)
    expect(isScrHotkeyBindings({ STR_NOPE: 'q' })).toBe(false)
    expect(isScrHotkeyBindings([])).toBe(false)
    expect(isScrHotkeyBindings(null)).toBe(false)
  })
})
