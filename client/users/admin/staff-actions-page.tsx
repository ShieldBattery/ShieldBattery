import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { ReadonlyDeep } from 'type-fest'
import { Link } from 'wouter'
import { SbChannelId } from '../../../common/chat'
import { matchmakingTypeToLabel } from '../../../common/matchmaking'
import { SbUser } from '../../../common/users/sb-user'
import { SbUserId } from '../../../common/users/sb-user-id'
import {
  GetUserStaffActionsResponse,
  StaffAction,
  StaffActionKind,
} from '../../../common/users/staff-actions'
import { urlForChannel } from '../../chat/channel-url'
import { getGameResultsUrl } from '../../games/action-creators'
import { useFormat } from '../../i18n/locale-formats'
import { LoadErrorRow } from '../../lists/load-error-row'
import { Tooltip } from '../../material/tooltip'
import { LoadingDotsArea } from '../../progress/dots'
import { useAppDispatch } from '../../redux-hooks'
import { bodyLarge, bodyMedium, labelMedium, TitleLarge } from '../../styles/typography'
import { adminGetUserStaffActions } from '../action-creators'
import { ConnectedUsername } from '../connected-username'
import { banDateFormat } from './punishment-form-fields'
import {
  diffPermissions,
  permissionChangeLines,
  showingNewestText,
  staffActionLabel,
} from './staff-actions-format'

type StaffActionsResponse = ReadonlyDeep<GetUserStaffActionsResponse>

interface StaffActionsLoadState {
  userId: SbUserId
  response?: StaffActionsResponse
  error?: Error
}

/** Loads the staff actions taken on `userId`, with a way to try again after a failure. */
function useStaffActions(userId: SbUserId) {
  const dispatch = useAppDispatch()
  const [loaded, setLoaded] = useState<StaffActionsLoadState>()
  const [loadAttempt, setLoadAttempt] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    dispatch(
      adminGetUserStaffActions(userId, {
        signal: controller.signal,
        onStart: () => setLoaded({ userId }),
        onSuccess: response => setLoaded({ userId, response }),
        onError: error => setLoaded({ userId, error }),
      }),
    )

    return () => controller.abort()
  }, [dispatch, userId, loadAttempt])

  const current = loaded?.userId === userId ? loaded : undefined
  return {
    response: current?.response,
    loadError: current?.error,
    retryLoad: () => setLoadAttempt(attempt => attempt + 1),
  }
}

const Page = styled.div`
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 24px;
  border: 1px solid var(--theme-outline-variant);
  border-radius: 4px;
`

const EmptyText = styled.div`
  ${bodyLarge};
  color: var(--theme-on-surface-variant);
`

const Footer = styled.div`
  ${bodyMedium};
  color: var(--theme-on-surface-variant);
`

const MutedText = styled.span`
  color: var(--theme-on-surface-variant);
`

const ActionsTable = styled.table`
  width: 100%;
  table-layout: fixed;

  text-align: left;

  th,
  td {
    ${bodyMedium};

    padding: 4px;

    border: 1px solid var(--theme-outline-variant);
    overflow: hidden;
    overflow-wrap: anywhere;
    vertical-align: top;
  }

  th {
    ${labelMedium};
    color: var(--theme-on-surface-variant);
  }
`

const TimeCell = styled.td`
  width: 192px;
`

const ActionCell = styled.td`
  width: 176px;
`

const ByCell = styled.td`
  width: 112px;
`

const DetailsCell = styled.td`
  user-select: text;
`

const DetailLine = styled.div`
  & + & {
    margin-top: 4px;
  }
`

const SecondaryLine = styled(DetailLine)`
  color: var(--theme-on-surface-variant);
`

const ReasonText = styled(DetailLine)`
  white-space: pre-wrap;
`

/** Keeps the tooltip's wrapper (which inherits its parent's display) a plain block. */
const MessageBlock = styled.div`
  display: block;
`

const MessageQuote = styled.div`
  padding-left: 8px;
  border-left: 2px solid var(--theme-outline);

  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 4;
  overflow: hidden;

  white-space: pre-wrap;
  overflow-wrap: anywhere;
`

export interface AdminStaffActionsPageProps {
  user: SbUser
}

export function AdminStaffActionsPage({ user }: AdminStaffActionsPageProps) {
  const { t } = useTranslation()
  const { response, loadError, retryLoad } = useStaffActions(user.id)

  let content
  if (loadError) {
    content = <LoadErrorRow message="Couldn't load staff actions" onRetry={retryLoad} />
  } else if (!response) {
    content = <LoadingDotsArea />
  } else {
    content = <StaffActionsList actions={response.actions} total={response.total} />
  }

  return (
    <Page data-testid='staff-actions-section'>
      <TitleLarge>{t('users.admin.staffActions.title', 'Staff actions')}</TitleLarge>
      {content}
    </Page>
  )
}

export interface StaffActionsListProps {
  /** The staff actions to show, newest first. */
  actions: ReadonlyDeep<StaffAction[]>
  /** How many staff actions exist in all, which can be more than `actions` holds. */
  total: number
}

