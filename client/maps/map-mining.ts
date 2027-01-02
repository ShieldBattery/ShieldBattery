import { atom, useAtomValue } from 'jotai'
import swallowNonBuiltins from '../../common/async/swallow-non-builtins'
import { TypedIpcRenderer } from '../../common/ipc'
import { MapExtension, SbMapId } from '../../common/maps'
import { MapMeasuring } from '../../common/mining-rates'
import { jotaiStore } from '../jotai-store'
import logger from '../logging/logger'
import { externalShowSnackbar } from '../snackbars/snackbar-controller-registry'
import { fetchBatchMapInfo } from './action-creators'
import { downloadMapFile } from './map-tile-source'

const ipcRenderer = new TypedIpcRenderer()

/** A map that someone who manages maps has all mining rates measured of. */
interface MeasuredMap {
  name: string
  measuring: Extract<MapMeasuring, { state: 'measuring' }>
}

/** The maps all mining rates are measured of now, by the hash of their file. */
const measuredMapsAtom = atom<ReadonlyMap<string, MeasuredMap>>(new Map())

function setMeasuredMap(hash: string, map: MeasuredMap | undefined) {
  jotaiStore.set(measuredMapsAtom, prev => {
    const next = new Map(prev)
    if (map) {
      next.set(hash, map)
    } else {
      next.delete(hash)
    }
    return next
  })
}

/** Has the app's map store get a map's file. Returns `undefined` if its mining can't be measured. */
async function downloadMeasurableMap(
  mapId: SbMapId,
): Promise<{ hash: string; format: MapExtension } | undefined> {
  const { maps } = await fetchBatchMapInfo([mapId])
  const map = maps.find(m => m.id === mapId)
  if (!map?.mapUrl) {
    throw new Error(`no file to download for map ${mapId}`)
  }
  if (map.kind === 'ums') {
    return undefined
  }
  const { hash } = map
  const { format } = map.mapData
  await downloadMapFile(mapId, hash, format, map.mapUrl)
  return { hash, format }
}

/**
 * Has the app measure the mining rates the server doesn't have of a map that was just published, in
 * the background. Does nothing outside the app.
 */
export function measurePublishedMap(mapId: SbMapId): void {
  if (!IS_ELECTRON) {
    return
  }
  downloadMeasurableMap(mapId)
    .then(map => {
      if (map) {
        ipcRenderer.send('miningRatesMeasure', map.hash, map.format, 'missing')
      }
    })
    .catch(err => {
      logger.warning(`Couldn't measure the mining of published map ${mapId}: ${err?.stack ?? err}`)
    })
}

// What follows is only for people who manage maps, so it isn't translated

/** Has the app measure all mining rates of a map, whether the server has them or not. */
export function startMeasuringMap(mapId: SbMapId, hash: string, name: string): void {
  const map: MeasuredMap = { name, measuring: { state: 'measuring' } }
  setMeasuredMap(hash, map)
  externalShowSnackbar(`Measuring mining on ${name}`)
  downloadMeasurableMap(mapId)
    .then(downloaded => {
      if (!downloaded) {
        throw new Error("the mining of UMS maps isn't measured")
      }
      // It may have been stopped in the meantime, or started again after that
      if (jotaiStore.get(measuredMapsAtom).get(hash) === map) {
        ipcRenderer.send('miningRatesMeasure', downloaded.hash, downloaded.format, 'anew')
      }
    })
    .catch(err => {
      logger.warning(`Couldn't measure the mining of map ${mapId}: ${err?.stack ?? err}`)
      if (jotaiStore.get(measuredMapsAtom).get(hash) === map) {
        onMapMeasuring(hash, { state: 'failed' })
      }
    })
    .catch(swallowNonBuiltins)
}

export function stopMeasuringMap(hash: string): void {
  const map = jotaiStore.get(measuredMapsAtom).get(hash)
  if (map) {
    setMeasuredMap(hash, undefined)
    ipcRenderer.send('miningRatesStopMeasuring', hash)
    externalShowSnackbar(`Stopped measuring mining on ${map.name}`)
  }
}

/** Handles the app telling how far measuring all mining rates of a map is. */
export function onMapMeasuring(hash: string, measuring: MapMeasuring): void {
  const map = jotaiStore.get(measuredMapsAtom).get(hash)
  if (!map) {
    return
  }
  switch (measuring.state) {
    case 'measuring':
      setMeasuredMap(hash, { ...map, measuring })
      break
    case 'done':
      setMeasuredMap(hash, undefined)
      externalShowSnackbar(`Measured mining on ${map.name}`)
      break
    case 'failed':
      setMeasuredMap(hash, undefined)
      externalShowSnackbar(`Couldn't measure mining on ${map.name}`)
      break
    case 'stopped':
      setMeasuredMap(hash, undefined)
      break
    default:
      measuring satisfies never
  }
}

/** How far measuring all mining rates of the map whose file has this hash is, while it is. */
export function useMapMeasuring(hash: string): MeasuredMap['measuring'] | undefined {
  return useAtomValue(measuredMapsAtom).get(hash)?.measuring
}
