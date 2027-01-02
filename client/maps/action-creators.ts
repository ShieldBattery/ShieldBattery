import prettyBytes from 'pretty-bytes'
import { Client } from 'urql'
import { getErrorStack } from '../../common/errors'
import { FilesErrorCode } from '../../common/files'
import { GetGamesQueryParams, GetGamesResponse } from '../../common/games/games'
import { MapPageId } from '../../common/map-url'
import {
  GetBatchMapInfoResponse,
  MapServiceErrorCode,
  MAX_MAP_FILE_SIZE_BYTES,
  RemoveFromMyMapsResponse,
  SbMapId,
  UpdateMapResponse,
  UpdateMapServerRequest,
} from '../../common/maps'
import { UploadMapResponse } from '../../common/typeshare'
import { apiUrl, urlPath } from '../../common/urls'
import { makeSbUserId } from '../../common/users/sb-user-id'
import { openDialog } from '../dialogs/action-creators'
import {
  DialogType,
  LocalMapPreviewFile,
  MapFamilyActionKind,
  MapFeatureDialogData,
  MapFeatureRemoveDialogData,
  MapTagDeleteDialogData,
  MapTagEditDialogData,
} from '../dialogs/dialog-type'
import { ThunkAction } from '../dispatch-registry'
import { buildGameListSearchParams } from '../games/game-filter-url'
import { graphql } from '../gql'
import i18n from '../i18n/i18next'
import logger from '../logging/logger'
import { abortableThunk, RequestHandlingSpec } from '../network/abortable-thunk'
import { MicrotaskBatchRequester } from '../network/batch-requests'
import { fetchJson } from '../network/fetch'
import { isFetchError } from '../network/fetch-errors'
import { makeServerRsUrl } from '../network/server-url'
import { UploadedMap } from './actions'
import { ClientSideUploadError, LocalMapFileMissingError, uploadFile } from './upload'

export function fetchBatchMapInfo(mapIds: ReadonlyArray<SbMapId>, signal?: AbortSignal) {
  const params = mapIds.map(m => urlPath`m=${m}`).join('&')
  return fetchJson<GetBatchMapInfoResponse>(apiUrl`maps/batch-info` + '?' + params, { signal })
}

export interface UploadMapOptions {
  /**
   * The hash of an earlier save of the same file. The uploaded map joins that save's map as an
   * unlisted version, if it can (see the `mapForNewSave` query).
   */
  earlierSave?: string
  /** Whether the map is put in the current user's own maps. Defaults to true. */
  addToLibrary?: boolean
  /** Called with the fraction of the file sent so far. */
  onProgress?: (fraction: number) => void
}

/**
 * Uploads a map file, to the current user's own maps unless `addToLibrary` is false, returning the
 * uploaded map along with the info needed to display it.
 */
async function uploadMap(
  file: File,
  { earlierSave, addToLibrary = true, onProgress }: UploadMapOptions,
): Promise<UploadedMap> {
  const url = makeServerRsUrl(urlPath`/maps`)
  const { mapId } = await uploadFile<UploadMapResponse>(file, url, {
    maxFileSize: MAX_MAP_FILE_SIZE_BYTES,
    fields: {
      ...(earlierSave ? { earlierSave } : {}),
      ...(addToLibrary ? {} : { addToLibrary: 'false' }),
    },
    onProgress,
  })
  return loadUploadedMap(mapId)
}

async function loadUploadedMap(mapId: SbMapId): Promise<UploadedMap> {
  const { maps, libraryMapIds, users } = await fetchBatchMapInfo([mapId])
  const map = maps.find(m => m.id === mapId)
  if (!map) {
    throw new Error(`uploaded map ${mapId} could not be found`)
  }

  return { map, libraryMapIds, users }
}

