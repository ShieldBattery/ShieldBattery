import { useEffect, useState } from 'react'
import styled from 'styled-components'
import { Except } from 'type-fest'
import { getGameDurationString } from '../../common/games/games'
import { longTimestamp, RelativeTime, shortTimestamp } from '../i18n/date-formats'
import { useFormat } from '../i18n/locale-formats'
import { registerSecondsListener } from '../matchmaking/elapsed-time'
import { Tooltip, TooltipProps } from '../material/tooltip'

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

export interface GamePlayedTimeProps {
  /** Unix ms when the game started. */
  timestampMs: number
  /**
   * `relative` shows how long ago the game was played (e.g. "18h ago"); `timeOfDay` shows the hour
   * and minute it started (e.g. "21:40"), for places where the date is already shown nearby.
   */
  format: 'relative' | 'timeOfDay'
  className?: string
  tooltipProps?: GameTimeTooltipProps
}

/** When a game was played. Hovering reveals the full date and time. */
export function GamePlayedTime({
  timestampMs,
  format,
  className,
  tooltipProps = {},
}: GamePlayedTimeProps) {
  const longTimestampFormat = useFormat(longTimestamp)
  const shortTimestampFormat = useFormat(shortTimestamp)

  if (format === 'relative') {
    return (
      <RelativeTime timestampMs={timestampMs} className={className} tooltipProps={tooltipProps} />
    )
  }

  return (
    <Tooltip {...tooltipProps} text={longTimestampFormat.format(timestampMs)} className={className}>
      {shortTimestampFormat.format(timestampMs)}
    </Tooltip>
  )
}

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

/**
 * Where a live game's elapsed time comes from: either a server snapshot of how long the game had
 * been running when it was serialized (`elapsedMs`), or the game's start time (`startTime`, unix ms).
 */
export type GameElapsedTimeSource =
  | { elapsedMs: number; startTime?: undefined }
  | { startTime: number; elapsedMs?: undefined }

interface LocalClockReading {
  /** Monotonic, for measuring how much time has passed locally. */
  perfMs: number
  /** Wall clock, for comparing against a unix timestamp. */
  wallMs: number
}

function readLocalClock(): LocalClockReading {
  return { perfMs: performance.now(), wallMs: Date.now() }
}

/**
 * Returns how long a live game has been running, formatted like a game length (e.g. `12:34`),
 * ticking up each second on the shared once-a-second tick.
 *
 * An `elapsedMs` snapshot is anchored against the local clock on the first render (see
 * `GameElapsedTime`), so a caller that receives fresh snapshots must remount to re-anchor.
 */
export function useGameElapsedTimeText(source: GameElapsedTimeSource): string {
  const [anchor] = useState(readLocalClock)
  const [now, setNow] = useState(anchor)

  useEffect(() => registerSecondsListener(() => setNow(readLocalClock())), [])

  const elapsedMs =
    source.elapsedMs !== undefined
      ? source.elapsedMs + (now.perfMs - anchor.perfMs)
      : Math.max(0, now.wallMs - source.startTime)
  return getGameDurationString(elapsedMs)
}

const ElapsedTimeText = styled.span`
  font-variant-numeric: tabular-nums;
`

function AnchoredElapsedTime({
  source,
  className,
}: {
  source: GameElapsedTimeSource
  className?: string
}) {
  const text = useGameElapsedTimeText(source)
  return <ElapsedTimeText className={className}>{text}</ElapsedTimeText>
}

export type GameElapsedTimeProps = GameElapsedTimeSource & { className?: string }

/**
 * How long a live game has been running (e.g. `12:34`, `01:02:03`), ticking up while you watch.
 *
 * Client and server share no wall clock, so an `elapsedMs` snapshot (taken when the server
 * serialized it) is anchored against the local clock as it arrives and counted up from there. That
 * anchor is a mount-time reading, so a fresh snapshot remounts the readout to re-anchor it,
 * correcting whatever drift built up since the last one. A `startTime` is counted against the local
 * wall clock instead.
 */
export function GameElapsedTime(props: GameElapsedTimeProps) {
  const source: GameElapsedTimeSource =
    props.elapsedMs !== undefined ? { elapsedMs: props.elapsedMs } : { startTime: props.startTime }
  const key = source.elapsedMs !== undefined ? `e${source.elapsedMs}` : `s${source.startTime}`
  return <AnchoredElapsedTime key={key} source={source} className={props.className} />
}
