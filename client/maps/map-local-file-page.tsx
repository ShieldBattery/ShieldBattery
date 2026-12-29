import prettyBytes from 'pretty-bytes'
import * as React from 'react'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { useClient } from 'urql'
import { GameType, gameTypeToLabel } from '../../common/games/game-type'
import {
  LocalMapFileDetails,
  localMapImageUrl,
  LocalMapKind,
  localMapName,
} from '../../common/map-library'
import {
  MAP_LOCAL_FILE_PATH_PARAM,
  MapCatalogTab,
  urlForMap,
  urlForMapCatalog,
} from '../../common/map-url'
import {
  filterColorCodes,
  MAX_MAP_FILE_SIZE_BYTES,
  SbMapId,
  Tileset,
  tilesetToName,
} from '../../common/maps'
import { dateTimeFormat, useFormat } from '../i18n/locale-formats'
import { MaterialIcon } from '../icons/material/material-icon'
import { SectionLabel } from '../lobbies/room/room-parts'
import { FilledButton, OutlinedButton } from '../material/button'
import { useLocationSearchParam } from '../navigation/router-hooks'
import { replace } from '../navigation/routing'
import { LoadingDotsArea } from '../progress/dots'
import { useAppDispatch } from '../redux-hooks'
import { useSnackbarController } from '../snackbars/snackbar-overlay'
import { CenteredContentContainer } from '../styles/centered-container'
import { bodyMedium } from '../styles/typography'
import {
  mapUploadErrorMessage,
  openLocalMapPreviewDialog,
  openMapPublishDialog,
} from './action-creators'
import { findMapToOpen, useLocalMapFile, useUploadLocalMap } from './local-maps'
import { useLocalMapHostAction, useMapHostAction } from './map-host-action'
import { MapNoImage } from './map-image'
import { useCopyMapLink } from './map-link'
import {
  ActionRow,
  Columns,
  Description,
  Header,
  HeroButton,
  HeroFrame,
  LeftColumn,
  MapFact,
  MapFactsCard,
  NotFoundText,
  Notice,
  PageContent,
  ProseCard,
  ProseText,
  RightColumn,
  Title,
} from './map-page-layout'
import { uploadStatusText } from './map-uploads'

/** The route for the page of a map file on this PC: `/maps/local/file?path=…`. */
export function LocalMapFilePageRoute() {
  const [path] = useLocationSearchParam(MAP_LOCAL_FILE_PATH_PARAM)

  useEffect(() => {
    if (!path) {
      replace(urlForMapCatalog(MapCatalogTab.Local))
    }
  }, [path])

  return path ? <LocalMapFilePage key={path} path={path} /> : null
}

/**
 * The page of a map file on this PC that the server doesn't have: what the file says about itself,
 * and the ways to play or share it, which upload it. It belongs to the file's path, so it
 * shows new saves of the file as they're made. Once the server has the file, the page of the
 * server's map takes its place.
 */
function LocalMapFilePage({ path }: { path: string }) {
  const { t } = useTranslation()
  const client = useClient()
  const read = useLocalMapFile(path)
  const uploadFile = useUploadLocalFile()
  // Whether the server didn't have the first save this page read. Later saves are shown right away,
  // while the server is asked about them.
  const [opened, setOpened] = useState(false)

  const hash = read?.status === 'read' ? read.file.hash : undefined
  useEffect(() => {
    if (!hash) {
      return undefined
    }
    let canceled = false
    findMapToOpen(client, hash)
      .then(known => {
        if (canceled) {
          return
        }
        if (known) {
          replace(urlForMap(known.id, known.name))
        } else {
          setOpened(true)
        }
      })
      .catch(() => {})
    return () => {
      canceled = true
    }
  }, [client, hash])

  let content: React.ReactNode
  if (read?.status === 'missing') {
    content = (
      <NotFoundText>
        {t('maps.local.fileMissing', 'This map file was moved or deleted.')}
      </NotFoundText>
    )
  } else if (read?.status === 'unreadable') {
    content = (
      <NotFoundText>
        {t('maps.local.fileUnreadable', "Couldn't read this file as a StarCraft map.")}
      </NotFoundText>
    )
  } else if (read?.status === 'tooLarge') {
    content = (
      <NotFoundText>
        {t('maps.local.mapFileSizeErrorMessage', {
          defaultValue: 'This map file is too large. The limit is {{fileSize}}.',
          fileSize: prettyBytes(MAX_MAP_FILE_SIZE_BYTES),
        })}
      </NotFoundText>
    )
  } else if (!read || !opened) {
    content = <LoadingDotsArea />
  } else {
    content = <LocalMapFileContent file={read.file} uploadFile={uploadFile} />
  }

  return <CenteredContentContainer>{content}</CenteredContentContainer>
}

