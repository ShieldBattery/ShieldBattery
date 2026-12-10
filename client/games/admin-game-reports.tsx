import { ResultOf } from '@graphql-typed-document-node/core'
import { Fragment, ReactNode, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { useMutation, useQuery } from 'urql'
import { Link, Route, Switch, useSearch } from 'wouter'
import swallowNonBuiltins from '../../common/async/swallow-non-builtins'
import { gameTypeToLabel, isTeamType } from '../../common/games/game-type'
import { getGameDurationString } from '../../common/games/games'
import { replayFrameForSeconds } from '../../common/games/replay-timestamp'
import { getResultLabel, ReconciledResult } from '../../common/games/results'
import { matchmakingTypeToLabel } from '../../common/matchmaking'
import { urlPath } from '../../common/urls'
import { SbUserId } from '../../common/users/sb-user-id'
import {
  AdminGetBansResponse,
  AdminGetRestrictionsResponse,
  banSourceToLabel,
} from '../../common/users/user-network'
import { useSelfPermissions, useSelfUser } from '../auth/auth-utils'
import { openDialog, openSimpleDialog } from '../dialogs/action-creators'
import { DialogType } from '../dialogs/dialog-type'
import { ThunkAction } from '../dispatch-registry'
import { useOverflowingElement } from '../dom/overflowing-element'
import { graphql } from '../gql'
import {
  GameReportFilter,
  GameReportReason,
  GameReportResolution,
  ReconciledResult as GqlReconciledResult,
} from '../gql/graphql'
import { longTimestamp, NarrowDuration } from '../i18n/date-formats'
import { useFormat } from '../i18n/locale-formats'
import { MaterialIcon } from '../icons/material/material-icon'
import logger from '../logging/logger'
import { FilledButton, IconButton, OutlinedButton } from '../material/button'
import { Card } from '../material/card'
import { CheckBox } from '../material/check-box'
import { SelectOption } from '../material/select/option'
import { Select } from '../material/select/select'
import { TextField } from '../material/text-field'
import { Tooltip } from '../material/tooltip'
import { push, replace } from '../navigation/routing'
import { RequestHandlingSpec } from '../network/abortable-thunk'
import { LoadingDotsArea } from '../progress/dots'
import { useNow } from '../react/date-hooks'
import { useAppDispatch } from '../redux-hooks'
import { watchReplayFromUrl } from '../replays/action-creators'
import { ContainerLevel, containerStyles } from '../styles/colors'
import { selectableTextContainer } from '../styles/text-selection'
import {
  bodyLarge,
  bodyMedium,
  bodySmall,
  labelMedium,
  singleLine,
  titleLarge,
  titleMedium,
} from '../styles/typography'
import { adminGetUserBanHistory, adminGetUserRestrictions } from '../users/action-creators'
import { formatPunishmentLength, isPermanentEndTime } from '../users/admin/punishment-labels'
import { ConnectedUsername } from '../users/connected-username'
import { parseUserIdParam, UserFilterChip } from '../users/user-filter-chip'
import { UserProfileSubPage } from '../users/user-profile-sub-page'
import { DenseUsernameFieldSlot, UsernameField } from '../users/username-field'
import { getGameReplayTimestampUrl, getGameResultsUrl } from './action-creators'
import { getChatSides } from './chat-transcript'
import { ReportChatTranscript } from './chat-transcript-display'
import {
  gameReportReasonToLabel,
  gameReportResolutionToLabel,
  gameReportResolvedTone,
} from './game-report-labels'
import {
  ActivePunishment,
  activePunishmentLabel,
  activePunishments,
  PunishFromReportOutcome,
  punishmentKindLabel,
  punishmentsForReport,
  punishmentStatus,
  ReportPunishment,
  ReportRole,
  UserPunishmentHistory,
} from './report-punishments'

const AdminGameReportsListQuery = graphql(/* GraphQL */ `
  query AdminGameReportsList($filter: GameReportFilter, $first: Int, $after: String) {
    gameReports(filter: $filter, first: $first, after: $after) {
      edges {
        node {
          id
          reason
          details
          createdAt
          resolvedAt
          resolution
          reporter {
            id
          }
          reportedUser {
            id
          }
        }
      }
      pageInfo {
        hasNextPage
        endCursor
      }
    }
  }
`)

const AdminGameReportQuery = graphql(/* GraphQL */ `
  query AdminGameReport($id: UUID!) {
    gameReport(id: $id) {
      id
      reason
      details
      gameTimeSeconds
      createdAt
      resolvedAt
      resolution
      resolutionNotes
      reporter {
        id
        name
      }
      reportedUser {
        id
        name
      }
      resolver {
        id
      }
      game {
        id
        startTime
        gameLength
        results {
          id
          result {
            result
          }
        }
        map {
          id
          name
        }
        config {
          __typename
          ... on GameConfigDataLobby {
            gameType
            teams {
              isComputer
              user {
                id
                name
              }
            }
          }
          ... on GameConfigDataMatchmaking {
            gameType
            gameSourceExtra {
              matchmakingType
            }
            teams {
              isComputer
              user {
                id
                name
              }
            }
          }
        }
      }
      replay {
        replayFileId
        hash
        url
      }
      replays {
        replayFileId
        hash
        url
        uploadedByUserId
        frames
      }
      draftMessages {
        id
        userId
        sentAt
        text
      }
      reporterStats {
        total
        actioned
        dismissed
        abusive
        duplicate
        pending
      }
      reportedUserStats {
        total
        actioned
        dismissed
        abusive
        duplicate
        pending
      }
      siblingReports {
        id
        reason
        details
        gameTimeSeconds
        createdAt
        resolvedAt
        resolution
        reporter {
          id
        }
      }
    }
  }
`)

const ResolveGameReportMutation = graphql(/* GraphQL */ `
  mutation ResolveGameReport($id: UUID!, $resolution: GameReportResolution!, $notes: String) {
    resolveGameReport(id: $id, resolution: $resolution, notes: $notes) {
      id
      resolvedAt
      resolution
      resolutionNotes
      resolver {
        id
      }
    }
  }
`)

const ResolveSiblingReportsMutation = graphql(/* GraphQL */ `
  mutation ResolveSiblingReports($id: UUID!, $resolution: GameReportResolution!, $notes: String) {
    resolveSiblingReports(id: $id, resolution: $resolution, notes: $notes)
  }
`)

/** Describes when, in game time, a report filed while its game was being played was made. */
function ReportedGameTime({
  gameId,
  gameTimeSeconds,
  onWatchReplay,
}: {
  gameId: string | undefined
  gameTimeSeconds: number
  onWatchReplay: ((fromSeconds: number) => void) | undefined
}) {
  const { t } = useTranslation()
  const label = t('gameReport.admin.reportedAtGameTime', 'Reported at {{gameTime}} in game', {
    gameTime: getGameDurationString(gameTimeSeconds * 1000),
  })

  return gameId ? (
    <Link
      href={getGameReplayTimestampUrl(gameId, gameTimeSeconds)}
      onClick={event => {
        if (IS_ELECTRON && onWatchReplay) {
          // Reports grant reviewers replay access even for games restricted to participants.
          event.preventDefault()
          onWatchReplay(gameTimeSeconds)
        }
      }}>
      {label}
    </Link>
  ) : (
    label
  )
}

/** "Pending" / the resolution label / "Resolved" for a report's resolved state. */
function resolvedStatusLabel(
  resolvedAt: unknown,
  resolution: GameReportResolution | null | undefined,
): string {
  if (!resolvedAt) {
    return 'Pending'
  }
  return resolution ? gameReportResolutionToLabel(resolution) : 'Resolved'
}

const Content = styled.div`
  max-width: 960px;
  margin: 0 16px;
  overflow-y: auto;
`

const PageHeadline = styled.div`
  ${titleLarge};
`

const HeadlineAndButton = styled.div`
  height: 48px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-top: 8px;
  margin-bottom: 8px;
`

const FilterBar = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 16px;
  margin-bottom: 16px;
`

const FilterSelect = styled(Select)`
  flex: 0 0 240px;
`

const ErrorText = styled.div`
  ${bodyLarge};
  color: var(--theme-error);
`

const NotFoundText = styled.div`
  ${bodyLarge};
  color: var(--theme-on-surface-variant);
`

const EmptyText = styled(NotFoundText)`
  padding: 32px 16px;
  text-align: center;
`

const SiblingList = styled.div`
  display: flex;
  flex-direction: column;
  gap: 6px;
`

const SiblingRow = styled.div`
  ${bodyMedium};
  display: flex;
  align-items: center;
  gap: 12px;
`

const SiblingReporter = styled.div`
  flex: 1 1 auto;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
`

const SiblingReason = styled.div`
  flex: 0 0 auto;
  color: var(--theme-on-surface-variant);
`

const SIBLING_TONE_COLORS = {
  positive: 'var(--theme-positive)',
  muted: 'var(--theme-on-surface-variant)',
  pending: 'var(--theme-amber)',
} as const

const SiblingStatus = styled.div<{ $tone: keyof typeof SIBLING_TONE_COLORS }>`
  ${labelMedium};
  flex: 0 0 auto;
  color: ${props => SIBLING_TONE_COLORS[props.$tone]};
`

const ReportTable = styled.div`
  width: 100%;
  border: 1px solid var(--theme-outline-variant);
  border-radius: 4px;
`

const TableRow = styled.div`
  height: 36px;

  display: flex;
  align-items: center;

  cursor: pointer;

  &:nth-child(even) {
    background-color: rgba(255, 255, 255, 0.04);
  }

  &:hover {
    background-color: rgba(255, 255, 255, 0.08);
  }
`

const TableHeader = styled(TableRow)`
  cursor: default;
  font-weight: 500;
`

const TableCell = styled.div`
  height: 100%;
  padding: 8px 16px;

  text-align: left;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
`

const DateCell = styled(TableCell)`
  width: 112px;
  flex-grow: 0;
  flex-shrink: 0;
`

// The filter button is positioned over the cell's right edge rather than taking layout space, so
// the cell's width goes to the name. While the row is hovered or focused the name's room shrinks to
// leave the button clear, so a long name's tail never sits under it; names shorter than that room
// don't move.
const UserCell = styled(TableCell)`
  position: relative;
  width: 160px;
  flex-grow: 0;
  flex-shrink: 0;

  display: flex;
  align-items: center;

  /* The filter button is taller than the cell's text, so the cell's vertical padding goes. */
  padding-top: 0;
  padding-bottom: 0;
  padding-right: 0;
`

const UserName = styled.div`
  flex: 0 1 auto;
  min-width: 0;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;

  ${TableRow}:hover &,
  ${TableRow}:focus-within & {
    max-width: calc(100% - 32px);
  }
`

const RowFilterButtonSlot = styled(Tooltip)`
  position: absolute;
  top: 50%;
  right: 2px;
  width: 28px;
  height: 28px;
  transform: translateY(-50%);

  opacity: 0;
  transition: opacity 100ms linear;

  ${TableRow}:hover &,
  &:focus-within {
    opacity: 1;
  }
`

const RowFilterButton = styled(IconButton)`
  width: 28px;
  min-height: 28px;
  height: 28px;

  &:focus-visible {
    outline-offset: -2px;
  }
`

const ReasonCell = styled(TableCell)`
  width: 160px;
  flex-grow: 0;
  flex-shrink: 0;
`

const DetailsCell = styled(TableCell)`
  flex-grow: 1;
`

const ResolvedCell = styled(TableCell)`
  width: 96px;
  flex-grow: 0;
  flex-shrink: 0;

  display: flex;
  justify-content: flex-end;
`

const LoadMoreRow = styled.div`
  display: flex;
  justify-content: center;
  padding: 12px;
`

export function AdminGameReports() {
  return (
    <Switch>
      <Route path='/admin/game-reports/:reportId' component={AdminGameReportView} />
      <Route component={AdminGameReportsList} />
    </Switch>
  )
}

const PAGE_SIZE = 50

const REPORTED_USER_PARAM = 'reportedUserId'
const REPORTER_PARAM = 'reporterId'
const REASON_PARAM = 'reason'
const RESOLUTION_PARAM = 'resolution'
const RESOLVED_PARAM = 'resolved'

interface GameReportListFilters {
  reportedUserId: SbUserId | undefined
  reporterId: SbUserId | undefined
  reason: GameReportReason | undefined
  resolution: GameReportResolution | undefined
  includeResolved: boolean
}

function parseEnum<T extends string>(values: Record<string, T>, value: string | null) {
  return Object.values(values).find(v => v === value)
}

/**
 * Parses the search string into list filters. Values that aren't valid (ids that aren't positive
 * integers, unknown reasons or resolutions) are treated as absent. Only resolved reports have a
 * resolution, so a resolution filter implies `includeResolved` whatever `resolved` says.
 */
function filtersFromQuery(query: string): GameReportListFilters {
  const params = new URLSearchParams(query)
  const resolution = parseEnum(GameReportResolution, params.get(RESOLUTION_PARAM))
  return {
    reportedUserId: parseUserIdParam(params.get(REPORTED_USER_PARAM)),
    reporterId: parseUserIdParam(params.get(REPORTER_PARAM)),
    reason: parseEnum(GameReportReason, params.get(REASON_PARAM)),
    resolution,
    includeResolved: params.get(RESOLVED_PARAM) === 'true' || !!resolution,
  }
}

type GameReportListFilterChanges = {
  [K in keyof GameReportListFilters]?: GameReportListFilters[K] | null
}

/**
 * Writes filter changes into the current URL's query string, replacing the history entry so the
 * list (and going back to it from a report) keeps them without each change adding an entry. A
 * `null` value clears that filter; fields that aren't mentioned are left alone.
 */
function updateFiltersInUrl(changes: GameReportListFilterChanges) {
  const params = new URLSearchParams(location.search)
  const setOrDelete = (name: string, value: string | number | undefined | null) => {
    if (value === undefined) {
      return
    }
    if (value === null || value === '') {
      params.delete(name)
    } else {
      params.set(name, String(value))
    }
  }
  setOrDelete(REPORTED_USER_PARAM, changes.reportedUserId)
  setOrDelete(REPORTER_PARAM, changes.reporterId)
  setOrDelete(REASON_PARAM, changes.reason)
  setOrDelete(RESOLUTION_PARAM, changes.resolution)
  if (changes.includeResolved !== undefined) {
    setOrDelete(RESOLVED_PARAM, changes.includeResolved ? 'true' : null)
  }
  replace({ pathname: location.pathname, search: params.toString() })
}

function filterToQueryVariable(filters: GameReportListFilters): GameReportFilter {
  const filter: GameReportFilter = {}
  if (filters.includeResolved) {
    filter.includeResolved = true
  }
  if (filters.reportedUserId) {
    filter.reportedUserId = filters.reportedUserId
  }
  if (filters.reporterId) {
    filter.reporterId = filters.reporterId
  }
  if (filters.reason) {
    filter.reason = filters.reason
  }
  if (filters.resolution) {
    filter.resolution = filters.resolution
  }
  return filter
}

function AdminGameReportsList() {
  const query = useSearch()
  const filters = filtersFromQuery(query)
  const { reportedUserId, reporterId, reason, resolution, includeResolved } = filters
  // Bumped on refresh to re-mount the pages and force a fresh fetch.
  const [refreshToken, setRefreshToken] = useState(0)

  // Anything other than "Include resolved" narrows the list beyond the default queue
  const hasNarrowingFilters = !!(reportedUserId || reporterId || reason || resolution)

  return (
    <Content>
      <HeadlineAndButton>
        <PageHeadline>Game reports</PageHeadline>
        <FilledButton label='Refresh' onClick={() => setRefreshToken(t => t + 1)} />
      </HeadlineAndButton>
      <FilterBar>
        <DenseUsernameFieldSlot>
          <UsernameField
            label='Reported player'
            dense={true}
            onPick={user => updateFiltersInUrl({ reportedUserId: user.id })}
          />
        </DenseUsernameFieldSlot>
        <DenseUsernameFieldSlot>
          <UsernameField
            label='Reporter'
            dense={true}
            onPick={user => updateFiltersInUrl({ reporterId: user.id })}
          />
        </DenseUsernameFieldSlot>
        <FilterSelect
          label='Reason'
          value={reason ?? ''}
          dense={true}
          allowErrors={false}
          onChange={(value: GameReportReason | '') =>
            updateFiltersInUrl({ reason: value || null })
          }>
          <SelectOption value='' text='Any reason' />
          {Object.values(GameReportReason).map(r => (
            <SelectOption key={r} value={r} text={gameReportReasonToLabel(r)} />
          ))}
        </FilterSelect>
        <FilterSelect
          label='Resolution'
          value={resolution ?? ''}
          dense={true}
          allowErrors={false}
          onChange={(value: GameReportResolution | '') =>
            // Only resolved reports have a resolution, so picking one shows resolved reports too
            updateFiltersInUrl({
              resolution: value || null,
              includeResolved: value ? true : undefined,
            })
          }>
          <SelectOption value='' text='Any resolution' />
          {Object.values(GameReportResolution).map(r => (
            <SelectOption key={r} value={r} text={gameReportResolutionToLabel(r)} />
          ))}
        </FilterSelect>
        <CheckBox
          label='Include resolved'
          checked={includeResolved}
          // Excluding resolved reports also drops the resolution filter, which only matches
          // resolved reports
          onChange={() =>
            updateFiltersInUrl(
              includeResolved
                ? { includeResolved: false, resolution: null }
                : { includeResolved: true },
            )
          }
        />
        {reportedUserId ? (
          <UserFilterChip
            prefix='Reported'
            userId={reportedUserId}
            onClear={() => updateFiltersInUrl({ reportedUserId: null })}
          />
        ) : null}
        {reporterId ? (
          <UserFilterChip
            prefix='Reporter'
            userId={reporterId}
            onClear={() => updateFiltersInUrl({ reporterId: null })}
          />
        ) : null}
      </FilterBar>
      <ReportTable>
        <TableHeader>
          <DateCell>Date</DateCell>
          <UserCell>Reporter</UserCell>
          <UserCell>Reported</UserCell>
          <ReasonCell>Reason</ReasonCell>
          <DetailsCell>Details</DetailsCell>
          <ResolvedCell>Resolved</ResolvedCell>
        </TableHeader>
        {/* Keyed on the filters so a change starts over with fresh page cursors */}
        <PagedReports
          key={`${reportedUserId}|${reporterId}|${reason}|${resolution}|${includeResolved}|${refreshToken}`}
          filters={filters}
          hasNarrowingFilters={hasNarrowingFilters}
        />
      </ReportTable>
    </Content>
  )
}

function PagedReports({
  filters,
  hasNarrowingFilters,
}: {
  filters: GameReportListFilters
  hasNarrowingFilters: boolean
}) {
  // One `after` cursor per loaded page (the first page has none). We page with cursors rather than
  // growing `first`, because the server clamps `first` to 100 — an ever-growing page size would
  // silently stop returning new rows past that.
  const [pageCursors, setPageCursors] = useState<Array<string | null>>([null])

  return pageCursors.map((cursor, i) => (
    <GameReportsPage
      key={cursor ?? 'first'}
      filters={filters}
      hasNarrowingFilters={hasNarrowingFilters}
      after={cursor}
      isLastPage={i === pageCursors.length - 1}
      onLoadMore={endCursor => setPageCursors(prev => [...prev, endCursor])}
    />
  ))
}

/**
 * A username inside a clickable table row. Clicks on the name (and clicks inside the profile
 * overlay it opens, which bubble here through the React tree) shouldn't trigger the row's
 * navigation.
 */
function RowUsername({
  userId,
  filterTooltip,
  onFilter,
}: {
  userId: SbUserId
  filterTooltip: string
  onFilter: () => void
}) {
  return (
    <>
      <UserName onClick={e => e.stopPropagation()}>
        <ConnectedUsername userId={userId} />
      </UserName>
      <RowFilterButtonSlot text={filterTooltip} position='top' tabIndex={-1}>
        <RowFilterButton
          icon={<MaterialIcon icon='filter_alt' size={18} />}
          ariaLabel={filterTooltip}
          onClick={e => {
            e.stopPropagation()
            onFilter()
          }}
        />
      </RowFilterButtonSlot>
    </>
  )
}

function GameReportsPage({
  filters,
  hasNarrowingFilters,
  after,
  isLastPage,
  onLoadMore,
}: {
  filters: GameReportListFilters
  hasNarrowingFilters: boolean
  after: string | null
  isLastPage: boolean
  onLoadMore: (endCursor: string) => void
}) {
  const [{ data, fetching, error }] = useQuery({
    query: AdminGameReportsListQuery,
    variables: {
      filter: filterToQueryVariable(filters),
      first: PAGE_SIZE,
      after: after ?? undefined,
    },
    // Show cached rows immediately but always revalidate, so Refresh (and returning from a
    // resolve) reflects server state.
    requestPolicy: 'cache-and-network',
  })

  const reports = data?.gameReports.edges.map(e => e.node) ?? []
  const pageInfo = data?.gameReports.pageInfo

  return (
    <>
      {reports.map(r => {
        const { reporter, reportedUser } = r
        return (
          <TableRow key={r.id} onClick={() => push(urlPath`/admin/game-reports/${r.id}`)}>
            <DateCell>
              <NarrowDuration to={new Date(r.createdAt)} />
            </DateCell>
            <UserCell>
              {reporter ? (
                <RowUsername
                  userId={reporter.id}
                  filterTooltip='Show only reports by this player'
                  onFilter={() => updateFiltersInUrl({ reporterId: reporter.id })}
                />
              ) : (
                'Unknown user'
              )}
            </UserCell>
            <UserCell>
              {reportedUser ? (
                <RowUsername
                  userId={reportedUser.id}
                  filterTooltip='Show only reports against this player'
                  onFilter={() => updateFiltersInUrl({ reportedUserId: reportedUser.id })}
                />
              ) : (
                'Unknown user'
              )}
            </UserCell>
            <ReasonCell>{gameReportReasonToLabel(r.reason)}</ReasonCell>
            <DetailsCell>{r.details}</DetailsCell>
            <ResolvedCell>{r.resolvedAt ? <MaterialIcon icon='check' /> : null}</ResolvedCell>
          </TableRow>
        )
      })}
      {data && !reports.length && !after ? (
        <EmptyText>
          {hasNarrowingFilters ? 'No game reports match these filters' : 'No game reports'}
        </EmptyText>
      ) : null}
      {fetching && !data ? <LoadingDotsArea /> : null}
      {error ? <ErrorText>Error: {error.message}</ErrorText> : null}
      {isLastPage && pageInfo?.hasNextPage && pageInfo.endCursor ? (
        <LoadMoreRow>
          <OutlinedButton label='Load more' onClick={() => onLoadMore(pageInfo.endCursor!)} />
        </LoadMoreRow>
      ) : null}
    </>
  )
}

const DetailsRoot = styled.div`
  ${selectableTextContainer};

  padding-bottom: 24px;

  display: grid;
  grid-template-columns: minmax(0, 1fr) 304px;
  gap: 16px;
  align-items: start;
`

const CardColumn = styled.div`
  display: flex;
  flex-direction: column;
  gap: 16px;
`

const SectionCard = styled(Card)`
  display: flex;
  flex-direction: column;
  gap: 16px;
`

const Section = styled.div`
  display: flex;
  flex-direction: column;
  gap: 6px;
`

const SectionLabel = styled.div`
  ${labelMedium};
  color: var(--theme-on-surface-variant);
`

const ReportHeader = styled.div`
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
`

const ReasonTitle = styled.div`
  ${titleLarge};
`

const SubmittedAt = styled.div`
  ${bodyMedium};
  margin-top: 2px;
  color: var(--theme-on-surface-variant);
`

const StatusChip = styled.div<{ $resolved: boolean }>`
  ${labelMedium};

  height: 24px;
  padding: 0 12px;

  display: flex;
  align-items: center;
  flex-shrink: 0;
  gap: 6px;

  border: 1px solid currentColor;
  border-radius: 12px;
  color: ${props => (props.$resolved ? 'var(--theme-positive)' : 'var(--theme-amber)')};
`

const DetailsValue = styled.pre`
  ${bodyLarge};

  margin: 0;
  padding: 4px 0 4px 12px;

  border-left: 2px solid var(--theme-outline-variant);
  font-family: inherit;
  overflow-wrap: anywhere;
  white-space: pre-line;
`

const ActionRow = styled.div`
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
`

const MutedText = styled.div`
  ${bodyMedium};
  color: var(--theme-on-surface-variant);
`

const ResolveTitle = styled.div`
  ${titleMedium};
`

const ResolvedHeader = styled.div`
  display: flex;
  align-items: center;
  gap: 12px;
`

const ResolvedIcon = styled(MaterialIcon)`
  color: var(--theme-positive);
`

const ResolvedOutcome = styled.div`
  ${titleMedium};
`

const RoleLabel = styled.div`
  ${labelMedium};
  color: var(--theme-on-surface-variant);
  text-transform: uppercase;
`

const NameRow = styled.div`
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
`

const SideCardName = styled(ConnectedUsername)`
  ${titleMedium};
  ${singleLine};
  min-width: 0;
`

const UnknownUserName = styled(MutedText)`
  ${titleMedium};
`

const AdminPageLink = styled(Link)`
  width: 24px;
  height: 24px;
  flex-shrink: 0;

  display: flex;
  align-items: center;
  justify-content: center;

  border-radius: 4px;

  &:link,
  &:visited {
    color: var(--theme-on-surface-variant);
    text-decoration: none;
  }

  &:hover,
  &:active,
  &:focus-visible {
    color: var(--theme-on-surface);
    background-color: rgb(from var(--theme-on-surface) r g b / 0.08);
    text-decoration: none;
  }
`

const ActivePunishmentText = styled.div`
  ${bodySmall};
  color: var(--theme-negative);
`

const PunishButton = styled(OutlinedButton)`
  width: 100%;
`

const StatsGrid = styled.div`
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 8px;
`

const StatTile = styled.div`
  ${containerStyles(ContainerLevel.Normal)};

  padding: 8px 4px;

  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 2px;

  border-radius: 4px;
`

const StatValue = styled.div<{ $color: string }>`
  ${titleMedium};
  color: ${props => props.$color};
`

const StatLabel = styled.div`
  ${labelMedium};
  color: var(--theme-on-surface-variant);
`

function Stat({
  label,
  value,
  accent,
}: {
  label: string
  value: number
  /** Tint applied when the value is nonzero, for stats that are a signal for this user. */
  accent?: 'negative' | 'amber'
}) {
  let color = 'var(--theme-on-surface)'
  if (value === 0) {
    color = 'var(--theme-on-surface-variant)'
  } else if (accent === 'negative') {
    color = 'var(--theme-negative)'
  } else if (accent === 'amber') {
    color = 'var(--theme-amber)'
  }

  return (
    <StatTile>
      <StatValue $color={color}>{value}</StatValue>
      <StatLabel>{label}</StatLabel>
    </StatTile>
  )
}

interface GameReportUserStats {
  total: number
  actioned: number
  dismissed: number
  abusive: number
  duplicate: number
  pending: number
}

function ReportUserCard({
  role,
  statsLabel,
  user,
  stats,
  highlight,
  activePunishments,
  onPunish,
}: {
  role: string
  statsLabel: string
  user: { id: SbUserId; name: string } | null | undefined
  stats: GameReportUserStats
  /**
   * The credibility signal for this user: prior actioned reports against a reported player, or
   * prior abusive reports from a reporter. Tinted when nonzero.
   */
  highlight: 'actioned' | 'abusive'
  /** The punishments currently in effect for this user, if the viewer can see them. */
  activePunishments: ReadonlyArray<ActivePunishment> | undefined
  /** Opens the punish dialog for this user. The Punish button is hidden when this is undefined. */
  onPunish: (() => void) | undefined
}) {
  const longTimestampFormat = useFormat(longTimestamp)

  return (
    <SectionCard>
      <div>
        <RoleLabel>{role}</RoleLabel>
        {user ? (
          <NameRow>
            <SideCardName userId={user.id} showTooltipForOverflow='top' />
            <Tooltip text='Open admin page' position='top' tabIndex={-1}>
              <AdminPageLink
                href={urlPath`/users/${user.id}/${user.name}/${UserProfileSubPage.Admin}`}
                aria-label='Open admin page'>
                <MaterialIcon icon='shield_person' size={20} />
              </AdminPageLink>
            </Tooltip>
          </NameRow>
        ) : (
          <UnknownUserName>Unknown user</UnknownUserName>
        )}
        {activePunishments?.map(p => (
          <ActivePunishmentText key={p.kind}>
            {activePunishmentLabel(p, time => longTimestampFormat.format(time))}
          </ActivePunishmentText>
        ))}
      </div>
      <Section>
        <SectionLabel>{statsLabel}</SectionLabel>
        <StatsGrid>
          <Stat label='Total' value={stats.total} />
          <Stat label='Pending' value={stats.pending} />
          <Stat
            label='Actioned'
            value={stats.actioned}
            accent={highlight === 'actioned' ? 'negative' : undefined}
          />
          <Stat label='Dismissed' value={stats.dismissed} />
          <Stat
            label='Abusive'
            value={stats.abusive}
            accent={highlight === 'abusive' ? 'amber' : undefined}
          />
          <Stat label='Duplicate' value={stats.duplicate} />
        </StatsGrid>
      </Section>
      {onPunish ? <PunishButton label='Punish' onClick={onPunish} /> : null}
    </SectionCard>
  )
}

/** A punishment applied from a report whose resolving of the report afterwards failed. */
interface PunishResolveFailure {
  /** The report the failure belongs to. */
  reportId: string
  userName: string
  punishment: PunishFromReportOutcome['punishment']
}

function punishedText({ userName, punishment }: PunishResolveFailure): string {
  return `${userName} was ${punishment === 'ban' ? 'banned' : 'restricted'}`
}

/** The ban and restriction histories of a report's players, by user. */
type PunishmentHistoriesState =
  | { status: 'loaded'; byUser: ReadonlyMap<SbUserId, UserPunishmentHistory> }
  | { status: 'failed'; error: Error }

/**
 * Loads the ban and restriction histories of a report's players while `enabled`. Returns the
 * latest result (`undefined` until the first load finishes) and a function that loads them again.
 * The previous result stays in place while a reload runs.
 */
function usePunishmentHistories(
  reportedUserId: SbUserId | undefined,
  reporterId: SbUserId | undefined,
  enabled: boolean,
): [state: PunishmentHistoriesState | undefined, reload: () => void] {
  const dispatch = useAppDispatch()
  const [state, setState] = useState<PunishmentHistoriesState>()
  const [loadCount, setLoadCount] = useState(0)

  useEffect(() => {
    const userIds = [reportedUserId, reporterId].filter(id => id !== undefined)
    if (!enabled || !userIds.length) {
      return undefined
    }

    const abortController = new AbortController()
    const { signal } = abortController
    // Aborted requests call neither callback, so their promises never settle
    const request = <T,>(makeThunk: (spec: RequestHandlingSpec<T>) => ThunkAction) =>
      new Promise<T>((resolve, reject) => {
        dispatch(makeThunk({ signal, onSuccess: resolve, onError: reject }))
      })

    Promise.all(
      userIds.map(async userId => {
        const [bans, restrictions] = await Promise.all([
          request<AdminGetBansResponse>(spec => adminGetUserBanHistory(userId, spec)),
          request<AdminGetRestrictionsResponse>(spec => adminGetUserRestrictions(userId, spec)),
        ])
        return [userId, { bans: bans.bans, restrictions: restrictions.restrictions }] as const
      }),
    )
      .then(entries => setState({ status: 'loaded', byUser: new Map(entries) }))
      .catch((error: Error) => setState({ status: 'failed', error }))

    return () => {
      abortController.abort()
    }
  }, [reportedUserId, reporterId, enabled, loadCount, dispatch])

  return [state, () => setLoadCount(c => c + 1)]
}

const PunishmentList = styled.div`
  display: flex;
  flex-direction: column;
  gap: 12px;
`

const PunishmentRowRoot = styled.div`
  display: flex;
  flex-direction: column;
  gap: 2px;
`

const PunishmentMainLine = styled.div`
  ${bodyMedium};
  display: flex;
  align-items: baseline;
  gap: 12px;
`

const PunishmentPlayer = styled.div`
  width: 112px;
  flex-shrink: 0;
  display: flex;
  min-width: 0;
`

const PunishmentPlayerName = styled(ConnectedUsername)`
  ${singleLine};
  min-width: 0;
`

const PunishmentWhat = styled.div`
  ${singleLine};
  flex: 1 1 auto;
  min-width: 0;
`

const PunishmentStatusText = styled.div<{ $active: boolean }>`
  ${bodySmall};
  flex-shrink: 0;
  color: ${props => (props.$active ? 'var(--theme-negative)' : 'var(--theme-on-surface-variant)')};
`

const SmallErrorText = styled.div`
  ${bodyMedium};
  color: var(--theme-error);
`

function PunishmentActor({ actor, fallback }: { actor: SbUserId | undefined; fallback: string }) {
  return actor !== undefined ? <ConnectedUsername userId={actor} /> : <>{fallback}</>
}

function ReportPunishmentRow({ punishment, now }: { punishment: ReportPunishment; now: number }) {
  const longTimestampFormat = useFormat(longTimestamp)
  const { entry } = punishment
  const status = punishmentStatus(punishment, now)

  let statusText: ReactNode
  switch (status.status) {
    case 'active':
      statusText = isPermanentEndTime(status.endTime)
        ? 'Active'
        : `Active until ${longTimestampFormat.format(status.endTime)}`
      break
    case 'ended':
      statusText = 'Ended'
      break
    case 'lifted':
      statusText = (
        <>
          {punishment.type === 'ban' ? 'Unbanned by ' : 'Lifted by '}
          <PunishmentActor actor={status.liftedBy} fallback='System' />
          {status.liftedAt !== undefined ? ` · ${longTimestampFormat.format(status.liftedAt)}` : ''}
        </>
      )
      break
    default:
      statusText = status satisfies never
  }

  return (
    <PunishmentRowRoot>
      <PunishmentMainLine>
        <PunishmentPlayer>
          <PunishmentPlayerName userId={entry.userId} showTooltipForOverflow='top' />
        </PunishmentPlayer>
        <PunishmentWhat>
          {`${punishmentKindLabel(punishment)} ` +
            `(${formatPunishmentLength(entry.startTime, entry.endTime)})`}
        </PunishmentWhat>
        <PunishmentStatusText $active={status.status === 'active'}>
          {statusText}
        </PunishmentStatusText>
      </PunishmentMainLine>
      <MutedText>
        Applied by{' '}
        {punishment.type === 'ban' ? (
          <PunishmentActor
            actor={punishment.entry.bannedBy}
            fallback={banSourceToLabel(punishment.entry.source)}
          />
        ) : (
          <PunishmentActor actor={punishment.entry.restrictedBy} fallback='System' />
        )}{' '}
        · {longTimestampFormat.format(entry.startTime)}
      </MutedText>
    </PunishmentRowRoot>
  )
}

function ReportPunishmentsCard({
  reportId,
  playerIds,
  histories,
  now,
}: {
  reportId: string
  playerIds: ReadonlyArray<SbUserId>
  histories: PunishmentHistoriesState | undefined
  now: number
}) {
  if (!histories) {
    return null
  } else if (histories.status === 'failed') {
    return (
      <SmallErrorText>
        {`Couldn't load the punishments for this report: ${histories.error.message}`}
      </SmallErrorText>
    )
  }

  const punishments = punishmentsForReport(
    reportId,
    playerIds,
    Array.from(histories.byUser.values()),
  )
  if (!punishments.length) {
    return null
  }

  return (
    <SectionCard>
      <SectionLabel>Punishments for this report ({punishments.length})</SectionLabel>
      <PunishmentList>
        {punishments.map(p => (
          <ReportPunishmentRow key={`${p.type}|${p.entry.id}`} punishment={p} now={now} />
        ))}
      </PunishmentList>
    </SectionCard>
  )
}

