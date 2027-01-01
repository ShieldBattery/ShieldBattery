import * as React from 'react'
import { useEffect, useRef, useState } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { useClient, useQuery } from 'urql'
import { Link, useRoute } from 'wouter'
import { GameType, gameTypeToLabel } from '../../common/games/game-type'
import {
  LocalMapFileDetails,
  localMapImageUrl,
  LocalMapKind,
  localMapName,
} from '../../common/map-library'
import {
  MAP_LOCAL_FILE_PATH_PARAM,
  MAP_LOCAL_FILE_SEGMENT,
  MapCatalogTab,
  MapPageSubPage,
  urlForLocalMapFile,
  urlForMap,
  urlForMapCatalog,
} from '../../common/map-url'
import {
  filterColorCodes,
  makeMapFamilyId,
  SbMapId,
  Tileset,
  tilesetToName,
} from '../../common/maps'
import { useSelfUser } from '../auth/auth-utils'
import { graphql } from '../gql'
import { MapKind } from '../gql/graphql'
import { TransInterpolation } from '../i18n/i18next'
import { dateTimeFormat, useFormat } from '../i18n/locale-formats'
import { MaterialIcon } from '../icons/material/material-icon'
import { SectionLabel } from '../lobbies/room/room-parts'
import { FilledButton, OutlinedButton } from '../material/button'
import { buttonReset } from '../material/button-reset'
import { Tooltip } from '../material/tooltip'
import { useLocationSearchParam } from '../navigation/router-hooks'
import { replace } from '../navigation/routing'
import { LoadingDotsArea } from '../progress/dots'
import { useAppDispatch } from '../redux-hooks'
import { DemoOptions } from '../sandbox/demo-options'
import { localDemoMap } from '../sandbox/local-demo-map'
import { LocalSandboxPage } from '../sandbox/sandbox-page'
import { DURATION_LONG } from '../snackbars/snackbar-durations'
import { useSnackbarController } from '../snackbars/snackbar-overlay'
import { CenteredContentContainer } from '../styles/centered-container'
import { bodyMedium } from '../styles/typography'
import {
  mapUploadErrorMessage,
  openLocalMapPreviewDialog,
  openMapPublishDialog,
} from './action-creators'
import { DemoMapButton } from './demo-map-button'
import { keepNextSaveSeparate, rememberKnownSave, useKnownSave } from './known-map-saves'
import { LocalMapFileProblem } from './local-map-file-problem'
import { findMapToOpen, useLocalMapFile, useUploadLocalMap } from './local-maps'
import { MapBrowserLink } from './map-browser-link'
import { urlForMapFile } from './map-family-files'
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
  Notice,
  PageContent,
  ProseCard,
  ProseText,
  RightColumn,
  Title,
} from './map-page-layout'
import { uploadStatusText } from './map-uploads'

const LocalMapForNewSaveQuery = graphql(/* GraphQL */ `
  query LocalMapForNewSave($earlierSave: String!, $newSave: MapSaveInput!) {
    mapForNewSave(earlierSave: $earlierSave, newSave: $newSave) {
      id
      name
    }
  }
`)

const LocalUploadedMapQuery = graphql(/* GraphQL */ `
  query LocalUploadedMap($id: SbMapId!) {
    map(id: $id) {
      id
      family {
        id
        name
        current {
          id
        }
      }
    }
  }
`)

/**
 * Requests results without suspending: the page is shown without them until they're in. Module-level
 * so the query sees the same context every render.
 */
const NO_SUSPENSE_CONTEXT = { suspense: false }

/**
 * The route for the page of a map file on this PC: `/maps/local/file?path=…`, or
 * `/maps/local/file/demo?path=…` for the page that sets up a demo of it.
 */
export function LocalMapFilePageRoute() {
  const [path] = useLocationSearchParam(MAP_LOCAL_FILE_PATH_PARAM)
  const [isDemoPage] = useRoute(
    `/maps/${MapCatalogTab.Local}/${MAP_LOCAL_FILE_SEGMENT}/${MapPageSubPage.Demo}`,
  )

  useEffect(() => {
    if (!path) {
      replace(urlForMapCatalog(MapCatalogTab.Local))
    }
  }, [path])

  if (!path) {
    return null
  }
  return isDemoPage ? (
    <LocalMapDemoPage key={path} path={path} />
  ) : (
    <LocalMapFilePage key={path} path={path} />
  )
}

/** The page that sets up a demo of a map file on this PC. */
function LocalMapDemoPage({ path }: { path: string }) {
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null)
  return (
    <CenteredContentContainer ref={setScroller}>
      <LocalSandboxPage path={path} backUrl={urlForLocalMapFile(path)} scrollParent={scroller} />
    </CenteredContentContainer>
  )
}

