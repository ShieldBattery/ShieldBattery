import { ResultOf } from '@graphql-typed-document-node/core'
import { Fragment, useEffect, useEffectEvent, useRef, useState } from 'react'
import styled, { css } from 'styled-components'
import { useQuery } from 'urql'
import { Link } from 'wouter'
import { SbUserId } from '../../common/users/sb-user-id'
import { graphql } from '../gql'
import { longTimestamp } from '../i18n/date-formats'
import { dateTimeFormat, numberFormat, useFormat } from '../i18n/locale-formats'
import { LoadErrorRow } from '../lists/load-error-row'
import { OutlinedButton } from '../material/button'
import { EllipsizedText } from '../material/ellipsized-text'
import { push } from '../navigation/routing'
import { LoadingDotsArea } from '../progress/dots'
import { useCurrentMinuteMs } from '../react/date-hooks'
import {
  bodyMedium,
  bodySmall,
  labelMedium,
  labelSmall,
  singleLine,
  titleMedium,
} from '../styles/typography'
import { ConnectedUsername } from '../users/connected-username'
import { gameReportReasonToLabel } from './game-report-labels'
import { gameReportListUrl } from './game-report-list-url'
import {
  countText,
  dateNeedsYear,
  reportedByText,
  reportedGamesShareText,
  reportedGamesValueText,
  resolutionBreakdownText,
  timesReportedText,
} from './report-history-format'
import { ReportResolutionStats } from './report-stats'

const UserReportHistoryQuery = graphql(/* GraphQL */ `
  query UserReportHistory($userId: SbUserId!) {
    userReportHistory(userId: $userId) {
      id
      userId
      recentDays
      allTime {
        total
        pending
        actioned
        dismissed
        abusive
        duplicate
        games
        reporters
        gamesPlayed
      }
      recent {
        total
        pending
        actioned
        dismissed
        abusive
        duplicate
        games
        reporters
        gamesPlayed
      }
      byReason {
        reason
        total
      }
      lastReportAt
      sinceLastPunishment {
        punishedAt
        reports
      }
      reporters {
        id
        reporterId
        total
        pending
        actioned
        dismissed
        abusive
        duplicate
        lastReportAt
      }
      filed {
        total
        pending
        actioned
        dismissed
        abusive
        duplicate
      }
    }
  }
`)

type UserReportHistoryData = ResultOf<typeof UserReportHistoryQuery>['userReportHistory']
type UserReportHistoryReporter = UserReportHistoryData['reporters'][number]

type Variant = 'full' | 'compact'

const integerFormat = numberFormat({ maximumFractionDigits: 0 })

const dateFormat = dateTimeFormat({
  year: 'numeric',
  month: 'short',
  day: '2-digit',
})

/** Dates in the current year, e.g. `Nov 30`. */
const shortDateFormat = dateTimeFormat({
  month: 'short',
  day: '2-digit',
})

const CompactRoot = styled.div`
  min-width: 0;

  display: flex;
  flex-direction: column;
  gap: 16px;
`

const FullRoot = styled.div`
  width: 100%;
  max-width: 960px;
  margin: 0 auto;

  display: flex;
  flex-direction: column;
  gap: 24px;
`

const FullSection = styled.section`
  padding: 16px;

  display: flex;
  flex-direction: column;
  gap: 24px;

  border: 1px solid var(--theme-outline-variant);
  border-radius: 4px;
`

const SectionHeader = styled.div`
  min-height: 40px;

  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
`

const SectionTitle = styled.h2`
  ${titleMedium};
  margin: 0;
`

const Section = styled.div`
  min-width: 0;

  display: flex;
  flex-direction: column;
  gap: 6px;
`

const SectionLabel = styled.div`
  ${labelMedium};
  color: var(--theme-on-surface-variant);
`

const SectionLabelRow = styled.div`
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  column-gap: 8px;
`

const MutedText = styled.span`
  color: var(--theme-on-surface-variant);
`

const SmallMutedText = styled.div`
  ${bodySmall};
  color: var(--theme-on-surface-variant);
`

const EmptyText = styled.div`
  ${bodyMedium};
  color: var(--theme-on-surface-variant);
`

/** Columns that hold the spread table and facts on one side, the reasons on the other. */
const OverviewColumns = styled.div`
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(280px, 1fr));
  column-gap: 32px;
  row-gap: 24px;
  align-items: start;
`

