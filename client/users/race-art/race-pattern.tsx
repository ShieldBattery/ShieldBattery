import * as React from 'react'
import styled from 'styled-components'
import { RaceChar } from '../../../common/races'
import { getRaceTheme } from '../../styles/colors'
import NeutralPattern from './pattern-neutral.svg?react'
import ProtossPattern from './pattern-protoss.svg?react'
import RandomPattern from './pattern-random.svg?react'
import TerranPattern from './pattern-terran.svg?react'
import ZergPattern from './pattern-zerg.svg?react'

const PATTERNS: Record<RaceChar | 'neutral', React.ComponentType<React.SVGProps<SVGSVGElement>>> = {
  z: ZergPattern,
  t: TerranPattern,
  p: ProtossPattern,
  r: RandomPattern,
  neutral: NeutralPattern,
}

const PatternRoot = styled.svg<{ $race: RaceChar | undefined; $size: number }>`
  width: ${props => props.$size}px;
  height: ${props => props.$size}px;
  flex-shrink: 0;

  color: ${props => getRaceTheme(props.$race).pattern};
  fill: currentColor;
`

export interface RacePatternProps {
  /** The race whose art to draw, or `undefined` for the neutral emblem. */
  race: RaceChar | undefined
  /** The width and height of the (square) art, in pixels. */
  size: number
  className?: string
}

/** Large decorative art for a race, drawn in its pattern tone. */
export function RacePattern({ race, size, className }: RacePatternProps) {
  return (
    <PatternRoot
      as={PATTERNS[race ?? 'neutral']}
      $race={race}
      $size={size}
      className={className}
      aria-hidden={true}
      focusable={false}
    />
  )
}
