import type { TFunction } from 'i18next'
import { ReactNode, Ref, useEffect, useRef, useState } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { ReadonlyDeep } from 'type-fest'
import { getErrorStack } from '../../common/errors'
import { getGameDurationString } from '../../common/games/games'
import { MS_PER_GAME_FRAME } from '../../common/games/replay-timestamp'
import { ReplayChatPlayer } from '../../common/replays'
import { SbUser } from '../../common/users/sb-user'
import { SbUserId } from '../../common/users/sb-user-id'
import { TransInterpolation } from '../i18n/i18next'
import { MaterialIcon } from '../icons/material/material-icon'
import logger from '../logging/logger'
import { IconButton, OutlinedButton } from '../material/button'
import { buttonReset } from '../material/button-reset'
import { Tooltip } from '../material/tooltip'
import { useAppDispatch, useAppSelector } from '../redux-hooks'
import { ContainerLevel, containerStyles } from '../styles/colors'
import { selectableTextContainer } from '../styles/text-selection'
import { bodyMedium, labelLarge, labelMedium, titleLarge, titleSmall } from '../styles/typography'
import { ConnectedUsername } from '../users/connected-username'
import { loadGameChatTranscript } from './action-creators'
import {
  ChatScope,
  ChatTranscriptDraftMessage,
  ChatTranscriptLine,
  ChatTranscriptMessageLine,
  ChatTranscriptReplay,
  getFrameMarkerIndex,
  LoadedChatTranscript,
  selectChatTranscriptReplays,
} from './chat-transcript'

const Root = styled.div`
  grid-column: 1 / -1;
  width: 100%;
`

const TranscriptCard = styled.div`
  ${containerStyles(ContainerLevel.Normal)};
  margin-top: 16px;
  padding: 16px;
  border-radius: 4px;
`

const TranscriptHeader = styled.div`
  display: flex;
  align-items: center;
  justify-content: space-between;
`

const TranscriptTitle = styled.div`
  ${titleLarge};
  color: var(--theme-on-surface);
`

const SourcesLine = styled.div`
  ${bodyMedium};
  margin-block: 4px 16px;
  color: var(--theme-on-surface-variant);
`

const UnreadableReplaysRow = styled.div`
  ${bodyMedium};
  margin-block: 4px 8px;

  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;

  color: var(--theme-amber);
`

const SegmentTitle = styled.div`
  ${titleSmall};
  margin-block: 16px 8px;
  color: var(--theme-on-surface-variant);
`

const StatusLine = styled.div`
  ${bodyMedium};
  margin-top: 8px;
  color: var(--theme-on-surface-variant);
`

const Lines = styled.div`
  display: flex;
  flex-direction: column;
  gap: 4px;
  ${selectableTextContainer};
`

const Line = styled.div`
  ${bodyMedium};
  color: var(--theme-on-surface);
  overflow-wrap: anywhere;
`

// Gaps between a line's parts are real spaces rather than margins, so selected and copied text
// keeps them.
const Timestamp = styled.span`
  ${labelMedium};
  color: var(--theme-on-surface-variant);
`

const Scope = styled.span`
  color: var(--theme-on-surface-variant);
`

const PlayerName = styled.span`
  ${labelLarge};
`

const LeaveText = styled.span`
  color: var(--theme-on-surface-variant);
`

const MarkerRow = styled.div`
  ${labelMedium};
  margin-block: 4px;

  display: flex;
  align-items: center;
  gap: 8px;

  color: var(--theme-amber);

  &::before,
  &::after {
    content: '';
    flex: 1 1 auto;
    height: 1px;
    background-color: currentColor;
    opacity: 0.5;
  }
`

const ReportHeader = styled.div`
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
`

