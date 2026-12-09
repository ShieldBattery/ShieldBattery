import { ReactNode } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { MATCHMAKING_BONUS_FREEZE_PERIOD_MS } from '../../common/matchmaking'
import { longTimestamp, shortMonthDay } from '../i18n/date-formats'
import { useFormat } from '../i18n/locale-formats'
import { MaterialIcon } from '../icons/material/material-icon'
import { Tooltip } from '../material/tooltip'
import { useCurrentMinuteMs } from '../react/date-hooks'
import {
  bodyMedium,
  bodySmall,
  labelMedium,
  singleLine,
  sofiaSansCondensed,
  titleMedium,
} from '../styles/typography'

const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS
const WEEK_MS = 7 * DAY_MS

/** How long before a season's end the strip starts marking the season as being in its last stretch. */
export const SEASON_FINAL_STRETCH_MS = 14 * DAY_MS

/**
 * The most weeks the bar draws as separate segments. Past this the segments get too narrow to read
 * as weeks, so everything before the final two weeks is merged into one segment, and only the final
 * two weeks keep a segment each.
 */
export const MAX_WEEK_SEGMENTS = 26

/** The narrowest a final-stretch segment is drawn, so both stay visible on a very long season. */
const FINAL_SEGMENT_MIN_WIDTH_PX = 6

export enum SeasonPhase {
  Regular = 'regular',
  /** Within `SEASON_FINAL_STRETCH_MS` of the end, before the bonus pool freezes. */
  FinalStretch = 'finalStretch',
  /** Within `MATCHMAKING_BONUS_FREEZE_PERIOD_MS` of the end: the bonus pool no longer grows. */
  FinalWeek = 'finalWeek',
}

export interface SeasonProgress {
  /**
   * The week `nowMs` falls in, starting at 1 and never above `totalWeeks`. Weeks are counted back
   * from the season's end, so the first one is shorter if the season isn't a whole number of weeks.
   */
  week: number
  /** The season's length in weeks, rounded up. */
  totalWeeks: number
  /** How far through the season `nowMs` is, from 0 to 1. */
  progress: number
  phase: SeasonPhase
  /** Time left until the season ends, never below 0. */
  remainingMs: number
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value))
}

export function getSeasonProgress(startMs: number, endMs: number, nowMs: number): SeasonProgress {
  const lengthMs = Math.max(1, endMs - startMs)
  const elapsedMs = Math.max(0, nowMs - startMs)
  const remainingMs = Math.max(0, endMs - nowMs)
  const totalWeeks = Math.max(1, Math.ceil(lengthMs / WEEK_MS))

  let phase = SeasonPhase.Regular
  if (remainingMs <= MATCHMAKING_BONUS_FREEZE_PERIOD_MS) {
    phase = SeasonPhase.FinalWeek
  } else if (remainingMs <= SEASON_FINAL_STRETCH_MS) {
    phase = SeasonPhase.FinalStretch
  }

  return {
    week: Math.min(totalWeeks, Math.max(1, totalWeeks - Math.ceil(remainingMs / WEEK_MS) + 1)),
    totalWeeks,
    progress: clamp01(elapsedMs / lengthMs),
    phase,
    remainingMs,
  }
}

export interface BarSegment {
  /** The segment's length relative to a full week, which sizes it against the others. */
  weeks: number
  /** How much of the segment has elapsed, from 0 to 1. */
  elapsed: number
  /** Whether the segment lies within the last `SEASON_FINAL_STRETCH_MS` of the season. */
  final: boolean
}

/**
 * Splits a season into the bar's segments, in chronological order. Weeks are counted back from the
 * season's end, so a season that isn't a whole number of weeks has a short first segment and the
 * final two weeks are always two whole segments of their own (or all of the segments, if the season
 * is shorter than that). A season with more than `MAX_WEEK_SEGMENTS` weeks merges everything before
 * the final two weeks into one segment.
 */
