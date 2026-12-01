const PIXELS_PER_LINE = 16

/**
 * A wheel notch reports at least this many pixels per event, while high-resolution touchpads send
 * many small deltas that already scroll smoothly on their own.
 */
const NOTCH_DELTA_PX = 50

/**
 * How long a pending scroll target stays valid. Notches arriving within this window of each other
 * are treated as one continuing scroll, since a smooth scroll animation is likely still running.
 */
const CONTINUATION_WINDOW_MS = 300

interface PendingScroll {
  element: Element
  targetTop: number
  targetLeft: number
  time: number
}

let pending: PendingScroll | undefined

function toPixels(delta: number, deltaMode: number, pageSize: number): number {
  switch (deltaMode) {
    case WheelEvent.DOM_DELTA_LINE:
      return delta * PIXELS_PER_LINE
    case WheelEvent.DOM_DELTA_PAGE:
      return delta * pageSize
    default:
      return delta
  }
}

/** Returns whether `element` can scroll along one axis in the direction of `delta`. */
function canScrollAxis(element: Element, vertical: boolean, delta: number): boolean {
  if (delta === 0) {
    return false
  }

  const style = getComputedStyle(element)
  const overflow = vertical ? style.overflowY : style.overflowX
  if (overflow !== 'auto' && overflow !== 'scroll' && overflow !== 'overlay') {
    return false
  }

  const size = vertical ? element.clientHeight : element.clientWidth
  const max = (vertical ? element.scrollHeight : element.scrollWidth) - size
  const position = vertical ? element.scrollTop : element.scrollLeft
  // The tolerance absorbs fractional scroll positions that never quite reach the exact end.
  return delta > 0 ? position < max - 1 : position > 1
}

function clamp(value: number, max: number): number {
  return Math.min(Math.max(value, 0), max)
}

/**
 * Scrolls the scroller that a wheel event would have scrolled had it landed at `probeX` instead of
 * where it did. Used for wheel events over empty layout space (e.g. a centering gutter) that no
 * scroller covers. Picks the innermost scrollable ancestor under the probe point that can still
 * move in the wheel's direction, searching no higher than `boundary`.
 */
export function forwardWheelToScroller(event: WheelEvent, boundary: Element, probeX: number): void {
  if (event.ctrlKey || event.defaultPrevented) {
    return
  }

  const hit = document.elementFromPoint(probeX, event.clientY)
  if (!hit || hit === boundary || !boundary.contains(hit)) {
    return
  }

  for (let el: Element | null = hit; el && el !== boundary; el = el.parentElement) {
    const deltaY = toPixels(event.deltaY, event.deltaMode, el.clientHeight)
    const deltaX = toPixels(event.deltaX, event.deltaMode, el.clientWidth)
    const scrollsY = canScrollAxis(el, true, deltaY)
    const scrollsX = canScrollAxis(el, false, deltaX)
    if (!scrollsY && !scrollsX) {
      continue
    }

    const continuing =
      pending !== undefined &&
      pending.element === el &&
      event.timeStamp - pending.time < CONTINUATION_WINDOW_MS
    const baseTop = continuing ? pending!.targetTop : el.scrollTop
    const baseLeft = continuing ? pending!.targetLeft : el.scrollLeft
    const top = scrollsY ? clamp(baseTop + deltaY, el.scrollHeight - el.clientHeight) : baseTop
    const left = scrollsX ? clamp(baseLeft + deltaX, el.scrollWidth - el.clientWidth) : baseLeft

    const dominant = Math.max(scrollsY ? Math.abs(deltaY) : 0, scrollsX ? Math.abs(deltaX) : 0)
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const behavior = dominant >= NOTCH_DELTA_PX && !reducedMotion ? 'smooth' : 'instant'

    pending = { element: el, targetTop: top, targetLeft: left, time: event.timeStamp }
    el.scrollTo({ top, left, behavior })
    return
  }
}