const ReportToggle = styled.button`
  ${buttonReset};
  flex: 1 1 auto;
  min-width: 0;
  min-height: 32px;
  /* The negative margin keeps the label aligned with the other section labels. */
  margin-left: -4px;
  padding: 0 4px;

  display: flex;
  align-items: center;
  gap: 8px;

  border-radius: 4px;
  color: inherit;
  text-align: left;

  &:hover {
    background-color: rgb(from var(--theme-on-surface) r g b / 0.08);
  }
`

const ReportChevron = styled(MaterialIcon)`
  flex-shrink: 0;
  color: var(--theme-on-surface-variant);
`

const ReportScrollArea = styled.div`
  /* Makes this the offset parent of the lines, so the marker's offsetTop is measured from it. */
  position: relative;
  max-height: 360px;
  overflow-y: auto;
`

const ReportStatusRow = styled.div`
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 16px;
`

const ReportStatusText = styled.div`
  ${bodyMedium};
  color: var(--theme-on-surface-variant);
`

type TranscriptState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'loaded'; loaded: LoadedChatTranscript }
  | { status: 'error' }

/**
 * The tag shown ahead of a message for who it was sent to. `recipientNames` are the known
 * recipients of a `direct` message.
 */
function getScopeLabel(
  scope: ChatScope,
  recipientNames: ReadonlyArray<string>,
  t: TFunction,
): string {
  switch (scope) {
    case 'all':
      return t('gameDetails.chatTranscript.scopeAll', '(ALL)')
    case 'team':
      return t('gameDetails.chatTranscript.scopeTeam', '(TEAM)')
    case 'direct':
      return t('gameDetails.chatTranscript.scopeDirect', '(TO {{names}})', {
        names: recipientNames.join(', '),
      })
    case 'unknown':
      return t('gameDetails.chatTranscript.scopeUnknown', '(?)')
    default:
      return scope satisfies never
  }
}

function getPlayerName(
  players: ReadonlyMap<number, ReplayChatPlayer>,
  slotId: number,
  t: TFunction,
): string {
  return (
    players.get(slotId)?.name ??
    t('gameDetails.chatTranscript.unknownSender', 'Slot {{slot}}', { slot: slotId })
  )
}

function getRecipientNames(
  players: ReadonlyMap<number, ReplayChatPlayer>,
  line: ChatTranscriptMessageLine,
  t: TFunction,
): string[] {
  return line.recipientSlots.map(slot => getPlayerName(players, slot, t))
}

function getLineSlot(line: ChatTranscriptLine): number {
  return line.kind === 'chat' ? line.senderSlot : line.slotId
}

function getLeaveText(dropped: boolean, name: string, t: TFunction): string {
  return dropped
    ? t('gameDetails.chatTranscript.droppedText', '{{name}} was dropped', { name })
    : t('gameDetails.chatTranscript.leftText', '{{name}} left the game', { name })
}

function getReportedAtLabel(frame: number, t: TFunction): string {
  return t('gameDetails.chatTranscript.reportedAt', 'Reported at {{time}}', {
    time: formatFrame(frame),
  })
}

/** Formats a frame as the time the in-game clock shows on it. */
function formatFrame(frame: number): string {
  return getGameDurationString(frame * MS_PER_GAME_FRAME)
}

/** Formats a draft message's time as an offset from the game's start, negative if before it. */
function formatDraftTime(sentAt: number, gameStartTime: number): string {
  const offset = sentAt - gameStartTime
  return (offset < 0 ? '-' : '') + getGameDurationString(Math.abs(offset))
}

function findPlayerByUserId(
  players: ReadonlyMap<number, ReplayChatPlayer>,
  userId: SbUserId,
): ReplayChatPlayer | undefined {
  for (const player of players.values()) {
    if (player.userId === userId) {
      return player
    }
  }
  return undefined
}

/** The text ahead of the names of the players whose replays a transcript had to leave out. */
function getUnreadableReplaysLabel(t: TFunction): string {
  return t(
    'gameDetails.chatTranscript.unreadableReplays',
    "Some replays couldn't be read, so messages may be missing or show the wrong recipients. " +
      'Skipped the replays uploaded by:',
  )
}