/** Returns a message explaining why uploading a map failed with `err`, for showing the user. */
export function mapUploadErrorMessage(err: unknown): string {
  if (err instanceof LocalMapFileMissingError) {
    return i18n.t('maps.local.fileMissing', 'This map file was moved or deleted.')
  }
  if (err instanceof ClientSideUploadError || (isFetchError(err) && err.code)) {
    if (err.code === FilesErrorCode.MaxFileSizeExceeded) {
      return i18n.t('maps.local.mapFileSizeErrorMessage', {
        defaultValue: 'This map file is too large. The limit is {{fileSize}}.',
        fileSize: prettyBytes(MAX_MAP_FILE_SIZE_BYTES),
      })
    } else if (err.code === MapServiceErrorCode.NoPlayerSlots) {
      return i18n.t(
        'maps.local.uploadMapNoPlayerSlotsError',
        'This map has no start locations or playable slots. Add start locations and try again.',
      )
    } else if (err.code === MapServiceErrorCode.InvalidMapFile) {
      return i18n.t(
        'maps.local.uploadMapInvalidFileError',
        "Couldn't read this file as a StarCraft map. It may be corrupted or use unsupported map protection.",
      )
    }
  }

  return i18n.t('maps.local.uploadMapError', "Couldn't upload the map. Try again later.")
}

/**
 * Uploads a map file to the current user's own maps. Callers show failures themselves, with
 * {@link mapUploadErrorMessage}.
 */
export function uploadMapFile(
  file: File,
  spec: RequestHandlingSpec<UploadedMap>,
  options: UploadMapOptions = {},
): ThunkAction {
  return abortableThunk(spec, async dispatch => {
    const result = await uploadMap(file, options)
    dispatch({ type: '@maps/uploadMap', payload: result })
    return result
  })
}

/**
 * Stores a map that was just added to the current user's own maps without uploading its file (the
 * server already had it), the same way an upload of it would.
 */
export function loadMapAddedToLibrary(
  mapId: SbMapId,
  spec: RequestHandlingSpec<UploadedMap>,
): ThunkAction {
  return abortableThunk(spec, async dispatch => {
    const result = await loadUploadedMap(mapId)
    dispatch({ type: '@maps/uploadMap', payload: result })
    return result
  })
}

/**
 * Removes a map file from the current user's own maps, or with `allVersions`, every file of the map
 * it's in. The files themselves stay available to others.
 */
export function removeFromMyMaps(
  mapId: SbMapId,
  { allVersions }: { allVersions: boolean },
  spec: RequestHandlingSpec<void>,
): ThunkAction {
  return abortableThunk(spec, async dispatch => {
    const params = new URLSearchParams({ allVersions: String(allVersions) })
    const result = await fetchJson<RemoveFromMyMapsResponse>(apiUrl`maps/${mapId}` + '?' + params, {
      method: 'DELETE',
      signal: spec.signal,
    })

    dispatch({
      type: '@maps/removeFromMyMaps',
      payload: result,
    })
  })
}

export function regenMapImage(mapId: SbMapId, spec: RequestHandlingSpec<void>): ThunkAction {
  return abortableThunk(spec, async dispatch => {
    return fetchJson<void>(makeServerRsUrl(urlPath`/maps/${mapId}/regenerate`), {
      method: 'POST',
      signal: spec.signal,
    })
  })
}

export function updateMap(
  mapId: SbMapId,
  params: UpdateMapServerRequest,
  spec: RequestHandlingSpec<UpdateMapResponse>,
): ThunkAction {
  return abortableThunk(spec, async dispatch => {
    const result = await fetchJson<UpdateMapResponse>(apiUrl`maps/${mapId}`, {
      method: 'PATCH',
      signal: spec.signal,
      body: JSON.stringify(params),
    })

    dispatch({
      type: '@maps/updateMap',
      payload: result,
      meta: params,
    })

    return result
  })
}

/** How long a map's info, or what a map page's id names, is used before it's requested again. */
const MAP_CACHE_MILLIS = 60 * 1000

/** The most maps the server takes in one `maps/batch-info` request. */
const MAX_BATCH_MAP_REQUESTS = 40