const OverviewColumn = styled.div`
  min-width: 0;

  display: flex;
  flex-direction: column;
  gap: 16px;
`

const numberCell = css`
  text-align: right;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
`

const SpreadGrid = styled.div`
  ${bodyMedium};

  display: grid;
  grid-template-columns: minmax(0, 1fr) max-content max-content;
  column-gap: 16px;
  row-gap: 2px;
  align-items: baseline;
`

const GridHeaderCell = styled.div`
  ${labelMedium};
  padding-bottom: 2px;
  color: var(--theme-on-surface-variant);
  white-space: nowrap;
`

const GridNumberHeaderCell = styled(GridHeaderCell)`
  text-align: right;
`

const RowLabel = styled.div`
  ${singleLine};
  min-width: 0;
`

const NumberValue = styled.div<{ $muted?: boolean; $negative?: boolean }>`
  ${numberCell};
  color: ${props => {
    if (props.$negative) {
      return 'var(--theme-negative)'
    }
    return props.$muted ? 'var(--theme-on-surface-variant)' : 'var(--theme-on-surface)'
  }};
`

/** The compact layout's spread table and facts, close enough together to read as one block. */
const CompactFigures = styled.div`
  display: flex;
  flex-direction: column;
  gap: 8px;
`

const CompactFactsGrid = styled.div`
  ${bodyMedium};

  display: grid;
  grid-template-columns: minmax(0, 1fr) max-content;
  column-gap: 16px;
  row-gap: 2px;
  align-items: baseline;
`

const FactRowLabel = styled(EllipsizedText)`
  && {
    display: block;
  }

  min-width: 0;
  color: var(--theme-on-surface-variant);
`

const Facts = styled.div`
  ${bodyMedium};

  display: flex;
  flex-direction: column;
  gap: 6px;
`

const FactLabel = styled(MutedText)`
  margin-right: 8px;
`

const NegativeCount = styled.span`
  color: var(--theme-negative);
`

const ReasonGrid = styled.div<{ $variant: Variant }>`
  ${bodyMedium};

  display: grid;
  grid-template-columns: ${props =>
    props.$variant === 'full'
      ? 'max-content max-content minmax(48px, 1fr)'
      : 'minmax(0, 1fr) max-content'};
  column-gap: 12px;
  row-gap: 4px;
  align-items: center;
`

const ReasonLabel = styled.div<{ $muted: boolean }>`
  ${singleLine};
  min-width: 0;
  color: ${props => (props.$muted ? 'var(--theme-on-surface-variant)' : 'var(--theme-on-surface)')};
`

const ReasonBarTrack = styled.div`
  height: 4px;
  border-radius: 2px;
  overflow: hidden;
  background-color: rgb(from var(--theme-on-surface) r g b / 0.08);
`

const ReasonBarFill = styled.div`
  height: 100%;
  border-radius: 2px;
  background-color: var(--theme-on-surface-variant);
`

const ThisReportChip = styled.span`
  ${labelSmall};
  flex-shrink: 0;
  padding: 2px 8px;
  border-radius: 8px;

  background: var(--theme-grey-blue-container);
  color: var(--theme-on-grey-blue-container);
  white-space: nowrap;
`

const ReporterTableScroller = styled.div`
  overflow-x: auto;
`

const ReporterTable = styled.table`
  ${bodyMedium};
  width: 100%;
  border-collapse: collapse;

  th {
    ${labelMedium};
    padding: 4px 8px;
    color: var(--theme-on-surface-variant);
    text-align: left;
    white-space: nowrap;
  }

  td {
    padding: 4px 8px;
    white-space: nowrap;
  }

  /* The player column takes the room the figures don't need */
  th:first-child,
  td:first-child {
    width: 100%;
  }

  tbody tr + tr {
    border-top: 1px solid var(--theme-outline-variant);
  }
`

const currentReporterBackground = 'rgb(from var(--theme-grey-blue) r g b / 0.16)'
const currentReporterAccent = 'inset 3px 0 0 var(--theme-grey-blue)'

const ReporterTableRow = styled.tr<{ $current: boolean }>`
  /* Table rows don't draw shadows, so the accent goes on the row's first cell */
  ${props =>
    props.$current
      ? css`
          background-color: ${currentReporterBackground};

          & > td:first-child {
            box-shadow: ${currentReporterAccent};
          }
        `
      : ''};
`

const NameCellContent = styled.div`
  display: flex;
  align-items: center;
  gap: 8px;
`

