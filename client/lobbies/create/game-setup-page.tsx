import { TFunction } from 'i18next'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { ReadonlyDeep } from 'type-fest'
import { useClient } from 'urql'
import { GameType, gameTypeToLabel, isTeamType } from '../../../common/games/game-type'
import { LobbyVisibility } from '../../../common/lobbies'
import { LocalMapFileDetails } from '../../../common/map-library'
import { SbMapId } from '../../../common/maps'
import { useSelfUser } from '../../auth/auth-utils'
import { FileDropZone } from '../../file-browser/file-drop-zone'
import { MaterialIcon } from '../../icons/material/material-icon'
import { getMapInfo, mapUploadErrorMessage } from '../../maps/action-creators'
import { addPickedMapToLibrary, chooseLocalMap } from '../../maps/local-maps'
import { isServerMap, MapChoice, MapChoiceInfo } from '../../maps/map-choice'
import { MapPicker, MapPickerMode, useMapPickerSession } from '../../maps/map-picker'
import { isMapFile, MAP_FILE_EXTENSIONS, useUploadMapFiles } from '../../maps/map-uploads'
import { IconButton } from '../../material/button'
import { elevationPlus1 } from '../../material/shadows'
import { useStableCallback } from '../../react/state-hooks'
import { useAppDispatch } from '../../redux-hooks'
import { useSnackbarController } from '../../snackbars/snackbar-overlay'
import { bodyLarge, bodySmall, singleLine, titleLarge } from '../../styles/typography'
import { GameSetupModel } from './game-setup-form'

/** Whether the map picker is open on a game setup page, and what for. */
export interface MapPickerState {
  /** What picks are for, while the picker is open. */
  mode: MapPickerMode | undefined
  /** Opens the picker for a lobby of `gameType`. */
  open: (mode: MapPickerMode, gameType: GameType) => void
  close: () => void
}

export function useMapPickerState(): MapPickerState {
  const session = useMapPickerSession()
  const [mode, setMode] = useState<MapPickerMode>()
  return {
    mode,
    open: (nextMode, gameType) => {
      session.prepare(gameType)
      setMode(nextMode)
    },
    close: () => setMode(undefined),
  }
}

const Root = styled.div`
  position: relative;
  height: 100%;
  display: flex;
  flex-direction: column;
`

const DropZone = styled(FileDropZone)`
  position: absolute;
  inset: 0;
  z-index: 1;
`

const DropContents = styled.div`
  ${elevationPlus1};
  ${bodyLarge};
  width: 100%;
  height: 100%;

  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;

  background-color: rgb(from var(--theme-primary-container) r g b / 0.9);
  color: var(--theme-on-primary-container);
  pointer-events: none;
`

const FormScroller = styled.div<{ $hidden: boolean }>`
  flex-grow: 1;
  min-height: 0;
  contain: strict;
  overflow-y: auto;

  display: ${props => (props.$hidden ? 'none' : 'block')};
`

const Content = styled.div`
  max-width: 960px;
  margin: 0 auto;
  padding: 16px 24px;

  display: flex;
  flex-direction: column;
  gap: 24px;
`

const Header = styled.div`
  display: flex;
  align-items: center;
  gap: 10px;
`

const Title = styled.div`
  ${titleLarge};
`

const FooterBar = styled.div<{ $hidden: boolean }>`
  flex-shrink: 0;
  /* Slightly wider than the 960px form column (24px beyond it on each side, matching the page's
     24px padding rhythm) so the bar frames the column without stretching across the whole
     container. */
  width: 100%;
  max-width: 1008px;
  margin: 0 auto;
  /* The bar doesn't reach the window edges, so it's framed as a contained surface: bordered and
     slightly rounded on the exposed sides, square along the bottom edge it sits flush against. */
  border: 1px solid var(--theme-outline-variant);
  border-bottom: none;
  border-radius: 4px 4px 0 0;
  background-color: var(--theme-container-low);

  display: ${props => (props.$hidden ? 'none' : 'block')};
`

const FooterContent = styled.div`
  max-width: 960px;
  margin: 0 auto;
  padding: 10px 24px;

  display: flex;
  align-items: center;
  gap: 16px;
`

const SummaryText = styled.div`
  ${bodySmall};
  ${singleLine};
  color: var(--theme-on-surface-variant);
  flex-grow: 1;
  min-width: 0;
`

