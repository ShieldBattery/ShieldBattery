import { useTranslation } from 'react-i18next'
import { Except } from 'type-fest'
import { Tooltip, TooltipProps } from '../material/tooltip'
import { useCurrentMinuteMs } from '../react/date-hooks'
import { dateTimeFormat, relativeTimeFormat, useFormat } from './locale-formats'

/** A formatter for short timestamps (e.g. things that just need to show the hour + minute). */
export const shortTimestamp = dateTimeFormat({
  hour: 'numeric',
  minute: '2-digit',
})

/**
 * A formatter for long timestamps (things that need to show the full information about a time
 * down to the minute, including the date). This should generally be used for tooltips on displays
 * of `shortTimestamp`.
 */
export const longTimestamp = dateTimeFormat({
  year: 'numeric',
  month: 'short',
  day: '2-digit',
  hour: 'numeric',
  minute: '2-digit',
})

/**
 * A formatter for long timestamps that includes seconds. This is mostly useful for things that need
 * a very high level of precision, like debug information.
 */
export const longTimestampWithSeconds = dateTimeFormat({
  year: 'numeric',
  month: 'short',
  day: '2-digit',
  hour: 'numeric',
  minute: '2-digit',
  second: '2-digit',
})

/** A formatter for timestamps that shows the full month and day. */
export const monthDay = dateTimeFormat({
  month: 'long',
  day: 'numeric',
})

/** A formatter for timestamps that shows the abbreviated month and day. */
export const shortMonthDay = dateTimeFormat({
  month: 'short',
  day: 'numeric',
})

/**
 * A formatter for timestamps that show a short, relative time since something occurred,
 * e.g. "5m ago", "1d ago".
 */
export const narrowDuration = relativeTimeFormat({
  style: 'narrow',
  numeric: 'always',
})

/** Like `narrowDuration`, but written out in words, e.g. "7 days ago". */
export const longDuration = relativeTimeFormat({
  style: 'long',
  numeric: 'always',
})

export type RelativeTimeStyle = 'narrow' | 'long'

/**
 * Returns a narrow label for how long ago `timestampMs` (unix ms) was, e.g. "18h ago", or "Just now"
 * for anything under a minute old (or the same in words, e.g. "7 days ago", with `style: 'long'`).
 * Refreshes as real time crosses each minute boundary, backed by the shared minute clock rather
 * than a timer of its own.
 */
export function useRelativeTimeText(
  timestampMs: number,
  style: RelativeTimeStyle = 'narrow',
): string {
  const { t } = useTranslation()
  const relativeFormat = useFormat(style === 'long' ? longDuration : narrowDuration)
  const currentMinuteMs = useCurrentMinuteMs()

  // Intl's relative-time units bottom out at seconds, which reads as false precision when the
  // display itself only ever refreshes once a minute.
  return currentMinuteMs - timestampMs < 60_000
    ? t('game.time.justNow', 'Just now')
    : relativeFormat.format(timestampMs, currentMinuteMs)
}

export interface RelativeTimeProps {
  /** Unix ms of the moment being described. */
  timestampMs: number
  /** Applied to the element wrapping the text, so `styled(RelativeTime)` styles the text itself. */
  className?: string
  tooltipProps?: Except<TooltipProps, 'text' | 'children' | 'className'>
  /** Whether the time is abbreviated ("18h ago") or written out ("18 hours ago"). */
  style?: RelativeTimeStyle
}

/**
 * A relative time (e.g. "18h ago", see `useRelativeTimeText`). Hovering reveals the absolute
 * date and time.
 */
export function RelativeTime({
  timestampMs,
  className,
  tooltipProps = {},
  style,
}: RelativeTimeProps) {
  const longTimestampFormat = useFormat(longTimestamp)
  const label = useRelativeTimeText(timestampMs, style)

  return (
    <Tooltip {...tooltipProps} text={longTimestampFormat.format(timestampMs)} className={className}>
      {label}
    </Tooltip>
  )
}

export interface NarrowDurationProps {
  to: Date | number
  from?: Date | number
  className?: string
  tooltipProps?: Except<TooltipProps, 'text' | 'children'>
}

/**
 * A component that formats a timestamp as a short, relative time since something occurred,
 * e.g. "5m ago", "1d ago". It also provides a tooltip to show the exact timestamp.
 */
export function NarrowDuration({ to, from, className, tooltipProps = {} }: NarrowDurationProps) {
  const longTimestampFormat = useFormat(longTimestamp)
  const relativeFormat = useFormat(narrowDuration)
  return (
    <Tooltip {...tooltipProps} text={longTimestampFormat.format(to)}>
      <span className={className}>{relativeFormat.format(to, from)}</span>
    </Tooltip>
  )
}
