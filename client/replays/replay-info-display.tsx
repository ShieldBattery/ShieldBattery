import type { Player, ReplayHeader, ShieldBatteryData } from '@shieldbattery/broodrep'
import { useEffect, useMemo, useState } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { TypedIpcRenderer } from '../../common/ipc'
import { filterColorCodes } from '../../common/maps'
import { replayGameTypeToLabel, replayGameTypeToNumber } from '../../common/replays'
import { SbUserId } from '../../common/users/sb-user-id'
import { closeDialog } from '../dialogs/action-creators'
import { CommonDialogProps } from '../dialogs/common-dialog-props'
import { DialogType } from '../dialogs/dialog-type'
import { useOverflowingElement } from '../dom/overflowing-element'
import { viewGame } from '../games/action-creators'
import { formatGameLength } from '../games/game-time'
import { SpoilerFreeChip, useSpoilerFree } from '../games/spoiler-free'
import { longTimestamp, useRelativeTimeText } from '../i18n/date-formats'
import { useFormat } from '../i18n/locale-formats'
import { RaceIcon } from '../lobbies/race-icon'
import { MapNoImage } from '../maps/map-image'
import { ReduxMapThumbnail } from '../maps/map-thumbnail'
import { TextButton } from '../material/button'
import { Dialog } from '../material/dialog'
import { elevationPlus1 } from '../material/shadows'
import { Tooltip } from '../material/tooltip'
import { LoadingDotsArea } from '../progress/dots'
import { useAppDispatch, useAppSelector } from '../redux-hooks'
import { bodyLarge, labelMedium, singleLine, titleLarge } from '../styles/typography'
import { startReplay } from './action-creators'
import { getGameRecordUserIds } from './replay-library-helpers'

const ipcRenderer = new TypedIpcRenderer()

async function getReplayMetadata(
  filePath: string,
): Promise<
  { headerData: ReplayHeader; players: Player[]; shieldBatteryData?: ShieldBatteryData } | undefined
> {
  return ipcRenderer.invoke('replayParseMetadata', filePath)
}

const Root = styled.div``

const ErrorText = styled.div`
  ${bodyLarge};
  padding: 16px;

  color: var(--theme-error);
`

const InfoContainer = styled.div`
  display: grid;
  grid-auto-flow: row;
  grid-auto-rows: max-content;
  grid-template-columns: repeat(8, 1fr);
  grid-gap: 24px 24px;
`

const PlayerListContainer = styled.div`
  grid-column: 4 / 9;
`

const TeamLabel = styled.div`
  ${labelMedium};
  ${singleLine};

  height: 24px;
  line-height: 24px;

  color: var(--theme-on-surface-variant);
`

const PlayerContainer = styled.div`
  width: 100%;
  height: 40px;

  display: flex;
  align-items: center;
  text-align: left;

  & + ${TeamLabel} {
    margin-top: 16px;
  }
`

const RaceRoot = styled.div`
  position: relative;
  width: auto;
  height: 32px;
`

const StyledRaceIcon = styled(RaceIcon)`
  width: auto;
  height: 100%;
  aspect-ratio: 1;
`

const PlayerName = styled.div`
  ${titleLarge};
  ${singleLine};
  margin-left: 16px;
  margin-right: 8px;
  flex-grow: 1;
`

const ReplayInfoContainer = styled.div`
  grid-column: 1 / 4;
  height: auto;

  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: flex-start;
`

const StyledMapThumbnail = styled(ReduxMapThumbnail)`
  ${elevationPlus1};
`

const MapNameTooltip = styled(Tooltip)`
  flex-shrink: 0;
`

const MapName = styled.div`
  ${titleLarge};
  ${singleLine};
  margin: 12px 0 16px;
`

const ReplayInfoText = styled.div`
  ${bodyLarge};
  ${singleLine};
  margin: 4px 0;

  color: var(--theme-on-surface-variant);
`

const MapNoImageContainer = styled.div`
  position: relative;
  width: 100%;
  height: auto;
  border-radius: 4px;
  contain: content;
`

const TextInfoContainer = styled.div`
  max-width: 100%;
`

