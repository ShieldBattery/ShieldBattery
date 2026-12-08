import { Fragment, useEffect, useState } from 'react'
import styled, { css } from 'styled-components'
import { ReadonlyDeep } from 'type-fest'
import { Link } from 'wouter'
import { getErrorStack } from '../../../common/errors'
import {
  GetPunishmentContextResponse,
  PunishmentContext,
  PunishmentContextKind,
  PunishmentContextReport,
} from '../../../common/punishment-context'
import { apiUrl, urlPath } from '../../../common/urls'
import { SbUserId } from '../../../common/users/sb-user-id'
import { getGameResultsUrl } from '../../games/action-creators'
import { GameReportTone } from '../../games/game-report-labels'
import { dateTimeFormat, useFormat } from '../../i18n/locale-formats'
import { MaterialIcon } from '../../icons/material/material-icon'
import logger from '../../logging/logger'
import { IconButton, OutlinedButton } from '../../material/button'
import { EllipsizedText } from '../../material/ellipsized-text'
import { Tooltip } from '../../material/tooltip'
import { push } from '../../navigation/routing'
import { fetchJson } from '../../network/fetch'
import { LoadingDotsArea } from '../../progress/dots'
import { useAppDispatch, useAppSelector } from '../../redux-hooks'
import { colorContainerLowest } from '../../styles/colors'
import { bodyMedium, bodySmall, labelMedium } from '../../styles/typography'
import { ConnectedUsername } from '../connected-username'
import { UserProfileSubPage } from '../user-profile-sub-page'
import {
  earlierHeading,
  earlierText,
  filedAbusiveReportsUrl,
  outcomeTone,
  periodText,
  playersRefundedText,
  reasonCountsText,
  refundsHeading,
  reportReasonLabel,
  reportResolutionLabel,
  reportsAgainstUrl,
  resolutionCountsText,
  rowDateIncludesYear,
  showingNewestText,
  togetherWithText,
} from './punishment-context-format'

/** Dates in the period line, e.g. `Nov 29, 2026, 1:00 PM`. */
const dateTimeWithYearFormat = dateTimeFormat({
  year: 'numeric',
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
})

/** Dates of earlier punishments, e.g. `Nov 27, 2026`. */
const dateWithYearFormat = dateTimeFormat({
  year: 'numeric',
  month: 'short',
  day: 'numeric',
})

/** Row dates in the same year as the punishment, e.g. `Dec 2, 2:58 PM`. */
const rowDateFormat = dateTimeFormat({
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
})

/**
 * The surface a context panel sits on. It reads as recessed below the table it expands out of, so
 * it uses the page-level lowest container color. That color is taken from its source constant
 * rather than `--theme-container-lowest`, because containers remap that variable for their
 * children: inside a table that is itself a container, the variable resolves to a lighter level.
 */
export const punishmentContextSurface = css`
  padding: 16px;
  background-color: ${colorContainerLowest};
  --sb-color-background: ${colorContainerLowest};
  color: var(--theme-on-surface);
`

/** The background of a table row whose context panel is open below it. */
export const openPunishmentRowBackground = 'rgb(from var(--theme-on-surface) r g b / 0.08)'

const Root = styled.div`
  ${bodyMedium};
  min-width: 0;
  color: var(--theme-on-surface);
  text-align: left;
  white-space: normal;
`

const SecondaryText = styled.span`
  ${bodySmall};
  color: var(--theme-on-surface-variant);
`

const LeadText = styled.div`
  ${bodyMedium};
  margin-bottom: 4px;
`

const PeriodText = styled.div`
  ${bodySmall};
  color: var(--theme-on-surface-variant);
`

const EmptyText = styled.div`
  ${bodyMedium};
  margin-top: 16px;
`

const SummaryStrip = styled.div`
  margin-top: 16px;
  display: flex;
  flex-wrap: wrap;
  column-gap: 32px;
  row-gap: 16px;
`

