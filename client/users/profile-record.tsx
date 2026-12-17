import * as React from 'react'
import styled from 'styled-components'
import { inter } from '../styles/typography'

const DisplayDash = styled.span`
  ${inter};
  position: relative;
  top: -0.06em;
  margin: 0 0.257em;

  font-size: 0.7em;
  font-weight: 400;
`

const Inline = styled.span`
  font-variant-numeric: tabular-nums;
`

export interface ProfileRecordProps {
  wins: number
  losses: number
  /**
   * `display` is for large figures set in Sofia Sans, where the dash is drawn short so it doesn't
   * dwarf the digits. `inline` is for running text.
   */
  variant: 'display' | 'inline'
  /** Formats the wins and the losses, e.g. with locale grouping. Defaults to plain digits. */
  formatNumber?: (value: number) => string
  className?: string
}

/** A win-loss record written as `58–41`, with an en dash and no "W" or "L". */
export function ProfileRecord({
  wins,
  losses,
  variant,
  formatNumber = String,
  className,
}: ProfileRecordProps) {
  if (variant === 'display') {
    return (
      <span className={className}>
        {formatNumber(wins)}
        <DisplayDash>{'\u2013'}</DisplayDash>
        {formatNumber(losses)}
      </span>
    )
  }

  return (
    <Inline className={className}>
      {formatNumber(wins)}
      {'\u00A0\u2013\u00A0'}
      {formatNumber(losses)}
    </Inline>
  )
}
