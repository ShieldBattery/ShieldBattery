import { describe, expect, test } from 'vitest'
import { getPressedScrHotkeyKey } from './pressed-key'

function press(key: string, code: string, modifiers: Partial<KeyboardEvent> = {}) {
  const result = getPressedScrHotkeyKey({
    key,
    code,
    ctrlKey: false,
    altKey: false,
    metaKey: false,
    ...modifiers,
  })
  return result.kind === 'key' ? result.key : result.kind
}

describe('client/settings/game/hotkeys/pressed-key', () => {
  test('takes what the key types', () => {
    expect(press('s', 'KeyS')).toBe('s')
    expect(press('S', 'KeyS', { shiftKey: true })).toBe('s')
    expect(press(';', 'Semicolon')).toBe(';')
    // The key labeled Z on a German keyboard.
    expect(press('z', 'KeyY')).toBe('z')
  })

  test('takes the Latin letter of a key that types another script', () => {
    expect(press('Process', 'KeyS')).toBe('s')
    expect(press('ㄴ', 'KeyS')).toBe('s')
    expect(press('ы', 'KeyS')).toBe('s')
    expect(press('х', 'BracketLeft')).toBe('[')
  })

  test('rejects keys SC:R does not take', () => {
    expect(press('1', 'Digit1')).toBe('unusable')
    expect(press('F5', 'F5')).toBe('unusable')
    expect(press('Enter', 'Enter')).toBe('unusable')
    expect(press('ö', 'Semicolon')).toBe('unusable')
    expect(press('Process', 'Digit1')).toBe('unusable')
    expect(press('s', 'KeyS', { ctrlKey: true })).toBe('unusable')
  })

  test('waits through a modifier pressed on its own', () => {
    expect(press('Shift', 'ShiftLeft', { shiftKey: true })).toBe('modifier')
    expect(press('Control', 'ControlLeft', { ctrlKey: true })).toBe('modifier')
  })
})
