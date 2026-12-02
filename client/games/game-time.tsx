import styled from 'styled-components'
import { Except } from 'type-fest'
import { getGameDurationString } from '../../common/games/games'
import { RelativeTime } from '../i18n/date-formats'
import { TooltipProps } from '../material/tooltip'

/** Shown in place of a game's length when it's unknown or hidden as a spoiler. */
const GAME_LENGTH_PLACEHOLDER = '—'

/**
 * Returns the text for a finished game's length (e.g. `12:34`), or a placeholder when the length is
 * unknown or `masked` (hidden as a spoiler). Every display of a game's length uses this, so an
 * unknown or hidden length reads the same everywhere.
 */
export function formatGameLength(lengthMs: number | undefined | null, masked = false): string {
  return masked || !lengthMs ? GAME_LENGTH_PLACEHOLDER : getGameDurationString(lengthMs)
}

type GameTimeTooltipProps = Except<TooltipProps, 'text' | 'children' | 'className'>

const TimeAndLengthRoot = styled.span`
  white-space: nowrap;
`

// The tooltip's wrapper takes on its parent's `display`, which is `block` wherever the root is laid
// out as a flex or grid item; forcing it inline keeps the "when" on the same line as the length.
const WhenText = styled(RelativeTime)`
  && {
    display: inline;
  }
`

const LengthText = styled.span`
  font-variant-numeric: tabular-nums;
`

export interface GameTimeAndLengthProps {
  /** Unix ms when the game started. */
  timestampMs: number
  /** How long the game lasted, in ms, if known. */
  lengthMs: number | undefined | null
  /** Hides the length behind the placeholder (e.g. to avoid spoilers). */
  lengthMasked?: boolean
  className?: string
  /** Props for the tooltip on the "when" part, which reveals the full date and time. */
  tooltipProps?: GameTimeTooltipProps
}

/**
 * A compact, single-line summary of a finished game's timing: when it was played, then how long it
 * lasted, e.g. "18h ago · 12:34". Carries no typography or color of its own, so it reads as part of
 * whatever text it's placed in.
 */
export function GameTimeAndLength({
  timestampMs,
  lengthMs,
  lengthMasked = false,
  className,
  tooltipProps,
}: GameTimeAndLengthProps) {
  return (
    <TimeAndLengthRoot className={className}>
      <WhenText timestampMs={timestampMs} tooltipProps={tooltipProps} />
      {' · '}
      <LengthText>{formatGameLength(lengthMs, lengthMasked)}</LengthText>
    </TimeAndLengthRoot>
  )
}