/** The page's actions that upload the file first. */
enum LocalFileAction {
  /** Switches the lobby the viewer is hosting to the map. */
  UseInLobby = 'useInLobby',
  CopyLink = 'copyLink',
  Publish = 'publish',
}

interface LocalFileUpload {
  /** The action the file is being uploaded for, while it is. */
  action?: LocalFileAction
  /** The fraction of the file sent so far, once sending it has started. */
  progress?: number
  /** Why the last upload failed. */
  error?: string
}

/**
 * Uploads the page's file for one of its actions, then replaces the page with the map's and does
 * what the action asked for there.
 */
function useUploadLocalFile(): LocalFileUpload & {
  start: (action: LocalFileAction, file: LocalMapFileDetails) => void
} {
  const dispatch = useAppDispatch()
  const snackbarController = useSnackbarController()
  const uploadLocalMap = useUploadLocalMap()
  const { play } = useMapHostAction()
  const copyLink = useCopyMapLink()
  const [upload, setUpload] = useState<LocalFileUpload>({})

  const isOpenRef = useRef(false)
  useEffect(() => {
    isOpenRef.current = true
    return () => {
      isOpenRef.current = false
    }
  }, [])

  const finish = (action: LocalFileAction, mapId: SbMapId, mapUrl: string) => {
    if (action === LocalFileAction.CopyLink) {
      copyLink(mapUrl)
    }
    // Someone who went elsewhere during the upload shouldn't be taken away from there
    if (!isOpenRef.current) {
      return
    }

    replace(mapUrl)
    if (action === LocalFileAction.UseInLobby) {
      play(mapId)
    } else if (action === LocalFileAction.Publish) {
      dispatch(openMapPublishDialog({ fileId: mapId, selectedId: mapId }))
    }
  }

  const start = (action: LocalFileAction, file: LocalMapFileDetails) => {
    setUpload({ action })
    uploadLocalMap(file.path, progress => setUpload({ action, progress }))
      .then(({ map }) => finish(action, map.id, urlForMap(map.id, map.name)))
      .catch((err: unknown) => {
        const error = mapUploadErrorMessage(err)
        setUpload({ error })
        if (!isOpenRef.current) {
          snackbarController.showSnackbar(error)
        }
      })
  }

  return { ...upload, start }
}

const UploadError = styled.div`
  ${bodyMedium};
  color: var(--theme-error);
`

const PathText = styled.span`
  overflow-wrap: anywhere;
  user-select: text;
`

const savedDateFormat = dateTimeFormat({ dateStyle: 'medium', timeStyle: 'short' })

