import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { useHistoryState } from 'wouter/use-browser-location'
import { pushCurrentWithState } from '../../navigation/routing'

/** A page that takes over the whole lobby room while it's open. */
export type RoomPage =
  | { kind: 'gameSetup' }
  /** The host's page that starts a series, or edits the running one. */
  | { kind: 'series' }
  /** The host's page for correcting the results of the lobby's latest series, which has ended. */
  | { kind: 'seriesCorrections' }
  /** The full results of one of the lobby's best-of series. */
  | { kind: 'seriesResults'; bestOfId: string }

const ROOM_PAGE_STATE_PREFIX = 'LOBBY_ROOM_PAGE:'
const SERIES_RESULTS_STATE_PREFIX = `${ROOM_PAGE_STATE_PREFIX}seriesResults:`

/**
 * The `history.state` value of the history entry that has `page` open. It's a string so it can be
 * compared by value, and never `null`, which the app's history entry keys leave alone.
 */
export function roomPageState(page: RoomPage): string {
  return page.kind === 'seriesResults'
    ? `${SERIES_RESULTS_STATE_PREFIX}${page.bestOfId}`
    : `${ROOM_PAGE_STATE_PREFIX}${page.kind}`
}

/** Returns the room page a `history.state` value has open, if it is one of {@link roomPageState}. */
export function parseRoomPageState(state: unknown): RoomPage | undefined {
  if (typeof state !== 'string' || !state.startsWith(ROOM_PAGE_STATE_PREFIX)) {
    return undefined
  }
  if (state.startsWith(SERIES_RESULTS_STATE_PREFIX)) {
    const bestOfId = state.slice(SERIES_RESULTS_STATE_PREFIX.length)
    return bestOfId ? { kind: 'seriesResults', bestOfId } : undefined
  }
  const kind = state.slice(ROOM_PAGE_STATE_PREFIX.length)
  return kind === 'gameSetup' || kind === 'series' || kind === 'seriesCorrections'
    ? { kind }
    : undefined
}

function isSeriesSetupState(state: string | undefined): boolean {
  const kind = parseRoomPageState(state)?.kind
  return kind === 'series' || kind === 'seriesCorrections'
}

/** The room page on screen, and whether the one before it was the series page. */
interface ShownRoomPage {
  state: string | undefined
  isReturningFromSeries: boolean
}

export interface RoomPages {
  /** The page that has the room, or `undefined` while the room itself shows. */
  openPage: RoomPage | undefined
  /**
   * Whether the room is showing again after the series page (in either of its modes) had it, which
   * the banner's button for that page takes focus for.
   */
  isReturningFromSeries: boolean
  /** Opens `page` on a history entry of its own, over the room or over another room page. */
  openRoomPage: (page: RoomPage) => void
  /**
   * Closes `page` by going back from its history entry, which shows whatever was open under it. It
   * does nothing unless that entry is the current one, so a page closed by Back already, or one
   * closed twice, never takes a second entry with it.
   */
  closeRoomPage: (page: RoomPage) => void
}

/**
 * The lobby room's pages, each opened as a history entry of its own on the room's URL, so Back
 * closes one and Forward opens it again. Which page is open is read from the current entry's
 * `history.state` rather than kept anywhere else.
 *
 * A page is only shown on arriving at its entry (by opening it or by Back and Forward) if `canOpen`
 * allows it then; an entry for a page the viewer can't open is gone back from. Once shown, a page
 * stays while its entry is current even if `canOpen` stops allowing it, which leaves the page to
 * say what it can't do any more. An entry another overlay (the settings, a navigation menu) pushes
 * over a page's entry keeps the page as it was under the overlay.
 */
export function useRoomPages(canOpen: (page: RoomPage) => boolean): RoomPages {
  const historyState: unknown = useHistoryState()
  const [shown, setShown] = useState<ShownRoomPage>({
    state: undefined,
    isReturningFromSeries: false,
  })

  const isOtherOverlay =
    typeof historyState === 'string' && !historyState.startsWith(ROOM_PAGE_STATE_PREFIX)
  let currentState: string | undefined
  if (isOtherOverlay) {
    currentState = shown.state
  } else if (typeof historyState === 'string') {
    currentState = historyState
  }
  const requestedPage = parseRoomPageState(currentState)
  const isAllowed =
    requestedPage !== undefined && (currentState === shown.state || canOpen(requestedPage))
  const openState = isAllowed ? currentState : undefined
  if (openState !== shown.state) {
    setShown({
      state: openState,
      isReturningFromSeries: openState === undefined && isSeriesSetupState(shown.state),
    })
  }

  const forbiddenState = requestedPage && !isAllowed ? currentState : undefined
  // The entry being gone back from, so an effect that runs again before the browser has moved off
  // of it doesn't go back a second time.
  const droppingStateRef = useRef<string>(undefined)
  const dropForbiddenPage = useEffectEvent((state: string) => {
    if (history.state === state) {
      history.back()
    }
  })
  useEffect(() => {
    if (forbiddenState === undefined) {
      droppingStateRef.current = undefined
    } else if (droppingStateRef.current !== forbiddenState) {
      droppingStateRef.current = forbiddenState
      dropForbiddenPage(forbiddenState)
    }
  }, [forbiddenState])

  // The page entry being closed, until the browser has moved off of it (going back takes a moment).
  const closingStateRef = useRef<string>(undefined)
  useEffect(() => {
    closingStateRef.current = undefined
  }, [historyState])

  return {
    openPage: parseRoomPageState(openState),
    isReturningFromSeries: shown.isReturningFromSeries,
    openRoomPage: page => {
      const state = roomPageState(page)
      if (history.state !== state) {
        pushCurrentWithState(state)
      }
    },
    closeRoomPage: page => {
      const state = roomPageState(page)
      if (history.state === state && closingStateRef.current !== state) {
        closingStateRef.current = state
        history.back()
      }
    },
  }
}
