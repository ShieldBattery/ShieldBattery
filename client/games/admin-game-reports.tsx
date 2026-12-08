import { ResultOf } from '@graphql-typed-document-node/core'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { useMutation, useQuery } from 'urql'
import { Link, Route, Switch, useSearch } from 'wouter'
import swallowNonBuiltins from '../../common/async/swallow-non-builtins'
import { getGameDurationString } from '../../common/games/games'
import { replayFrameForSeconds } from '../../common/games/replay-timestamp'
import { urlPath } from '../../common/urls'
import { SbUser } from '../../common/users/sb-user'
import { makeSbUserId, SbUserId } from '../../common/users/sb-user-id'
import { UserErrorCode } from '../../common/users/user-network'
import { openDialog, openSimpleDialog } from '../dialogs/action-creators'
import { DialogType } from '../dialogs/dialog-type'
import { graphql } from '../gql'
import { GameReportFilter, GameReportReason, GameReportResolution } from '../gql/graphql'
import { longTimestamp, NarrowDuration } from '../i18n/date-formats'
import { useFormat } from '../i18n/locale-formats'
import { MaterialIcon } from '../icons/material/material-icon'
import logger from '../logging/logger'
import { FilledButton, IconButton, OutlinedButton } from '../material/button'
import { Card } from '../material/card'
import { CheckBox } from '../material/check-box'
import { FilterChip } from '../material/filter-chip'
import { SelectOption } from '../material/select/option'
import { Select } from '../material/select/select'
import { TextField } from '../material/text-field'
import { Tooltip } from '../material/tooltip'
import { push, replace } from '../navigation/routing'
import { isFetchError } from '../network/fetch-errors'
import { LoadingDotsArea } from '../progress/dots'
import { useAppDispatch, useAppSelector } from '../redux-hooks'
import { watchReplayFromUrl } from '../replays/action-creators'
import { ContainerLevel, containerStyles } from '../styles/colors'
import { selectableTextContainer } from '../styles/text-selection'
import { bodyLarge, bodyMedium, labelMedium, titleLarge, titleMedium } from '../styles/typography'
import { findUserByName, getBatchUserInfo } from '../users/action-creators'
import { ConnectedUsername } from '../users/connected-username'
import { getGameReplayTimestampUrl, getGameResultsUrl } from './action-creators'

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
        config {
          __typename
          ... on GameConfigDataLobby {
            teams {
              isComputer
              user {
                id
                name
              }
            }
          }
          ... on GameConfigDataMatchmaking {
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

function reasonToLabel(reason: GameReportReason): string {
  switch (reason) {
    case GameReportReason.Cheating:
      return 'Cheating or exploiting'
    case GameReportReason.Abandoning:
      return 'Left the game'
    case GameReportReason.Griefing:
      return 'Griefing'
    case GameReportReason.AbusiveChat:
      return 'Abusive chat'
    case GameReportReason.Other:
      return 'Other'
    default:
      return reason satisfies never
  }
}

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

function resolutionToLabel(resolution: GameReportResolution): string {
  switch (resolution) {
    case GameReportResolution.Actioned:
      return 'Actioned'
    case GameReportResolution.Dismissed:
      return 'Dismissed'
    case GameReportResolution.Abusive:
      return 'Abusive report'
    case GameReportResolution.Duplicate:
      return 'Duplicate'
    default:
      return resolution satisfies never
  }
}

/** "Pending" / the resolution label / "Resolved" for a report's resolved state. */
function resolvedStatusLabel(
  resolvedAt: unknown,
  resolution: GameReportResolution | null | undefined,
): string {
  if (!resolvedAt) {
    return 'Pending'
  }
  return resolution ? resolutionToLabel(resolution) : 'Resolved'
}

/**
 * Color tone for a resolved state in the incident overview. Only outcomes that reflect real action
 * (`Actioned`/`Duplicate`) read as positive; `Dismissed`/`Abusive` are muted so they don't look
 * "handled well" at a glance, and anything unresolved stays amber ("still pending").
 */
function siblingStatusTone(
  resolvedAt: unknown,
  resolution: GameReportResolution | null | undefined,
): 'positive' | 'muted' | 'pending' {
  if (!resolvedAt) {
    return 'pending'
  }
  return resolution === GameReportResolution.Actioned ||
    resolution === GameReportResolution.Duplicate
    ? 'positive'
    : 'muted'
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

// Fixed to the height of a dense control so a one-line error under the field overflows below it
// instead of changing the height of the whole row of controls.
const PlayerFieldSlot = styled.div`
  flex: 0 0 200px;
  height: 40px;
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

/** The largest user id the server accepts (ids are 32-bit signed integers). */
const MAX_USER_ID = 2_147_483_647

interface GameReportListFilters {
  reportedUserId: SbUserId | undefined
  reporterId: SbUserId | undefined
  reason: GameReportReason | undefined
  resolution: GameReportResolution | undefined
  includeResolved: boolean
}

function parseUserId(value: string | null): SbUserId | undefined {
  if (!value || !/^[1-9]\d*$/.test(value)) {
    return undefined
  }
  const id = Number(value)
  return id <= MAX_USER_ID ? makeSbUserId(id) : undefined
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
    reportedUserId: parseUserId(params.get(REPORTED_USER_PARAM)),
    reporterId: parseUserId(params.get(REPORTER_PARAM)),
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
        <PlayerNameField
          label='Reported player'
          onResolved={user => updateFiltersInUrl({ reportedUserId: user.id })}
        />
        <PlayerNameField
          label='Reporter'
          onResolved={user => updateFiltersInUrl({ reporterId: user.id })}
        />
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
            <SelectOption key={r} value={r} text={reasonToLabel(r)} />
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
            <SelectOption key={r} value={r} text={resolutionToLabel(r)} />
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
          <PlayerFilterChip
            prefix='Reported'
            userId={reportedUserId}
            onClear={() => updateFiltersInUrl({ reportedUserId: null })}
          />
        ) : null}
        {reporterId ? (
          <PlayerFilterChip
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

/**
 * A text field that takes an exact player name; Enter looks the player up and hands them to
 * `onResolved`, after which the field clears.
 */
function PlayerNameField({
  label,
  onResolved,
}: {
  label: string
  onResolved: (user: SbUser) => void
}) {
  const dispatch = useAppDispatch()
  const [value, setValue] = useState('')
  const [lookingUp, setLookingUp] = useState(false)
  const [error, setError] = useState<string>()
  const abortRef = useRef<AbortController>(undefined)

  useEffect(() => {
    return () => abortRef.current?.abort()
  }, [])

  const lookUp = () => {
    const name = value.trim()
    if (!name) {
      return
    }

    abortRef.current?.abort()
    const abortController = new AbortController()
    abortRef.current = abortController

    dispatch(
      findUserByName(name, {
        signal: abortController.signal,
        onStart: () => {
          setLookingUp(true)
          setError(undefined)
        },
        onSuccess: user => {
          setLookingUp(false)
          setValue('')
          onResolved(user)
        },
        onError: err => {
          setLookingUp(false)
          setError(
            isFetchError(err) && err.code === UserErrorCode.NotFound
              ? 'No such player'
              : 'Lookup failed',
          )
        },
      }),
    )
  }

  return (
    <PlayerFieldSlot>
      <TextField
        label={label}
        value={value}
        dense={true}
        floatingLabel={true}
        disabled={lookingUp}
        allowErrors={!!error}
        errorText={error}
        onChange={event => {
          setValue(event.target.value)
          setError(undefined)
        }}
        onEnterKeyDown={lookUp}
      />
    </PlayerFieldSlot>
  )
}

function PlayerFilterChip({
  prefix,
  userId,
  onClear,
}: {
  prefix: string
  userId: SbUserId
  onClear: () => void
}) {
  const dispatch = useAppDispatch()
  const name = useAppSelector(s => s.users.byId.get(userId)?.name)

  useEffect(() => {
    dispatch(getBatchUserInfo(userId))
  }, [dispatch, userId])

  return (
    <FilterChip
      label={`${prefix}: ${name ?? `#${userId}`}`}
      selected={true}
      icon={<MaterialIcon icon='close' size={18} />}
      onClick={onClear}
    />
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
            <ReasonCell>{reasonToLabel(r.reason)}</ReasonCell>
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

const SideCardName = styled.div`
  ${titleMedium};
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
}: {
  role: string
  statsLabel: string
  user: { id: SbUserId } | null | undefined
  stats: GameReportUserStats
  /**
   * The credibility signal for this user: prior actioned reports against a reported player, or
   * prior abusive reports from a reporter. Tinted when nonzero.
   */
  highlight: 'actioned' | 'abusive'
}) {
  return (
    <SectionCard>
      <div>
        <RoleLabel>{role}</RoleLabel>
        <SideCardName>
          {user ? <ConnectedUsername userId={user.id} /> : <MutedText>Unknown user</MutedText>}
        </SideCardName>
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
    </SectionCard>
  )
}

type AdminGameReport = NonNullable<ResultOf<typeof AdminGameReportQuery>['gameReport']>

function GameReportDetails({
  report,
  resolving,
  onResolve,
  resolvingSiblings,
  onResolveSiblings,
}: {
  report: AdminGameReport
  resolving: boolean
  onResolve: (resolution: GameReportResolution, notes: string | undefined) => void
  resolvingSiblings: boolean
  onResolveSiblings: (resolution: GameReportResolution) => void
}) {
  const dispatch = useAppDispatch()
  const longTimestampFormat = useFormat(longTimestamp)
  const [notes, setNotes] = useState('')
  const { game, replay, reporter, siblingReports } = report
  const pendingSiblings = siblingReports.filter(s => !s.resolvedAt)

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

  const resolve = (resolution: GameReportResolution) =>
    onResolve(resolution, notes.trim() ? notes.trim() : undefined)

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
              <ReasonTitle>{reasonToLabel(report.reason)}</ReasonTitle>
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
        </SectionCard>

        <SectionCard>
          {report.resolvedAt ? (
            <>
              <ResolvedHeader>
                <ResolvedIcon icon='check_circle' size={24} />
                <div>
                  <ResolvedOutcome>
                    {report.resolution ? resolutionToLabel(report.resolution) : 'Resolved'}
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
              {reporter || refundButton ? (
                <ActionRow>
                  {reporter ? (
                    <OutlinedButton
                      label='Restrict this reporter'
                      iconStart='gavel'
                      onClick={() =>
                        push(urlPath`/users/${reporter.id}/${reporter.name}/admin/punishments`)
                      }
                    />
                  ) : null}
                  {refundButton}
                </ActionRow>
              ) : null}
            </>
          ) : (
            <>
              <ResolveTitle>Resolve this report</ResolveTitle>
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
                  <SiblingReason>{reasonToLabel(s.reason)}</SiblingReason>
                  <SiblingStatus $tone={siblingStatusTone(s.resolvedAt, s.resolution)}>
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
          user={report.reportedUser}
          stats={report.reportedUserStats}
          highlight='actioned'
        />
        <ReportUserCard
          role='Reporter'
          statsLabel='Reports filed'
          user={reporter}
          stats={report.reporterStats}
          highlight='abusive'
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

  const onResolve = (resolution: GameReportResolution, notes: string | undefined) => {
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
          onClick={() => reexecute({ requestPolicy: 'network-only' })}
        />
      </HeadlineAndButton>
      {error ? <ErrorText>Error: {error.message}</ErrorText> : null}
      {resolveError ? <ErrorText>Error resolving: {resolveError.message}</ErrorText> : null}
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
