import { describe, expect, test } from 'vitest'
import { countHotkeyProblems, findHotkeyProblems, worstHotkeyProblem } from './hotkey-problems'
import { SCR_HOTKEY_UNITS } from './scr-hotkey-data'
import { rebindScrHotkey, resolveScrHotkeys } from './scr-hotkeys'

const BARRACKS = SCR_HOTKEY_UNITS.filter(unit => unit.unitId === 111)

describe('common/hotkeys/hotkey-problems', () => {
  test("SC:R's default keys have none", () => {
    const problems = findHotkeyProblems(resolveScrHotkeys({}))
    expect(countHotkeyProblems(problems)).toEqual({ unassigned: 0, conflicting: 0 })
    expect(worstHotkeyProblem(SCR_HOTKEY_UNITS, problems)).toBeUndefined()
  })

  test('a command whose key was taken is unassigned', () => {
    const problems = findHotkeyProblems(
      rebindScrHotkey(resolveScrHotkeys({}), 'STR_MAKE_T_MARINE', 'f'),
    )
    expect(problems.get('STR_MAKE_T_FIREBAT')).toEqual({ kind: 'unassigned' })
    expect(countHotkeyProblems(problems)).toEqual({ unassigned: 1, conflicting: 0 })
    expect(worstHotkeyProblem(BARRACKS, problems)).toBe('unassigned')
  })

  test('commands sharing a key on a card name each other', () => {
    const problems = findHotkeyProblems(resolveScrHotkeys({ STR_MAKE_T_MARINE: 'f' }))
    expect(problems.get('STR_MAKE_T_MARINE')).toEqual({
      kind: 'conflict',
      with: ['STR_MAKE_T_FIREBAT'],
    })
    expect(problems.get('STR_MAKE_T_FIREBAT')).toEqual({
      kind: 'conflict',
      with: ['STR_MAKE_T_MARINE'],
    })
    expect(countHotkeyProblems(problems)).toEqual({ unassigned: 0, conflicting: 2 })
    expect(worstHotkeyProblem(BARRACKS, problems)).toBe('conflict')
  })
})