const Section = styled.div`
  /* Shrinks (letting its text wrap) only when it is alone on a line and still too wide */
  flex: 0 1 auto;
  min-width: 0;
`

const SectionHeading = styled.div`
  ${labelMedium};
  margin-bottom: 8px;
  color: var(--theme-on-surface-variant);
`

const BodyText = styled.div`
  ${bodyMedium};
`

const CountsLine = styled.div`
  ${bodyMedium};

  & + & {
    margin-top: 2px;
  }
`

const LinkedAccounts = styled.div`
  ${bodyMedium};
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  column-gap: 4px;
  row-gap: 4px;
  min-width: 0;
`

const LinkedAccount = styled.span`
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
`

const AdminPageButton = styled(IconButton)`
  /* Keeps the 48px touch target from making its line taller than a line of text */
  margin-block: -14px;
`

const EventGrid = styled.div<{ $columns: number }>`
  display: grid;
  grid-template-columns: repeat(${props => props.$columns}, max-content);
  column-gap: 12px;
  row-gap: 4px;
  align-items: baseline;

  & > * {
    min-width: 0;
    white-space: nowrap;
  }
`

const MutedText = styled.span`
  color: var(--theme-on-surface-variant);
`

const Footer = styled.div`
  ${bodySmall};
  margin-top: 8px;
  color: var(--theme-on-surface-variant);
`

const ReportSections = styled.div`
  margin-top: 16px;
  display: flex;
  flex-direction: column;
  gap: 16px;
  min-width: 0;
`

const ReportGrid = styled.div<{ $filed: boolean }>`
  display: grid;
  grid-template-columns: ${props =>
    props.$filed
      ? '108px max-content max-content minmax(0, 1fr) max-content'
      : '108px max-content max-content max-content minmax(0, 1fr) max-content'};
  column-gap: 12px;
  row-gap: 4px;
  align-items: baseline;
  margin-top: ${props => (props.$filed ? '0' : '8px')};
  min-width: 0;

  & > * {
    min-width: 0;
    white-space: nowrap;
  }
`

const HeaderCell = styled.div`
  ${labelMedium};
  padding-bottom: 2px;
  color: var(--theme-on-surface-variant);
`

const outcomeColors: Record<GameReportTone, string> = {
  positive: 'var(--theme-positive)',
  muted: 'var(--theme-on-surface-variant)',
  pending: 'var(--theme-amber)',
}

const OutcomeCell = styled.div<{ $tone: GameReportTone }>`
  color: ${props => outcomeColors[props.$tone]};
`

const NotesCell = styled.div`
  ${bodySmall};
  display: flex;
  align-items: baseline;
  overflow: hidden;
  color: var(--theme-on-surface-variant);
`

const OriginChip = styled.span`
  ${labelMedium};
  flex-shrink: 0;
  margin-right: 8px;
  padding: 2px 8px;
  border-radius: 8px;

  background: var(--theme-grey-blue-container);
  color: var(--theme-on-grey-blue-container);
`

const NotesText = styled(EllipsizedText)`
  flex: 0 1 auto;
  min-width: 0;
`

const ErrorRow = styled.div`
  display: flex;
  align-items: center;
  gap: 16px;
`

const ErrorText = styled.div`
  ${bodyMedium};
  color: var(--theme-error);
`

export type PunishmentContextViewState =
  | { status: 'loading' }
  | { status: 'error'; onRetry: () => void }
  | { status: 'loaded'; context: ReadonlyDeep<PunishmentContext> }

/** Shows what led up to a ban or restriction, or the state of loading it. */
export function PunishmentContextView({
  kind,
  state,
}: {
  kind: PunishmentContextKind
  state: PunishmentContextViewState
}) {
  switch (state.status) {
    case 'loading':
      return (
        <Root>
          <LoadingDotsArea />
        </Root>
      )
    case 'error':
      return (
        <Root>
          <ErrorRow>
            <ErrorText>Couldn't load what led up to this {kind}.</ErrorText>
            <OutlinedButton label='Retry' onClick={state.onRetry} />
          </ErrorRow>
        </Root>
      )
    case 'loaded':
      return <LoadedContext context={state.context} />
    default:
      return state satisfies never
  }
}

