import { nanoid } from 'nanoid'
import { useState } from 'react'
import { MAX_MAP_QUEUE } from '../../common/lobbies'
import { SbMapId } from '../../common/maps'
import { MapChoice } from '../maps/map-choice'

/**
 * One map in a map queue being edited. The same map can be queued more than once, so each entry
 * carries its own key to tell the copies apart.
 */
export interface QueuedMapEntry<T extends MapChoice = SbMapId> {
  key: string
  map: T
}

/** Builds the editable entries for a list of maps, in the same order. */
export function toQueueEntries<T extends MapChoice>(maps: ReadonlyArray<T>): QueuedMapEntry<T>[] {
  return maps.map(map => ({ key: nanoid(), map }))
}

/** Adds a map to the end of the queue, unless the queue is already at `MAX_MAP_QUEUE` maps. */
export function appendQueuedMap<T extends MapChoice>(
  queue: ReadonlyArray<QueuedMapEntry<T>>,
  map: T,
): QueuedMapEntry<T>[] {
  return queue.length < MAX_MAP_QUEUE ? [...queue, { key: nanoid(), map }] : queue.slice()
}

/**
 * Adds maps to the end of the queue in order, as {@link appendQueuedMap} adds each one, so the
 * maps past `MAX_MAP_QUEUE` are left out.
 */
export function appendQueuedMaps<T extends MapChoice>(
  queue: ReadonlyArray<QueuedMapEntry<T>>,
  maps: ReadonlyArray<T>,
): QueuedMapEntry<T>[] {
  return maps.reduce<QueuedMapEntry<T>[]>((q, map) => appendQueuedMap(q, map), queue.slice())
}

/**
 * Splits a list of maps (e.g. a collection's, in its order) into a lobby's map and the queue after
 * it: the first map, then as many of the rest as the queue holds.
 */
export function splitMapAndQueue(mapIds: ReadonlyArray<SbMapId>): {
  mapId: SbMapId | undefined
  queue: SbMapId[]
} {
  return { mapId: mapIds[0], queue: mapIds.slice(1, 1 + MAX_MAP_QUEUE) }
}

/**
 * The state of a map queue being edited, starting from `initialMaps` (only read on the first
 * render).
 */
export function useMapQueueEditor<T extends MapChoice = SbMapId>(
  initialMaps: ReadonlyArray<T> = [],
) {
  const [queue, setQueue] = useState<QueuedMapEntry<T>[]>(() => toQueueEntries(initialMaps))

  return {
    queue,
    setQueue,
    queuedMaps: queue.map(entry => entry.map),
    canQueueMore: queue.length < MAX_MAP_QUEUE,
    addMap: (map: T) => setQueue(q => appendQueuedMap(q, map)),
    addMaps: (maps: ReadonlyArray<T>) => setQueue(q => appendQueuedMaps(q, maps)),
  }
}