const ReporterName = styled(ConnectedUsername)`
  ${singleLine};
  min-width: 0;
`

const NumberHeader = styled.th`
  && {
    text-align: right;
  }
`

const NumberCell = styled.td<{ $muted: boolean }>`
  ${numberCell};
  color: ${props => (props.$muted ? 'var(--theme-on-surface-variant)' : 'var(--theme-on-surface)')};
`

const ReporterList = styled.div`
  display: flex;
  flex-direction: column;
  gap: 2px;
`

const CompactReporterRow = styled.div<{ $current: boolean }>`
  padding: 4px 8px;
  border-radius: 4px;

  display: flex;
  flex-direction: column;
  gap: 2px;

  ${props =>
    props.$current
      ? css`
          background-color: ${currentReporterBackground};
          box-shadow: ${currentReporterAccent};
        `
      : ''};
`

const CompactReporterMainLine = styled.div`
  ${bodyMedium};
  min-width: 0;

  display: flex;
  align-items: center;
  gap: 8px;
`

const CompactReporterName = styled(ConnectedUsername)`
  ${singleLine};
  flex: 0 1 auto;
  min-width: 0;
`

const CompactReporterTotal = styled(Link)`
  flex-shrink: 0;
  margin-left: auto;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
`

const CurrentReporterLine = styled.div`
  ${bodyMedium};
  overflow-wrap: anywhere;
`

const ExpanderRow = styled.div`
  display: flex;
`

export interface ReportHistoryProps {
  /** The player whose report history is shown. */
  userId: SbUserId
  /**
   * `full` lays the history out for a page of its own, including the reports the player filed.
   * `compact` fits it into a narrow card, with the list of reporters collapsed.
   */
  variant: Variant
  /** The reporter of the report being reviewed, whose reports are marked out. */
  currentReporterId?: SbUserId
  /** Fetches the history from the server again whenever this changes. */
  refreshToken?: unknown
}

/** A moderator's overview of the game reports a player has received (and, in full, filed). */
export function ReportHistory({
  userId,
  variant,
  currentReporterId,
  refreshToken,
}: ReportHistoryProps) {
  const [{ data, fetching, error }, reexecute] = useQuery({
    query: UserReportHistoryQuery,
    variables: { userId },
    // Report counts change as reports are filed and resolved, so every visit fetches them anew while
    // any cached numbers show in the meantime.
    requestPolicy: 'cache-and-network',
    // The client suspends by default, which would blank whatever page this sits in until the
    // history loads. It shows its own loading state instead.
    context: { suspense: false },
  })

  const refetch = useEffectEvent(() => reexecute({ requestPolicy: 'network-only' }))
  const lastRefreshToken = useRef(refreshToken)
  useEffect(() => {
    if (lastRefreshToken.current !== refreshToken) {
      lastRefreshToken.current = refreshToken
      refetch()
    }
  }, [refreshToken])

  // A result for another player can linger while the query for this one starts
  const history = data?.userReportHistory.userId === userId ? data.userReportHistory : undefined

  if (!history) {
    if (error && !fetching) {
      return (
        <LoadErrorRow
          message="Couldn't load the report history"
          onRetry={() => reexecute({ requestPolicy: 'network-only' })}
        />
      )
    }
    return <LoadingDotsArea />
  }

  if (variant === 'compact') {
    return (
      <CompactRoot>
        <ReceivedReports
          history={history}
          variant='compact'
          currentReporterId={currentReporterId}
        />
      </CompactRoot>
    )
  }

  const receivedUrl = gameReportListUrl({ reportedUserId: userId, includeResolved: true })
  const filedUrl = gameReportListUrl({ reporterId: userId, includeResolved: true })

  return (
    <FullRoot>
      <FullSection>
        <SectionHeader>
          <SectionTitle>Reports received</SectionTitle>
          <OutlinedButton label='View reports' onClick={() => push(receivedUrl)} />
        </SectionHeader>
        <ReceivedReports history={history} variant='full' currentReporterId={currentReporterId} />
      </FullSection>
      <FullSection>
        <SectionHeader>
          <SectionTitle>Reports filed</SectionTitle>
          <OutlinedButton label='View reports' onClick={() => push(filedUrl)} />
        </SectionHeader>
        <ReportResolutionStats
          stats={history.filed}
          highlight='abusive'
          columns={6}
          totalHref={filedUrl}
        />
      </FullSection>
    </FullRoot>
  )
}