function LoadedContext({ context }: { context: ReadonlyDeep<PunishmentContext> }) {
  const dateTimeWithYearFormatter = useFormat(dateTimeWithYearFormat)
  const dateWithYearFormatter = useFormat(dateWithYearFormat)

  const { kind, subjectId, earlier, linkedAccounts, refunds, manualResolutions, reports } = context
  const filed = context.filedAbusiveReports
  const hasFiled = !!filed && filed.total > 0
  const hasSummary =
    earlier.total > 0 ||
    linkedAccounts.length > 0 ||
    refunds.total > 0 ||
    manualResolutions.total > 0
  const hasReports = hasFiled || reports.total > 0

  return (
    <Root>
      {subjectId !== context.userId ? (
        <LeadText>
          Applied because linked account <ConnectedUsername userId={subjectId} /> was{' '}
          {kind === 'ban' ? 'banned' : 'restricted'}. Showing what led up to that {kind}.
        </LeadText>
      ) : null}
      <PeriodText>{periodText(context, t => dateTimeWithYearFormatter.format(t))}</PeriodText>
      {!hasSummary && !hasReports ? (
        <EmptyText>Nothing else is recorded for this period.</EmptyText>
      ) : null}
      {hasSummary ? (
        <SummaryStrip>
          {earlier.total > 0 ? (
            <Section>
              <SectionHeading>{earlierHeading(kind, context.restrictionKind)}</SectionHeading>
              <BodyText>
                {earlierText(kind, earlier, t => dateWithYearFormatter.format(t))}
              </BodyText>
            </Section>
          ) : null}
          {linkedAccounts.length > 0 ? (
            <LinkedAccountsView lead={togetherWithText(kind)} userIds={linkedAccounts} />
          ) : null}
          {refunds.total > 0 ? (
            <Section>
              <SectionHeading>{refundsHeading(context.nextPunishmentStart)}</SectionHeading>
              <EventGrid $columns={4}>
                {refunds.rows.map((r, i) => (
                  <Fragment key={`${r.gameId}|${r.refundedAt}|${i}`}>
                    <RowTime time={r.refundedAt} punishmentStartTime={context.startTime} />
                    <ActorOrFallback userId={r.refundedBy} fallback='System' />
                    <div>{playersRefundedText(r.playersRefunded)}</div>
                    <div>
                      <Link href={getGameResultsUrl(r.gameId)}>View game</Link>
                    </div>
                  </Fragment>
                ))}
              </EventGrid>
              {refunds.total > refunds.rows.length ? (
                <Footer>{showingNewestText(refunds.rows.length, refunds.total)}</Footer>
              ) : null}
            </Section>
          ) : null}
          {manualResolutions.total > 0 ? (
            <Section>
              <SectionHeading>Manually resolved games</SectionHeading>
              <EventGrid $columns={3}>
                {manualResolutions.rows.map((r, i) => (
                  <Fragment key={`${r.gameId}|${r.resolvedAt}|${i}`}>
                    <RowTime time={r.resolvedAt} punishmentStartTime={context.startTime} />
                    <ActorOrFallback userId={r.resolvedBy} fallback='Unknown' />
                    <div>
                      <Link href={getGameResultsUrl(r.gameId)}>View game</Link>
                    </div>
                  </Fragment>
                ))}
              </EventGrid>
              {manualResolutions.total > manualResolutions.rows.length ? (
                <Footer>
                  {showingNewestText(manualResolutions.rows.length, manualResolutions.total)}
                </Footer>
              ) : null}
            </Section>
          ) : null}
        </SummaryStrip>
      ) : null}
      {hasReports ? (
        <ReportSections>
          {hasFiled ? (
            <Section>
              <SectionHeading>
                Reports filed by <ConnectedUsername userId={subjectId} /> resolved as abusive (
                {filed.total})
              </SectionHeading>
              {filed.rows?.length ? (
                <ReportRows
                  rows={filed.rows}
                  total={filed.total}
                  filed={true}
                  context={context}
                  viewAllUrl={filedAbusiveReportsUrl(subjectId)}
                />
              ) : null}
            </Section>
          ) : null}
          {reports.total > 0 ? (
            <Section>
              <SectionHeading>
                Reports against <ConnectedUsername userId={subjectId} /> ({reports.total})
              </SectionHeading>
              <CountsLine>{reasonCountsText(reports.byReason)}</CountsLine>
              {/* Without access to report rows, the outcomes are summed up instead */}
              {!reports.rows ? (
                <CountsLine>{resolutionCountsText(reports.byResolution)}</CountsLine>
              ) : null}
              {reports.rows?.length ? (
                <ReportRows
                  rows={reports.rows}
                  total={reports.total}
                  filed={false}
                  context={context}
                  viewAllUrl={reportsAgainstUrl(subjectId)}
                />
              ) : null}
            </Section>
          ) : null}
        </ReportSections>
      ) : null}
    </Root>
  )
}