type AdminGameReport = NonNullable<ResultOf<typeof AdminGameReportQuery>['gameReport']>
type AdminGameReportGame = NonNullable<AdminGameReport['game']>

function toReconciledResult(result: GqlReconciledResult): ReconciledResult {
  switch (result) {
    case GqlReconciledResult.Win:
      return 'win'
    case GqlReconciledResult.Loss:
      return 'loss'
    case GqlReconciledResult.Draw:
      return 'draw'
    case GqlReconciledResult.Unknown:
      return 'unknown'
    default:
      return result satisfies never
  }
}

const SummaryGrid = styled.div`
  ${bodyMedium};

  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: 2px 16px;
`

const SummaryLabel = styled.div`
  color: var(--theme-on-surface-variant);
`

const SummaryCell = styled.div`
  min-width: 0;
  display: flex;
`

const SummaryText = styled.div`
  ${singleLine};
  min-width: 0;
`

/** A summary value on one line, cut off with an ellipsis (and shown whole in a tooltip). */
function SummaryValue({ text }: { text: string }) {
  const [ref, isOverflowing] = useOverflowingElement<HTMLDivElement>()
  return (
    <SummaryCell>
      <Tooltip text={text} position='top' disabled={!isOverflowing} tabIndex={-1}>
        <SummaryText ref={ref}>{text}</SummaryText>
      </Tooltip>
    </SummaryCell>
  )
}

