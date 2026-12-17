import { useEffect } from 'react'
import { useRoute } from 'wouter'
import { lobbyIdFromPath, lobbySlug, urlForLobby } from '../../common/lobbies/lobby-url'
import { SbLobbyId } from '../../common/lobbies/sb-lobby-id'
import { push, replace } from '../navigation/routing'

/** Navigates to a particular lobby. */
export function navigateToLobby(id: SbLobbyId, name?: string, transitionFn = push): void {
  transitionFn(urlForLobby(id, name))
}

/**
 * Returns whether the current location is already this lobby's route (with any slug). Join flows
 * that finish by navigating to the lobby check this first: joining from the lobby's own route
 * (the join preview) must not push a duplicate history entry for the page already on screen,
 * while joining from anywhere else (the browser, an invite card) still needs the navigation.
 */
export function isAtLobbyRoute(id: SbLobbyId): boolean {
  return lobbyIdFromPath(window.location.pathname) === id
}

/**
 * Replaces the current history entry with the canonical slugged lobby URL whenever the route's
 * slug segment doesn't match the lobby's name (e.g. a stale or hand-edited link). Both the lobby
 * view and the logged-out landing page must agree with `lobbySlug` here, or a wrong-slug URL
 * could redirect in a loop.
 *
 * The entry keeps its `history.state`, so a lobby renamed while one of its room pages is open (see
 * `useRoomPages`) keeps that page open on its entry.
 */
export function useCorrectLobbySlug(lobbyId: SbLobbyId, lobbyName: string | undefined): void {
  const [match, routeParams] = useRoute('/lobbies/:lobbyId/:slugStr?')
  useEffect(() => {
    if (match && lobbyName && lobbySlug(lobbyName) !== routeParams?.slugStr) {
      replace(urlForLobby(lobbyId, lobbyName), history.state)
    }
  }, [match, lobbyName, lobbyId, routeParams?.slugStr])
}