function RowTime({ time, punishmentStartTime }: { time: number; punishmentStartTime: number }) {
  const rowDateFormatter = useFormat(rowDateFormat)
  const withYearFormatter = useFormat(dateTimeWithYearFormat)
  const formatter = rowDateIncludesYear(time, punishmentStartTime)
    ? withYearFormatter
    : rowDateFormatter
  return (
    <div>
      <SecondaryText>{formatter.format(time)}</SecondaryText>
    </div>
  )
}

function ActorOrFallback({ userId, fallback }: { userId?: SbUserId; fallback: string }) {
  return (
    <div>
      {userId !== undefined ? (
        <ConnectedUsername userId={userId} />
      ) : (
        <MutedText>{fallback}</MutedText>
      )}
    </div>
  )
}

/** A "Linked accounts" section: a lead-in phrase followed by each account with an admin page link. */
export function LinkedAccountsView({
  lead,
  userIds,
}: {
  lead: string
  userIds: ReadonlyArray<SbUserId>
}) {
  return (
    <Section>
      <SectionHeading>Linked accounts</SectionHeading>
      <LinkedAccounts>
        <span>{lead}</span>
        {userIds.map(userId => (
          <LinkedAccountName key={userId} userId={userId} />
        ))}
      </LinkedAccounts>
    </Section>
  )
}

function LinkedAccountName({ userId }: { userId: SbUserId }) {
  const user = useAppSelector(s => s.users.byId.get(userId))
  return (
    <LinkedAccount>
      <ConnectedUsername userId={userId} />
      {user ? (
        <Tooltip text='Open admin page' position='top' tabIndex={-1}>
          <AdminPageButton
            icon={<MaterialIcon icon='shield_person' size={20} />}
            ariaLabel='Open admin page'
            onClick={() =>
              push(urlPath`/users/${user.id}/${user.name}/${UserProfileSubPage.Admin}`)
            }
          />
        </Tooltip>
      ) : null}
    </LinkedAccount>
  )
}