function LocalMapFileContent({
  file,
  uploadFile,
}: {
  file: LocalMapFileDetails
  uploadFile: ReturnType<typeof useUploadLocalFile>
}) {
  const { t } = useTranslation()
  const savedDate = useFormat(savedDateFormat)
  const { isLobbyHost } = useMapHostAction()
  const hostFile = useLocalMapHostAction()
  const { map } = file
  const name = filterColorCodes(localMapName(file))
  const description = map.description.trim()
  const isUms = map.kind === LocalMapKind.Ums

  const facts: MapFact[] = [
    [t('maps.page.size', 'Size'), `${map.width}×${map.height}`],
    [t('maps.page.tileset', 'Tileset'), tilesetToName(map.tileset as Tileset, t)],
    [t('maps.page.players', 'Players'), map.playerCount],
    [
      t('maps.page.type', 'Type'),
      gameTypeToLabel(isUms ? GameType.UseMapSettings : GameType.Melee, t),
    ],
  ]
  if (map.isEud) {
    facts.push([t('maps.page.eud', 'EUD'), t('maps.page.eudRemasteredOnly', 'Remastered only')])
  }
  const fileFacts: MapFact[] = [
    [t('maps.local.fileName', 'File'), <PathText key='file'>{file.fileName}</PathText>],
    [
      t('maps.local.fileFolder', 'Folder'),
      <PathText key='folder'>
        {file.folder.split('\\').map((segment, i) => (
          <React.Fragment key={i}>
            {i > 0 ? (
              <>
                {'\\'}
                <wbr />
              </>
            ) : null}
            {segment}
          </React.Fragment>
        ))}
      </PathText>,
    ],
    [t('maps.local.fileSaved', 'Last saved'), savedDate.format(file.fileMtime)],
  ]

  const { action: uploading, progress, error, start } = uploadFile
  const actionProps = (action: LocalFileAction, label: string) => ({
    label: uploading === action ? uploadStatusText(progress, t) : label,
    disabled: !!uploading,
    onClick: () => start(action, file),
  })

  return (
    <PageContent>
      <Columns>
        <LeftColumn>
          <LocalMapHero file={file} name={name} />
          <MapFactsCard facts={facts} />
          <MapFactsCard facts={fileFacts} />
        </LeftColumn>
        <RightColumn>
          <Header>
            <Title>{name}</Title>
            {description && !isUms ? <Description>{description}</Description> : null}
            <Notice>
              <MaterialIcon icon='computer' size={20} />
              {t('maps.local.onlyOnThisPc', 'This map is only on this PC.')}
            </Notice>
          </Header>
          <ActionRow>
            {isLobbyHost ? (
              <FilledButton
                iconStart='swap_horiz'
                {...actionProps(
                  LocalFileAction.UseInLobby,
                  t('maps.page.useInMyLobby', 'Use in lobby'),
                )}
              />
            ) : (
              <FilledButton
                iconStart='add'
                label={t('maps.page.hostLobby', 'Create lobby')}
                disabled={!!uploading}
                onClick={() => hostFile(file.path)}
              />
            )}
            <OutlinedButton
              iconStart='link'
              {...actionProps(
                LocalFileAction.CopyLink,
                t('maps.local.uploadAndCopyLink', 'Upload and copy link'),
              )}
            />
            <OutlinedButton
              iconStart='public'
              {...actionProps(LocalFileAction.Publish, t('maps.publish.button', 'Publish'))}
            />
          </ActionRow>
          {error ? <UploadError>{error}</UploadError> : null}
          {description && isUms ? (
            <ProseCard>
              <SectionLabel>{t('maps.page.howToPlay', 'How to play')}</SectionLabel>
              <ProseText>{description}</ProseText>
            </ProseCard>
          ) : null}
        </RightColumn>
      </Columns>
    </PageContent>
  )
}

const HeroImage = styled.img`
  width: 100%;
  display: block;
  object-fit: contain;
`

function LocalMapHero({ file, name }: { file: LocalMapFileDetails; name: string }) {
  const { t } = useTranslation()
  const dispatch = useAppDispatch()
  // The save whose image couldn't be made (without a StarCraft folder, none can)
  const [failedHash, setFailedHash] = useState<string>()
  const { hash, format, map } = file

  if (failedHash === hash) {
    return (
      <HeroFrame>
        <MapNoImage />
      </HeroFrame>
    )
  }
  return (
    <HeroButton
      type='button'
      aria-label={t('maps.thumbnail.showMapPreview', 'Show map preview')}
      onClick={() =>
        dispatch(
          openLocalMapPreviewDialog({
            name,
            hash,
            format,
            width: map.width,
            height: map.height,
          }),
        )
      }>
      <HeroImage
        src={localMapImageUrl(hash)}
        alt={name}
        draggable={false}
        style={{ aspectRatio: `${map.width} / ${map.height}` }}
        onError={() => setFailedHash(hash)}
      />
    </HeroButton>
  )
}