export function StaffActionsList({ actions, total }: StaffActionsListProps) {
  const dateFormatter = useFormat(banDateFormat)

  if (!actions.length) {
    return <EmptyText>No staff actions are recorded for this user.</EmptyText>
  }

  return (
    <>
      <ActionsTable>
        <thead>
          <tr>
            <TimeCell as='th'>Time</TimeCell>
            <ActionCell as='th'>Action</ActionCell>
            <ByCell as='th'>By</ByCell>
            <th>Details</th>
          </tr>
        </thead>
        <tbody>
          {actions.map(action => (
            <tr key={action.id}>
              <TimeCell>{dateFormatter.format(action.createdAt)}</TimeCell>
              <ActionCell>{staffActionLabel(action)}</ActionCell>
              <ByCell>
                {action.actorId !== undefined ? (
                  <ConnectedUsername userId={action.actorId} />
                ) : (
                  <MutedText>Unknown</MutedText>
                )}
              </ByCell>
              <DetailsCell>
                <StaffActionDetails action={action} />
              </DetailsCell>
            </tr>
          ))}
        </tbody>
      </ActionsTable>
      {total > actions.length ? <Footer>{showingNewestText(actions.length, total)}</Footer> : null}
    </>
  )
}

function ChannelLink({ channelId, channelName }: { channelId: SbChannelId; channelName: string }) {
  return (
    <DetailLine>
      <Link href={urlForChannel(channelId, channelName)}>#{channelName}</Link>
    </DetailLine>
  )
}

function ReasonLine({ reason }: { reason?: string }) {
  return reason ? <ReasonText>{reason}</ReasonText> : null
}

function DeletedMessageText({ text, kept }: { text?: string; kept: boolean }) {
  if (!kept) {
    return (
      <DetailLine>
        <MutedText>Message content is no longer kept</MutedText>
      </DetailLine>
    )
  }
  if (!text) {
    return null
  }

  return (
    <DetailLine>
      <MessageBlock>
        <Tooltip text={text} position='bottom'>
          <MessageQuote>{text}</MessageQuote>
        </Tooltip>
      </MessageBlock>
    </DetailLine>
  )
}

function StaffActionDetails({ action }: { action: ReadonlyDeep<StaffAction> }) {
  const { t } = useTranslation()
  const dateFormatter = useFormat(banDateFormat)

  switch (action.kind) {
    case StaffActionKind.AvatarRemoval:
    case StaffActionKind.StaffBadgeChange:
      return <ReasonLine reason={action.reason} />

    case StaffActionKind.PermissionEdit:
      return (
        <>
          {permissionChangeLines(
            diffPermissions(action.details.previous, action.details.updated),
          ).map(line => (
            <DetailLine key={line}>{line}</DetailLine>
          ))}
          <ReasonLine reason={action.reason} />
        </>
      )

    case StaffActionKind.ChannelKick:
    case StaffActionKind.ChannelBan:
      return (
        <>
          <ChannelLink channelId={action.channelId} channelName={action.details.channelName} />
          <ReasonLine reason={action.reason} />
        </>
      )

    case StaffActionKind.ChannelUnban: {
      const { bannedBy, banReason, banTime } = action.details
      return (
        <>
          <ChannelLink channelId={action.channelId} channelName={action.details.channelName} />
          <ReasonLine reason={action.reason} />
          {bannedBy !== undefined || banTime !== undefined ? (
            <SecondaryLine>
              Was banned
              {bannedBy !== undefined ? (
                <>
                  {' by '}
                  <ConnectedUsername userId={bannedBy} />
                </>
              ) : null}
              {banTime !== undefined ? ` on ${dateFormatter.format(banTime)}` : null}
            </SecondaryLine>
          ) : null}
          {banReason ? <SecondaryLine>Ban reason: {banReason}</SecondaryLine> : null}
        </>
      )
    }

    case StaffActionKind.ChatMessageDelete: {
      const { message } = action.details
      const text = message?.type === 'message' ? message.text : undefined
      return (
        <>
          <ChannelLink channelId={action.channelId} channelName={action.details.channelName} />
          <SecondaryLine>Sent {dateFormatter.format(action.details.sentAt)}</SecondaryLine>
          <DeletedMessageText text={text} kept={message !== undefined} />
          <ReasonLine reason={action.reason} />
        </>
      )
    }

    case StaffActionKind.ChannelOwnershipTransfer:
      return (
        <>
          <ChannelLink channelId={action.channelId} channelName={action.details.channelName} />
          {action.details.previousOwnerId !== undefined ? (
            <SecondaryLine>
              Previous owner: <ConnectedUsername userId={action.details.previousOwnerId} />
            </SecondaryLine>
          ) : null}
          <ReasonLine reason={action.reason} />
        </>
      )

    case StaffActionKind.ReviewRequestDismissal:
      return (
        <>
          {action.gameId ? (
            <DetailLine>
              <Link href={getGameResultsUrl(action.gameId)}>View game</Link>
            </DetailLine>
          ) : null}
          <ReasonLine reason={action.reason} />
        </>
      )

    case StaffActionKind.ChannelRename:
      return (
        <>
          <ChannelLink channelId={action.channelId} channelName={action.details.newName} />
          <SecondaryLine>
            {action.details.previousName} → {action.details.newName}
          </SecondaryLine>
          <ReasonLine reason={action.reason} />
        </>
      )

    case StaffActionKind.ChannelClose:
    case StaffActionKind.ChannelReopen:
    case StaffActionKind.ChannelDelete:
      return (
        <>
          <ChannelLink channelId={action.channelId} channelName={action.details.channelName} />
          <ReasonLine reason={action.reason} />
        </>
      )

    case StaffActionKind.LadderHide:
    case StaffActionKind.LadderUnhide:
      return (
        <>
          <DetailLine>
            {matchmakingTypeToLabel(action.details.matchmakingType, t)}, {action.details.seasonName}
          </DetailLine>
          <ReasonLine reason={action.reason} />
        </>
      )

    default:
      return action satisfies never
  }
}