export function getBarSegments(startMs: number, endMs: number, nowMs: number): BarSegment[] {
  const lengthMs = Math.max(1, endMs - startMs)
  const totalWeeks = Math.ceil(lengthMs / WEEK_MS)
  const finalStartMs = endMs - SEASON_FINAL_STRETCH_MS

  // Each segment's [start, end) in chronological order.
  const spans: Array<[number, number]> = []
  if (totalWeeks > MAX_WEEK_SEGMENTS) {
    spans.push(
      [startMs, finalStartMs],
      [finalStartMs, finalStartMs + WEEK_MS],
      [finalStartMs + WEEK_MS, endMs],
    )
  } else {
    for (let segEnd = endMs; segEnd > startMs; segEnd -= WEEK_MS) {
      spans.unshift([Math.max(startMs, segEnd - WEEK_MS), segEnd])
    }
  }

  return spans.map(([segStart, segEnd]) => ({
    weeks: (segEnd - segStart) / WEEK_MS,
    elapsed: clamp01((nowMs - segStart) / (segEnd - segStart)),
    final: segStart >= finalStartMs,
  }))
}

export interface FinalStretchSpan {
  /**
   * Share of the bar's segment width (the track minus its gaps) that precedes the final stretch,
   * from 0 to 1.
   */
  fraction: number
  /** How many gaps between segments precede the final stretch. */
  gapsBefore: number
}

/**
 * Finds where the final stretch begins along the bar, matching how the segments are laid out: each
 * is sized in proportion to its `weeks`, with a fixed gap between neighbors. If no segment is
 * final, the result is a zero-width span at the bar's end.
 */
export function getFinalStretchSpan(segments: ReadonlyArray<BarSegment>): FinalStretchSpan {
  const k = segments.findIndex(segment => segment.final)
  if (k < 0) {
    return { fraction: 1, gapsBefore: Math.max(0, segments.length - 1) }
  }

  let totalWeeks = 0
  let weeksBefore = 0
  segments.forEach((segment, i) => {
    totalWeeks += segment.weeks
    if (i < k) {
      weeksBefore += segment.weeks
    }
  })
  return { fraction: weeksBefore / totalWeeks, gapsBefore: k }
}

/**
 * Width of the strip below which the bar moves onto a row of its own under the season's name and
 * the time left. Above it, all three share one row.
 */
const TWO_ROW_BELOW_PX = 680

const Root = styled.div<{ $ending: boolean }>`
  padding: 12px 20px;

  container: season-strip / inline-size;

  background-color: var(--theme-container-low);
  border: 1px solid
    ${props =>
      props.$ending
        ? 'rgb(from var(--theme-amber) r g b / 0.4)'
        : 'rgb(from var(--color-blue80) r g b / 0.07)'};
  border-radius: 8px;
`

/** Holds the strip's pieces, laid out against the width of the strip rather than the page. */
const Layout = styled.div`
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  grid-template-areas: 'info bar countdown';
  align-items: center;
  column-gap: 28px;

  @container season-strip (width < ${TWO_ROW_BELOW_PX}px) {
    grid-template-columns: minmax(0, 1fr) auto;
    grid-template-areas:
      'info countdown'
      'bar bar';
    column-gap: 16px;
    row-gap: 10px;
  }
`

const Info = styled.div`
  grid-area: info;
  min-width: 0;
`

const SeasonName = styled.div`
  ${titleMedium};
  ${singleLine};
`

const WeekText = styled.div`
  ${bodyMedium};
  ${singleLine};
  color: var(--theme-on-surface-variant);
`

const BarArea = styled.div`
  grid-area: bar;
  min-width: 0;

  display: flex;
  flex-direction: column;
  gap: 6px;
`

/** The space between the bar's segments. */
const TRACK_GAP_PX = 3

/** Positions the final stretch's hover zone against the bar. */
const TrackArea = styled.div`
  position: relative;
`

const Track = styled.div`
  display: flex;
  gap: ${TRACK_GAP_PX}px;
`

// Spans the final stretch's part of the bar, taller than the bar so it's comfortable to hover. The
// Tooltip's wrapper is what's placed, so it carries the positioning.
const FinalStretchTooltip = styled(Tooltip)<{ $left: string }>`
  position: absolute;
  top: -4px;
  right: 0;
  bottom: -4px;
  left: ${props => props.$left};
`

const FinalStretchZone = styled.div`
  width: 100%;
  height: 100%;
`

