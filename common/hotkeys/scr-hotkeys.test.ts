import { describe, expect, test } from 'vitest'
import { findHotkeyProblems } from './hotkey-problems'
import { SCR_HOTKEY_ACTIONS, SCR_HOTKEY_UNITS } from './scr-hotkey-data'
import {
  ALL_SCR_HOTKEY_ACTIONS,
  applyScrHotkeySettings,
  isScrHotkeyBindings,
  parseScrHotkeySettings,
  rebindScrHotkey,
  resolveScrHotkeys,
  SCR_CUSTOM_HOTKEY_PROFILE,
  ScrHotkeyKeys,
  toScrHotkeyBindings,
} from './scr-hotkeys'

function commandProblems(keys: ScrHotkeyKeys) {
  return new Set(findHotkeyProblems(keys).keys())
}

function customProfile(hotkeys: string) {
  return {
    Hotkeys: hotkeys,
    'General settings': { 'Starcraft-Active Hotkey Profile': '$device' },
  }
}

describe('common/hotkeys/scr-hotkeys', () => {
  test('every command a unit shows is a known command', () => {
    for (const unit of SCR_HOTKEY_UNITS) {
      for (const card of unit.cards) {
        for (const action of card.actions) {
          expect(Object.hasOwn(SCR_HOTKEY_ACTIONS, action)).toBe(true)
        }
      }
    }
  })

  test("SC:R's default keys have no problems", () => {
    expect(commandProblems(resolveScrHotkeys({}))).toEqual(new Set())
  })

  test('reads only the keys that differ from the defaults', () => {
    expect(
      parseScrHotkeySettings(customProfile('STR_MOVE=m\nSTR_MAKE_T_MARINE=a\nSTR_STOP=S\n')),
    ).toEqual({ STR_MAKE_T_MARINE: 'a' })
  })

  test('ignores unknown commands and keys SC:R would not accept', () => {
    expect(
      parseScrHotkeySettings(
        customProfile('STR_PLAYBACK_HELP_PLAY=p\nSTR_MOVE=1\nSTR_ATTACK=ab\ngarbage\nSTR_HOLD=;'),
      ),
    ).toEqual({ STR_HOLD: ';' })
  })

  test('reads nothing while the custom profile is not the active one', () => {
    expect(parseScrHotkeySettings({ Hotkeys: 'STR_MAKE_T_MARINE=a' })).toEqual({})
    expect(
      parseScrHotkeySettings({
        Hotkeys: 'STR_MAKE_T_MARINE=a',
        'General settings': { 'Starcraft-Active Hotkey Profile': '$default' },
      }),
    ).toEqual({})
  })

  test('writes every command, keeps unknown lines and the rest of the profile group', () => {
    const written = applyScrHotkeySettings(
      {
        Hotkeys: 'STR_PLAYBACK_HELP_PLAY=p\nSTR_MOVE=q',
        'General settings': { 'Starcraft-Game Speed': 'Fastest' },
        Gamma: 100,
      },
      { STR_MAKE_T_MARINE: 'a' },
    )
    expect(written.Gamma).toBe(100)
    expect(written['General settings']).toEqual({
      'Starcraft-Game Speed': 'Fastest',
      'Starcraft-Active Hotkey Profile': SCR_CUSTOM_HOTKEY_PROFILE,
    })
    const lines = (written.Hotkeys as string).trim().split('\n')
    expect(lines).toHaveLength(ALL_SCR_HOTKEY_ACTIONS.length + 1)
    expect(lines).toContain('STR_MAKE_T_MARINE=a')
    expect(lines).toContain('STR_MOVE=m')
    expect(lines).toContain('STR_PLAYBACK_HELP_PLAY=p')
    expect(parseScrHotkeySettings(written)).toEqual({ STR_MAKE_T_MARINE: 'a' })
  })

  test('rebinding takes the key from commands on a shared card', () => {
    // Marines show Move (m) and Stop (s) on the same card.
    const keys = rebindScrHotkey(resolveScrHotkeys({}), 'STR_MOVE', 's')
    expect(keys.STR_MOVE).toBe('s')
    expect(keys.STR_STOP).toBeNull()
    expect(commandProblems(keys)).toEqual(new Set(['STR_STOP']))

    const fixed = rebindScrHotkey(keys, 'STR_STOP', 'm')
    expect(commandProblems(fixed)).toEqual(new Set())
    expect(toScrHotkeyBindings(fixed)).toEqual({ STR_MOVE: 's', STR_STOP: 'm' })
  })

  test('rebinding leaves commands that never share a card alone', () => {
    // Train Marine (Barracks) and Build Supply Depot (SCV) are never on one card.
    const keys = rebindScrHotkey(resolveScrHotkeys({}), 'STR_MAKE_T_MARINE', 's')
    expect(keys.STR_BLD_DEPOT).toBe('s')
    expect(commandProblems(keys)).toEqual(new Set())
  })

  test('flags commands that already share a key on a card', () => {
    const keys = resolveScrHotkeys({ STR_MOVE: 's' })
    expect(commandProblems(keys)).toEqual(new Set(['STR_MOVE', 'STR_STOP']))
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
