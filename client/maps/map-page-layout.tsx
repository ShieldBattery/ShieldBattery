import * as React from 'react'
import styled from 'styled-components'
import { SectionLabel } from '../lobbies/room/room-parts'
import { buttonReset } from '../material/button-reset'
import { Card } from '../material/card'
import { elevationPlus1 } from '../material/shadows'
import {
  bodyLarge,
  bodyMedium,
  displayMedium,
  displaySmall,
  labelLarge,
} from '../styles/typography'

// The layout of a page about one map, for a map the server has and for a file on this PC alike.

export const NotFoundText = styled.div`
  ${bodyLarge};
  padding: 32px 16px;
  color: var(--theme-on-surface-variant);
  text-align: center;
`

/** The page's width below which its two columns stack into one. */
const SINGLE_COLUMN_BELOW_PX = 760

export const PageContent = styled.div`
  padding-block: 12px 48px;
  container: map-page / inline-size;

  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 16px;
`

export const Columns = styled.div`
  width: 100%;

  display: grid;
  grid-template-columns: clamp(220px, 40%, 420px) minmax(0, 1fr);
  align-items: start;
  gap: 32px;

  @container map-page (width < ${SINGLE_COLUMN_BELOW_PX}px) {
    grid-template-columns: minmax(0, 1fr);
    gap: 24px;
  }
`

export const LeftColumn = styled.div`
  min-width: 0;

  display: flex;
  flex-direction: column;
  gap: 16px;

  @container map-page (width < ${SINGLE_COLUMN_BELOW_PX}px) {
    width: 100%;
    max-width: 420px;
  }
`

export const RightColumn = styled.div`
  min-width: 0;

  display: flex;
  flex-direction: column;
  gap: 20px;
`

export const HeroFrame = styled.div`
  ${elevationPlus1};
  width: 100%;
  display: block;

  border-radius: 8px;
  overflow: hidden;
  background-color: var(--theme-container);
`

export const HeroButton = styled.button`
  ${buttonReset};
  ${elevationPlus1};
  width: 100%;
  padding: 0;
  display: block;

  border-radius: 8px;
  overflow: hidden;
  background-color: var(--theme-container);
  cursor: zoom-in;

  &:focus-visible {
    outline: 2px solid var(--theme-primary);
    outline-offset: 2px;
  }
`

const FactsCard = styled(Card)`
  padding: 12px 16px;

  display: flex;
  flex-direction: column;
  gap: 10px;
`

const FactRow = styled.div`
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 16px;
`

const FactLabel = styled.div`
  ${bodyMedium};
  color: var(--theme-on-surface-variant);
`

const FactValue = styled.div`
  ${labelLarge};
  color: var(--theme-on-surface);
  text-align: right;
  font-variant-numeric: tabular-nums;
`

/** A fact about a map, as a labeled row of its page's cards. */
export type MapFact = [label: string, value: React.ReactNode]

export function MapFactsCard({ facts }: { facts: ReadonlyArray<MapFact> }) {
  return (
    <FactsCard>
      {facts.map(([label, value]) => (
        <FactRow key={label}>
          <FactLabel>{label}</FactLabel>
          <FactValue>{value}</FactValue>
        </FactRow>
      ))}
    </FactsCard>
  )
}

export const Header = styled.div`
  display: flex;
  flex-direction: column;
  gap: 8px;
`

export const Chips = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
`

export const TitleRow = styled.div`
  display: flex;
  align-items: center;
  gap: 8px;
`

export const Title = styled.h1`
  ${displayMedium};
  min-width: 0;
  margin: 0;
  overflow-wrap: anywhere;
  color: var(--theme-on-surface);

  @container map-page (width < ${SINGLE_COLUMN_BELOW_PX}px) {
    ${displaySmall};
  }
`

export const Description = styled.div`
  ${bodyMedium};
  max-width: 640px;
  color: var(--theme-on-surface-variant);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  user-select: text;
`

/** A quiet line with an icon about who can see the map or where it is. */
export const Notice = styled.div`
  ${bodyMedium};
  display: flex;
  align-items: center;
  gap: 8px;

  color: var(--theme-on-surface-variant);
`

/** A card of prose taken from a map's file: what it says about itself, or how to play it. */
export const ProseCard = styled(Card)`
  padding: 16px 20px;

  display: flex;
  flex-direction: column;
  gap: 8px;

  /* The label lines up with the text under it, which starts flush with the card's padding. */
  & ${SectionLabel} {
    padding: 0;
  }
`

export const ProseText = styled.div`
  ${bodyMedium};
  color: var(--theme-on-surface);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  user-select: text;
`

export const ActionRow = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
`
