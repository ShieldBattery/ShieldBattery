import keycode from 'keycode'
import { useKeyListener } from '../keyboard/key-listener'
import { keyEventMatches } from '../material/button'

const ALT_LEFT = { keyCode: keycode('left'), altKey: true }
const ALT_RIGHT = { keyCode: keycode('right'), altKey: true }

/**
 * Moves back/forward through history on Alt+Left/Right, which a browser would handle itself but
 * Electron does not (Chromium already handles the mouse's back/forward buttons). Every key press
 * moves exactly one step (repeats are ignored), which `NavigationTrapProvider` relies on to keep
 * users in a trap.
 *
 * A `KeyListenerBoundary` keeps these keys from the app-wide listener, so a screen inside one that
 * should still move through history (because it has its own history entry) uses this as well.
 */
export function useHistoryNavigationShortcuts() {
  useKeyListener({
    onKeyDown: (event: KeyboardEvent) => {
      if (!IS_ELECTRON) {
        return false
      }

      if (keyEventMatches(event, ALT_LEFT)) {
        if (!event.repeat) {
          history.back()
        }
        return true
      }
      if (keyEventMatches(event, ALT_RIGHT)) {
        if (!event.repeat) {
          history.forward()
        }
        return true
      }

      return false
    },
  })
}