function ReceivedReports({
  history,
  variant,
  currentReporterId,
}: {
  history: UserReportHistoryData
  variant: Variant
  currentReporterId: SbUserId | undefined
}) {
  const totalHref = gameReportListUrl({ reportedUserId: history.userId, includeResolved: true })
  const tiles = (
    <ReportResolutionStats
      stats={history.allTime}
      highlight='actioned'
      columns={variant === 'full' ? 6 : 3}
      totalHref={totalHref}
    />
  )

  if (variant === 'compact') {
    return (
      <>
        <Section>
          <SectionLabel>Reports received</SectionLabel>
          {tiles}
        </Section>
        <CompactFigures>
          <SpreadTable history={history} variant='compact' />
          <CompactFacts history={history} />
        </CompactFigures>
        <Reasons history={history} variant='compact' />
        <Reporters history={history} variant='compact' currentReporterId={currentReporterId} />
      </>
    )
  }

  return (
    <>
      {tiles}
      <OverviewColumns>
        <OverviewColumn>
          <SpreadTable history={history} variant='full' />
          <HistoryFacts history={history} />
        </OverviewColumn>
        <OverviewColumn>
          <Reasons history={history} variant='full' />
        </OverviewColumn>
      </OverviewColumns>
      <Reporters history={history} variant='full' currentReporterId={currentReporterId} />
    </>
  )
}

/** How the reports are spread over games and players, all time and recently. */
function SpreadTable({ history, variant }: { history: UserReportHistoryData; variant: Variant }) {
  const numberFormatter = useFormat(integerFormat)
  const formatNumber = (value: number) => numberFormatter.format(value)
  const { allTime, recent } = history
  const rows: Array<[label: string, allTime: number, recent: number]> = [
    ['Reports', allTime.total, recent.total],
    ['Games', allTime.games, recent.games],
    ['Players', allTime.reporters, recent.reporters],
  ]
  // The compact layout's tiles, right above the table, already show these
  if (variant === 'full') {
    rows.push(
      ['Actioned', allTime.actioned, recent.actioned],
      ['Pending', allTime.pending, recent.pending],
    )
  }

  return (
    <SpreadGrid>
      <GridHeaderCell />
      <GridNumberHeaderCell>All time</GridNumberHeaderCell>
      <GridNumberHeaderCell>
        Last {countText(history.recentDays, 'day', 'days', formatNumber)}
      </GridNumberHeaderCell>
      {rows.map(([label, allTimeValue, recentValue]) => (
        <Fragment key={label}>
          <RowLabel>{label}</RowLabel>
          <NumberValue $muted={allTimeValue === 0}>
            {numberFormatter.format(allTimeValue)}
          </NumberValue>
          <NumberValue $muted={recentValue === 0}>
            {numberFormatter.format(recentValue)}
          </NumberValue>
        </Fragment>
      ))}
    </SpreadGrid>
  )
}

function HistoryFacts({ history }: { history: UserReportHistoryData }) {
  const numberFormatter = useFormat(integerFormat)
  const longTimestampFormatter = useFormat(longTimestamp)
  const dateFormatter = useFormat(dateFormat)
  const formatNumber = (value: number) => numberFormatter.format(value)
  const { allTime, recent, recentDays, lastReportAt, sinceLastPunishment } = history

  return (
    <Facts>
      <div>
        <FactLabel>Most recent report</FactLabel>
        {lastReportAt ? longTimestampFormatter.format(new Date(lastReportAt)) : 'None'}
      </div>
      <div>
        <div>
          {reportedGamesShareText(recent.games, recent.gamesPlayed, recentDays, formatNumber)}
        </div>
        <SmallMutedText>
          {countText(allTime.gamesPlayed, 'game', 'games', formatNumber)} played all time
        </SmallMutedText>
      </div>
      {sinceLastPunishment ? (
        <div>
          {sinceLastPunishment.reports > 0 ? (
            <NegativeCount>{formatNumber(sinceLastPunishment.reports)}</NegativeCount>
          ) : (
            formatNumber(sinceLastPunishment.reports)
          )}
          {` ${sinceLastPunishment.reports === 1 ? 'report' : 'reports'} since last punishment ` +
            `on ${dateFormatter.format(new Date(sinceLastPunishment.punishedAt))}`}
        </div>
      ) : null}
    </Facts>
  )
}

