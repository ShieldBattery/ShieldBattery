import { TFunction } from 'i18next'
import { debounce, uniq } from 'lodash-es'
import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { ReadonlyDeep } from 'type-fest'
import { useClient } from 'urql'
import { LOBBY_NAME_MAXLENGTH } from '../../../common/constants'
import { GameType, gameTypeToLabel, isTeamType } from '../../../common/games/game-type'
import { LobbyVisibility, MAX_MAP_QUEUE, NUM_RECENT_MAPS } from '../../../common/lobbies'
import { UpdateLobbyPreferencesRequest } from '../../../common/lobbies/lobby-network'
import { gameTypeForMap } from '../../../common/lobbies/map-game-type'
import { LocalMapFileDetails, localMapName } from '../../../common/map-library'
import { makeMapCollectionId, makeSbMapId, MapCollectionId, SbMapId } from '../../../common/maps'
import { useSelfUser } from '../../auth/auth-utils'
import { openDialog, openSimpleDialog } from '../../dialogs/action-creators'
import { DialogType } from '../../dialogs/dialog-type'
import { graphql } from '../../gql'
import { getMapInfo, mapUploadErrorMessage } from '../../maps/action-creators'
import { canReadLocalMapPath } from '../../maps/local-map-paths'
import {
  chooseLocalMap,
  followLocalMapFiles,
  readPlayableMapFile,
  useUploadLocalMap,
} from '../../maps/local-maps'
import { isServerMap, MapChoice, useMapChoiceInfo } from '../../maps/map-choice'
import { MapPickerMode } from '../../maps/map-picker'
import { uploadStatusText } from '../../maps/map-uploads'
import { FilledButton } from '../../material/button'
import { TextField } from '../../material/text-field'
import { useLocationSearchParam } from '../../navigation/router-hooks'
import DotsIndicator, { LoadingDotsArea } from '../../progress/dots'
import { useAppDispatch, useAppSelector } from '../../redux-hooks'
import { useSnackbarController } from '../../snackbars/snackbar-overlay'
import {
  createLobby,
  CreateLobbyParams,
  getLobbyPreferences,
  updateLobbyPreferences,
} from '../action-creators'
import { isInLobby } from '../lobby-reducer'
import { navigateToLobby } from '../lobby-url'
import { splitMapAndQueue, useMapQueueEditor } from '../map-queue-editor'
import { MapQueueSection } from '../room/room-map-queue'
import {
  GameSetupForm,
  GameSetupFormHandle,
  GameSetupModel,
  Section,
  SectionHeader,
} from './game-setup-form'
import { formatGameSetupSummary, GameSetupPage, useMapPickerState } from './game-setup-page'
import {
  MapChoiceUploadError,
  MapChoiceUploadProgress,
  ServerMapSetup,
  toUploadedSetup,
  uploadedMapId,
  uploadMapChoices,
} from './upload-map-choices'
import { VisibilityPicker } from './visibility-picker'

const LoadingContainer = styled.div`
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 240px;
`

/** The lobby name shown by default when the field is left empty and no map has been picked yet. */
function defaultLobbyName(t: TFunction, selfUserName: string | undefined): string {
  return selfUserName
    ? t('lobbies.hostGame.defaultLobbyName', {
        defaultValue: "{{name}}'s lobby",
        name: selfUserName,
      })
    : t('lobbies.hostGame.defaultLobbyNameFallback', 'My lobby')
}

/**
 * Updates the list of recent maps given that `selectedId` is a newly selected map, moving it to
 * the front.
 */
function updateRecentMaps(selectedId: SbMapId, recentMaps: ReadonlyArray<SbMapId>): SbMapId[] {
  return [selectedId, ...recentMaps.filter(m => m !== selectedId).slice(0, NUM_RECENT_MAPS - 1)]
}

/** The search param that preselects a map in the form. */
const PRESELECTED_MAP_PARAM = 'map'
/**
 * The search param naming a collection whose first map is preselected in the form, with the maps
 * after it queued. Ignored when {@link PRESELECTED_MAP_PARAM} or {@link PRESELECTED_FILE_PARAM} is
 * set.
 */