export interface GameSetupPageProps {
  title: string
  /** When set, a back arrow is shown next to the title. */
  onBack?: () => void
  picker: MapPickerState
  /**
   * Called with each map picked in the picker, or by dropping its file on the page. It's for the
   * picker's mode while the picker is open, and is the lobby's new map otherwise. The map's info is
   * in the store by then.
   */
  onMapPicked: (mapId: SbMapId) => void
  /**
   * When set, a picked file on this PC that the server doesn't have is given to this, as
   * `onMapPicked` is given maps the server has. Otherwise such a file is uploaded to pick it.
   */
  onLocalFilePicked?: (file: LocalMapFileDetails) => void
  /**
   * Called with maps to add to the end of the queue all at once, in order, from the picker's
   * Queue mode. The queue takes as many as it has room for.
   */
  onMapsQueued?: (mapIds: ReadonlyArray<SbMapId>) => void
  /** The game type the form currently has, which decides the maps the picker starts on. */
  gameType: GameType
  /** The lobby's current map, marked in the picker. */
  selectedMap?: MapChoice
  /** The maps in the lobby's queue, in order, marked in the picker when adding to the queue. */
  queuedMaps?: ReadonlyArray<MapChoice>
  /** Whether the queue has room for more maps. */
  canQueueMore?: boolean
  /** Whether the setup can't be changed right now, which also keeps files from being dropped. */
  disabled?: boolean
  /** One-line description of the current setup, shown in the footer bar. */
  summary: string
  /** Action button(s) for the footer bar. */
  footerActions: React.ReactNode
  children: React.ReactNode
}

/**
 * The page scaffolding shared by every surface that hosts `GameSetupForm`: a title header above the
 * 960px form column, the map picker that swaps in over the form when picking maps, and a footer bar
 * with a one-line summary and the caller's action buttons. The form itself stays mounted (but
 * hidden) while picking, so in-progress edits survive the round trip. Dropping a map file anywhere
 * on the page picks it, once it's uploaded if the page needs that.
 */
export function GameSetupPage({
  title,
  onBack,
  picker,
  onMapPicked,
  onLocalFilePicked,
  onMapsQueued,
  gameType,
  selectedMap,
  queuedMaps,
  canQueueMore,
  disabled,
  summary,
  footerActions,
  children,
}: GameSetupPageProps) {
  const { t } = useTranslation()
  const pickerSession = useMapPickerSession()
  const browsing = picker.mode !== undefined
  const getSelectedMap = useStableCallback(() => selectedMap)

  const uploadFiles = useUploadMapFiles({
    onStart: () => {
      if (picker.mode === undefined) {
        picker.open(MapPickerMode.Map, gameType)
      }
      pickerSession.showUploads()
    },
    onUploaded: (map, files) => {
      // With several files there's no telling which one was meant, so they're only shown. The upload
      // keeps the callback of the render it started in, so `selectedMap` is the lobby's map from
      // back then: another one picked since is the one the user wants.
      if (
        files.length === 1 &&
        (picker.mode === MapPickerMode.Queue || getSelectedMap() === selectedMap)
      ) {
        onMapPicked(map.id)
      }
    },
  })

  const pickFile = usePickChosenFile()
  const onFilesChosen = (files: Iterable<File>) => {
    if (!onLocalFilePicked) {
      uploadFiles(files)
      return
    }
    pickFile(files, map => {
      if (picker.mode !== MapPickerMode.Queue && getSelectedMap() !== selectedMap) {
        // Another map was picked while this file was being read, which is the one the user wants
        return
      }
      if (isServerMap(map)) {
        onMapPicked(map)
      } else {
        onLocalFilePicked(map)
      }
    })
  }

  return (
    <Root>
      {picker.mode !== undefined ? (
        <MapPicker
          mode={picker.mode}
          selectedMap={selectedMap}
          queuedMaps={queuedMaps}
          canQueueMore={canQueueMore}
          onPick={onMapPicked}
          onQueueMaps={onMapsQueued}
          onPickLocalFile={onLocalFilePicked}
          onFilesChosen={onFilesChosen}
          onClose={picker.close}
        />
      ) : null}

      <FormScroller $hidden={browsing}>
        <Content>
          <Header>
            {onBack ? (
              <IconButton
                icon={<MaterialIcon icon='arrow_back' />}
                title={t('common.actions.back', 'Back')}
                onClick={onBack}
              />
            ) : null}

            <Title>{title}</Title>
          </Header>

          {children}
        </Content>
      </FormScroller>

      <FooterBar $hidden={browsing}>
        <FooterContent>
          <SummaryText>{summary}</SummaryText>
          {footerActions}
        </FooterContent>
      </FooterBar>

      {disabled ? null : (
        <DropZone extensions={[...MAP_FILE_EXTENSIONS]} onFilesDropped={onFilesChosen}>
          <DropContents>
            <MaterialIcon icon={onLocalFilePicked ? 'file_open' : 'upload_file'} size={48} />
            {onLocalFilePicked
              ? t('lobbies.gameSetup.dropToUse', 'Drop a map here to use it.')
              : t('lobbies.gameSetup.dropToUpload', 'Drop a map here to upload and use it.')}
          </DropContents>
        </DropZone>
      )}
    </Root>
  )
}