const SummaryPlayers = styled.div`
  min-width: 0;
  display: flex;
  flex-direction: column;
`

const SummaryPlayer = styled.div`
  min-width: 0;
  display: flex;
  gap: 8px;
`

const SummaryPlayerName = styled(ConnectedUsername)`
  ${singleLine};
  min-width: 0;
`

const SummaryPlayerResult = styled.div`
  flex-shrink: 0;
  color: var(--theme-on-surface-variant);
`

/** The reported game's map, mode, timing and each player's result. */
function ReportedGameSummary({ game }: { game: AdminGameReportGame }) {
  const { t } = useTranslation()
  const longTimestampFormat = useFormat(longTimestamp)
  const { config, results } = game

  const mode =
    config.__typename === 'GameConfigDataMatchmaking'
      ? t('game.gameSource.ranked', {
          defaultValue: 'Ranked {{matchmakingType}}',
          matchmakingType: matchmakingTypeToLabel(config.gameSourceExtra.matchmakingType, t),
        })
      : gameTypeToLabel(config.gameType, t)

  const resultsById = new Map(results?.map(r => [r.id, toReconciledResult(r.result.result)]))
  // Grouped like the game's sides: by team for team game types, otherwise all together.
  const groups = (isTeamType(config.gameType) ? config.teams : [config.teams.flat()])
    .map(team => team.filter(p => p.isComputer || p.user))
    .filter(team => team.length > 0)

  return (
    <>
      <SummaryGrid>
        <SummaryLabel>Map</SummaryLabel>
        <SummaryValue text={game.map.name} />
        <SummaryLabel>Mode</SummaryLabel>
        <SummaryValue text={mode} />
        <SummaryLabel>Started</SummaryLabel>
        <SummaryValue text={longTimestampFormat.format(new Date(game.startTime))} />
        {game.gameLength != null ? (
          <>
            <SummaryLabel>Length</SummaryLabel>
            <SummaryValue text={getGameDurationString(game.gameLength)} />
          </>
        ) : null}
        {groups.map((team, i) => (
          <Fragment key={i}>
            <SummaryLabel>{groups.length > 1 ? `Team ${i + 1}` : 'Players'}</SummaryLabel>
            <SummaryPlayers>
              {team.map((player, j) => {
                const result = player.user ? resultsById.get(player.user.id) : undefined
                return (
                  <SummaryPlayer key={j}>
                    {player.user ? (
                      <SummaryPlayerName userId={player.user.id} showTooltipForOverflow='top' />
                    ) : (
                      <SummaryText>Computer</SummaryText>
                    )}
                    {result ? (
                      <SummaryPlayerResult>{getResultLabel(result, t)}</SummaryPlayerResult>
                    ) : null}
                  </SummaryPlayer>
                )
              })}
            </SummaryPlayers>
          </Fragment>
        ))}
      </SummaryGrid>
      {!results ? <MutedText>No results yet.</MutedText> : null}
    </>
  )
}