const PRESELECTED_COLLECTION_PARAM = 'collection'

/**
 * The search param naming a map file on this PC, by its path, that's preselected in the form. Ignored
 * when {@link PRESELECTED_MAP_PARAM} is set.
 */
const PRESELECTED_FILE_PARAM = 'file'

const HostGameCollectionMapsQuery = graphql(/* GraphQL */ `
  query HostGameCollectionMaps($id: UUID!, $first: Int!) {
    mapCollection(id: $id) {
      id
      maps(first: $first) {
        edges {
          node {
            id
          }
        }
      }
    }
  }
`)

/** The maps a collection starts a lobby with: its first map, then the queue's worth after it. */
const COLLECTION_SEED_SIZE = 1 + MAX_MAP_QUEUE

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export interface HostGameProps {
  onNavigateToList?: () => void
  /**
   * When set, called with the request the form would have sent instead of creating a lobby on the
   * server (and navigating into it). Lets dev pages exercise the full form flow without producing
   * real lobbies.
   */
  createLobbyOverride?: (params: CreateLobbyParams) => void
  /**
   * When set, called with the preferences that would have been saved instead of persisting them
   * to the server. Lets dev pages exercise the form without overwriting the user's real saved
   * preferences.
   */
  savePreferencesOverride?: (prefs: ReadonlyDeep<UpdateLobbyPreferencesRequest>) => void
}

/**
 * The maps of a collection that a lobby is being created from, in the collection's order, once
 * they've loaded. Empty when the collection couldn't be loaded.
 */
interface CollectionSeed {
  collectionId: MapCollectionId
  mapIds: SbMapId[]
}

/**
 * Loads the maps the collection `collectionId` starts a lobby with, once. Later changes to the
 * collection don't reach the form, which only reads them when it first shows. Undefined while
 * they load, and when there's no collection.
 */
function useCollectionSeed(collectionId: MapCollectionId | undefined): SbMapId[] | undefined {
  const client = useClient()
  const [seed, setSeed] = useState<CollectionSeed>()

  useEffect(() => {
    if (!collectionId) {
      return undefined
    }

    let cancelled = false
    const settle = (mapIds: SbMapId[]) => {
      if (!cancelled) {
        setSeed({ collectionId, mapIds })
      }
    }
    client
      .query(
        HostGameCollectionMapsQuery,
        { id: collectionId, first: COLLECTION_SEED_SIZE },
        { requestPolicy: 'network-only' },
      )
      .toPromise()
      .then(result =>
        settle(result.data?.mapCollection?.maps.edges.map(edge => makeSbMapId(edge.node.id)) ?? []),
      )
      .catch(() => settle([]))
    return () => {
      cancelled = true
    }
  }, [client, collectionId])

  return seed && seed.collectionId === collectionId ? seed.mapIds : undefined
}

/** What the map file a lobby is being created from turned out to be. */
interface FileSeed {
  path: string
  /** Undefined when the file can't be played. */
  map?: MapChoice
}

/**
 * Reads the map file at `path` that a lobby is being created from, saying why if it can't be played.
 * Undefined until it's read, and when there's no path.
 */
function useFileSeed(path: string | undefined): FileSeed | undefined {
  const client = useClient()
  const selfUserId = useSelfUser()?.id
  const snackbarController = useSnackbarController()
  const [seed, setSeed] = useState<FileSeed>()
  const showError = useEffectEvent((err: unknown) => {
    snackbarController.showSnackbar(mapUploadErrorMessage(err))
  })

  useEffect(() => {
    if (!path) {
      return undefined
    }

    let cancelled = false
    chooseLocalMap(client, path, selfUserId)
      .then(map => {
        if (!cancelled) {
          setSeed({ path, map })
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setSeed({ path })
          showError(err)
        }
      })
    return () => {
      cancelled = true
    }
  }, [client, path, selfUserId])

  return seed && seed.path === path ? seed : undefined
}

/**
 * The "Host a game" surface: a form built on the shared `GameSetupForm` core, prefilled from the
 * user's saved lobby preferences. A valid map ID in the `map` search param takes precedence over
 * the saved map selection, as does the path of a map file on this PC in the `file` one. Without
 * either, a valid collection ID in the `collection` search param preselects the collection's first
 * map and queues the maps after it.
 */
