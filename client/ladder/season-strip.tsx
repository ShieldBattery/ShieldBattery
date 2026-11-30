import { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import styled, { css } from 'styled-components'
import { MATCHMAKING_BONUS_FREEZE_PERIOD_MS } from '../../common/matchmaking'
import { longTimestamp, shortMonthDay } from '../i18n/date-formats'
import { useFormat } from '../i18n/locale-formats'
import { MaterialIcon } from '../icons/material/material-icon'
import { Tooltip } from '../material/tooltip'
import { useCurrentMinuteMs } from '../react/date-hooks'
import { bodyMedium, bodySmall, labelMedium, singleLine, titleSmall } from '../styles/typography'

const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS
const WEEK_MS = 7 * DAY_MS

/** How long before a season's end the strip starts marking the season as being in its last stretch. */
export const SEASON_FINAL_STRETCH_MS = 14 * DAY_MS

export enum SeasonPhase {
  Regular = 'regular',
  /** Within `SEASON_FINAL_STRETCH_MS` of the end, before the bonus pool freezes. */
  FinalStretch = 'finalStretch',
  /** Within `MATCHMAKING_BONUS_FREEZE_PERIOD_MS` of the end: the bonus pool no longer grows. */
  FinalWeek = 'finalWeek',
}

export interface SeasonProgress {
  /** The week `nowMs` falls in, starting at 1 and never above `totalWeeks`. */
  week: number
  /** The season's length in weeks, rounded up. */
  totalWeeks: number
  /** How far through the season `nowMs` is, from 0 to 1. */
  progress: number
  /** Where on the bar (from 0 to 1) the final stretch begins. */
  finalStretchStart: number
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
    week: Math.min(totalWeeks, Math.floor(elapsedMs / WEEK_MS) + 1),
    totalWeeks,
    progress: clamp01(elapsedMs / lengthMs),
    finalStretchStart: clamp01((endMs - SEASON_FINAL_STRETCH_MS - startMs) / lengthMs),
    phase,
    remainingMs,
  }
}

/**
 * Width of the strip below which the bar moves onto a row of its own under the season's name and
 * the time left. Above it, all three share one row.
 */
const TWO_ROW_BELOW_PX = 680

const Root = styled.div<{ $ending: boolean }>`
  padding: 10px 16px;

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
  grid-template-areas: 'info bar left';
  align-items: center;
  column-gap: 24px;

  @container season-strip (width < ${TWO_ROW_BELOW_PX}px) {
    grid-template-columns: minmax(0, 1fr) auto;
    grid-template-areas:
      'info left'
      'bar bar';
    column-gap: 16px;
    row-gap: 6px;
  }
`

const Info = styled.div`
  grid-area: info;
  min-width: 0;

  display: flex;
  align-items: baseline;
  gap: 8px;
`

const SeasonName = styled.div`
  ${titleSmall};
  ${singleLine};
  min-width: 0;
`

const WeekText = styled.div`
  ${bodyMedium};
  flex-shrink: 0;
  color: var(--theme-on-surface-variant);
`

const BarArea = styled.div`
  grid-area: bar;
  min-width: 0;

  display: flex;
  flex-direction: column;
  gap: 4px;
`

const Track = styled.div`
  position: relative;
  height: 6px;

  background-color: var(--theme-container-highest);
  border-radius: 3px;
  overflow: hidden;
`

const barSegment = css`
  position: absolute;
  top: 0;
  bottom: 0;
`

const FinalStretchTrack = styled.div`
  ${barSegment};
  right: 0;

  background-color: rgb(from var(--theme-amber) r g b / 0.24);
  border-left: 2px solid var(--theme-container-low);
`

const ElapsedFill = styled.div`
  ${barSegment};
  left: 0;

  background-color: var(--theme-primary);
`

