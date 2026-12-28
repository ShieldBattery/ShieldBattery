import { useId } from 'react'
import { useTranslation } from 'react-i18next'
import {
  CartesianGrid,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  usePlotArea,
  useXAxisScale,
  useYAxisScale,
  XAxis,
  YAxis,
} from 'recharts'
import styled from 'styled-components'
import {
  getDivisionColor,
  MatchmakingDivision,
  matchmakingDivisionToLabel,
} from '../../common/matchmaking'
import { longTimestamp, monthDay } from '../i18n/date-formats'
import { dateTimeFormat, useFormat } from '../i18n/locale-formats'
import { bodyMedium, bodySmall, labelLarge } from '../styles/typography'
import {
  buildLineSpans,
  buildSeasonTiers,
  dateAxisTicks,
  divisionAtPoint,
  gameAxisTicks,
  plotPoints,
  PlottedPoint,
  RatingAxis,
  RatingChartPoint,
  RatingChartSeason,
  RatingMetric,
  seasonAxisTicks,
  SeasonTiers,
  TIER_STARTS,
  valueExtent,
} from './rating-chart-data'

const ChartArea = styled.div`
  width: 100%;
  height: 260px;
`

const EmptyChart = styled.div`
  ${bodyMedium};
  height: 260px;
  display: grid;
  place-items: center;
  color: var(--theme-on-surface-variant);
`

const TooltipRoot = styled.div`
  ${bodySmall};
  padding: 8px 10px;

  background: var(--theme-container-high);
  border: 1px solid var(--theme-outline-variant);
  border-radius: 6px;
  color: var(--theme-on-surface-variant);
  font-variant-numeric: tabular-nums;
`

const TooltipValue = styled.div`
  ${labelLarge};
  color: var(--theme-on-surface);
`

const longDate = dateTimeFormat({ year: 'numeric', month: 'short', day: 'numeric' })

/** Fills in the metal tiers and draws the borders between them. Has to be inside the chart. */
function TierBands({ seasonTiers }: { seasonTiers: ReadonlyArray<SeasonTiers> }) {
  const clipId = useId()
  const plotArea = usePlotArea()
  const xScale = useXAxisScale()
  const yScale = useYAxisScale()
  if (!plotArea || !xScale || !yScale) return null

  const toPath = (samples: SeasonTiers['samples'], tier: number) =>
    samples.map(s => `${xScale(s.x)},${yScale(s.borders[tier])}`)

  return (
    <g clipPath={`url(#${clipId})`}>
      <clipPath id={clipId}>
        <rect x={plotArea.x} y={plotArea.y} width={plotArea.width} height={plotArea.height} />
      </clipPath>
      {seasonTiers.flatMap(({ seasonId, samples }) =>
        TIER_STARTS.map((division, tier) => {
          const bottom = toPath(samples, tier)
          // The top tier has no upper border, so it fills up to the top of the chart.
          const top =
            tier < TIER_STARTS.length - 1
              ? toPath(samples, tier + 1)
              : samples.map(s => `${xScale(s.x)},${plotArea.y}`)
          const color = getDivisionColor(division)
          return (
            <g key={`${seasonId}-${division}`}>
              <polygon
                points={[...bottom, ...top.reverse()].join(' ')}
                fill={color}
                opacity={0.13}
              />
              {tier > 0 ? (
                <polyline
                  points={bottom.join(' ')}
                  fill='none'
                  stroke={color}
                  strokeOpacity={0.7}
                  strokeWidth={1}
                />
              ) : undefined}
            </g>
          )
        }),
      )}
    </g>
  )
}

function PointTooltip({
  point,
  division,
  metric,
  axis,
  downsampled,
}: {
  point: PlottedPoint
  /** The division to name alongside the value, if there is one. */
  division?: MatchmakingDivision
  metric: RatingMetric
  axis: RatingAxis
  downsampled: boolean
}) {
  const { t } = useTranslation()
  const longDateFormat = useFormat(longDate)
  const longTimestampFormat = useFormat(longTimestamp)
  const value = metric === 'points' ? point.points : point.rating

  return (
    <TooltipRoot>
      <TooltipValue>
        {metric === 'points'
          ? t('users.profile.stats.points', 'Points')
          : t('users.profile.stats.rating', 'MMR')}{' '}
        {Math.round(value ?? 0)}
      </TooltipValue>
      {division ? <div>{matchmakingDivisionToLabel(division, t)}</div> : undefined}
      {axis === 'game' ? (
        <>
          <div>
            {t('users.profile.stats.gameNumber', {
              defaultValue: 'Game {{gameNumber}}',
              gameNumber: point.x,
            })}
          </div>
          {/* Down to the minute: a busy day is dozens of games, and a date alone labels every one
              of them identically. */}
          <div>{longTimestampFormat.format(point.changeDate)}</div>
        </>
      ) : (
        <>
          <div>{longDateFormat.format(point.changeDate)}</div>
          {/* A downsampled day is missing games, so its count and range would be wrong. */}
          {point.day && !downsampled ? (
            <div>
              {t('users.profile.stats.dayGames', {
                defaultValue: '{{count}} games',
                defaultValue_one: '{{count}} game',
                count: point.day.games,
              })}
              {point.day.games > 1
                ? ` (${Math.round(point.day.low)}–${Math.round(point.day.high)})`
                : undefined}
            </div>
          ) : undefined}
        </>
      )}
    </TooltipRoot>
  )
}

