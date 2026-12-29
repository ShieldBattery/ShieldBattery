import { ReadonlyDeep } from 'type-fest'
import { LocalMapFileDetails, LocalMapKind, localMapName } from '../../common/map-library'
import { MapData, MapInfoKind, SbMapId, Tileset } from '../../common/maps'
import { useAppSelector } from '../redux-hooks'

/**
 * A map chosen to be played: one the server has, or a file on this PC that the server doesn't have,
 * which has to be uploaded before anyone can join a game on it.
 */
export type MapChoice = SbMapId | LocalMapFileDetails

/** Whether the server has the chosen map, rather than it being a file on this PC. */
export function isServerMap(map: MapChoice): map is SbMapId {
  return typeof map === 'string'
}

/** What setting up a game takes from the map chosen for it. */
export interface MapChoiceInfo {
  name: string
  kind: MapInfoKind
  mapData: Pick<MapData, 'slots' | 'umsSlots' | 'tileset' | 'width' | 'height'>
}

/** What a map file on this PC says about itself, as the server would say it about its own maps. */
export function localMapChoiceInfo(file: LocalMapFileDetails): MapChoiceInfo {
  const { kind, slots, umsSlots, tileset, width, height } = file.map
  return {
    name: localMapName(file),
    kind: kind === LocalMapKind.Ums ? 'ums' : 'melee',
    mapData: { slots, umsSlots, tileset: tileset as Tileset, width, height },
  }
}

/** The info of a chosen map, or undefined if there's none or the server's map isn't loaded. */
export function useMapChoiceInfo(
  map: MapChoice | undefined,
): ReadonlyDeep<MapChoiceInfo> | undefined {
  const serverMap = useAppSelector(s =>
    map && isServerMap(map) ? s.maps.byId.get(map) : undefined,
  )
  return map && !isServerMap(map) ? localMapChoiceInfo(map) : serverMap
}