/**
 * The reported game's chat transcript, built from the replays its players uploaded. The transcript
 * is keyed by report so it loads afresh for each report but not on every refetch of the same one.
 */
function ReportedGameChat({
  report,
  game,
}: {
  report: AdminGameReport
  game: AdminGameReportGame
}) {
  const teams = game.config.teams.map(team =>
    team.flatMap(p =>
      p.user ? [{ id: p.user.id, name: p.user.name, isComputer: p.isComputer }] : [],
    ),
  )
  const sides = getChatSides({ gameType: game.config.gameType, teams })
  const userNames = new Map(teams.flat().map(p => [p.id, p.name]))

  return (
    <Section>
      <ReportChatTranscript
        key={report.id}
        label={<SectionLabel>Chat transcript</SectionLabel>}
        sides={sides}
        replays={report.replays.map(r => ({
          id: r.replayFileId,
          uploadedByUserId: r.uploadedByUserId,
          url: r.url,
          hash: r.hash,
          frames: r.frames ?? null,
        }))}
        draftMessages={report.draftMessages.map(m => ({
          userId: m.userId,
          sentAt: Date.parse(m.sentAt),
          text: m.text,
        }))}
        gameStartTime={Date.parse(game.startTime)}
        userNames={userNames}
        reportedFrame={
          report.gameTimeSeconds != null ? replayFrameForSeconds(report.gameTimeSeconds) : undefined
        }
      />
    </Section>
  )
}