const mapsBatchRequester = new MicrotaskBatchRequester<SbMapId>(
  MAX_BATCH_MAP_REQUESTS,
  (dispatch, items) => {
    const promise = fetchBatchMapInfo(items)
    dispatch({
      type: '@maps/getBatchMapInfo',
      payload: promise,
    })

    return promise
  },
  err => {
    logger.error('error while batch requesting maps: ' + getErrorStack(err))
  },
)

/**
 * Queues a request to the server for map information, if necessary. This will batch multiple
 * requests that happen close together into one request to the server. Calls `onUnavailable` if that
 * leaves nothing to show: the map couldn't be loaded or the server doesn't have it, and no older
 * info about it is stored.
 */
export function batchGetMapInfo(mapId: SbMapId, onUnavailable?: () => void): ThunkAction {
  return (dispatch, getState) => {
    const {
      maps: { byId, lastRetrieved },
    } = getState()

    if (
      !byId.has(mapId) ||
      !lastRetrieved.has(mapId) ||
      window.performance.now() - lastRetrieved.get(mapId)! > MAP_CACHE_MILLIS
    ) {
      mapsBatchRequester.request(
        dispatch,
        mapId,
        onUnavailable
          ? () => {
              if (!getState().maps.byId.has(mapId)) {
                onUnavailable()
              }
            }
          : undefined,
      )
    }
  }
}

const MapPageLookupsQuery = graphql(/* GraphQL */ `
  query MapPageLookups($ids: [UUID!]!) {
    mapFamilyLookups(ids: $ids) {
      id
      file {
        id
      }
      family {
        id
        current {
          id
        }
        owner {
          id
        }
        ownerKind
        credit
      }
    }
  }
`)

/** The most ids the server takes in one `mapFamilyLookups` query. */
const MAX_BATCH_PAGE_ID_LOOKUPS = 40

function createMapPageLookupRequester(client: Client): MicrotaskBatchRequester<MapPageId> {
  return new MicrotaskBatchRequester<MapPageId>(
    MAX_BATCH_PAGE_ID_LOOKUPS,
    async (dispatch, ids) => {
      const { data, error } = await client
        .query(MapPageLookupsQuery, { ids: [...ids] }, { requestPolicy: 'network-only' })
        .toPromise()
      if (!data) {
        logger.error(`error while looking up map page ids: ${error?.message}`)
        return
      }

      const found = new Map(data.mapFamilyLookups.map(lookup => [lookup.id, lookup]))
      dispatch({
        type: '@maps/lookUpMapPageIds',
        payload: {
          lookups: ids.map(id => {
            const lookup = found.get(id)
            return [
              id,
              lookup
                ? {
                    fileId: lookup.file?.id,
                    currentFileId: lookup.family.current.id,
                    ownerId: lookup.family.owner ? makeSbUserId(lookup.family.owner.id) : undefined,
                    ownerKind: lookup.family.ownerKind ?? undefined,
                    credit: lookup.family.credit ?? undefined,
                  }
                : null,
            ]
          }),
        },
      })
    },
    err => {
      logger.error('error while looking up map page ids: ' + getErrorStack(err))
    },
  )
}

/** Each GraphQL client's own queue, since a queue's requests are made as that client's user. */
const mapPageLookupRequesters = new WeakMap<Client, MicrotaskBatchRequester<MapPageId>>()

/**
 * Looks up which map an id from a map page's URL names, unless that was done recently. An id that
 * named no map is never looked up again. Lookups that happen close together are batched into one
 * request. Calls `onError` if the lookup failed and no older one is stored. Naming no map doesn't
 * count as a failure.
 */