/** The facts of `HistoryFacts` as one-line label and value rows, for the narrow card. */
function CompactFacts({ history }: { history: UserReportHistoryData }) {
  const numberFormatter = useFormat(integerFormat)
  const dateFormatter = useFormat(dateFormat)
  const shortDateFormatter = useFormat(shortDateFormat)
  const nowMs = useCurrentMinuteMs()
  const formatNumber = (value: number) => numberFormatter.format(value)
  const { recent, recentDays, lastReportAt, sinceLastPunishment } = history

  let punishedAtText: string | undefined
  if (sinceLastPunishment) {
    const punishedAt = new Date(sinceLastPunishment.punishedAt)
    punishedAtText = dateNeedsYear(punishedAt, new Date(nowMs))
      ? dateFormatter.format(punishedAt)
      : shortDateFormatter.format(punishedAt)
  }

  return (
    <CompactFactsGrid>
      <FactRowLabel text='Most recent report' position='left' />
      <NumberValue $muted={!lastReportAt}>
        {lastReportAt ? dateFormatter.format(new Date(lastReportAt)) : 'None'}
      </NumberValue>
      <FactRowLabel
        text={`Played (${countText(recentDays, 'day', 'days', formatNumber)})`}
        position='left'
      />
      <NumberValue $muted={recent.gamesPlayed === 0}>
        {countText(recent.gamesPlayed, 'game', 'games', formatNumber)}
      </NumberValue>
      <FactRowLabel text='Reported in' position='left' />
      <NumberValue $muted={recent.games === 0}>
        {reportedGamesValueText(recent.games, recent.gamesPlayed, formatNumber)}
      </NumberValue>
      {sinceLastPunishment ? (
        <>
          <FactRowLabel text={`Punished ${punishedAtText}`} position='left' />
          <NumberValue
            $muted={sinceLastPunishment.reports === 0}
            $negative={sinceLastPunishment.reports > 0}>
            {countText(sinceLastPunishment.reports, 'report', 'reports', formatNumber)} since
          </NumberValue>
        </>
      ) : null}
    </CompactFactsGrid>
  )
}

function Reasons({ history, variant }: { history: UserReportHistoryData; variant: Variant }) {
  const numberFormatter = useFormat(integerFormat)
  const reasonsTotal = history.byReason.reduce((sum, r) => sum + r.total, 0)
  // The compact layout lists only the reasons that were given, and none at all without reports
  const reasons = variant === 'full' ? history.byReason : history.byReason.filter(r => r.total > 0)
  if (!reasons.length) {
    return null
  }

  return (
    <Section>
      <SectionLabel>Reasons</SectionLabel>
      <ReasonGrid $variant={variant}>
        {reasons.map(({ reason, total }) => {
          const label = gameReportReasonToLabel(reason)
          return (
            <Fragment key={reason}>
              <ReasonLabel $muted={total === 0}>
                {total > 0 ? (
                  <Link
                    href={gameReportListUrl({
                      reportedUserId: history.userId,
                      reason,
                      includeResolved: true,
                    })}>
                    {label}
                  </Link>
                ) : (
                  label
                )}
              </ReasonLabel>
              <NumberValue $muted={total === 0}>{numberFormatter.format(total)}</NumberValue>
              {variant === 'full' ? (
                <ReasonBarTrack>
                  {total > 0 ? (
                    <ReasonBarFill style={{ width: `${(100 * total) / reasonsTotal}%` }} />
                  ) : null}
                </ReasonBarTrack>
              ) : null}
            </Fragment>
          )
        })}
      </ReasonGrid>
    </Section>
  )
}