function GameReportDetails({
  report,
  resolving,
  onResolve,
  resolvingSiblings,
  onResolveSiblings,
  canPunish,
  punishmentHistories,
  punishResolveFailure,
  onPunished,
}: {
  report: AdminGameReport
  resolving: boolean
  onResolve: (resolution: GameReportResolution, notes: string | undefined) => void
  resolvingSiblings: boolean
  onResolveSiblings: (resolution: GameReportResolution) => void
  /** Whether the viewer can ban and restrict users (and see their punishment histories). */
  canPunish: boolean
  punishmentHistories: PunishmentHistoriesState | undefined
  /** Shown when a punishment went through but resolving the report along with it failed. */
  punishResolveFailure: PunishResolveFailure | undefined
  onPunished: (
    userName: string,
    outcome: PunishFromReportOutcome,
    notes: string | undefined,
  ) => void
}) {
  const dispatch = useAppDispatch()
  const selfUser = useSelfUser()
  const longTimestampFormat = useFormat(longTimestamp)
  const now = useNow(60_000)
  const [notes, setNotes] = useState('')
  const { game, replay, reporter, reportedUser, siblingReports } = report
  const pendingSiblings = siblingReports.filter(s => !s.resolvedAt)
  const playerIds = [reportedUser?.id, reporter?.id].filter(id => id !== undefined)

  const onWatchReplay = (fromSeconds?: number) => {
    if (!replay || !game || !IS_ELECTRON) {
      return
    }
    dispatch(
      watchReplayFromUrl(
        { gameId: game.id, id: replay.replayFileId, url: replay.url, hash: replay.hash },
        game.id,
        {
          onSuccess: () => {},
          onError: err => {
            logger.error(`Error watching replay: ${err.stack ?? err}`)
            dispatch(
              openSimpleDialog(
                'Error loading replay',
                'There was a problem downloading or loading the replay.',
              ),
            )
          },
        },
        fromSeconds !== undefined ? replayFrameForSeconds(fromSeconds) : undefined,
      ),
    )
  }

  const trimmedNotes = () => (notes.trim() ? notes.trim() : undefined)
  const resolve = (resolution: GameReportResolution) => onResolve(resolution, trimmedNotes())

  const punishHandler = (user: { id: SbUserId; name: string } | null, role: ReportRole) => {
    if (!canPunish || !user || user.id === selfUser?.id) {
      return undefined
    }
    return () => {
      dispatch(
        openDialog({
          type: DialogType.PunishFromReport,
          initData: {
            user: { id: user.id, name: user.name },
            role,
            gameReportId: report.id,
            reportReason: report.reason,
            reportPending: !report.resolvedAt,
            onPunished: outcome => onPunished(user.name, outcome, trimmedNotes()),
          },
        }),
      )
    }
  }
  const activePunishmentsFor = (userId: SbUserId | undefined) => {
    if (punishmentHistories?.status !== 'loaded' || userId === undefined) {
      return undefined
    }
    const history = punishmentHistories.byUser.get(userId)
    return history ? activePunishments(history, now) : undefined
  }

  // Refunds only apply to ranked points, which only matchmaking games award.
  const canRefund = game?.config.__typename === 'GameConfigDataMatchmaking'
  const openRefundDialog = () => {
    if (!game) {
      return
    }
    dispatch(
      openDialog({
        type: DialogType.RefundGamePoints,
        initData: {
          gameId: game.id,
          teams: game.config.teams.map(team =>
            team.flatMap(p => (!p.isComputer && p.user ? [p.user] : [])),
          ),
          initialPunishedIds: report.reportedUser ? [report.reportedUser.id] : [],
        },
      }),
    )
  }
  const refundButton = canRefund ? (
    <OutlinedButton label='Refund game points' iconStart='paid' onClick={openRefundDialog} />
  ) : null

  const statusLabel = resolvedStatusLabel(report.resolvedAt, report.resolution)

  return (
    <DetailsRoot>
      <CardColumn>
        <SectionCard>
          <ReportHeader>
            <div>
              <ReasonTitle>{gameReportReasonToLabel(report.reason)}</ReasonTitle>
              <SubmittedAt>
                Submitted {longTimestampFormat.format(new Date(report.createdAt))}
              </SubmittedAt>
              {report.gameTimeSeconds != null ? (
                <SubmittedAt>
                  <ReportedGameTime
                    gameId={game?.id}
                    gameTimeSeconds={report.gameTimeSeconds}
                    onWatchReplay={replay ? onWatchReplay : undefined}
                  />
                </SubmittedAt>
              ) : null}
            </div>
            <StatusChip $resolved={!!report.resolvedAt}>
              <MaterialIcon icon={report.resolvedAt ? 'check_circle' : 'schedule'} size={16} />
              {statusLabel}
            </StatusChip>
          </ReportHeader>

          {report.details ? (
            <Section>
              <SectionLabel>Details</SectionLabel>
              <DetailsValue>{report.details}</DetailsValue>
            </Section>
          ) : null}

          {game ? (
            <Section>
              <SectionLabel>Game</SectionLabel>
              <ReportedGameSummary game={game} />
            </Section>
          ) : null}

          <Section>
            <SectionLabel>Evidence</SectionLabel>
            {game || replay ? (
              <ActionRow>
                {game ? (
                  <OutlinedButton
                    label='View game'
                    iconStart='strategy'
                    onClick={() => push(getGameResultsUrl(game.id))}
                  />
                ) : null}
                {replay ? (
                  <>
                    <OutlinedButton
                      label='Download replay'
                      iconStart='download'
                      onClick={() => {
                        const a = document.createElement('a')
                        a.href = replay.url
                        a.target = '_blank'
                        a.click()
                      }}
                    />
                    {IS_ELECTRON ? (
                      <OutlinedButton
                        label='Watch replay'
                        iconStart='play_circle'
                        onClick={() => onWatchReplay()}
                      />
                    ) : null}
                  </>
                ) : null}
              </ActionRow>
            ) : null}
            {!game ? <MutedText>Game record not available.</MutedText> : null}
            {!replay ? <MutedText>No replay available.</MutedText> : null}
          </Section>

          {game ? <ReportedGameChat report={report} game={game} /> : null}
        </SectionCard>

        <SectionCard>
          {report.resolvedAt ? (
            <>
              <ResolvedHeader>
                <ResolvedIcon icon='check_circle' size={24} />
                <div>
                  <ResolvedOutcome>
                    {report.resolution
                      ? gameReportResolutionToLabel(report.resolution)
                      : 'Resolved'}
                  </ResolvedOutcome>
                  <MutedText>
                    Resolved by{' '}
                    {report.resolver ? (
                      <ConnectedUsername userId={report.resolver.id} />
                    ) : (
                      'unknown user'
                    )}{' '}
                    · {longTimestampFormat.format(new Date(report.resolvedAt))}
                  </MutedText>
                </div>
              </ResolvedHeader>
              {report.resolutionNotes ? (
                <Section>
                  <SectionLabel>Notes</SectionLabel>
                  <DetailsValue>{report.resolutionNotes}</DetailsValue>
                </Section>
              ) : null}
              {punishResolveFailure ? (
                <ErrorText>
                  {`${punishedText(punishResolveFailure)}. This report had already been ` +
                    'resolved, so its resolution was left as it is.'}
                </ErrorText>
              ) : null}
              {refundButton ? <ActionRow>{refundButton}</ActionRow> : null}
            </>
          ) : (
            <>
              <ResolveTitle>Resolve this report</ResolveTitle>
              {punishResolveFailure ? (
                <ErrorText>
                  {`${punishedText(punishResolveFailure)}, but this report could not be resolved.`}
                </ErrorText>
              ) : null}
              <TextField
                value={notes}
                onChange={e => setNotes(e.target.value)}
                label='Notes (optional)'
                allowErrors={false}
                floatingLabel={true}
                multiline={true}
                rows={2}
                maxRows={6}
                disabled={resolving}
              />
              <ActionRow>
                <FilledButton
                  label='Actioned'
                  disabled={resolving}
                  onClick={() => resolve(GameReportResolution.Actioned)}
                />
                <OutlinedButton
                  label='Dismissed'
                  disabled={resolving}
                  onClick={() => resolve(GameReportResolution.Dismissed)}
                />
                <OutlinedButton
                  label='Abusive report'
                  disabled={resolving}
                  onClick={() => resolve(GameReportResolution.Abusive)}
                />
                <OutlinedButton
                  label='Duplicate'
                  disabled={resolving}
                  onClick={() => resolve(GameReportResolution.Duplicate)}
                />
              </ActionRow>
              {refundButton ? <ActionRow>{refundButton}</ActionRow> : null}
            </>
          )}
        </SectionCard>

        {canPunish ? (
          <ReportPunishmentsCard
            reportId={report.id}
            playerIds={playerIds}
            histories={punishmentHistories}
            now={now}
          />
        ) : null}

        {siblingReports.length ? (
          <SectionCard>
            <SectionLabel>
              Other reports for this game against this player ({siblingReports.length})
            </SectionLabel>
            <SiblingList>
              {siblingReports.map(s => (
                <SiblingRow key={s.id}>
                  <SiblingReporter>
                    {s.reporter ? <ConnectedUsername userId={s.reporter.id} /> : 'unknown user'}
                  </SiblingReporter>
                  {s.gameTimeSeconds != null ? (
                    <SiblingReason>
                      <ReportedGameTime
                        gameId={game?.id}
                        gameTimeSeconds={s.gameTimeSeconds}
                        onWatchReplay={replay ? onWatchReplay : undefined}
                      />
                    </SiblingReason>
                  ) : null}
                  <SiblingReason>{gameReportReasonToLabel(s.reason)}</SiblingReason>
                  <SiblingStatus $tone={gameReportResolvedTone(s.resolvedAt, s.resolution)}>
                    {resolvedStatusLabel(s.resolvedAt, s.resolution)}
                  </SiblingStatus>
                </SiblingRow>
              ))}
            </SiblingList>
            {pendingSiblings.length ? (
              <ActionRow>
                <OutlinedButton
                  label={`Resolve ${pendingSiblings.length} pending as Duplicate`}
                  iconStart='content_copy'
                  disabled={resolvingSiblings}
                  onClick={() => onResolveSiblings(GameReportResolution.Duplicate)}
                />
              </ActionRow>
            ) : null}
          </SectionCard>
        ) : null}
      </CardColumn>

      <CardColumn>
        <ReportUserCard
          role='Reported player'
          statsLabel='Reports received'
          user={reportedUser}
          stats={report.reportedUserStats}
          highlight='actioned'
          activePunishments={activePunishmentsFor(reportedUser?.id)}
          onPunish={punishHandler(reportedUser ?? null, 'reported')}
        />
        <ReportUserCard
          role='Reporter'
          statsLabel='Reports filed'
          user={reporter}
          stats={report.reporterStats}
          highlight='abusive'
          activePunishments={activePunishmentsFor(reporter?.id)}
          onPunish={punishHandler(reporter ?? null, 'reporter')}
        />
      </CardColumn>
    </DetailsRoot>
  )
}