/** When a replay was played, as how long ago; hovering reveals the full date and time. */
function ReplayPlayedText({ timestampMs }: { timestampMs: number }) {
  const { t } = useTranslation()
  const longTimestampFormat = useFormat(longTimestamp)
  const playedStr = useRelativeTimeText(timestampMs)
  return (
    <Tooltip text={longTimestampFormat.format(timestampMs)} position='bottom'>
      <ReplayInfoText>
        <Trans t={t} i18nKey='replays.local.played'>
          Played: {{ playedStr }}
        </Trans>
      </ReplayInfoText>
    </Tooltip>
  )
}

export interface ReplayInfoDisplayProps {
  filePath: string
  className?: string
}

export function ReplayInfoDisplay({ filePath, className }: ReplayInfoDisplayProps) {
  const { t } = useTranslation()
  const dispatch = useAppDispatch()
  const [spoilerFree] = useSpoilerFree()
  const [replayMetadata, setReplayMetadata] = useState<{
    headerData: ReplayHeader
    players: Player[]
    shieldBatteryData?: ShieldBatteryData
  }>()
  const gameId = replayMetadata?.shieldBatteryData?.gameId
  const replayUserIds = replayMetadata?.shieldBatteryData?.userIds
  const gameInfo = useAppSelector(s => (gameId ? s.games.byId.get(gameId) : undefined))
  const mapInfo = useAppSelector(s =>
    gameInfo?.mapId ? s.maps.byId.get(gameInfo.mapId) : undefined,
  )
  const usersById = useAppSelector(s => s.users.byId)

  const [mapNameRef, isMapNameOverflowing] = useOverflowingElement()
  const [gameTypeRef, isGameTypeOverflowing] = useOverflowingElement()

  const [parseError, setParseError] = useState(null)

  useEffect(() => {
    getReplayMetadata(filePath)
      .then(data => {
        setParseError(null)
        setReplayMetadata(data)
      })
      .catch(err => setParseError(err))
  }, [filePath])

  useEffect(() => {
    const getGameInfoAbortController = new AbortController()

    if (gameId) {
      dispatch(
        // In case this returns an error, we just default to showing the data from the replay
        // itself. That's why we're not utilizing the `onSuccess`/`onError` handlers here.
        viewGame(gameId, {
          signal: getGameInfoAbortController.signal,
          onSuccess: () => {},
          onError: () => {},
        }),
      )
    }

    return () => {
      getGameInfoAbortController.abort()
    }
  }, [gameId, dispatch])

  const [durationStr, gameTypeLabel, mapName, playerListItems] = useMemo(() => {
    const replayHeader = replayMetadata?.headerData
    const players = replayMetadata?.players
    if (!replayHeader || !players) {
      return [
        formatGameLength(undefined),
        t('game.gameType.unknown', 'Unknown'),
        t('game.mapName.unknown', 'Unknown map'),
        null,
      ]
    }

    const timeMs = (replayHeader.frames * 1000) / 24
    const durationStr = formatGameLength(timeMs, spoilerFree)
    const gameTypeLabel = replayGameTypeToLabel(replayGameTypeToNumber[replayHeader.gameType], t)
    const mapName = filterColorCodes(mapInfo?.name ?? replayHeader.mapName)

    // A replay's user ids are only trusted once this server's record of its game confirms them, so a
    // replay from another server keeps its in-replay names.
    const gameUserIds = getGameRecordUserIds(gameInfo)
    const teams = players.reduce((acc, p) => {
      const team = acc.get(p.team)
      const replayUserId = replayUserIds?.[p.slotId] as SbUserId | undefined
      const sbUser =
        replayUserId !== undefined && gameUserIds.has(replayUserId)
          ? usersById.get(replayUserId)
          : undefined
      const player = sbUser ? { ...p, name: sbUser.name } : p
      if (team) {
        team.push(player)
      } else {
        acc.set(player.team, [player])
      }
      return acc
    }, new Map<number, Player[]>())

    const playerListItems = Array.from(teams.values(), (team, i) => {
      const elems = team.map((player, j) => (
        <PlayerContainer key={player.slotId}>
          <RaceRoot>
            <StyledRaceIcon race={player.race} />
          </RaceRoot>
          <PlayerName>
            {player.playerType === 'computer'
              ? t('game.playerName.computer', 'Computer')
              : player.name}
          </PlayerName>
        </PlayerContainer>
      ))

      if (teams.size > 1) {
        elems.unshift(
          <TeamLabel key={`team-${i}`}>
            {t('game.teamName.number', {
              defaultValue: 'Team {{teamNumber}}',
              teamNumber: i + 1,
            })}
          </TeamLabel>,
        )
      }

      return elems
    })

    return [durationStr, gameTypeLabel, mapName, playerListItems]
  }, [
    gameInfo,
    mapInfo?.name,
    replayMetadata?.headerData,
    replayMetadata?.players,
    replayUserIds,
    spoilerFree,
    t,
    usersById,
  ])

  let content
  if (parseError) {
    content = (
      <ErrorText>
        {t('replays.local.loadingError', 'There was a problem loading the replay')}
      </ErrorText>
    )
  } else if (!replayMetadata) {
    content = <LoadingDotsArea />
  } else if (replayMetadata) {
    content = (
      <InfoContainer>
        <ReplayInfoContainer>
          {mapInfo ? (
            <StyledMapThumbnail mapId={mapInfo.id} showInfoLayer />
          ) : (
            <MapNoImageContainer>
              <MapNoImage />
            </MapNoImageContainer>
          )}
          <MapNameTooltip text={mapName} position='bottom' disabled={!isMapNameOverflowing}>
            <MapName ref={mapNameRef}>{mapName}</MapName>
          </MapNameTooltip>
          <TextInfoContainer>
            <Tooltip text={gameTypeLabel} position='bottom' disabled={!isGameTypeOverflowing}>
              <ReplayInfoText ref={gameTypeRef}>
                <Trans t={t} i18nKey='replays.local.gameType'>
                  Game type: {{ gameTypeLabel }}
                </Trans>
              </ReplayInfoText>
            </Tooltip>
            {/* The header's start time is in unix seconds. */}
            <ReplayPlayedText timestampMs={replayMetadata.headerData.startTime * 1000} />
            <ReplayInfoText>
              <Trans t={t} i18nKey='replays.local.duration'>
                Duration: {{ durationStr }}
              </Trans>
            </ReplayInfoText>
          </TextInfoContainer>
        </ReplayInfoContainer>
        <PlayerListContainer>{playerListItems}</PlayerListContainer>
      </InfoContainer>
    )
  }

  return <Root className={className}>{content}</Root>
}