const FinalStretchFill = styled.div`
  ${barSegment};

  background-color: var(--theme-amber);
  border-left: 2px solid var(--theme-container-low);
`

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
const TimeLeftTooltip = styled(Tooltip)`
  grid-area: left;
  justify-self: end;
`

const TimeLeft = styled.div<{ $ending: boolean }>`
  ${titleSmall};
  white-space: nowrap;

  color: ${props => (props.$ending ? 'var(--theme-amber)' : 'var(--theme-on-surface)')};
`

export interface SeasonStripProps {
  name: string
  startDate: number
  endDate: number
  className?: string
}

/**
 * Shows how far along a season is: its week out of the total, the time left and a bar from its
 * start to its end. The last two weeks are marked on the bar, and the strip changes its look once
 * the season enters them and again once the bonus pool freezes.
 */
export function SeasonStrip({ name, startDate, endDate, className }: SeasonStripProps) {
  const { t } = useTranslation()
  const shortMonthDayFormat = useFormat(shortMonthDay)
  const longTimestampFormat = useFormat(longTimestamp)
  const nowMs = useCurrentMinuteMs()

  const { week, totalWeeks, progress, finalStretchStart, phase, remainingMs } = getSeasonProgress(
    startDate,
    endDate,
    nowMs,
  )
  const ending = phase !== SeasonPhase.Regular
  const exactEnd = longTimestampFormat.format(endDate)

  const weekText = t('ladder.seasonStrip.week', 'Week {{week}} of {{total}}', {
    week,
    total: totalWeeks,
  })
  const timeLeft =
    remainingMs < DAY_MS
      ? t('ladder.seasonStrip.hoursLeft', {
          defaultValue_one: '{{count}} hour left',
          defaultValue_other: '{{count}} hours left',
          count: Math.max(1, Math.ceil(remainingMs / HOUR_MS)),
        })
      : t('ladder.seasonStrip.daysLeft', {
          defaultValue_one: '{{count}} day left',
          defaultValue_other: '{{count}} days left',
          count: Math.ceil(remainingMs / DAY_MS),
        })

  let phaseLabel: ReactNode = null
  if (phase !== SeasonPhase.Regular) {
    const finalWeek = phase === SeasonPhase.FinalWeek
    phaseLabel = (
      <PhaseTooltip
        text={
          finalWeek
            ? t(
                'ladder.seasonStrip.finalWeekTooltip',
                'The bonus pool stops growing for the last week of the season. Spend your remaining bonus points!',
              )
            : t(
                'ladder.seasonStrip.finalStretchTooltip',
                'Less than two weeks remain in this season.',
              )
        }
        position='bottom'>
        <PhaseLabel>
          <MaterialIcon icon={finalWeek ? 'ac_unit' : 'hourglass_bottom'} size={14} />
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
          <Track
            role='progressbar'
            aria-label={name}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(progress * 100)}
            aria-valuetext={`${weekText}, ${timeLeft}`}>
            <FinalStretchTrack style={{ left: `${finalStretchStart * 100}%` }} />
            <ElapsedFill style={{ width: `${Math.min(progress, finalStretchStart) * 100}%` }} />
            {progress > finalStretchStart ? (
              <FinalStretchFill
                style={{
                  left: `${finalStretchStart * 100}%`,
                  width: `${(progress - finalStretchStart) * 100}%`,
                }}
              />
            ) : null}
          </Track>
          <BarLabels>
            <DateLabel>{shortMonthDayFormat.format(startDate)}</DateLabel>
            {phaseLabel ?? <LabelSpacer />}
            <EndDateTooltip text={exactEnd} position='bottom'>
              <DateLabel>{shortMonthDayFormat.format(endDate)}</DateLabel>
            </EndDateTooltip>
          </BarLabels>
        </BarArea>
        <TimeLeftTooltip text={exactEnd} position='bottom'>
          <TimeLeft $ending={ending}>{timeLeft}</TimeLeft>
        </TimeLeftTooltip>
      </Layout>
    </Root>
  )
}