function AdminGameReportView({ params: { reportId } }: { params: { reportId: string } }) {
  const [{ data, fetching, error }, reexecute] = useQuery({
    query: AdminGameReportQuery,
    variables: { id: reportId },
  })
  const [{ fetching: resolving, error: resolveError }, resolveGameReport] =
    useMutation(ResolveGameReportMutation)
  const [{ fetching: resolvingSiblings, error: resolveSiblingsError }, resolveSiblingReports] =
    useMutation(ResolveSiblingReportsMutation)

  const report = data?.gameReport
  const canPunish = !!useSelfPermissions()?.banUsers
  const [punishmentHistories, reloadPunishmentHistories] = usePunishmentHistories(
    report?.reportedUser?.id,
    report?.reporter?.id,
    canPunish,
  )
  const [lastPunishResolveFailure, setPunishResolveFailure] = useState<PunishResolveFailure>()
  // This component stays mounted when navigating between reports, so a failure only counts for the
  // report it happened on
  const punishResolveFailure =
    lastPunishResolveFailure?.reportId === reportId ? lastPunishResolveFailure : undefined

  const onPunished = (
    userName: string,
    { punishment, resolveAs }: PunishFromReportOutcome,
    notes: string | undefined,
  ) => {
    reloadPunishmentHistories()
    if (!resolveAs) {
      reexecute({ requestPolicy: 'network-only' })
      return
    }

    setPunishResolveFailure(undefined)
    resolveGameReport({ id: reportId, resolution: resolveAs, notes })
      .then(result => {
        if (result.error) {
          // Only the resolve is left to retry: the report's normal resolve buttons do that, and
          // they can never apply the punishment again.
          setPunishResolveFailure({ reportId, userName, punishment })
        }
        reexecute({ requestPolicy: 'network-only' })
      })
      .catch(swallowNonBuiltins)
  }

  const onResolve = (resolution: GameReportResolution, notes: string | undefined) => {
    setPunishResolveFailure(undefined)
    resolveGameReport({ id: reportId, resolution, notes })
      .then(result => {
        if (!result.error) {
          reexecute({ requestPolicy: 'network-only' })
        }
      })
      .catch(swallowNonBuiltins)
  }

  const onResolveSiblings = (resolution: GameReportResolution) => {
    resolveSiblingReports({ id: reportId, resolution, notes: undefined })
      .then(result => {
        if (!result.error) {
          reexecute({ requestPolicy: 'network-only' })
        }
      })
      .catch(swallowNonBuiltins)
  }

  return (
    <Content>
      <HeadlineAndButton>
        <PageHeadline>Game report</PageHeadline>
        {fetching ? <LoadingDotsArea /> : null}
        <FilledButton
          label='Refresh'
          onClick={() => {
            reexecute({ requestPolicy: 'network-only' })
            reloadPunishmentHistories()
          }}
        />
      </HeadlineAndButton>
      {error ? <ErrorText>Error: {error.message}</ErrorText> : null}
      {/* A failed resolve after a punishment is explained in the resolve card instead */}
      {resolveError && !punishResolveFailure ? (
        <ErrorText>Error resolving: {resolveError.message}</ErrorText>
      ) : null}
      {resolveSiblingsError ? (
        <ErrorText>Error resolving pending reports: {resolveSiblingsError.message}</ErrorText>
      ) : null}
      {report ? (
        <GameReportDetails
          report={report}
          resolving={resolving}
          onResolve={onResolve}
          resolvingSiblings={resolvingSiblings}
          onResolveSiblings={onResolveSiblings}
          canPunish={canPunish}
          punishmentHistories={punishmentHistories}
          punishResolveFailure={punishResolveFailure}
          onPunished={onPunished}
        />
      ) : null}
      {!report && !fetching && !error ? (
        // The detail view is deep-linkable, and a stale/bad id resolves to a null report rather
        // than an error, so show explicit feedback instead of an empty page.
        <NotFoundText>No report found with this ID.</NotFoundText>
      ) : null}
    </Content>
  )
}