const StyledDialog = styled(Dialog)`
  max-width: 800px;
`

// Keeps the chip clear of the close button that follows it in the title bar.
const TitleChipSlot = styled.div`
  flex-shrink: 0;
  margin-right: 8px;
`

interface ReplayInfoDialogProps extends CommonDialogProps {
  filePath: string
}

export function ReplayInfoDialog({ filePath, onCancel }: ReplayInfoDialogProps) {
  const dispatch = useAppDispatch()
  const { t } = useTranslation()
  const [spoilerFree, setSpoilerFree] = useSpoilerFree()

  return (
    <StyledDialog
      onCancel={onCancel}
      title={t('replays.replayInfoDialog.title', 'Replay info')}
      showCloseButton={true}
      titleAction={
        <TitleChipSlot>
          <SpoilerFreeChip spoilerFree={spoilerFree} setSpoilerFree={setSpoilerFree} />
        </TitleChipSlot>
      }
      buttons={[
        <TextButton key='cancel' onClick={onCancel} label={t('common.actions.cancel', 'Cancel')} />,
        <TextButton
          key='watch'
          onClick={() => {
            dispatch(closeDialog(DialogType.ReplayInfo))
            dispatch(startReplay({ path: filePath }))
          }}
          label={t('replays.replayInfoDialog.watch', 'Watch')}
        />,
      ]}>
      <ReplayInfoDisplay filePath={filePath} />
    </StyledDialog>
  )
}