/** Where a user's name is looked up, in the order the sources are tried. */
interface UserNameSources {
  /** Names the caller already has, consulted first. */
  userNames: ReadonlyMap<SbUserId, string> | undefined
  usersById: ReadonlyMap<SbUserId, SbUser>
  players: ReadonlyMap<number, ReplayChatPlayer>
}

function getUserName(
  userId: SbUserId,
  { userNames, usersById, players }: UserNameSources,
  t: TFunction,
): string {
  return (
    userNames?.get(userId) ??
    usersById.get(userId)?.name ??
    findPlayerByUserId(players, userId)?.name ??
    t('gameDetails.chatTranscript.unknownUser', 'User {{id}}', { id: userId })
  )
}

function transcriptToText({
  loaded: { transcript, unreadableReplays },
  draftMessages,
  gameStartTime,
  nameSources,
  reportedFrame,
  t,
}: {
  loaded: LoadedChatTranscript
  draftMessages: ReadonlyArray<ReadonlyDeep<ChatTranscriptDraftMessage>>
  gameStartTime: number
  nameSources: UserNameSources
  reportedFrame: number | undefined
  t: TFunction
}): string {
  const gameLines = transcript.lines.map(line => {
    const name = getPlayerName(transcript.players, getLineSlot(line), t)
    const text =
      line.kind === 'chat'
        ? `${getScopeLabel(line.scope, getRecipientNames(transcript.players, line, t), t)} ` +
          `${name}: ${line.text}`
        : getLeaveText(line.dropped, name, t)
    return `[${formatFrame(line.frame)}] ${text}`
  })
  if (reportedFrame !== undefined && gameLines.length > 0) {
    gameLines.splice(
      getFrameMarkerIndex(transcript.lines, reportedFrame),
      0,
      `--- ${getReportedAtLabel(reportedFrame, t)} ---`,
    )
  }
  const gameText = gameLines.join('\n')
  const noteLines =
    unreadableReplays.length > 0
      ? [
          `${getUnreadableReplaysLabel(t)} ` +
            unreadableReplays.map(r => getUserName(r.uploadedByUserId, nameSources, t)).join(', '),
          '',
        ]
      : []
  if (!draftMessages.length) {
    return [...noteLines, gameText].join('\n')
  }

  const draftText = draftMessages
    .map(message => {
      const name = getUserName(message.userId, nameSources, t)
      return (
        `[${formatDraftTime(message.sentAt, gameStartTime)}] ` +
        `${getScopeLabel('team', [], t)} ${name}: ${message.text}`
      )
    })
    .join('\n')
  return [
    ...noteLines,
    t('gameDetails.chatTranscript.draftTitle', 'Draft'),
    draftText,
    '',
    t('gameDetails.chatTranscript.gameTitle', 'Game'),
    gameText,
  ].join('\n')
}

/** Copies a loaded transcript to the clipboard as plain text. */
function CopyTranscriptButton({
  loaded,
  draftMessages,
  gameStartTime,
  userNames,
  reportedFrame,
}: {
  loaded: LoadedChatTranscript
  draftMessages: ReadonlyArray<ReadonlyDeep<ChatTranscriptDraftMessage>>
  gameStartTime: number
  userNames?: ReadonlyMap<SbUserId, string>
  reportedFrame?: number
}) {
  const { t } = useTranslation()
  const usersById = useAppSelector(s => s.users.byId)

  const onCopy = () => {
    const text = transcriptToText({
      loaded,
      draftMessages,
      gameStartTime,
      nameSources: { userNames, usersById, players: loaded.transcript.players },
      reportedFrame,
      t,
    })
    navigator.clipboard.writeText(text).catch(err => {
      logger.error(`Error writing chat transcript to clipboard: ${getErrorStack(err)}`)
    })
  }

  return (
    <Tooltip text={t('gameDetails.chatTranscript.copy', 'Copy transcript')} position='left'>
      <IconButton
        icon={<MaterialIcon icon='content_copy' />}
        title={t('gameDetails.chatTranscript.copy', 'Copy transcript')}
        onClick={onCopy}
      />
    </Tooltip>
  )
}

