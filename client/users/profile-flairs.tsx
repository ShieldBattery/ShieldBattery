import * as React from 'react'
import styled from 'styled-components'
import { labelMedium } from '../styles/typography'

/** A small marker of something notable about a player, shown as a pill in the profile hero. */
export interface ProfileFlair {
  /** Identifies the flair among the others in its list. */
  key: string
  /** A 16px icon that leads the pill. */
  icon: React.ReactNode
  label: string
}

const Root = styled.div`
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
`

const Pill = styled.span`
  ${labelMedium};
  height: 28px;
  padding: 0 10px 0 7px;

  display: inline-flex;
  align-items: center;
  gap: 6px;

  border-radius: 14px;
  background-color: rgb(from var(--color-blue10) r g b / 0.5);
  color: var(--theme-on-surface);
  font-size: 13px;
  white-space: nowrap;
`

const PillIcon = styled.span`
  width: 16px;
  height: 16px;
  flex-shrink: 0;

  display: flex;
  align-items: center;
  justify-content: center;
`

/** A row of flair pills. Renders nothing when there are no flairs. */
export function ProfileFlairs({
  flairs,
  className,
}: {
  flairs: ReadonlyArray<ProfileFlair>
  className?: string
}) {
  if (!flairs.length) {
    return null
  }

  return (
    <Root className={className}>
      {flairs.map(flair => (
        <Pill key={flair.key}>
          <PillIcon aria-hidden={true}>{flair.icon}</PillIcon>
          {flair.label}
        </Pill>
      ))}
    </Root>
  )
}