export function batchLookUpMapPageId(
  client: Client,
  id: MapPageId,
  onError: () => void,
): ThunkAction {
  return (dispatch, getState) => {
    const { pageLookups, pageLookupsRetrieved } = getState().maps
    const known = pageLookups.get(id)
    if (
      known === null ||
      (known && window.performance.now() - pageLookupsRetrieved.get(id)! <= MAP_CACHE_MILLIS)
    ) {
      return
    }

    let requester = mapPageLookupRequesters.get(client)
    if (!requester) {
      requester = createMapPageLookupRequester(client)
      mapPageLookupRequesters.set(client, requester)
    }
    requester.request(dispatch, id, () => {
      if (!getState().maps.pageLookups.has(id)) {
        onError()
      }
    })
  }
}

/**
 * Requests a single map's info from the server, succeeding once the response has been stored. A map
 * the server doesn't know succeeds without being stored.
 */
export function getMapInfo(mapId: SbMapId, spec: RequestHandlingSpec<void>): ThunkAction {
  return abortableThunk(spec, async dispatch => {
    dispatch({
      type: '@maps/getBatchMapInfo',
      payload: await fetchBatchMapInfo([mapId], spec.signal),
    })
  })
}

export function openMapPreviewDialog(mapId: SbMapId) {
  return openDialog({ type: DialogType.MapPreview, initData: { mapId } })
}

/** Opens a preview of a map file on this PC, which the server doesn't need to have. */
export function openLocalMapPreviewDialog(file: LocalMapPreviewFile) {
  return openDialog({ type: DialogType.LocalMapPreview, initData: { file } })
}

/** Opens the dialog that confirms a staff change to a map's files, spelling out its effects. */
export function openMapFamilyActionDialog(initData: {
  action: MapFamilyActionKind
  familyId: string
  fileId?: SbMapId
  selectedId?: SbMapId
  reportId?: string
  targetFamilyId?: string
}) {
  return openDialog({ type: DialogType.MapFamilyAction, initData })
}

/** Opens the dialog that makes a collection of the viewer's and opens it. */
export function openMapCollectionCreateDialog() {
  return openDialog({ type: DialogType.MapCollectionCreate })
}

/** Opens the dialog that changes a collection's title and description. */
export function openMapCollectionEditDialog(initData: {
  collectionId: string
  title: string
  description: string
}) {
  return openDialog({ type: DialogType.MapCollectionEdit, initData })
}

/** Opens the dialog that deletes a collection once the viewer confirms. */
export function openMapCollectionDeleteDialog(initData: {
  collectionId: string
  title: string
  mapCount: number
}) {
  return openDialog({ type: DialogType.MapCollectionDelete, initData })
}

/** Opens the dialog for telling staff something is wrong with a public collection. */
export function openMapCollectionReportDialog(initData: { collectionId: string }) {
  return openDialog({ type: DialogType.MapCollectionReport, initData })
}

/** Opens the dialog that hides a player's collection as staff. */
export function openMapCollectionHideDialog(initData: { collectionId: string; title: string }) {
  return openDialog({ type: DialogType.MapCollectionHide, initData })
}

/** Opens the dialog for telling staff that a map's files are wrong. */
export function openMapFamilyReportDialog(initData: {
  familyId: string
  fileId: SbMapId
  fileCount: number
}) {
  return openDialog({ type: DialogType.MapFamilyReport, initData })
}

/**
 * Opens the dialog that publishes a file from the user's maps. `selectedId` is the file a map's
 * page shows, when it's opened from one.
 */
export function openMapPublishDialog(initData: { fileId: SbMapId; selectedId?: SbMapId }) {
  return openDialog({ type: DialogType.MapPublish, initData })
}

/** Opens the dialog that adds a file its publisher listed alone to one of the maps it resembles. */
export function openMapFileLinkDialog(initData: { fileId: SbMapId; selectedId?: SbMapId }) {
  return openDialog({ type: DialogType.MapFileLink, initData })
}

/** Opens the dialog that confirms taking a file its publisher listed out of its map. */
export function openMapFileUnlinkDialog(initData: {
  fileName: string
  mapName: string
  onConfirm: () => void
}) {
  return openDialog({ type: DialogType.MapFileUnlink, initData })
}