function Reporters({
  history,
  variant,
  currentReporterId,
}: {
  history: UserReportHistoryData
  variant: Variant
  currentReporterId: SbUserId | undefined
}) {
  const numberFormatter = useFormat(integerFormat)
  const formatNumber = (value: number) => numberFormatter.format(value)
  const [expanded, setExpanded] = useState(false)
  const { reporters } = history
  const currentReporter =
    currentReporterId !== undefined
      ? reporters.find(r => r.reporterId === currentReporterId)
      : undefined
  const reportsByUrl = (reporterId: SbUserId) =>
    gameReportListUrl({ reportedUserId: history.userId, reporterId, includeResolved: true })

  const heading = (
    <SectionLabelRow>
      <SectionLabel>{reportedByText(history.allTime.reporters, formatNumber)}</SectionLabel>
      {history.allTime.reporters > reporters.length ? (
        <SmallMutedText>Top {formatNumber(reporters.length)} shown</SmallMutedText>
      ) : null}
    </SectionLabelRow>
  )

  if (!reporters.length) {
    return (
      <Section>
        {heading}
        <EmptyText>No reports received</EmptyText>
      </Section>
    )
  }

  if (variant === 'full') {
    return (
      <Section>
        {heading}
        <ReporterTableScroller>
          <ReporterTable>
            <thead>
              <tr>
                <th>Player</th>
                <NumberHeader>Total</NumberHeader>
                <NumberHeader>Actioned</NumberHeader>
                <NumberHeader>Abusive</NumberHeader>
                <NumberHeader>Pending</NumberHeader>
                <NumberHeader>Dismissed</NumberHeader>
                <NumberHeader>Duplicate</NumberHeader>
                <NumberHeader>Last report</NumberHeader>
              </tr>
            </thead>
            <tbody>
              {reporters.map(r => (
                <FullReporterRow
                  key={r.id}
                  reporter={r}
                  current={r.reporterId === currentReporterId}
                  reportsUrl={reportsByUrl(r.reporterId)}
                />
              ))}
            </tbody>
          </ReporterTable>
        </ReporterTableScroller>
      </Section>
    )
  }

  const currentBreakdown = currentReporter
    ? resolutionBreakdownText(currentReporter, formatNumber)
    : ''

  return (
    <Section>
      {heading}
      {/* Once the list is open, the reporter's marked row there says the same */}
      {currentReporter && !expanded ? (
        <div>
          <CurrentReporterLine>
            <ConnectedUsername userId={currentReporter.reporterId} profileSide='left' />{' '}
            {timesReportedText(currentReporter.total, formatNumber)}
          </CurrentReporterLine>
          {currentBreakdown ? <SmallMutedText>{currentBreakdown}</SmallMutedText> : null}
        </div>
      ) : null}
      <ExpanderRow>
        <OutlinedButton
          label={expanded ? 'Hide reporters' : 'Show reporters'}
          iconStart={expanded ? 'expand_less' : 'expand_more'}
          onClick={() => setExpanded(e => !e)}
        />
      </ExpanderRow>
      {expanded ? (
        <ReporterList>
          {reporters.map(r => {
            const breakdown = resolutionBreakdownText(r, formatNumber)
            return (
              <CompactReporterRow key={r.id} $current={r.reporterId === currentReporterId}>
                <CompactReporterMainLine>
                  <CompactReporterName
                    userId={r.reporterId}
                    showTooltipForOverflow='left'
                    profileSide='left'
                  />
                  {r.reporterId === currentReporterId ? (
                    <ThisReportChip>This report</ThisReportChip>
                  ) : null}
                  <CompactReporterTotal href={reportsByUrl(r.reporterId)}>
                    {countText(r.total, 'report', 'reports', formatNumber)}
                  </CompactReporterTotal>
                </CompactReporterMainLine>
                {breakdown ? <SmallMutedText>{breakdown}</SmallMutedText> : null}
              </CompactReporterRow>
            )
          })}
        </ReporterList>
      ) : null}
    </Section>
  )
}

function FullReporterRow({
  reporter,
  current,
  reportsUrl,
}: {
  reporter: UserReportHistoryReporter
  current: boolean
  reportsUrl: string
}) {
  const numberFormatter = useFormat(integerFormat)
  const dateFormatter = useFormat(dateFormat)
  const counts = [
    reporter.actioned,
    reporter.abusive,
    reporter.pending,
    reporter.dismissed,
    reporter.duplicate,
  ]

  return (
    <ReporterTableRow $current={current}>
      <td>
        <NameCellContent>
          <ReporterName userId={reporter.reporterId} showTooltipForOverflow='top' />
          {current ? <ThisReportChip>This report</ThisReportChip> : null}
        </NameCellContent>
      </td>
      <NumberCell $muted={false}>
        <Link href={reportsUrl}>{numberFormatter.format(reporter.total)}</Link>
      </NumberCell>
      {counts.map((count, i) => (
        <NumberCell key={i} $muted={count === 0}>
          {numberFormatter.format(count)}
        </NumberCell>
      ))}
      <NumberCell $muted={true}>{dateFormatter.format(new Date(reporter.lastReportAt))}</NumberCell>
    </ReporterTableRow>
  )
}