/**
 * Returns a function that picks the map file the user dropped or chose from disk, without uploading
 * it, calling `onPicked` with it once it's been read (and, if it's a map the server has, once the
 * map's info is in the store). Says why if it can't be picked. With several files there's no telling
 * which one was meant, so none is picked.
 */
function usePickChosenFile(): (files: Iterable<File>, onPicked: (map: MapChoice) => void) => void {
  const { t } = useTranslation()
  const dispatch = useAppDispatch()
  const client = useClient()
  const selfUserId = useSelfUser()?.id
  const snackbarController = useSnackbarController()

  return (files, onPicked) => {
    const mapFiles = Array.from(files).filter(isMapFile)
    if (!mapFiles.length) {
      return
    }
    if (mapFiles.length > 1) {
      snackbarController.showSnackbar(
        t('lobbies.gameSetup.oneFileAtATime', 'Choose one map file at a time.'),
      )
      return
    }
    // Files that aren't on disk (dragged out of an archive, for example) have no path
    const path = window.SHIELDBATTERY_ELECTRON_API?.webUtils.getPathForFile(mapFiles[0])
    if (!path) {
      snackbarController.showSnackbar(
        t('maps.catalog.dropOpenError', "Couldn't open this file. Save it to a folder first."),
      )
      return
    }

    const onError = (err: unknown) => {
      snackbarController.showSnackbar(mapUploadErrorMessage(err))
    }
    chooseLocalMap(client, path, selfUserId)
      .then(map => {
        if (!isServerMap(map)) {
          onPicked(map)
          return
        }
        addPickedMapToLibrary(client, map)
        dispatch(getMapInfo(map, { onSuccess: () => onPicked(map), onError }))
      })
      .catch(onError)
  }
}

/**
 * Builds the footer bar's one-line description of the current setup: visibility, game type, the
 * slots/team-split part, the map name, and whether observers are allowed.
 */
export function formatGameSetupSummary(
  t: TFunction,
  {
    visibility,
    setup,
    mapInfo,
  }: {
    visibility: LobbyVisibility
    setup: ReadonlyDeep<GameSetupModel>
    mapInfo: ReadonlyDeep<MapChoiceInfo> | undefined
  },
): string {
  let slots: number | undefined
  if (mapInfo) {
    slots =
      setup.gameType === GameType.UseMapSettings ? mapInfo.mapData.umsSlots : mapInfo.mapData.slots
  }
  let slotsPart: string | undefined
  if (mapInfo && slots !== undefined) {
    if (setup.gameType === GameType.TopVsBottom) {
      slotsPart = t('lobbies.createLobby.teamSplitOption', {
        defaultValue: '{{top}}v{{bottom}}',
        top: setup.gameSubType,
        bottom: slots - setup.gameSubType,
      })
    } else if (isTeamType(setup.gameType)) {
      slotsPart = t('lobbies.createLobby.gameSubTypeOption', {
        defaultValue: '{{numTeams}} teams',
        numTeams: setup.gameSubType,
      })
    } else if (setup.gameType === GameType.OneVsOne) {
      slotsPart = undefined
    } else {
      slotsPart = t('lobbies.hostGame.summarySlots', {
        defaultValue: '{{count}} slots',
        count: slots,
      })
    }
  }

  return [
    visibility === 'listed'
      ? t('lobbies.createLobby.visibilityListed', 'Public')
      : t('lobbies.createLobby.visibilityUnlisted', 'Unlisted'),
    gameTypeToLabel(setup.gameType, t),
    slotsPart,
    mapInfo?.name,
    setup.allowObservers
      ? t('lobbies.hostGame.summaryObserversOn', 'Observers on')
      : t('lobbies.hostGame.summaryObserversOff', 'No observers'),
  ]
    .filter(Boolean)
    .join(' · ')
}
