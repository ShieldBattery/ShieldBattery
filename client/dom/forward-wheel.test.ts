import { beforeEach, describe, expect, test, vi } from 'vitest'
import { forwardWheelToScroller } from './forward-wheel'

interface ScrollerOptions {
  scrollTop?: number
  scrollHeight?: number
  clientHeight?: number
  overflowY?: string
}

function makeScroller(parent: Element, opts: ScrollerOptions = {}): HTMLElement {
  const el = document.createElement('div')
  el.style.overflowY = opts.overflowY ?? 'auto'
  Object.defineProperty(el, 'scrollHeight', { value: opts.scrollHeight ?? 1000 })
  Object.defineProperty(el, 'clientHeight', { value: opts.clientHeight ?? 100 })
  el.scrollTop = opts.scrollTop ?? 0
  el.scrollTo = vi.fn()
  parent.appendChild(el)
  return el
}

let time = 0
function wheel(init: WheelEventInit & { timeStamp?: number } = {}): WheelEvent {
  time += 1000
  const event = new WheelEvent('wheel', { deltaY: 100, ...init })
  Object.defineProperty(event, 'timeStamp', { value: init.timeStamp ?? time })
  // happy-dom's WheelEvent does not copy modifier keys from the init dictionary.
  Object.defineProperty(event, 'ctrlKey', { value: init.ctrlKey ?? false })
  return event
}

describe('client/dom/forward-wheel', () => {
  let boundary: HTMLElement

  beforeEach(() => {
    document.body.innerHTML = ''
    boundary = document.createElement('div')
    document.body.appendChild(boundary)
    window.matchMedia = vi.fn().mockReturnValue({ matches: false })
  })

  function hitAt(el: Element | null) {
    document.elementFromPoint = vi.fn().mockReturnValue(el)
  }

  test('scrolls the innermost scrollable ancestor', () => {
    const outer = makeScroller(boundary)
    const inner = makeScroller(outer)
    const leaf = document.createElement('span')
    inner.appendChild(leaf)
    hitAt(leaf)

    forwardWheelToScroller(wheel(), boundary, 10)

    expect(inner.scrollTo).toHaveBeenCalledWith({ top: 100, left: 0, behavior: 'smooth' })
    expect(outer.scrollTo).not.toHaveBeenCalled()
  })

  test('skips an ancestor already at its end and uses the next one up', () => {
    const outer = makeScroller(boundary)
    const inner = makeScroller(outer, { scrollTop: 900 })
    hitAt(inner)

    forwardWheelToScroller(wheel(), boundary, 10)

    expect(inner.scrollTo).not.toHaveBeenCalled()
    expect(outer.scrollTo).toHaveBeenCalled()
  })

  test('ignores a scrollable element whose overflow is not scrollable', () => {
    const hidden = makeScroller(boundary, { overflowY: 'hidden' })
    hitAt(hidden)

    forwardWheelToScroller(wheel(), boundary, 10)

    expect(hidden.scrollTo).not.toHaveBeenCalled()
  })

  test('does nothing when the hit is outside the boundary', () => {
    const outside = makeScroller(document.body)
    hitAt(outside)

    forwardWheelToScroller(wheel(), boundary, 10)

    expect(outside.scrollTo).not.toHaveBeenCalled()
  })

  test('does nothing for pinch-zoom wheel events', () => {
    const scroller = makeScroller(boundary)
    hitAt(scroller)

    forwardWheelToScroller(wheel({ ctrlKey: true }), boundary, 10)

    expect(scroller.scrollTo).not.toHaveBeenCalled()
  })

  test('accumulates quick notches from the pending target', () => {
    const scroller = makeScroller(boundary)
    hitAt(scroller)

    forwardWheelToScroller(wheel({ timeStamp: 5000 }), boundary, 10)
    // scrollTop stays 0 as if the animation had not progressed
    forwardWheelToScroller(wheel({ timeStamp: 5100 }), boundary, 10)

    expect(scroller.scrollTo).toHaveBeenLastCalledWith({ top: 200, left: 0, behavior: 'smooth' })
  })

  test('uses instant behavior for small deltas and reduced motion', () => {
    const scroller = makeScroller(boundary)
    hitAt(scroller)

    forwardWheelToScroller(wheel({ deltaY: 10 }), boundary, 10)
    expect(scroller.scrollTo).toHaveBeenLastCalledWith({ top: 10, left: 0, behavior: 'instant' })

    window.matchMedia = vi.fn().mockReturnValue({ matches: true })
    forwardWheelToScroller(wheel({ deltaY: 100 }), boundary, 10)
    expect(scroller.scrollTo).toHaveBeenLastCalledWith({ top: 100, left: 0, behavior: 'instant' })
  })
})