/**
 * Warns that a transcript was built without some of the game's replays because they couldn't be
 * read, and offers to try again. Shows nothing if all of them were read.
 */
function UnreadableReplaysNote({
  loaded: { unreadableReplays },
  onRetry,
}: {
  loaded: LoadedChatTranscript
  onRetry: () => void
}) {
  const { t } = useTranslation()
  if (!unreadableReplays.length) {
    return null
  }
  return (
    <UnreadableReplaysRow>
      <div>
        {getUnreadableReplaysLabel(t)} <UploaderNames replays={unreadableReplays} />
      </div>
      <OutlinedButton label={t('common.actions.retry', 'Retry')} onClick={onRetry} />
    </UnreadableReplaysRow>
  )
}

function UploaderNames({
  replays,
}: {
  replays: ReadonlyArray<ReadonlyDeep<ChatTranscriptReplay>>
}) {
  return replays.map((replay, i) => (
    <span key={replay.id}>
      {i > 0 ? ', ' : ''}
      <ConnectedUsername userId={replay.uploadedByUserId} />
    </span>
  ))
}

/**
 * A loaded transcript's contents: which replays it was merged from, the draft chat (if the game had
 * a draft), and the game's chat and leaves, with a marker at `reportedFrame` if one is given.
 */
function TranscriptBody({
  loaded: { transcript, readReplays },
  draftMessages,
  gameStartTime,
  userNames,
  reportedFrame,
  markerRef,
}: {
  loaded: LoadedChatTranscript
  draftMessages: ReadonlyArray<ReadonlyDeep<ChatTranscriptDraftMessage>>
  gameStartTime: number
  userNames?: ReadonlyMap<SbUserId, string>
  reportedFrame?: number
  markerRef?: Ref<HTMLDivElement>
}) {
  const { t } = useTranslation()
  const usersById = useAppSelector(s => s.users.byId)
  const nameSources = { userNames, usersById, players: transcript.players }

  const lineElems = transcript.lines.map((line, i) => (
    <TranscriptLine
      key={i}
      line={line}
      player={transcript.players.get(getLineSlot(line))}
      playerName={getPlayerName(transcript.players, getLineSlot(line), t)}
      recipientNames={line.kind === 'chat' ? getRecipientNames(transcript.players, line, t) : []}
    />
  ))
  if (reportedFrame !== undefined && lineElems.length > 0) {
    lineElems.splice(
      getFrameMarkerIndex(transcript.lines, reportedFrame),
      0,
      <MarkerRow key='reported-marker' ref={markerRef}>
        {getReportedAtLabel(reportedFrame, t)}
      </MarkerRow>,
    )
  }

  return (
    <>
      {readReplays.length > 0 ? (
        <SourcesLine>
          {t('gameDetails.chatTranscript.sources', 'Merged from the replays uploaded by:')}{' '}
          <UploaderNames replays={readReplays} />
        </SourcesLine>
      ) : null}
      {draftMessages.length > 0 ? (
        <>
          <SegmentTitle>{t('gameDetails.chatTranscript.draftTitle', 'Draft')}</SegmentTitle>
          <Lines>
            {draftMessages.map((message, i) => (
              <DraftLine
                key={i}
                message={message}
                gameStartTime={gameStartTime}
                player={findPlayerByUserId(transcript.players, message.userId)}
                senderName={getUserName(message.userId, nameSources, t)}
              />
            ))}
          </Lines>
          <SegmentTitle>{t('gameDetails.chatTranscript.gameTitle', 'Game')}</SegmentTitle>
        </>
      ) : null}
      {lineElems.length > 0 ? (
        <Lines>{lineElems}</Lines>
      ) : (
        <StatusLine>
          {readReplays.length > 0
            ? t(
                'gameDetails.chatTranscript.empty',
                'No chat or leaves were recorded in these replays.',
              )
            : t('gameDetails.chatTranscript.noReplays', 'No replays were uploaded for this game.')}
        </StatusLine>
      )}
    </>
  )
}