/**
 * Opens the dialog for staff to take a file out of the listings, or block it from them. A report
 * given as `reportId` is resolved once the file is delisted.
 */
export function openMapDelistDialog(initData: {
  fileId: SbMapId
  name: string
  listed: boolean
  reportId?: string
}) {
  return openDialog({ type: DialogType.MapDelist, initData })
}

/** Opens the dialog that sends staff a user's claim to be the maker of a map. */
export function openMapOwnerClaimDialog(initData: { familyId: string; ownerName?: string }) {
  return openDialog({ type: DialogType.MapOwnerClaim, initData })
}

/** Opens the dialog that confirms giving up a map that staff confirmed the user made. */
export function openMapOwnerRelinquishDialog(initData: { onConfirm: () => void }) {
  return openDialog({ type: DialogType.MapOwnerRelinquish, initData })
}

/** Opens the dialog that sets which tags a map has. */
export function openMapTagsDialog(initData: { familyId: string }) {
  return openDialog({ type: DialogType.MapTags, initData })
}

/** Opens the dialog for staff to add a map tag to the list, or to change one. */
export function openMapTagEditDialog(initData: MapTagEditDialogData) {
  return openDialog({ type: DialogType.MapTagEdit, initData })
}

/** Opens the dialog that confirms deleting a map tag that maps have. */
export function openMapTagDeleteDialog(initData: MapTagDeleteDialogData) {
  return openDialog({ type: DialogType.MapTagDelete, initData })
}

/** Opens the dialog that confirms uploading a large batch of map files. */
export function openMapUploadConfirmDialog(initData: { count: number; onConfirm: () => void }) {
  return openDialog({ type: DialogType.MapUploadConfirm, initData })
}

/**
 * Opens the dialog for staff to make a map or a collection the staff pick of a week, or to change
 * the blurb of a week's pick.
 */
export function openMapFeatureDialog(initData: MapFeatureDialogData) {
  return openDialog({ type: DialogType.MapFeature, initData })
}

/** Opens the dialog that confirms removing the staff pick of a week. */
export function openMapFeatureRemoveDialog(initData: MapFeatureRemoveDialogData) {
  return openDialog({ type: DialogType.MapFeatureRemove, initData })
}

/** Opens the dialog for staff to change who made a map: its owner and its credit. */
export function openMapOwnerEditDialog(initData: { familyId: string }) {
  return openDialog({ type: DialogType.MapOwnerEdit, initData })
}

/** Opens the dialog that adds a file to a map the current user owns. */
export function openMapOwnerAddFileDialog(initData: {
  familyId: string
  mapName: string
  isMaker: boolean
}) {
  return openDialog({ type: DialogType.MapOwnerAddFile, initData })
}

export function openMapDownloadDialog(mapId: SbMapId) {
  return openDialog({ type: DialogType.MapDownload, initData: { mapId } })
}

export function getMapDownloadUrl(mapId: SbMapId, spec: RequestHandlingSpec<string>): ThunkAction {
  return abortableThunk(spec, async () => {
    const result = await fetchJson<{ url: string }>(apiUrl`maps/${mapId}/download-url`, {
      method: 'POST',
      signal: spec.signal,
    })

    return result.url
  })
}

/**
 * Gets a page of the games played on a map, newest first unless `params` sorts them otherwise. A
 * map family's ID gives the games played on any of its files; a file's ID, the games of that file.
 */
export function getMapGames(
  mapId: MapPageId,
  params: GetGamesQueryParams,
  spec: RequestHandlingSpec<GetGamesResponse>,
): ThunkAction {
  return abortableThunk(spec, async dispatch => {
    const queryParams = buildGameListSearchParams(params)

    const result = await fetchJson<GetGamesResponse>(apiUrl`maps/${mapId}/games?${queryParams}`, {
      signal: spec.signal,
    })

    dispatch({
      type: '@maps/getMapGames',
      payload: result,
    })

    return result
  })
}
