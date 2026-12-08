import { ReactNode, useEffect, useEffectEvent, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import styled, { css } from 'styled-components'
import { ReadonlyDeep } from 'type-fest'
import { useRoute, useSearch } from 'wouter'
import { ModerationAction, ModerationActionKind } from '../../common/moderation-actions'
import { PunishmentContextKind } from '../../common/punishment-context'
import { urlPath } from '../../common/urls'
import { banReasonToStaffLabel } from '../../common/users/ban-reasons'
import {
  ALL_RESTRICTION_KINDS,
  RestrictionKind,
  restrictionReasonToLabel,
} from '../../common/users/restrictions'
import { SbUserId } from '../../common/users/sb-user-id'
import { ALL_BAN_SOURCES, BanSource, banSourceToLabel } from '../../common/users/user-network'
import { NarrowDuration } from '../i18n/date-formats'
import { dateTimeFormat, useFormat } from '../i18n/locale-formats'
import { MaterialIcon } from '../icons/material/material-icon'
import { FilledButton, IconButton } from '../material/button'
import { FilterChip } from '../material/filter-chip'
import { SelectableMenuItem } from '../material/menu/selectable-item'
import { TabItem, Tabs } from '../material/tabs'
import { Tooltip } from '../material/tooltip'
import { push, replace } from '../navigation/routing'
import { LoadingDotsArea } from '../progress/dots'
import { useNow } from '../react/date-hooks'
import { useAppDispatch, useAppSelector } from '../redux-hooks'
import { CenteredContentContainer } from '../styles/centered-container'
import { ContainerLevel, containerStyles } from '../styles/colors'
import {
  bodyLarge,
  bodyMedium,
  bodySmall,
  labelLarge,
  labelMedium,
  titleLarge,
} from '../styles/typography'
import { adminGetModerationActions } from '../users/action-creators'
import {
  LinkedAccountsView,
  openPunishmentRowBackground,
  PunishmentContextPanel,
  punishmentContextSurface,
  PunishmentContextToggle,
} from '../users/admin/punishment-context'
import { linkedAccountsSummary } from '../users/admin/punishment-context-format'
import {
  formatPunishmentLength,
  isPermanentEndTime,
  restrictionKindToLabel,
} from '../users/admin/punishment-labels'
import { PunishmentOriginLinks } from '../users/admin/punishment-origin'
import { ConnectedUsername } from '../users/connected-username'
import { parseUserIdParam, UserFilterChip } from '../users/user-filter-chip'
import { UserProfileSubPage } from '../users/user-profile-sub-page'
import { DenseUsernameFieldSlot, UsernameField } from '../users/username-field'

const endDateFormat = dateTimeFormat({
  year: 'numeric',
  month: 'short',
  day: '2-digit',
  hour: 'numeric',
  minute: '2-digit',
})

const Root = styled.div`
  padding-block: 24px;

  display: flex;
  flex-direction: column;
  gap: 16px;
`

const Title = styled.div`
  ${titleLarge};
`

const UserFilterBar = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 16px;
`

const Filters = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
`

const FilterDivider = styled.div`
  width: 1px;
  height: 24px;
  margin-inline: 4px;
  background: var(--theme-outline-variant);
`

const ErrorText = styled.div`
  ${bodyLarge};
  color: var(--theme-error);
`

const EmptyText = styled.div`
  ${bodyLarge};
  padding: 24px 8px;
  color: var(--theme-on-surface-variant);
`

const ActionsTable = styled.div`
  ${containerStyles(ContainerLevel.Low)};

  display: grid;
  grid-template-columns:
    minmax(64px, auto) minmax(160px, auto) minmax(144px, auto) minmax(144px, auto)
    minmax(160px, 1fr) min-content;
  align-items: stretch;
  border-radius: 4px;
`

const TableHeader = styled.div`
  ${labelMedium};
  display: contents;

  > div {
    ${containerStyles(ContainerLevel.High)};
    padding: 12px 8px;
  }
`

const TableRow = styled.div<{ $open?: boolean }>`
  ${bodyMedium};
  display: contents;

  > div {
    padding: 12px 8px;
    border-top: 1px solid var(--theme-outline-variant);
    min-width: 0;

    ${props =>
      props.$open
        ? css`
            background-color: ${openPunishmentRowBackground};
          `
        : ''}
  }
`

/** The context panel of an open row, spanning every column of the table under the row. */
const ContextPanelRow = styled.div<{ $last: boolean }>`
  ${punishmentContextSurface};
  grid-column: 1 / -1;
  min-width: 0;
  /* Keeps wide content in the panel from widening the table's columns */
  contain: inline-size;
  border-radius: ${props => (props.$last ? '0 0 4px 4px' : '0')};
`

const TimeText = styled.span`
  ${bodySmall};
  color: var(--theme-on-surface-variant);
`

const CellStack = styled.div`
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
`

const ActionLabel = styled.span`
  ${labelLarge};
`

const SecondaryText = styled.span`
  ${bodySmall};
  color: var(--theme-on-surface-variant);
`

/** Admin notes under a reason, which can be long runs without spaces. */
const NotesText = styled(SecondaryText)`
  max-width: 100%;
  overflow-wrap: anywhere;
  user-select: text;
`

const StatusText = styled.span<{ $active: boolean }>`
  ${bodySmall};
  color: ${props => (props.$active ? 'var(--theme-negative)' : 'var(--theme-on-surface-variant)')};
`

const AccountRow = styled.div`
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
`

const AdminPageButton = styled(IconButton)`
  /* Keeps the 48px touch target from pushing the name below the other cells' first line */
  margin-block: -14px;
`

const NameRow = styled.div`
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
`

// Only shown while its row is hovered or it has focus. It stays in the layout while hidden so the
// table's columns don't change width as the pointer moves over rows.
const RowFilterButtonSlot = styled(Tooltip)`
  flex-shrink: 0;
  width: 28px;
  height: 28px;
  /* Keeps the button from making its line taller than a line of small text */
  margin-block: -6px;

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

const SourceChip = styled.span<{ $automated: boolean }>`
  ${labelMedium};
  display: inline-block;
  padding: 2px 8px;
  border-radius: 8px;

  background: ${props =>
    props.$automated ? 'var(--theme-amber-container)' : 'var(--theme-grey-blue-container)'};
  color: ${props =>
    props.$automated ? 'var(--theme-on-amber-container)' : 'var(--theme-on-grey-blue-container)'};
`

const ReasonText = styled.div`
  overflow-wrap: anywhere;
  user-select: text;
`

const LoadMoreRow = styled.div`
  display: flex;
  justify-content: center;
`

interface ActionGroup {
  primary: ReadonlyDeep<ModerationAction>
  /** Actions applied to accounts linked to the primary action's account at the same time. */
  linked: Array<ReadonlyDeep<ModerationAction>>
}

function cascadedFrom(action: ReadonlyDeep<ModerationAction>): SbUserId | undefined {
  return 'cascadedFrom' in action ? action.cascadedFrom : undefined
}

function groupKey(kind: ModerationActionKind, time: number, userId: SbUserId) {
  return `${kind}|${time}|${userId}`
}

/**
 * Groups actions that were applied to linked accounts under the action that caused them. Actions
 * whose cause isn't present (or isn't recorded) are left as their own group.
 */
function groupActions(actions: ReadonlyDeep<ModerationAction[]>): ActionGroup[] {
  // Linked actions can sort before the action that caused them, so find the causes first
  const groups = new Map<ReadonlyDeep<ModerationAction>, ActionGroup>()
  const byCause = new Map<string, ActionGroup>()
  for (const action of actions) {
    if (cascadedFrom(action) === undefined) {
      const group = { primary: action, linked: [] }
      groups.set(action, group)
      const key = groupKey(action.kind, action.time, action.userId)
      if (!byCause.has(key)) byCause.set(key, group)
    }
  }

  const result: ActionGroup[] = []
  for (const action of actions) {
    const from = cascadedFrom(action)
    const cause =
      from !== undefined ? byCause.get(groupKey(action.kind, action.time, from)) : undefined
    if (cause) {
      cause.linked.push(action)
    } else {
      result.push(groups.get(action) ?? { primary: action, linked: [] })
    }
  }

  return result
}

export enum ModerationTab {
  Bans = 'bans',
  Restrictions = 'restrictions',
  Matchmaking = 'matchmaking',
}

const ALL_MODERATION_TABS: ReadonlyArray<ModerationTab> = Object.values(ModerationTab)

const USER_PARAM = 'userId'
const MODERATOR_PARAM = 'moderatorId'

/** Narrows the feed to actions on, or by, specific accounts. Kept in the URL's query string. */
interface UserFilters {
  /** The account the actions were taken on. */
  userId?: SbUserId
  /** The account that took the actions. */
  moderatorId?: SbUserId
}

/** Parses the search string into user filters. Ids that aren't valid are treated as absent. */
function userFiltersFromQuery(query: string): UserFilters {
  const params = new URLSearchParams(query)
  return {
    userId: parseUserIdParam(params.get(USER_PARAM)),
    moderatorId: parseUserIdParam(params.get(MODERATOR_PARAM)),
  }
}

/**
 * Writes user filter changes into the current URL's query string, replacing the history entry. A
 * `null` value clears that filter; fields that aren't mentioned are left alone.
 */
function updateUserFiltersInUrl(changes: {
  [K in keyof UserFilters]?: UserFilters[K] | null
}) {
  const params = new URLSearchParams(location.search)
  const setOrDelete = (name: string, value: SbUserId | undefined | null) => {
    if (value === null) {
      params.delete(name)
    } else if (value !== undefined) {
      params.set(name, String(value))
    }
  }
  setOrDelete(USER_PARAM, changes.userId)
  setOrDelete(MODERATOR_PARAM, changes.moderatorId)
  replace({ pathname: location.pathname, search: params.toString() })
}

export function AdminModerationActions() {
  const [, params] = useRoute<{ tab?: string }>('/admin/moderation-actions/:tab?')
  const tab = ALL_MODERATION_TABS.find(t => t === params?.tab) ?? ModerationTab.Bans
  const search = useSearch()
  const { userId, moderatorId } = userFiltersFromQuery(search)

  let content: ReactNode
  switch (tab) {
    case ModerationTab.Bans:
      content = <BansTab userId={userId} moderatorId={moderatorId} />
      break
    case ModerationTab.Restrictions:
      content = <RestrictionsTab userId={userId} moderatorId={moderatorId} />
      break
    case ModerationTab.Matchmaking:
      // Matchmaking bans have no actor, so a moderator filter is ignored here (but kept in the URL
      // for the other tabs)
      content = (
        <ModerationFeed
          kinds={[ModerationActionKind.MatchmakingBan]}
          userId={userId}
          showModeratorFilter={false}
          filters={null}
        />
      )
      break
    default:
      content = tab satisfies never
  }

  return (
    <CenteredContentContainer>
      <Root>
        <Title>Moderation actions</Title>
        <Tabs
          activeTab={tab}
          onChange={(value: ModerationTab) =>
            push({ pathname: urlPath`/admin/moderation-actions/${value}`, search })
          }>
          <TabItem value={ModerationTab.Bans} text='Bans' />
          <TabItem value={ModerationTab.Restrictions} text='Restrictions' />
          <TabItem value={ModerationTab.Matchmaking} text='Matchmaking timeouts' />
        </Tabs>
        {content}
      </Root>
    </CenteredContentContainer>
  )
}

function BansTab({ userId, moderatorId }: UserFilters) {
  const [showUnbans, setShowUnbans] = useState(true)
  const [banSource, setBanSource] = useState<BanSource>()

  return (
    <ModerationFeed
      kinds={
        showUnbans
          ? [ModerationActionKind.Ban, ModerationActionKind.Unban]
          : [ModerationActionKind.Ban]
      }
      banSource={banSource}
      userId={userId}
      moderatorId={moderatorId}
      showModeratorFilter={true}
      filters={
        <>
          <FilterChip
            label='Show unbans'
            selected={showUnbans}
            onClick={() => setShowUnbans(!showUnbans)}
          />
          <FilterDivider />
          <FilterChip
            label={banSource ? `Source: ${banSourceToLabel(banSource)}` : 'Any source'}
            selected={banSource !== undefined}>
            <SelectableMenuItem
              text='Any source'
              selected={banSource === undefined}
              onClick={() => setBanSource(undefined)}
            />
            {ALL_BAN_SOURCES.map(source => (
              <SelectableMenuItem
                key={source}
                text={banSourceToLabel(source)}
                selected={banSource === source}
                onClick={() => setBanSource(source)}
              />
            ))}
          </FilterChip>
        </>
      }
    />
  )
}

function RestrictionsTab({ userId, moderatorId }: UserFilters) {
  const [showLifts, setShowLifts] = useState(true)
  const [restrictionKind, setRestrictionKind] = useState<RestrictionKind>()

  return (
    <ModerationFeed
      kinds={
        showLifts
          ? [ModerationActionKind.Restriction, ModerationActionKind.RestrictionLift]
          : [ModerationActionKind.Restriction]
      }
      restrictionKind={restrictionKind}
      userId={userId}
      moderatorId={moderatorId}
      showModeratorFilter={true}
      filters={
        <>
          <FilterChip
            label='Show lifts'
            selected={showLifts}
            onClick={() => setShowLifts(!showLifts)}
          />
          <FilterDivider />
          <FilterChip
            label={
              restrictionKind ? `Type: ${restrictionKindToLabel(restrictionKind)}` : 'Any type'
            }
            selected={restrictionKind !== undefined}>
            <SelectableMenuItem
              text='Any type'
              selected={restrictionKind === undefined}
              onClick={() => setRestrictionKind(undefined)}
            />
            {ALL_RESTRICTION_KINDS.map(kind => (
              <SelectableMenuItem
                key={kind}
                text={restrictionKindToLabel(kind)}
                selected={restrictionKind === kind}
                onClick={() => setRestrictionKind(kind)}
              />
            ))}
          </FilterChip>
        </>
      }
    />
  )
}

function ModerationFeed({
  kinds,
  banSource,
  restrictionKind,
  userId,
  moderatorId,
  showModeratorFilter,
  filters,
}: {
  kinds: ReadonlyArray<ModerationActionKind>
  banSource?: BanSource
  restrictionKind?: RestrictionKind
  userId?: SbUserId
  moderatorId?: SbUserId
  /** Whether the feed's kinds record who took them, so they can be filtered by moderator. */
  showModeratorFilter: boolean
  filters: ReactNode
}) {
  const dispatch = useAppDispatch()
  const [actions, setActions] = useState<ReadonlyDeep<ModerationAction[]>>()
  const [nextCursor, setNextCursor] = useState<string>()
  const [loadingMore, setLoadingMore] = useState(false)
  const [requestError, setRequestError] = useState<Error>()
  const abortRef = useRef(new AbortController())

  const kindsParam = kinds.join(',')

  const load = (cursor: string | undefined) => {
    abortRef.current.abort()
    const abortController = new AbortController()
    abortRef.current = abortController

    dispatch(
      adminGetModerationActions(
        { kinds: kindsParam, banSource, restrictionKind, userId, moderatorId, cursor },
        {
          signal: abortController.signal,
          onStart: () => {
            if (cursor === undefined) {
              setActions(undefined)
              setNextCursor(undefined)
            } else {
              setLoadingMore(true)
            }
          },
          onSuccess: response => {
            setRequestError(undefined)
            setActions(prev =>
              cursor === undefined ? response.actions : (prev ?? []).concat(response.actions),
            )
            setNextCursor(response.nextCursor)
            setLoadingMore(false)
          },
          onError: err => {
            setRequestError(err)
            setLoadingMore(false)
          },
        },
      ),
    )
  }

  const loadFirstPage = useEffectEvent(() => load(undefined))

  useEffect(() => {
    loadFirstPage()
    return () => {
      abortRef.current.abort()
    }
  }, [kindsParam, banSource, restrictionKind, userId, moderatorId])

  let content: ReactNode
  if (actions === undefined) {
    content = <LoadingDotsArea />
  } else {
    content = (
      <>
        <ActionsList actions={actions} userFilters={{ userId, moderatorId }} />
        {nextCursor ? (
          <LoadMoreRow>
            {loadingMore ? (
              <LoadingDotsArea />
            ) : (
              <FilledButton label='Load more' onClick={() => load(nextCursor)} />
            )}
          </LoadMoreRow>
        ) : null}
      </>
    )
  }

  return (
    <>
      <UserFilterBar>
        <DenseUsernameFieldSlot>
          <UsernameField
            label='Player'
            dense={true}
            onPick={user => updateUserFiltersInUrl({ userId: user.id })}
          />
        </DenseUsernameFieldSlot>
        {showModeratorFilter ? (
          <DenseUsernameFieldSlot>
            <UsernameField
              label='Moderator'
              dense={true}
              onPick={user => updateUserFiltersInUrl({ moderatorId: user.id })}
            />
          </DenseUsernameFieldSlot>
        ) : null}
        {userId ? (
          <UserFilterChip
            prefix='Player'
            userId={userId}
            onClear={() => updateUserFiltersInUrl({ userId: null })}
          />
        ) : null}
        {moderatorId ? (
          <UserFilterChip
            prefix='Moderator'
            userId={moderatorId}
            onClear={() => updateUserFiltersInUrl({ moderatorId: null })}
          />
        ) : null}
      </UserFilterBar>
      {filters ? <Filters>{filters}</Filters> : null}
      {requestError ? <ErrorText>{requestError.message}</ErrorText> : null}
      {content}
    </>
  )
}

function ActionsList({
  actions,
  userFilters,
}: {
  actions: ReadonlyDeep<ModerationAction[]>
  userFilters: UserFilters
}) {
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set())
  const now = useNow(60_000)

  if (!actions.length) {
    return <EmptyText>No moderation actions found</EmptyText>
  }

  const groups = groupActions(actions)

  return (
    <ActionsTable>
      <TableHeader>
        <div>When</div>
        <div>Action</div>
        <div>Account</div>
        <div>Source</div>
        <div>Reason</div>
        <div aria-hidden='true' />
      </TableHeader>
      {groups.map(({ primary, linked }, index) => {
        const key = `${primary.kind}|${primary.id}`
        const isExpanded = expanded.has(key)
        return (
          <GroupRows
            key={key}
            primary={primary}
            linked={linked}
            userFilters={userFilters}
            expanded={isExpanded}
            isLast={index === groups.length - 1}
            onToggle={() =>
              setExpanded(prev => {
                const next = new Set(prev)
                if (isExpanded) {
                  next.delete(key)
                } else {
                  next.add(key)
                }
                return next
              })
            }
            now={now}
          />
        )
      })}
    </ActionsTable>
  )
}

/** What a feed row can expand into, if anything. */
type RowExpansion =
  | { kind: 'context'; contextKind: PunishmentContextKind }
  | { kind: 'linked'; lead: string }

function expansionOf(
  action: ReadonlyDeep<ModerationAction>,
  linked: ReadonlyArray<ReadonlyDeep<ModerationAction>>,
): RowExpansion | undefined {
  switch (action.kind) {
    case ModerationActionKind.Ban:
      return { kind: 'context', contextKind: 'ban' }
    case ModerationActionKind.Restriction:
      return { kind: 'context', contextKind: 'restriction' }
    case ModerationActionKind.Unban:
      return linked.length ? { kind: 'linked', lead: 'Unbanned together with' } : undefined
    case ModerationActionKind.RestrictionLift:
      return linked.length ? { kind: 'linked', lead: 'Lifted together with' } : undefined
    case ModerationActionKind.MatchmakingBan:
      return undefined
    default:
      return action satisfies never
  }
}

function GroupRows({
  primary,
  linked,
  userFilters,
  expanded,
  isLast,
  onToggle,
  now,
}: {
  primary: ReadonlyDeep<ModerationAction>
  linked: ReadonlyArray<ReadonlyDeep<ModerationAction>>
  userFilters: UserFilters
  /** Whether the row's panel is open. */
  expanded: boolean
  /** Whether this is the table's last row. */
  isLast: boolean
  onToggle: () => void
  now: number
}) {
  const expansion = expansionOf(primary, linked)
  const isOpen = expanded && expansion !== undefined

  let toggle: ReactNode = null
  let panel: ReactNode = null
  if (expansion !== undefined) {
    switch (expansion.kind) {
      case 'context':
        toggle = <PunishmentContextToggle expanded={isOpen} onToggle={onToggle} />
        if (isOpen) {
          panel = <PunishmentContextPanel kind={expansion.contextKind} id={primary.id} />
        }
        break
      case 'linked':
        toggle = (
          <PunishmentContextToggle
            expanded={isOpen}
            onToggle={onToggle}
            showLabel='Show linked accounts'
            hideLabel='Hide linked accounts'
          />
        )
        if (isOpen) {
          panel = <LinkedAccountsView lead={expansion.lead} userIds={linked.map(a => a.userId)} />
        }
        break
      default:
        expansion satisfies never
    }
  }

  return (
    <>
      <TableRow $open={isOpen}>
        <div>
          <TimeText>
            <NarrowDuration to={primary.time} from={now} />
          </TimeText>
        </div>
        <div>
          <ActionCell action={primary} now={now} />
        </div>
        <div>
          <CellStack>
            <AccountLink userId={primary.userId} userFilters={userFilters} />
            {linked.length ? <LinkedAccountsLine linked={linked} /> : null}
          </CellStack>
        </div>
        <div>
          <SourceCell action={primary} userFilters={userFilters} />
        </div>
        <div>
          <ReasonCell action={primary} />
        </div>
        <div>{toggle}</div>
      </TableRow>
      {panel ? <ContextPanelRow $last={isLast}>{panel}</ContextPanelRow> : null}
    </>
  )
}

/** Names the accounts that were punished together with a row's account. */
function LinkedAccountsLine({ linked }: { linked: ReadonlyArray<ReadonlyDeep<ModerationAction>> }) {
  const usersById = useAppSelector(s => s.users.byId)
  const names: string[] = []
  for (const action of linked) {
    const name = usersById.get(action.userId)?.name
    if (name !== undefined) {
      names.push(name)
    }
    if (names.length === 2) {
      break
    }
  }

  return <SecondaryText>{linkedAccountsSummary(names, linked.length)}</SecondaryText>
}

/** A button that narrows the feed to actions involving a name in a row. */
function RowFilterButtonWithTooltip({
  tooltip,
  onFilter,
}: {
  tooltip: string
  onFilter: () => void
}) {
  return (
    <RowFilterButtonSlot text={tooltip} position='top' tabIndex={-1}>
      <RowFilterButton
        icon={<MaterialIcon icon='filter_alt' size={18} />}
        ariaLabel={tooltip}
        onClick={e => {
          e.stopPropagation()
          onFilter()
        }}
      />
    </RowFilterButtonSlot>
  )
}

/** A button that filters the feed to actions on `userId`, unless it already is. */
function TargetFilterButton({
  userId,
  userFilters,
}: {
  userId: SbUserId
  userFilters: UserFilters
}) {
  return userFilters.userId !== userId ? (
    <RowFilterButtonWithTooltip
      tooltip='Show only actions on this player'
      onFilter={() => updateUserFiltersInUrl({ userId })}
    />
  ) : null
}

function AccountLink({ userId, userFilters }: { userId: SbUserId; userFilters: UserFilters }) {
  const user = useAppSelector(s => s.users.byId.get(userId))
  return (
    <AccountRow>
      <ConnectedUsername userId={userId} />
      {user ? (
        <AdminPageButton
          icon={<MaterialIcon icon='shield_person' size={20} />}
          title='Open admin page'
          onClick={() => push(urlPath`/users/${user.id}/${user.name}/${UserProfileSubPage.Admin}`)}
        />
      ) : null}
      <TargetFilterButton userId={userId} userFilters={userFilters} />
    </AccountRow>
  )
}

/** The name of the moderator who took an action, with a button to filter the feed to them. */
function ActorName({ userId, userFilters }: { userId: SbUserId; userFilters: UserFilters }) {
  return (
    <NameRow>
      <ConnectedUsername userId={userId} />
      {userFilters.moderatorId !== userId ? (
        <RowFilterButtonWithTooltip
          tooltip='Show only actions by this moderator'
          onFilter={() => updateUserFiltersInUrl({ moderatorId: userId })}
        />
      ) : null}
    </NameRow>
  )
}

function EndStatus({
  endTime,
  liftedAt,
  now,
}: {
  endTime: number
  liftedAt?: number
  now: number
}) {
  const endDateFormatter = useFormat(endDateFormat)
  if (liftedAt !== undefined) {
    return <StatusText $active={false}>Lifted</StatusText>
  } else if (endTime > now) {
    return (
      <StatusText $active={true}>
        {isPermanentEndTime(endTime)
          ? 'Active'
          : `Active until ${endDateFormatter.format(endTime)}`}
      </StatusText>
    )
  } else {
    return <StatusText $active={false}>Ended</StatusText>
  }
}

function ActionCell({ action, now }: { action: ReadonlyDeep<ModerationAction>; now: number }) {
  let label: string
  let details: ReactNode = null
  switch (action.kind) {
    case ModerationActionKind.Ban:
      label = `Ban (${formatPunishmentLength(action.time, action.endTime)})`
      details = (
        <>
          <EndStatus endTime={action.endTime} liftedAt={action.unbannedAt} now={now} />
          <PunishmentOriginLinks gameId={action.gameId} gameReportId={action.gameReportId} />
        </>
      )
      break
    case ModerationActionKind.Unban:
      label = 'Unban'
      break
    case ModerationActionKind.Restriction:
      label =
        `${restrictionKindToLabel(action.restrictionKind)} restriction ` +
        `(${formatPunishmentLength(action.time, action.endTime)})`
      details = (
        <>
          <EndStatus endTime={action.endTime} liftedAt={action.liftedAt} now={now} />
          <PunishmentOriginLinks gameId={action.gameId} gameReportId={action.gameReportId} />
        </>
      )
      break
    case ModerationActionKind.RestrictionLift:
      label = `${restrictionKindToLabel(action.restrictionKind)} restriction lifted`
      break
    case ModerationActionKind.MatchmakingBan:
      label = `Matchmaking timeout (${formatPunishmentLength(action.time, action.endTime)})`
      details = (
        <SecondaryText>
          Level {action.banLevel}
          {action.reason ? ` · ${action.reason}` : ''}
        </SecondaryText>
      )
      break
    default:
      label = action satisfies never
  }

  return (
    <CellStack>
      <ActionLabel>{label}</ActionLabel>
      {details}
    </CellStack>
  )
}

function ActorSource({
  actor,
  fallback,
  userFilters,
}: {
  actor?: SbUserId
  fallback: string
  userFilters: UserFilters
}) {
  return actor !== undefined ? (
    <ActorName userId={actor} userFilters={userFilters} />
  ) : (
    <SecondaryText>{fallback}</SecondaryText>
  )
}

function SourceCell({
  action,
  userFilters,
}: {
  action: ReadonlyDeep<ModerationAction>
  userFilters: UserFilters
}) {
  let main: ReactNode
  switch (action.kind) {
    case ModerationActionKind.Ban:
      main =
        action.source === BanSource.Admin && action.bannedBy !== undefined ? (
          <ActorName userId={action.bannedBy} userFilters={userFilters} />
        ) : (
          <SourceChip $automated={action.source !== BanSource.Admin}>
            {banSourceToLabel(action.source)}
          </SourceChip>
        )
      break
    case ModerationActionKind.Unban:
      main = (
        <>
          <ActorSource actor={action.unbannedBy} fallback='System' userFilters={userFilters} />
          <SecondaryText>{banSourceToLabel(action.banSource)} ban</SecondaryText>
        </>
      )
      break
    case ModerationActionKind.Restriction:
      main = <ActorSource actor={action.restrictedBy} fallback='System' userFilters={userFilters} />
      break
    case ModerationActionKind.RestrictionLift:
      main = <ActorSource actor={action.liftedBy} fallback='System' userFilters={userFilters} />
      break
    case ModerationActionKind.MatchmakingBan:
      main = <SourceChip $automated={true}>Matchmaking</SourceChip>
      break
    default:
      main = action satisfies never
  }

  const linkedTo = cascadedFrom(action)
  return (
    <CellStack>
      {main}
      {linkedTo !== undefined ? (
        <NameRow>
          <SecondaryText>
            Linked to <ConnectedUsername userId={linkedTo} />
          </SecondaryText>
          <TargetFilterButton userId={linkedTo} userFilters={userFilters} />
        </NameRow>
      ) : null}
    </CellStack>
  )
}

function ReasonCell({ action }: { action: ReadonlyDeep<ModerationAction> }) {
  const { t } = useTranslation()
  switch (action.kind) {
    case ModerationActionKind.Ban: {
      const reason = banReasonToStaffLabel(action, t)
      return (
        <CellStack>
          {reason ? <ReasonText>{reason}</ReasonText> : null}
          {action.adminNotes ? <NotesText>{action.adminNotes}</NotesText> : null}
        </CellStack>
      )
    }
    case ModerationActionKind.Unban:
    case ModerationActionKind.RestrictionLift:
      return action.reason ? <ReasonText>{action.reason}</ReasonText> : null
    case ModerationActionKind.Restriction:
      return (
        <CellStack>
          {action.reason ? (
            <ReasonText>{restrictionReasonToLabel(action.reason, t)}</ReasonText>
          ) : null}
          {action.adminNotes ? <NotesText>{action.adminNotes}</NotesText> : null}
        </CellStack>
      )
    case ModerationActionKind.MatchmakingBan:
      return null
    default:
      return action satisfies never
  }
}
