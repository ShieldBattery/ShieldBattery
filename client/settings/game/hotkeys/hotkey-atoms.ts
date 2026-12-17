import { atom } from 'jotai'
import { ScrHotkeyKeys } from '../../../../common/hotkeys/scr-hotkeys'

/**
 * Hotkey edits not saved yet, or `undefined` while there are none. Kept outside the page so moving
 * between settings pages doesn't throw them away; saving or discarding clears it.
 */
export const hotkeyDraftAtom = atom<ScrHotkeyKeys | undefined>(undefined)