function ReportRows({
  rows,
  total,
  filed,
  context,
  viewAllUrl,
}: {
  rows: ReadonlyArray<ReadonlyDeep<PunishmentContextReport>>
  total: number
  /** Whether these are reports the subject filed, rather than reports against them. */
  filed: boolean
  context: ReadonlyDeep<PunishmentContext>
  viewAllUrl: string
}) {
  return (
    <>
      <ReportGrid $filed={filed}>
        <HeaderCell>When</HeaderCell>
        {!filed ? <HeaderCell>Reason</HeaderCell> : null}
        <HeaderCell>{filed ? 'Reported player' : 'Reporter'}</HeaderCell>
        <HeaderCell>Outcome</HeaderCell>
        <HeaderCell>Notes</HeaderCell>
        <HeaderCell />
        {rows.map(report => (
          <Fragment key={report.id}>
            <RowTime time={report.createdAt} punishmentStartTime={context.startTime} />
            {!filed ? <div>{reportReasonLabel(report.reason)}</div> : null}
            <div>
              <ConnectedUsername userId={report.otherUserId} />
            </div>
            <OutcomeCell $tone={outcomeTone(report.resolution)}>
              {reportResolutionLabel(report.resolution)}
              {report.resolution !== undefined && report.resolverId !== undefined ? (
                <>
                  {' by '}
                  <ConnectedUsername userId={report.resolverId} />
                </>
              ) : null}
            </OutcomeCell>
            <NotesCell>
              {report.id === context.gameReportId ? (
                <OriginChip>Started from this report</OriginChip>
              ) : null}
              {report.resolutionNotes ? <NotesText text={report.resolutionNotes} /> : null}
            </NotesCell>
            <div>
              <Link href={urlPath`/admin/game-reports/${report.id}`}>View report</Link>
            </div>
          </Fragment>
        ))}
      </ReportGrid>
      {total > rows.length ? (
        <Footer>
          {showingNewestText(rows.length, total)} · <Link href={viewAllUrl}>View all reports</Link>
        </Footer>
      ) : null}
    </>
  )
}

type ContextLoadResult =
  | { status: 'loaded'; context: ReadonlyDeep<PunishmentContext> }
  | { status: 'error' }

/**
 * Loads what led up to a ban or restriction when mounted and shows it. Unmounting cancels the
 * request, so a panel that is closed and opened again loads it anew.
 */
export function PunishmentContextPanel({ kind, id }: { kind: PunishmentContextKind; id: string }) {
  const dispatch = useAppDispatch()
  // Bumped by Retry to run the request again
  const [attempt, setAttempt] = useState(0)
  const requestKey = `${kind}|${id}|${attempt}`
  const [result, setResult] = useState<{ key: string; result: ContextLoadResult }>()

  useEffect(() => {
    const abortController = new AbortController()
    const key = `${kind}|${id}|${attempt}`
    fetchJson<GetPunishmentContextResponse>(apiUrl`admin/punishments/${kind}/${id}/context`, {
      signal: abortController.signal,
    })
      .then(response => {
        dispatch({ type: '@users/loadUsers', payload: response.users })
        setResult({ key, result: { status: 'loaded', context: response.context } })
      })
      .catch((err: unknown) => {
        if (abortController.signal.aborted) {
          return
        }
        logger.error(`Error loading punishment context for ${kind} ${id}: ${getErrorStack(err)}`)
        setResult({ key, result: { status: 'error' } })
      })

    return () => abortController.abort()
  }, [kind, id, attempt, dispatch])

  let state: PunishmentContextViewState
  if (result?.key !== requestKey) {
    state = { status: 'loading' }
  } else if (result.result.status === 'error') {
    state = { status: 'error', onRetry: () => setAttempt(a => a + 1) }
  } else {
    state = result.result
  }

  return <PunishmentContextView kind={kind} state={state} />
}

const ToggleTooltip = styled(Tooltip)`
  display: flex;
  justify-content: center;
`

const ToggleButton = styled(IconButton)`
  /* Keeps the 48px touch target from making its row taller than a line of text */
  margin-block: -14px;
`

/** The button that opens and closes a punishment's context panel (or another expandable panel). */
export function PunishmentContextToggle({
  expanded,
  onToggle,
  showLabel = 'Show what led up to this',
  hideLabel = 'Hide what led up to this',
}: {
  expanded: boolean
  onToggle: () => void
  showLabel?: string
  hideLabel?: string
}) {
  const label = expanded ? hideLabel : showLabel
  return (
    <ToggleTooltip text={label} position='left' tabIndex={-1}>
      <ToggleButton
        icon={<MaterialIcon icon={expanded ? 'expand_less' : 'expand_more'} size={24} />}
        ariaLabel={label}
        ariaExpanded={expanded}
        onClick={onToggle}
      />
    </ToggleTooltip>
  )
}