export function RatingChart({
  points,
  seasons,
  metric,
  axis,
  solo,
  showSeasonBoundaries,
  downsampled = false,
}: {
  points: ReadonlyArray<RatingChartPoint>
  seasons: ReadonlyArray<RatingChartSeason>
  metric: RatingMetric
  axis: RatingAxis
  solo: boolean
  showSeasonBoundaries: boolean
  /** Whether `points` leaves some of the player's games out. */
  downsampled?: boolean
}) {
  const { t } = useTranslation()
  const monthDayFormat = useFormat(monthDay)

  // The rating view drops placement games entirely -- their rating is hidden -- so
  // everything below (spans, extent, axis, boundaries) works from the plotted subset.
  const plotted = plotPoints(points, metric, axis, seasons)
  const spans = buildLineSpans(plotted, seasons, metric, axis)
  const seasonTiers = metric === 'points' ? buildSeasonTiers(plotted, seasons, solo, axis) : []
  const seasonTicks = showSeasonBoundaries ? seasonAxisTicks(plotted, seasons, axis) : []

  if (!plotted.length) {
    return (
      <EmptyChart>
        {points.length
          ? t('users.profile.stats.ratingInPlacements', 'MMR is hidden during placement matches.')
          : t('users.profile.stats.noGamesInRange', 'No games in this range')}
      </EmptyChart>
    )
  }

  const { min, max } = valueExtent(plotted, metric)
  const lo = metric === 'points' ? 0 : Math.floor((min - 40) / 50) * 50
  const hi = Math.ceil((max + 60) / 50) * 50

  const first = plotted[0].x
  const last = plotted[plotted.length - 1].x
  const tickLabels = new Map(seasonTicks.map(tick => [tick.value, tick.label]))
  let ticks: number[]
  if (showSeasonBoundaries) {
    ticks = seasonTicks.map(tick => tick.value)
  } else if (axis === 'game') {
    ticks = gameAxisTicks(first, last)
  } else {
    ticks = dateAxisTicks(first, last)
  }
  const stroke = metric === 'points' ? 'var(--theme-color-zerg)' : 'var(--theme-color-terran)'
  const boundaries = seasonTicks.map(tick => tick.value).filter(start => start > first)

  // Every line reads from this one series and picks out its own span by index. Giving each line its
  // own data instead would make the chart match the hovered position by index within each of them,
  // highlighting unrelated points.
  const data = plotted.map((point, index) => ({ ...point, index }))
  type Datum = (typeof data)[number]

  return (
    <ChartArea>
      <ResponsiveContainer width='100%' height='100%'>
        <LineChart data={data} margin={{ top: 8, right: 8, bottom: 4, left: 0 }}>
          {/* First, so that the series draws over it. */}
          <TierBands seasonTiers={seasonTiers} />
          <CartesianGrid stroke='var(--theme-outline-variant)' vertical={false} />
          {/* Ticks are labelled with season names where they're season rolls, and with dates or
              game numbers otherwise -- which only happens in the single-season view, so the year
              would be noise. */}
          <XAxis
            dataKey='x'
            type='number'
            scale={axis === 'date' ? 'time' : 'linear'}
            domain={[first, last]}
            ticks={ticks}
            tickFormatter={value =>
              tickLabels.get(value) ??
              (axis === 'date' ? monthDayFormat.format(value) : String(value))
            }
            stroke='var(--theme-on-surface-variant)'
            tick={{ fontSize: 12 }}
            tickLine={false}
          />
          <YAxis
            domain={[lo, hi]}
            stroke='var(--theme-on-surface-variant)'
            tick={{ fontSize: 12 }}
            tickLine={false}
            width={56}
          />
          <Tooltip
            content={({ active, payload }) => {
              const point: PlottedPoint | undefined = payload?.[0]?.payload
              return active && point ? (
                <PointTooltip
                  point={point}
                  division={metric === 'points' ? divisionAtPoint(point, seasons, solo) : undefined}
                  metric={metric}
                  axis={axis}
                  downsampled={downsampled}
                />
              ) : null
            }}
          />
          {showSeasonBoundaries
            ? boundaries.map(start => (
                <ReferenceLine
                  key={start}
                  x={start}
                  stroke='var(--theme-outline)'
                  strokeDasharray='4 4'
                />
              ))
            : undefined}
          {spans.map(({ from, to, isBreak }) => (
            <Line
              key={`${from}-${to}`}
              dataKey={(p: Datum) => (p.index >= from && p.index <= to ? p[metric] : null)}
              // Straight segments between games: a rating is a series of discrete
              // results, and a spline invents curvature between them that reads as
              // movement the player never made.
              type='linear'
              stroke={stroke}
              // Long breaks are only hinted at, so that they don't read as play.
              strokeWidth={isBreak ? 1.5 : 2}
              strokeOpacity={isBreak ? 0.6 : 1}
              strokeDasharray={isBreak ? '2 5' : undefined}
              // A one-point line has no segment, so without a dot it would be invisible -- and
              // they're common (one game in a season, or one day between two breaks).
              dot={from === to ? { r: 3, fill: stroke, strokeWidth: 0 } : false}
              activeDot={isBreak ? false : undefined}
              isAnimationActive={false}
            />
          ))}
        </LineChart>
      </ResponsiveContainer>
    </ChartArea>
  )
}