/**
 * Lets an admin view a game's chat and when its players left, reconstructed from its players'
 * uploaded replays: all that can be read are merged, with each message's recipients inferred from
 * which players' replays recorded it (see `buildChatTranscript`). The chat from the game's race
 * draft, if it had one, is shown ahead of it.
 */
export function ChatTranscriptSection({
  sides,
  replays,
  draftMessages,
  gameStartTime,
}: {
  sides: ReadonlyArray<ReadonlyArray<SbUserId>>
  replays: ReadonlyArray<ReadonlyDeep<ChatTranscriptReplay>>
  draftMessages: ReadonlyArray<ReadonlyDeep<ChatTranscriptDraftMessage>>
  gameStartTime: number
}) {
  const { t } = useTranslation()
  const dispatch = useAppDispatch()
  const [state, setState] = useState<TranscriptState>({ status: 'idle' })
  const [hidden, setHidden] = useState(false)
  const abortControllerRef = useRef<AbortController>(undefined)

  useEffect(() => {
    return () => abortControllerRef.current?.abort()
  }, [])

  const selectedReplays = selectChatTranscriptReplays(sides, replays)
  const hasAnyChatSource = selectedReplays.length > 0 || draftMessages.length > 0

  const startLoad = () => {
    setHidden(false)
    setState({ status: 'loading' })
    abortControllerRef.current?.abort()
    const abortController = new AbortController()
    abortControllerRef.current = abortController
    dispatch(
      loadGameChatTranscript(sides, selectedReplays, {
        signal: abortController.signal,
        onSuccess: loaded => setState({ status: 'loaded', loaded }),
        onError: err => {
          logger.error(`Error loading chat transcript: ${getErrorStack(err)}`)
          setState({ status: 'error' })
        },
      }),
    )
  }

  const onToggle = () => {
    if (state.status === 'loaded') {
      setHidden(!hidden)
    } else {
      startLoad()
    }
  }

  const showTranscript = state.status === 'loaded' && !hidden

  return (
    <Root>
      <OutlinedButton
        label={
          showTranscript
            ? t('gameDetails.chatTranscript.hide', 'Hide chat transcript')
            : t('gameDetails.chatTranscript.view', 'View chat transcript')
        }
        iconStart='forum'
        onClick={onToggle}
        disabled={state.status === 'loading' || !hasAnyChatSource}
      />
      {!hasAnyChatSource ? (
        <StatusLine>
          {t('gameDetails.chatTranscript.noReplays', 'No replays were uploaded for this game.')}
        </StatusLine>
      ) : null}
      {state.status === 'error' ? (
        <StatusLine>
          {t('gameDetails.chatTranscript.loadError', 'Failed to load the chat transcript.')}
        </StatusLine>
      ) : null}
      {showTranscript ? (
        <TranscriptCard>
          <TranscriptHeader>
            <TranscriptTitle>
              {t('gameDetails.chatTranscript.title', 'Chat transcript')}
            </TranscriptTitle>
            <CopyTranscriptButton
              loaded={state.loaded}
              draftMessages={draftMessages}
              gameStartTime={gameStartTime}
            />
          </TranscriptHeader>
          <UnreadableReplaysNote loaded={state.loaded} onRetry={startLoad} />
          <TranscriptBody
            loaded={state.loaded}
            draftMessages={draftMessages}
            gameStartTime={gameStartTime}
          />
        </TranscriptCard>
      ) : null}
    </Root>
  )
}

