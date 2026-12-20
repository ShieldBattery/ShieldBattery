import * as React from 'react'
import styled from 'styled-components'
import { RAIL_GAP, railColumnSteps } from './map-discover-rails'

/** The width a rail's grid lays out its columns against. */
const RailContainer = styled.div`
  container: discover-rail / inline-size;
`

/**
 * The container queries giving a rail of cards at least `minCardWidth` wide one column per card
 * that fits, up to `maxColumns`, and taking the cards past the last column out of the layout, so
 * they can't be reached by keyboard either.
 */
function railColumnRules(minCardWidth: number, maxColumns: number): string {
  const steps = railColumnSteps(minCardWidth, RAIL_GAP, maxColumns)
  return steps
    .map((step, i) => {
      const next = steps[i + 1]
      const conditions = [
        step.fromWidth > 0 ? `(width >= ${step.fromWidth}px)` : undefined,
        next ? `(width < ${next.fromWidth}px)` : undefined,
      ]
        .filter(condition => !!condition)
        .join(' and ')
      return `
        @container discover-rail ${conditions} {
          grid-template-columns: repeat(${step.columns}, minmax(0, 1fr));

          & > :nth-child(n + ${step.columns + 1}) {
            display: none;
          }
        }
      `
    })
    .join('')
}

/**
 * One row of cards, as many as fit the width in equal columns, never scrolling sideways. The cards
 * that don't fit aren't shown at all.
 */
const RailGrid = styled.div<{ $minCardWidth: number; $maxColumns: number }>`
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  column-gap: ${RAIL_GAP}px;

  ${props => railColumnRules(props.$minCardWidth, props.$maxColumns)}
`

export function Rail({
  minCardWidth,
  maxColumns,
  children,
}: {
  /** The narrowest a card can be. */
  minCardWidth: number
  /** The most cards the rail holds. */
  maxColumns: number
  children: React.ReactNode
}) {
  return (
    <RailContainer>
      <RailGrid $minCardWidth={minCardWidth} $maxColumns={maxColumns}>
        {children}
      </RailGrid>
    </RailContainer>
  )
}
