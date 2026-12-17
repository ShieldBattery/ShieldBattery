import { isScrHotkeyKey } from '../../../../common/hotkeys/scr-hotkeys'

/** What the keys SC:R accepts besides letters type on a US keyboard, by their position on it. */
const PUNCTUATION_CODES: ReadonlyMap<string, string> = new Map([
  ['Backquote', '`'],
  ['Quote', "'"],
  ['Comma', ','],
  ['Period', '.'],
  ['Semicolon', ';'],
  ['BracketLeft', '['],
  ['Backslash', '\\'],
  ['BracketRight', ']'],
])

const MODIFIER_KEYS: ReadonlySet<string> = new Set([
  'Alt',
  'AltGraph',
  'CapsLock',
  'Control',
  'Fn',
  'Meta',
  'NumLock',
  'ScrollLock',
  'Shift',
])

export type PressedKey =
  | { kind: 'key'; key: string }
  /** A key SC:R doesn't take for a command. */
  | { kind: 'unusable' }
  /** A modifier on its own, which is the start of a key press rather than a choice of key. */
  | { kind: 'modifier' }

/** The key SC:R would know a key press by. */
export function getPressedScrHotkeyKey(
  event: Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'altKey' | 'metaKey'>,
): PressedKey {
  if (MODIFIER_KEYS.has(event.key)) {
    return { kind: 'modifier' }
  }
  if (event.ctrlKey || event.altKey || event.metaKey) {
    return { kind: 'unusable' }
  }

  const typed = event.key.toLowerCase()
  if (isScrHotkeyKey(typed)) {
    return { kind: 'key', key: typed }
  }

  // Korean input reports keys as 'Process' or a jamo, and Cyrillic layouts report Cyrillic letters.
  // Their keys still carry the Latin letters of a US keyboard, which is how players know them. A
  // Latin layout's own letters (such as ö) are not stand-ins for another key.
  const isLatinLayout = event.key !== 'Process' && !/^\P{ASCII}$/u.test(event.key)
  if (isLatinLayout || /^\p{Script=Latin}$/u.test(event.key)) {
    return { kind: 'unusable' }
  }
  const letter = /^Key([A-Z])$/.exec(event.code)?.[1].toLowerCase()
  const key = letter ?? PUNCTUATION_CODES.get(event.code)
  return key ? { kind: 'key', key } : { kind: 'unusable' }
}