/**
 * A game's chat transcript (see `ChatTranscriptSection`) for the view of a report against one of
 * its players. It starts collapsed to a header row with the label and a chevron, and nothing is
 * downloaded or parsed until the first expand, which starts the load. Collapsing and expanding
 * again keeps the loaded transcript, and a collapse during a load lets it finish. Replays can only
 * be parsed by the app, so on the web this only says so. The caller should key it by report so that
 * showing another report starts over, while new props for the same report (e.g. freshly signed
 * replay URLs from a refetch) don't reload or collapse it.
 */
export function ReportChatTranscript({
  label,
  sides,
  replays,
  draftMessages,
  gameStartTime,
  userNames,
  reportedFrame,
}: {
  /** The section's label, shown in the header row (as the toggle's text when there's content). */
  label: ReactNode
  sides: ReadonlyArray<ReadonlyArray<SbUserId>>
  replays: ReadonlyArray<ReadonlyDeep<ChatTranscriptReplay>>
  draftMessages: ReadonlyArray<ReadonlyDeep<ChatTranscriptDraftMessage>>
  /** When the game started, in milliseconds since the epoch. */
  gameStartTime: number
  /** Names for the game's players, used for draft messages ahead of any other source. */
  userNames: ReadonlyMap<SbUserId, string>
  /** The frame the report was filed at, which gets a marker among the game's lines. */
  reportedFrame?: number
}) {
  const { t } = useTranslation()
  const dispatch = useAppDispatch()
  const [state, setState] = useState<TranscriptState>({ status: 'idle' })
  const [expanded, setExpanded] = useState(false)
  const abortControllerRef = useRef<AbortController>(undefined)
  const scrollAreaRef = useRef<HTMLDivElement>(null)
  const markerRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    return () => abortControllerRef.current?.abort()
  }, [])

  const selectedReplays = selectChatTranscriptReplays(sides, replays)
  const hasAnyChatSource = selectedReplays.length > 0 || draftMessages.length > 0
  const canExpand = IS_ELECTRON && hasAnyChatSource

  const startLoad = () => {
    setState({ status: 'loading' })
    abortControllerRef.current?.abort()
    const abortController = new AbortController()
    abortControllerRef.current = abortController
    dispatch(
      loadGameChatTranscript(sides, selectedReplays, {
        signal: abortController.signal,
        onSuccess: loaded => setState({ status: 'loaded', loaded }),
        onError: err => {
          logger.error(`Error loading chat transcript: ${getErrorStack(err)}`)
          setState({ status: 'error' })
        },
      }),
    )
  }

  const onToggle = () => {
    if (!expanded && state.status === 'idle') {
      startLoad()
    }
    setExpanded(!expanded)
  }

  const loadedTranscript = state.status === 'loaded' ? state.loaded : undefined
  const showTranscript = expanded && !!loadedTranscript
  useEffect(() => {
    const scrollArea = scrollAreaRef.current
    const marker = markerRef.current
    if (!showTranscript || !scrollArea || !marker) {
      return
    }
    // Scrolls only the transcript's own area, leaving the page where it is.
    scrollArea.scrollTop = marker.offsetTop - (scrollArea.clientHeight - marker.offsetHeight) / 2
  }, [showTranscript, loadedTranscript])

  let content: ReactNode
  if (!IS_ELECTRON) {
    content = (
      <ReportStatusText>
        {t(
          'gameDetails.chatTranscript.appOnly',
          'The chat transcript is only available in the ShieldBattery app.',
        )}
      </ReportStatusText>
    )
  } else if (!hasAnyChatSource) {
    content = (
      <ReportStatusText>
        {t('gameDetails.chatTranscript.noReplays', 'No replays were uploaded for this game.')}
      </ReportStatusText>
    )
  } else if (!expanded) {
    content = null
  } else if (state.status === 'loaded') {
    content = (
      <>
        {/* Kept out of the scroll area, which starts scrolled down to the report's marker. */}
        <UnreadableReplaysNote loaded={state.loaded} onRetry={startLoad} />
        <ReportScrollArea ref={scrollAreaRef}>
          <TranscriptBody
            loaded={state.loaded}
            draftMessages={draftMessages}
            gameStartTime={gameStartTime}
            userNames={userNames}
            reportedFrame={reportedFrame}
            markerRef={markerRef}
          />
        </ReportScrollArea>
      </>
    )
  } else if (state.status === 'error') {
    content = (
      <ReportStatusRow>
        <ReportStatusText>
          {t('gameDetails.chatTranscript.loadError', 'Failed to load the chat transcript.')}
        </ReportStatusText>
        <OutlinedButton label={t('common.actions.retry', 'Retry')} onClick={startLoad} />
      </ReportStatusRow>
    )
  } else {
    content = (
      <ReportStatusText>
        {t('gameDetails.chatTranscript.loading', 'Loading chat transcript…')}
      </ReportStatusText>
    )
  }

  return (
    <>
      <ReportHeader>
        {canExpand ? (
          <ReportToggle type='button' aria-expanded={expanded} onClick={onToggle}>
            {label}
            <ReportChevron icon={expanded ? 'expand_less' : 'expand_more'} size={20} />
          </ReportToggle>
        ) : (
          label
        )}
        {showTranscript ? (
          <CopyTranscriptButton
            loaded={loadedTranscript}
            draftMessages={draftMessages}
            gameStartTime={gameStartTime}
            userNames={userNames}
            reportedFrame={reportedFrame}
          />
        ) : null}
      </ReportHeader>
      {content}
    </>
  )
}

