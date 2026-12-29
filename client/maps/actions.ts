import { GetGamesResponse } from '../../common/games/games'
import { MapPageId } from '../../common/map-url'
import {
  GetBatchMapInfoResponse,
  MapInfoJson,
  RemoveFromMyMapsResponse,
  SbMapId,
  UpdateMapResponse,
  UpdateMapServerRequest,
} from '../../common/maps'
import { SbUser } from '../../common/users/sb-user'
import { SbUserId } from '../../common/users/sb-user-id'
import { MapOwnerKind } from '../gql/graphql'
import { BaseFetchFailure } from '../network/fetch-errors'

export type MapsActions =
  | UploadMap
  | GetBatchMapInfoSuccess
  | GetBatchMapInfoFailure
  | LookUpMapPageIds
  | AddToFavorites
  | RemoveFromFavorites
  | RemoveFromMyMaps
  | UpdateMapSuccess
  | LoadMapInfos
  | GetMapGames

/** A map that was just uploaded, along with the info needed to display it. */
export interface UploadedMap {
  map: MapInfoJson
  /** Contains the map's ID if it's in the current user's own maps. */
  libraryMapIds: SbMapId[]
  users: SbUser[]
}

/**
 * A map file was uploaded to the current user's own maps.
 */
export interface UploadMap {
  type: '@maps/uploadMap'
  payload: UploadedMap
}

/**
 * The server returned a response to our request for map info about one or more maps.
 */
export interface GetBatchMapInfoSuccess {
  type: '@maps/getBatchMapInfo'
  payload: GetBatchMapInfoResponse
  error?: false
}

export type GetBatchMapInfoFailure = BaseFetchFailure<'@maps/getBatchMapInfo'>

/** The map that an id from a map page's URL names. */
export interface MapPageLookup {
  /** The file the id named, when it was a file's id (or an old id of one) rather than a map's. */
  fileId?: SbMapId
  /** The file players get when they pick the map. */
  currentFileId: SbMapId
  /** The map's maker, if they have an account. */
  ownerId?: SbUserId
  ownerKind?: MapOwnerKind
  /** The maker's name staff credited the map to, for a maker with no account. */
  credit?: string
}

/** The server has said which maps some ids from map pages' URLs name. */
export interface LookUpMapPageIds {
  type: '@maps/lookUpMapPageIds'
  payload: {
    /** What each id that was asked about names, or null for one that names no map. */
    lookups: ReadonlyArray<[id: MapPageId, lookup: MapPageLookup | null]>
  }
}

export interface AddToFavorites {
  type: '@maps/addToFavorites'
  payload: SbMapId
}

export interface RemoveFromFavorites {
  type: '@maps/removeFromFavorites'
  payload: SbMapId
}

/** Map files have been removed from the current user's own maps. */
export interface RemoveFromMyMaps {
  type: '@maps/removeFromMyMaps'
  payload: RemoveFromMyMapsResponse
}

/**
 * The server has updated the map.
 */
export interface UpdateMapSuccess {
  type: '@maps/updateMap'
  payload: UpdateMapResponse
  meta: UpdateMapServerRequest
}

/**
 * Loads multiple map infos directly. Useful if map infos are received from a source that doesn't
 * dispatch through redux.
 */
export interface LoadMapInfos {
  type: '@maps/loadMapInfos'
  payload: MapInfoJson[]
}

/** The server has returned a page of the games played on a map. */
export interface GetMapGames {
  type: '@maps/getMapGames'
  payload: GetGamesResponse
  error?: false
}
