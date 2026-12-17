import * as React from 'react'
import { useLayoutEffect, useRef } from 'react'
import styled from 'styled-components'
import { observeResize } from '../dom/dimension-hooks'
import { sofiaSans } from '../styles/typography'
import { fitFontSize, getOpticalMarginLeft } from './fitted-name-metrics'

const Root = styled.div`
  ${sofiaSans};

  width: 100%;
  min-width: 0;

  font-weight: 700;
  line-height: 1.1;
  white-space: nowrap;
`

const Text = styled.span`
  display: inline-block;
  letter-spacing: -0.025em;
`

export interface FittedNameProps {
  name: string
  /** The font size, in pixels, used whenever the name fits at it. */
  maxFontSize: number
  /** The smallest font size, in pixels, the name will shrink to. */
  minFontSize?: number
  /**
   * The font size, in pixels, of the Sofia Sans 600 text this name's first letter should line up
   * with optically (e.g. a title right below it).
   */
  alignToFontSize?: number
  className?: string
  /** Renders the name as another element, e.g. a heading. */
  as?: React.ElementType
}

/**
 * Renders a name on one line in Sofia Sans 700, shrinking the font size until it fits the width of
 * its container. It never wraps or truncates. The container's width must not depend on the name's
 * own width (e.g. a block or a grid cell, not a shrink-wrapped flex item).
 */
export function FittedName({
  name,
  maxFontSize,
  minFontSize = 12,
  alignToFontSize = 22,
  className,
  as,
}: FittedNameProps) {
  const rootRef = useRef<HTMLDivElement>(null)
  const textRef = useRef<HTMLSpanElement>(null)

  useLayoutEffect(() => {
    const root = rootRef.current
    const text = textRef.current
    if (!root || !text) {
      return () => {}
    }

    const fit = () => {
      const available = root.clientWidth
      if (available <= 0) {
        return
      }
      const size = fitFontSize(
        fontSize => {
          text.style.fontSize = `${fontSize}px`
          return text.getBoundingClientRect().width
        },
        available,
        maxFontSize,
        minFontSize,
      )
      text.style.fontSize = `${size}px`
    }

    fit()
    const stopObservingResize = observeResize(root, fit)
    // The web font changes the text's width when it arrives, which the container's size can't tell
    // us about.
    const fonts = document.fonts
    let cancelled = false
    fonts.ready
      .then(() => {
        if (!cancelled) {
          fit()
        }
      })
      .catch(() => {})
    fonts.addEventListener('loadingdone', fit)

    return () => {
      cancelled = true
      stopObservingResize()
      fonts.removeEventListener('loadingdone', fit)
    }
  }, [name, maxFontSize, minFontSize])

  return (
    <Root ref={rootRef} as={as} className={className}>
      <Text
        ref={textRef}
        style={{
          fontSize: maxFontSize,
          marginLeft: getOpticalMarginLeft(name, alignToFontSize),
        }}>
        {name}
      </Text>
    </Root>
  )
}