function TranscriptLine({
  line,
  player,
  playerName,
  recipientNames,
}: {
  line: ChatTranscriptLine
  player?: ReplayChatPlayer
  playerName: string
  recipientNames: ReadonlyArray<string>
}) {
  const { t } = useTranslation()

  if (line.kind === 'leave') {
    return (
      <Line>
        <Timestamp>{formatFrame(line.frame)}</Timestamp>{' '}
        <LeaveText>
          {line.dropped ? (
            <Trans t={t} i18nKey='gameDetails.chatTranscript.dropped'>
              <PlayerName style={{ color: player?.color }}>
                {{ name: playerName } as TransInterpolation}
              </PlayerName>{' '}
              was dropped
            </Trans>
          ) : (
            <Trans t={t} i18nKey='gameDetails.chatTranscript.left'>
              <PlayerName style={{ color: player?.color }}>
                {{ name: playerName } as TransInterpolation}
              </PlayerName>{' '}
              left the game
            </Trans>
          )}
        </LeaveText>
      </Line>
    )
  }

  const scopeLabel = getScopeLabel(line.scope, recipientNames, t)
  return (
    <Line>
      <Timestamp>{formatFrame(line.frame)}</Timestamp>{' '}
      {line.scope === 'unknown' ? (
        <Tooltip
          text={t(
            'gameDetails.chatTranscript.scopeUnknownTooltip',
            "The uploaded replays don't show who received this",
          )}
          position='top'
          tabIndex={-1}>
          <Scope>{scopeLabel}</Scope>
        </Tooltip>
      ) : (
        <Scope>{scopeLabel}</Scope>
      )}{' '}
      <PlayerName style={{ color: player?.color }}>{playerName}</PlayerName>: {line.text}
    </Line>
  )
}

function DraftLine({
  message,
  gameStartTime,
  player,
  senderName,
}: {
  message: ReadonlyDeep<ChatTranscriptDraftMessage>
  gameStartTime: number
  player?: ReplayChatPlayer
  senderName: string
}) {
  const { t } = useTranslation()

  return (
    <Line>
      <Timestamp>{formatDraftTime(message.sentAt, gameStartTime)}</Timestamp>{' '}
      <Scope>{getScopeLabel('team', [], t)}</Scope>{' '}
      <PlayerName style={{ color: player?.color }}>{senderName}</PlayerName>: {message.text}
    </Line>
  )
}
