/**
 * Selects the element that holds the Play page's own content: its tab strip and the active tab's
 * page. Everything outside of it (the app bar, the social sidebar) is app chrome. `RoutedPlayRoot`
 * sets the attribute.
 */
const PLAY_CONTENT_SELECTOR = '[data-play-content]'

/**
 * Returns whether the target of a key event keeps the Enter key for itself, so a Play page hotkey
 * must leave it alone. Text entry controls always keep it. Buttons and links keep it only inside
 * the Play content: one that is still focused in the app chrome (e.g. the Play button after being
 * clicked) must not swallow the hotkey.
 */
export function targetKeepsEnterKey(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) {
    return false
  }
  if (target.closest('input, select, textarea, [contenteditable="true"]')) {
    return true
  }
  return !!target.closest('button, a')?.closest(PLAY_CONTENT_SELECTOR)
}

/**
 * Removes focus from a control outside the Play content, such as an app bar item that kept focus
 * after being clicked. A key press that a Play page hotkey handles would otherwise make that
 * control show its keyboard focus ring, as if the key had been aimed at it.
 */
export function blurFocusOutsidePlayContent(): void {
  const active = document.activeElement
  if (
    active instanceof HTMLElement &&
    active !== document.body &&
    !active.closest(PLAY_CONTENT_SELECTOR)
  ) {
    active.blur()
  }
}