const Segment = styled.div<{ $current: boolean; $final: boolean }>`
  position: relative;
  flex-shrink: 1;
  flex-basis: 0;
  min-width: ${props => (props.$final ? `${FINAL_SEGMENT_MIN_WIDTH_PX}px` : '0')};
  height: 8px;

  background-color: ${props => {
    if (props.$final) {
      return 'rgb(from var(--color-blue80) r g b / 0.08)'
    }
    return props.$current
      ? 'rgb(from var(--theme-primary) r g b / 0.28)'
      : 'var(--theme-container-highest)'
  }};
  box-shadow: ${props =>
    props.$final ? 'inset 0 0 0 1px rgb(from var(--color-blue80) r g b / 0.5)' : 'none'};
  border-radius: 2px;
  overflow: hidden;
`

const ElapsedFill = styled.div<{ $final: boolean }>`
  position: absolute;
  top: 0;
  bottom: 0;
  left: 0;
  background-color: ${props => (props.$final ? 'var(--color-blue80)' : 'var(--theme-primary)')};
`

function BarSegmentView({ segment }: { segment: BarSegment }) {
  const { weeks, elapsed, final } = segment
  return (
    <Segment style={{ flexGrow: weeks }} $current={elapsed > 0 && elapsed < 1} $final={final}>
      {elapsed > 0 ? <ElapsedFill style={{ width: `${elapsed * 100}%` }} $final={final} /> : null}
    </Segment>
  )
}

const BarLabels = styled.div`
  ${bodySmall};
  min-width: 0;

  display: flex;
  align-items: center;
  gap: 12px;

  color: var(--theme-on-surface-variant);
`

const DateLabel = styled.div`
  ${singleLine};
  flex-shrink: 0;
`

const EndDateTooltip = styled(Tooltip)`
  flex-shrink: 0;
`

// The Tooltip's wrapper is the flex item here, so it's what has to be allowed to shrink.
const PhaseTooltip = styled(Tooltip)`
  flex: 0 1 auto;
  min-width: 0;
  margin-left: auto;
`

const PhaseLabel = styled.div`
  ${labelMedium};
  min-width: 0;

  display: flex;
  align-items: center;
  gap: 4px;

  color: var(--theme-amber);
`

const PhaseText = styled.span`
  ${singleLine};
  min-width: 0;
`

/** Pushes the end date to the far edge when there's no phase label to do it. */
const LabelSpacer = styled.div`
  flex: 1 1 0;
`

// The Tooltip's wrapper is the grid item, so it carries the placement.
const CountdownTooltip = styled(Tooltip)`
  grid-area: countdown;
  justify-self: end;
`

const Countdown = styled.div`
  ${bodyMedium};
  display: flex;
  align-items: baseline;
  gap: 6px;

  color: var(--theme-on-surface-variant);
  white-space: nowrap;
`

const CountdownNumber = styled.span<{ $ending: boolean }>`
  ${sofiaSansCondensed};
  font-size: 44px;
  line-height: 36px;

  color: ${props => (props.$ending ? 'var(--theme-amber)' : 'var(--theme-on-surface)')};
`

export interface SeasonStripProps {
  name: string
  startDate: number
  endDate: number
  className?: string
}

/**
 * Shows how far along a season is: its name and week out of the total, a bar with a segment per
 * week (counted back from the season's end, so only the first may be short), and the time left. The
 * last two weeks are two whole segments drawn in their own color from the start, and the strip
 * changes its look once the season enters them and again once the bonus pool freezes.
 */
