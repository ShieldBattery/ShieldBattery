/**
 * The offer to watch a replay from the time a results page link points at is made once per history
 * entry: the entry's `history.state` records that it was made, so moving back or forward to that
 * entry doesn't make it again, while a new navigation to the same link (a new entry) does.
 *
 * Entries are stamped with an object by `history-entry-key`, and overlays put string sentinels into
 * the state of the entries they push. The record is merged into an object state as one more
 * property, named so it can't collide with the stamp; an entry holding a sentinel can't carry it.
 */

const OFFERED_PROP = '__sbWatchFromOffered'

/** Identifies the offer for one game and time, so an entry's record only covers what it offered. */
export function linkedTimeOfferKey(gameId: string, timestampSeconds: number): string {
  return `${gameId}:${timestampSeconds}`
}

function isPlainObject(state: unknown): state is Record<string, unknown> {
  return typeof state === 'object' && state !== null && !Array.isArray(state)
}

/** Whether the history entry with `state` has already made the offer identified by `offerKey`. */
export function wasLinkedTimeOffered(state: unknown, offerKey: string): boolean {
  return isPlainObject(state) && state[OFFERED_PROP] === offerKey
}

/**
 * Returns `state` with the offer identified by `offerKey` recorded in it, keeping everything else it
 * holds, or `undefined` if `state` is a sentinel value that can't carry the record.
 */
export function withLinkedTimeOffered(
  state: unknown,
  offerKey: string,
): Record<string, unknown> | undefined {
  if (state == null) {
    return { [OFFERED_PROP]: offerKey }
  }
  if (!isPlainObject(state)) {
    return undefined
  }
  return { ...state, [OFFERED_PROP]: offerKey }
}