export function HostGame(props: HostGameProps) {
  const dispatch = useAppDispatch()
  const hasLoaded = useAppSelector(s => s.lobbyPreferences.hasLoaded)
  const isRequesting = useAppSelector(s => s.lobbyPreferences.isRequesting)

  const [mapParam] = useLocationSearchParam(PRESELECTED_MAP_PARAM)
  const [fileParam] = useLocationSearchParam(PRESELECTED_FILE_PARAM)
  const [collectionParam] = useLocationSearchParam(PRESELECTED_COLLECTION_PARAM)
  const paramMapId = UUID_PATTERN.test(mapParam) ? makeSbMapId(mapParam.toLowerCase()) : undefined
  const filePath = !paramMapId && canReadLocalMapPath(fileParam) ? fileParam : undefined
  const fileSeed = useFileSeed(filePath)
  const preselectedFile = fileSeed?.map && !isServerMap(fileSeed.map) ? fileSeed.map : undefined
  const fileMapId = fileSeed?.map && isServerMap(fileSeed.map) ? fileSeed.map : undefined
  const collectionId =
    !paramMapId && !filePath && UUID_PATTERN.test(collectionParam)
      ? makeMapCollectionId(collectionParam.toLowerCase())
      : undefined
  const collectionMapIds = useCollectionSeed(collectionId)
  const collectionSplit = splitMapAndQueue(collectionMapIds ?? [])
  const preselectedMapId = paramMapId ?? fileMapId ?? collectionSplit.mapId
  const preselectedMapLoaded = useAppSelector(s =>
    preselectedMapId ? s.maps.byId.has(preselectedMapId) : true,
  )
  // The preselected map whose request has finished, whether or not the map was found
  const [settledMapId, setSettledMapId] = useState<SbMapId>()

  useEffect(() => {
    dispatch(getLobbyPreferences())
  }, [dispatch])

  // The form reads the selected map's info from the store when it mounts (for slot counts), so a
  // preselected map is requested up front and the form waits for the server's answer.
  useEffect(() => {
    if (!preselectedMapId) {
      return undefined
    }

    const abortController = new AbortController()
    const onSettled = () => setSettledMapId(preselectedMapId)
    dispatch(
      getMapInfo(preselectedMapId, {
        signal: abortController.signal,
        onSuccess: onSettled,
        onError: onSettled,
      }),
    )
    return () => abortController.abort()
  }, [dispatch, preselectedMapId])

  if (
    isRequesting ||
    !hasLoaded ||
    (filePath && !fileSeed) ||
    (collectionId && !collectionMapIds) ||
    (preselectedMapId && !preselectedMapLoaded && settledMapId !== preselectedMapId)
  ) {
    return (
      <LoadingContainer>
        <LoadingDotsArea />
      </LoadingContainer>
    )
  }

  return (
    <HostGameContent
      {...props}
      preselectedMap={preselectedFile ?? (preselectedMapLoaded ? preselectedMapId : undefined)}
      initialQueue={collectionSplit.queue}
    />
  )
}