/**
 * The page of a map file on this PC that the server doesn't have: what the file says about itself,
 * and the ways to play or share it, which upload it. It belongs to the file's path, so it
 * shows new saves of the file as they're made. Once the server has the file, the page of the
 * server's map takes its place.
 */
function LocalMapFilePage({ path }: { path: string }) {
  const client = useClient()
  const selfUserId = useSelfUser()?.id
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
    findMapToOpen(client, { path, hash }, selfUserId)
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
  }, [client, path, hash, selfUserId])

  let content: React.ReactNode
  if (read && read.status !== 'read') {
    content = <LocalMapFileProblem status={read.status} />
  } else if (!read || !opened) {
    content = <LoadingDotsArea />
  } else {
    content = <LocalMapFileContent file={read.file} uploadFile={uploadFile} />
  }

  return (
    <CenteredContentContainer>
      <MapBrowserLink />
      {content}
    </CenteredContentContainer>
  )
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
  const client = useClient()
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

  /** The URL of an uploaded file's page: the page of the map it joined, or of its own. */
  const uploadedMapUrl = async ({ id, name }: { id: SbMapId; name: string }) => {
    const { data } = await client
      .query(LocalUploadedMapQuery, { id }, { requestPolicy: 'network-only' })
      .toPromise()
    return data?.map ? urlForMapFile(data.map.family, id) : urlForMap(id, name)
  }

  const start = (action: LocalFileAction, file: LocalMapFileDetails) => {
    setUpload({ action })
    uploadLocalMap(file.path, progress => setUpload({ action, progress }))
      .then(async ({ map }) => finish(action, map.id, await uploadedMapUrl(map)))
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

/** An action in a line of text, which looks like the links there. */
const TextAction = styled.button`
  ${buttonReset};
  ${bodyMedium};
  padding: 0;
  color: var(--color-amber70);

  &:hover,
  &:active {
    color: var(--color-amber80);
    text-decoration: underline;
  }
`

/**
 * Says that the file is only on this PC, and which map it's a new save of, if uploading it adds it
 * to one. The viewer can keep it out of that map.
 */
function LocalFileNotice({ file }: { file: LocalMapFileDetails }) {
  const { t } = useTranslation()
  const snackbarController = useSnackbarController()
  const selfUserId = useSelfUser()?.id
  const earlierSave = useKnownSave(file.path)
  const { kind, slots, umsSlots, isEud } = file.map
  const [{ data }] = useQuery({
    query: LocalMapForNewSaveQuery,
    variables: {
      earlierSave: earlierSave ?? '',
      newSave: {
        kind: kind === LocalMapKind.Ums ? MapKind.Ums : MapKind.Melee,
        playersMelee: slots,
        playersUms: umsSlots,
        isEud,
      },
    },
    pause: !selfUserId || !earlierSave,
    requestPolicy: 'cache-and-network',
    context: NO_SUSPENSE_CONTEXT,
  })
  const map = earlierSave ? (data?.mapForNewSave ?? undefined) : undefined

  if (!selfUserId || !earlierSave || !map) {
    return (
      <Notice>
        <MaterialIcon icon='computer' size={20} />
        {t('maps.local.onlyOnThisPc', 'This map is only on this PC.')}
      </Notice>
    )
  }

  const mapName = filterColorCodes(map.name)
  const onKeepSeparate = () => {
    keepNextSaveSeparate(selfUserId, file.path)
    snackbarController.showSnackbar(
      t('maps.local.keptSeparate', 'Kept separate from {{mapName}}', { mapName }),
      DURATION_LONG,
      {
        action: {
          label: t('common.actions.undo', 'Undo'),
          onClick: () => rememberKnownSave(selfUserId, file.path, earlierSave),
        },
      },
    )
  }

  return (
    <Notice>
      <MaterialIcon icon='computer' size={20} />
      <div>
        {/* The inline parent keeps the tooltip's element inline, so that it all wraps as one text */}
        <span>
          <Trans t={t} i18nKey='maps.local.newSaveOnlyOnThisPc'>
            This new save of{' '}
            <Link href={urlForMap(makeMapFamilyId(map.id), map.name)}>
              {{ mapName } as TransInterpolation}
            </Link>{' '}
            is only on this PC.
          </Trans>
          {' · '}
          <Tooltip
            text={t('maps.local.keepSeparateTooltip', 'Upload it as a map of its own')}
            position='bottom'
            tabIndex={-1}>
            <TextAction type='button' onClick={onKeepSeparate}>
              {t('maps.local.keepSeparate', 'Keep separate')}
            </TextAction>
          </Tooltip>
        </span>
      </div>
    </Notice>
  )
}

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
            <LocalFileNotice file={file} />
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
            <DemoMapButton
              target={{ path: file.path }}
              options={<DemoOptions map={localDemoMap(file)} isUms={isUms} />}
              setupUrl={urlForLocalMapFile(file.path, MapPageSubPage.Demo)}
              disabled={!!uploading}
            />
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