export function SeasonStrip({ name, startDate, endDate, className }: SeasonStripProps) {
  const { t } = useTranslation()
  const shortMonthDayFormat = useFormat(shortMonthDay)
  const longTimestampFormat = useFormat(longTimestamp)
  const nowMs = useCurrentMinuteMs()

  const { week, totalWeeks, progress, phase, remainingMs } = getSeasonProgress(
    startDate,
    endDate,
    nowMs,
  )
  const segments = getBarSegments(startDate, endDate, nowMs)
  const finalSpan = getFinalStretchSpan(segments)
  const finalCount = segments.filter(segment => segment.final).length
  const proportionalLeft = `calc((100% - ${(segments.length - 1) * TRACK_GAP_PX}px) * ${finalSpan.fraction} + ${finalSpan.gapsBefore * TRACK_GAP_PX}px)`
  // The final segments have a minimum width, so on a very long season they start before the
  // proportional position; the zone must start no later than where they actually begin.
  const finalStretchLeft =
    finalCount > 0
      ? `min(${proportionalLeft}, calc(100% - ${finalCount * FINAL_SEGMENT_MIN_WIDTH_PX + (finalCount - 1) * TRACK_GAP_PX}px))`
      : proportionalLeft
  const ending = phase !== SeasonPhase.Regular
  const exactEnd = longTimestampFormat.format(endDate)

  const weekText = t('ladder.seasonStrip.week', 'Week {{week}} of {{total}}', {
    week,
    total: totalWeeks,
  })

  const showHours = remainingMs < DAY_MS
  const count = showHours
    ? Math.max(1, Math.ceil(remainingMs / HOUR_MS))
    : Math.ceil(remainingMs / DAY_MS)
  const countNumber = <CountdownNumber $ending={ending} />
  const countdown = showHours ? (
    <Trans
      t={t}
      i18nKey='ladder.seasonStrip.hoursLeft'
      count={count}
      components={{ number: countNumber }}
      tOptions={{
        defaultValue_one: '<number>{{count}}</number> hour left',
        defaultValue_other: '<number>{{count}}</number> hours left',
      }}
    />
  ) : (
    <Trans
      t={t}
      i18nKey='ladder.seasonStrip.daysLeft'
      count={count}
      components={{ number: countNumber }}
      tOptions={{
        defaultValue_one: '<number>{{count}}</number> day left',
        defaultValue_other: '<number>{{count}}</number> days left',
      }}
    />
  )

  let phaseLabel: ReactNode = null
  if (phase !== SeasonPhase.Regular) {
    const finalWeek = phase === SeasonPhase.FinalWeek
    phaseLabel = (
      <PhaseTooltip
        text={
          finalWeek
            ? t(
                'matchmaking.findMatch.bonusFrozen',
                'This is the last week of the season! Spend your remaining bonus points!',
              )
            : t(
                'ladder.seasonStrip.finalStretchTooltip',
                'Less than two weeks remain in this season.',
              )
        }
        position='bottom'>
        <PhaseLabel>
          {finalWeek ? <MaterialIcon icon='ac_unit' size={14} /> : null}
          <PhaseText>
            {finalWeek
              ? t('ladder.seasonStrip.finalWeek', 'Final week · Bonus pool frozen')
              : t('ladder.seasonStrip.finalStretch', 'Final stretch')}
          </PhaseText>
        </PhaseLabel>
      </PhaseTooltip>
    )
  }

  return (
    <Root className={className} $ending={ending} data-testid='season-strip'>
      <Layout>
        <Info>
          <SeasonName>{name}</SeasonName>
          <WeekText>{weekText}</WeekText>
        </Info>
        <BarArea>
          <TrackArea>
            <Track
              role='progressbar'
              aria-label={name}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(progress * 100)}
              aria-valuetext={weekText}>
              {segments.map((segment, i) => (
                <BarSegmentView key={i} segment={segment} />
              ))}
            </Track>
            <FinalStretchTooltip
              text={t(
                'ladder.seasonStrip.finalStretchBarTooltip',
                'The final two weeks of the season. The bonus pool stops growing in the last week.',
              )}
              position='top'
              $left={finalStretchLeft}>
              <FinalStretchZone />
            </FinalStretchTooltip>
          </TrackArea>
          <BarLabels>
            <DateLabel>{shortMonthDayFormat.format(startDate)}</DateLabel>
            {phaseLabel ?? <LabelSpacer />}
            <EndDateTooltip text={exactEnd} position='bottom'>
              <DateLabel>{shortMonthDayFormat.format(endDate)}</DateLabel>
            </EndDateTooltip>
          </BarLabels>
        </BarArea>
        <CountdownTooltip text={exactEnd} position='bottom'>
          <Countdown>{countdown}</Countdown>
        </CountdownTooltip>
      </Layout>
    </Root>
  )
}