function HostGameContent({
  preselectedMap,
  initialQueue,
  onNavigateToList,
  createLobbyOverride,
  savePreferencesOverride,
}: HostGameProps & {
  /** The map the form starts with, whose info is in the store if it's one the server has. */
  preselectedMap?: MapChoice
  /** The maps the queue starts with. Only read when this mounts. */
  initialQueue: ReadonlyArray<SbMapId>
}) {
  const { t } = useTranslation()
  const dispatch = useAppDispatch()
  const selfUser = useSelfUser()

  // Gates the leave-and-create confirmation dialog on submit: the server can only ever seat a
  // client in one lobby at a time, so creating a new one while already in another means leaving
  // it, which is worth confirming before it happens.
  const inCurrentLobby = useAppSelector(s => isInLobby(s.lobby))

  const prefsName = useAppSelector(s => s.lobbyPreferences.name)
  const prefsGameType = useAppSelector(s => s.lobbyPreferences.gameType)
  const prefsGameSubType = useAppSelector(s => s.lobbyPreferences.gameSubType)
  const prefsUseLegacyLimits = useAppSelector(s => s.lobbyPreferences.useLegacyLimits)
  const prefsStarcraftCompatibleReplays = useAppSelector(
    s => s.lobbyPreferences.starcraftCompatibleReplays,
  )
  const prefsLockedAlliances = useAppSelector(s => s.lobbyPreferences.lockedAlliances)
  const prefsVisibility = useAppSelector(s => s.lobbyPreferences.visibility)
  const prefsAllowObservers = useAppSelector(s => s.lobbyPreferences.allowObservers)
  const prefsSelectedMap = useAppSelector(s => s.lobbyPreferences.selectedMap)
  const prefsRecentMaps = useAppSelector(s => s.lobbyPreferences.recentMaps)
  const preselectedMapKind = useMapChoiceInfo(preselectedMap)?.kind

  // Captured once when this mounts (which only happens once preferences have loaded): the form's
  // starting point. Later preference changes -- including this component's own autosaves as the
  // form below is edited -- intentionally don't feed back into it, or an in-progress, unsubmitted
  // edit would keep overwriting what the user is typing.
  const [initial] = useState(() => ({
    name: prefsName,
    gameType: preselectedMapKind
      ? gameTypeForMap(prefsGameType ?? GameType.Melee, preselectedMapKind)
      : (prefsGameType ?? GameType.Melee),
    gameSubType: prefsGameSubType,
    useLegacyLimits: prefsUseLegacyLimits ?? false,
    starcraftCompatibleReplays: prefsStarcraftCompatibleReplays ?? true,
    lockedAlliances: prefsLockedAlliances ?? false,
    visibility: prefsVisibility ?? ('listed' as LobbyVisibility),
    allowObservers: prefsAllowObservers ?? true,
    selectedMap: preselectedMap ?? prefsSelectedMap ?? undefined,
    // A preselected map is promoted into the recents like a picked one, which also keeps the
    // invariant that any selected map is among the saved recent maps.
    recentMaps:
      preselectedMap && isServerMap(preselectedMap)
        ? updateRecentMaps(preselectedMap, prefsRecentMaps)
        : prefsRecentMaps,
  }))

  const [isCreating, setIsCreating] = useState(false)
  const [name, setName] = useState(initial.name)
  const [visibility, setVisibility] = useState<LobbyVisibility>(initial.visibility)
  // The recent-maps list shown next to the form. Maps picked through the map browser are promoted
  // into it immediately (not just once a lobby is created), so the previously selected map stays
  // one click away after changing maps. This also keeps the invariant the preferences endpoint
  // demands: any selected map is always among the saved recent maps.
  const [recentMaps, setRecentMaps] = useState(initial.recentMaps)
  // Mirrors whatever `GameSetupForm` currently holds, so a name/visibility edit's autosave (which
  // doesn't go through the form at all) still saves the setup fields alongside them.
  const [setup, setSetup] = useState<ReadonlyDeep<GameSetupModel>>({
    map: initial.selectedMap,
    gameType: initial.gameType,
    gameSubType: initial.gameSubType,
    useLegacyLimits: initial.useLegacyLimits,
    starcraftCompatibleReplays: initial.starcraftCompatibleReplays,
    lockedAlliances: initial.lockedAlliances,
    allowObservers: initial.allowObservers,
  })

  // The map and game type to save in the preferences. Those only take maps the server has, so while a
  // file on this PC is selected, this stays the setup from before it was.
  const [savedSetup, setSavedSetup] = useState<Partial<ServerMapSetup>>(() =>
    initial.selectedMap && !isServerMap(initial.selectedMap)
      ? {
          map: prefsSelectedMap ?? undefined,
          gameType: prefsGameType ?? GameType.Melee,
          gameSubType: prefsGameSubType,
        }
      : {
          map: initial.selectedMap,
          gameType: initial.gameType,
          gameSubType: initial.gameSubType,
        },
  )

  const selectedMapInfo = useMapChoiceInfo(setup.map)

  const savePreferences = (prefs: ReadonlyDeep<UpdateLobbyPreferencesRequest>) => {
    if (savePreferencesOverride) {
      savePreferencesOverride(prefs)
    } else {
      dispatch(updateLobbyPreferences(prefs))
    }
  }

  // A debounced save always fires after whichever render triggered it, so it needs to read
  // whatever `name`/`visibility`/`setup` are by the time it actually runs rather than whatever
  // they were when the debounce was created; `useEffectEvent` gives a stable function that always
  // sees the latest values without that staleness.
  const saveNow = useEffectEvent(() => {
    savePreferences({
      name,
      selectedMap: savedSetup.map,
      recentMaps,
      gameType: savedSetup.gameType,
      gameSubType: savedSetup.gameSubType,
      useLegacyLimits: setup.useLegacyLimits,
      starcraftCompatibleReplays: setup.starcraftCompatibleReplays,
      lockedAlliances: setup.lockedAlliances,
      visibility,
      allowObservers: setup.allowObservers,
    })
  })

  // Built once (in an Effect, so the Effect Event above may be called from within it) and exposed
  // through a ref so the form and the fields below can all share and debounce against the same
  // pending save.
  const debouncedSaveRef = useRef<ReturnType<typeof debounce> | null>(null)
  useEffect(() => {
    const debouncedSave = debounce(() => {
      saveNow()
    }, 200)
    debouncedSaveRef.current = debouncedSave
    return () => {
      debouncedSave.cancel()
      debouncedSaveRef.current = null
    }
  }, [])

  const formRef = useRef<GameSetupFormHandle>(null)
  const picker = useMapPickerState()
  const { queue, setQueue, queuedMaps, canQueueMore, addMap, addMaps } =
    useMapQueueEditor<MapChoice>(initialQueue)

  // Maps added to the queue keep the picker open, so several can be added in one go
  const pick = (map: MapChoice) => {
    if (picker.mode === MapPickerMode.Queue) {
      addMap(map)
    } else {
      if (isServerMap(map)) {
        setRecentMaps(maps => updateRecentMaps(map, maps))
      }
      formRef.current?.setMap(map)
      picker.close()
    }
  }

  // Shows new saves of the chosen files on this PC. One that can't be read anymore stays as it was:
  // creating the lobby says what's wrong with it, if that's still the case by then.
  const localPathsKey = JSON.stringify(
    uniq(
      [...(setup.map ? [setup.map] : []), ...queuedMaps].flatMap(map =>
        isServerMap(map) ? [] : [map.path],
      ),
    ),
  )
  const showNewSave = useEffectEvent((file: LocalMapFileDetails) => {
    formRef.current?.updateLocalMap(file)
    setQueue(q =>
      q.map(entry =>
        !isServerMap(entry.map) && entry.map.path === file.path ? { ...entry, map: file } : entry,
      ),
    )
  })
  useEffect(
    () =>
      followLocalMapFiles(JSON.parse(localPathsKey) as string[], path => {
        readPlayableMapFile(path)
          .then(file => showNewSave(file))
          .catch(() => {})
      }),
    [localPathsKey],
  )

  const uploadLocalMap = useUploadLocalMap()
  const [uploadProgress, setUploadProgress] = useState<MapChoiceUploadProgress>()
  // Leaving the page during the uploads means the lobby isn't created
  const uploadAbortRef = useRef<AbortController>(undefined)
  useEffect(() => {
    return () => uploadAbortRef.current?.abort()
  }, [])

  const onCreateError = (message?: string) => {
    setIsCreating(false)
    dispatch(
      openSimpleDialog(
        t('lobbies.createLobby.errorDialogTitle', 'Error creating lobby'),
        message ??
          t(
            'lobbies.createLobby.errorGeneric',
            'Something went wrong while creating the lobby. Please try again.',
          ),
      ),
    )
  }

  /** Uploads the chosen maps that are files on this PC, then creates the lobby. */
  const uploadAndCreateLobby = (
    params: Omit<CreateLobbyParams, 'map' | 'gameType' | 'gameSubType' | 'mapQueue'>,
    model: ReadonlyDeep<GameSetupModel> & { map: MapChoice },
  ) => {
    setIsCreating(true)
    const { signal } = (uploadAbortRef.current = new AbortController())
    uploadMapChoices([model.map, ...queuedMaps], {
      upload: uploadLocalMap,
      onProgress: setUploadProgress,
      signal,
    })
      .finally(() => setUploadProgress(undefined))
      .then(uploaded => {
        const uploadedSetup = toUploadedSetup(model, uploaded)
        if (!isServerMap(model.map)) {
          saveSubmitted(uploadedSetup, model)
        }
        const { map, gameType, gameSubType } = uploadedSetup
        doCreateLobby({
          ...params,
          map,
          gameType,
          gameSubType: isTeamType(gameType) ? gameSubType : undefined,
          mapQueue: queuedMaps.length
            ? queuedMaps.map(queued => uploadedMapId(queued, uploaded))
            : undefined,
        })
      })
      .catch((err: unknown) => {
        if (signal.aborted) {
          return
        }
        onCreateError(
          err instanceof MapChoiceUploadError
            ? t('lobbies.createLobby.errorMapUpload', {
                defaultValue: '{{fileName}}: {{reason}}',
                fileName: err.fileName,
                reason: mapUploadErrorMessage(err.cause),
              })
            : undefined,
        )
      })
  }

  const doCreateLobby = (params: CreateLobbyParams) => {
    if (createLobbyOverride) {
      setIsCreating(false)
      createLobbyOverride(params)
      return
    }

    dispatch(
      createLobby(params, {
        onSuccess: result => navigateToLobby(result.id, params.name),
        onError: () => onCreateError(),
      }),
    )
  }

  /** Saves the setup a lobby is created with, in place of any save that's still pending. */
  const saveSubmitted = (
    submitted: ServerMapSetup,
    options: Pick<
      GameSetupModel,
      'useLegacyLimits' | 'starcraftCompatibleReplays' | 'lockedAlliances' | 'allowObservers'
    >,
  ) => {
    debouncedSaveRef.current?.cancel()

    const newRecentMaps = updateRecentMaps(submitted.map, recentMaps)
    setSavedSetup(submitted)
    setRecentMaps(newRecentMaps)
    savePreferences({
      // The preferences record what the user actually typed (possibly nothing), so a
      // left-empty name stays a ghost placeholder on the next visit instead of
      // materializing the auto-generated name into the field.
      name,
      selectedMap: submitted.map,
      recentMaps: newRecentMaps,
      gameType: submitted.gameType,
      gameSubType: submitted.gameSubType,
      useLegacyLimits: options.useLegacyLimits,
      starcraftCompatibleReplays: options.starcraftCompatibleReplays,
      lockedAlliances: options.lockedAlliances,
      visibility,
      allowObservers: options.allowObservers,
    })
  }

  const setupModel: GameSetupModel = {
    map: initial.selectedMap,
    gameType: initial.gameType,
    gameSubType: initial.gameSubType,
    useLegacyLimits: initial.useLegacyLimits,
    starcraftCompatibleReplays: initial.starcraftCompatibleReplays,
    lockedAlliances: initial.lockedAlliances,
    allowObservers: initial.allowObservers,
  }

  // Once a map is selected, the placeholder names the lobby after the map and game type instead
  // of the host, since that's more informative to players browsing the lobby list. This string
  // becomes the actual lobby name when the field is left empty, and map names are unbounded, so
  // when the map-based name would exceed the lobby name cap (and be rejected by the server), the
  // host-based name is used instead.
  let placeholderName = defaultLobbyName(t, selfUser?.name)
  if (selectedMapInfo) {
    const mapBasedName = t('lobbies.hostGame.defaultLobbyNameFromMap', {
      defaultValue: '{{mapName}} {{gameType}}',
      mapName: selectedMapInfo.name,
      gameType: gameTypeToLabel(setup.gameType, t).toLocaleLowerCase(),
    })
    if (mapBasedName.length <= LOBBY_NAME_MAXLENGTH) {
      placeholderName = mapBasedName
    }
  }

  // One upload says all there is to say on the button, but with several it starts over for each
  const summary =
    uploadProgress && uploadProgress.total > 1
      ? t('lobbies.hostGame.uploadingMap', {
          defaultValue: 'Uploading {{name}} ({{number}} of {{total}})',
          name: localMapName(uploadProgress.file),
          number: uploadProgress.number,
          total: uploadProgress.total,
        })
      : formatGameSetupSummary(t, { visibility, setup, mapInfo: selectedMapInfo })

  return (
    <GameSetupPage
      title={t('lobbies.createLobby.title', 'Create lobby')}
      onBack={onNavigateToList}
      picker={picker}
      onMapPicked={pick}
      onLocalFilePicked={IS_ELECTRON ? pick : undefined}
      onMapsQueued={addMaps}
      gameType={setup.gameType}
      selectedMap={setup.map}
      queuedMaps={queuedMaps}
      canQueueMore={canQueueMore}
      disabled={isCreating}
      summary={summary}
      footerActions={
        <FilledButton
          label={
            uploadProgress
              ? uploadStatusText(uploadProgress.fraction, t)
              : t('lobbies.createLobby.title', 'Create lobby')
          }
          iconStart={isCreating ? <DotsIndicator /> : undefined}
          disabled={isCreating}
          onClick={() => formRef.current?.submit()}
          testName='create-lobby-submit'
        />
      }>
      <GameSetupForm
        ref={formRef}
        disabled={isCreating}
        model={setupModel}
        recentMaps={recentMaps}
        nameSection={
          <TextField
            value={name}
            onChange={event => {
              setName(event.target.value)
              debouncedSaveRef.current?.()
            }}
            disabled={isCreating}
            floatingLabel={true}
            alwaysHasValue={true}
            label={t('lobbies.createLobby.lobbyName', 'Lobby name')}
            testName='lobby-name-input'
            inputProps={{
              placeholder: placeholderName,
              maxLength: LOBBY_NAME_MAXLENGTH,
              autoCapitalize: 'off',
              autoComplete: 'off',
              autoCorrect: 'off',
              spellCheck: false,
            }}
          />
        }
        visibilitySection={
          <Section>
            <SectionHeader>{t('lobbies.createLobby.visibility', 'Visibility')}</SectionHeader>
            <VisibilityPicker
              value={visibility}
              disabled={isCreating}
              onChange={value => {
                setVisibility(value)
                debouncedSaveRef.current?.()
              }}
            />
          </Section>
        }
        mapQueueSection={
          <MapQueueSection
            queue={queue}
            disabled={isCreating}
            onChange={setQueue}
            onAddMap={() => picker.open(MapPickerMode.Queue, setup.gameType)}
          />
        }
        onChangeMap={() => picker.open(MapPickerMode.Map, setup.gameType)}
        onValidatedChange={model => {
          setSetup(model)
          if (!model.map || isServerMap(model.map)) {
            const { map, gameType, gameSubType } = model
            setSavedSetup({ map, gameType, gameSubType })
          }
          debouncedSaveRef.current?.()
        }}
        onSubmit={model => {
          const { map } = model
          if (!map) {
            return
          }
          const finalName = name.trim() ? name.trim() : placeholderName

          const params = {
            name: finalName,
            useLegacyLimits: model.useLegacyLimits,
            starcraftCompatibleReplays: model.starcraftCompatibleReplays,
            lockedAlliances: model.lockedAlliances,
            allowObservers: model.allowObservers,
            visibility,
            leaveCurrentLobby: inCurrentLobby,
          }
          const onConfirm = () => uploadAndCreateLobby(params, { ...model, map })

          // Trading the current lobby for a new one is worth confirming before it happens;
          // the dialog performs no request of its own, so nothing is uploaded or created unless
          // it's confirmed.
          if (inCurrentLobby) {
            dispatch(
              openDialog({
                type: DialogType.LobbyLeaveAndCreate,
                initData: { onConfirm },
              }),
            )
          } else {
            onConfirm()
          }

          if (isServerMap(map)) {
            const { gameType, gameSubType } = model
            saveSubmitted({ map, gameType, gameSubType }, model)
          }
        }}
      />
    </GameSetupPage>
  )
}
