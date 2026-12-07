import { afterEach, describe, expect, it } from 'vitest'
import { blurFocusOutsidePlayContent, targetKeepsEnterKey } from './play-content'

function render(html: string, selector: string): Element {
  document.body.innerHTML = html
  return document.body.querySelector(selector)!
}

describe('client/gameplay-activity/play-content', () => {
  afterEach(() => {
    document.body.innerHTML = ''
  })

  describe('targetKeepsEnterKey', () => {
    it('returns false for the body and a missing target', () => {
      expect(targetKeepsEnterKey(document.body)).toBe(false)
      expect(targetKeepsEnterKey(null)).toBe(false)
    })

    it.each([
      ['a button', '<button id="t">x</button>'],
      ['a link', '<a id="t" href="#">x</a>'],
      ['an element nested in a link', '<a href="#"><span id="t">x</span></a>'],
    ])('returns false for %s outside the play content', (_name, html) => {
      expect(targetKeepsEnterKey(render(html, '#t'))).toBe(false)
    })

    it.each([
      ['a button', '<button id="t">x</button>'],
      ['a link', '<a id="t" href="#">x</a>'],
      ['an element nested in a button', '<button><span id="t">x</span></button>'],
    ])('returns true for %s inside the play content', (_name, html) => {
      const target = render(`<div data-play-content>${html}</div>`, '#t')
      expect(targetKeepsEnterKey(target)).toBe(true)
    })

    it('returns false for a non-interactive element inside the play content', () => {
      const target = render('<div data-play-content><div id="t">x</div></div>', '#t')
      expect(targetKeepsEnterKey(target)).toBe(false)
    })

    it.each([
      ['an input', '<input id="t">'],
      ['a textarea', '<textarea id="t"></textarea>'],
      ['a select', '<select id="t"></select>'],
      ['a contenteditable element', '<div id="t" contenteditable="true">x</div>'],
    ])('returns true for %s outside the play content', (_name, html) => {
      expect(targetKeepsEnterKey(render(html, '#t'))).toBe(true)
    })
  })

  describe('blurFocusOutsidePlayContent', () => {
    it.each([
      ['a link', '<a id="t" href="#">x</a>'],
      ['a button', '<button id="t">x</button>'],
    ])('blurs %s outside the play content', (_name, html) => {
      const target = render(html, '#t') as HTMLElement
      target.focus()
      expect(document.activeElement).toBe(target)

      blurFocusOutsidePlayContent()

      expect(document.activeElement).not.toBe(target)
    })

    it('keeps focus on a button inside the play content', () => {
      const target = render('<div data-play-content><button id="t">x</button></div>', '#t')
      ;(target as HTMLElement).focus()

      blurFocusOutsidePlayContent()

      expect(document.activeElement).toBe(target)
    })

    it('does nothing when nothing is focused', () => {
      document.body.innerHTML = '<button>x</button>'
      expect(() => blurFocusOutsidePlayContent()).not.toThrow()
    })
  })
})
