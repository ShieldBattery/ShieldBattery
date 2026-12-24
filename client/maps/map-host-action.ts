import { useTranslation } from 'react-i18next'
import { MapCollectionId, SbMapId } from '../../common/maps'
import { urlPath } from '../../common/urls'
import { redirectToLogin, useSelfUser } from '../auth/auth-utils'
import { openDialog } from '../dialogs/action-creators'
import { DialogType } from '../dialogs/dialog-type'
import { changeLobbyMap } from '../lobbies/action-creators'
import { isInLobby } from '../lobbies/lobby-reducer'
import { navigateToLobby } from '../lobbies/lobby-url'
import { push } from '../navigation/routing'
import { useAppDispatch, useAppSelector } from '../redux-hooks'
import { useStartDemo } from '../sandbox/use-start-sandbox'
import { useSnackbarController } from '../snackbars/snackbar-overlay'

/**
 * Returns a function that runs `action` for something only a logged in user can do in the app.
 * Outside the app it offers the download instead, and a logged out viewer is sent to log in.
 */
function useAppOnlyAction<T>(action: (arg: T) => void): (arg: T) => void {
  const dispatch = useAppDispatch()
  const selfUser = useSelfUser()

  return arg => {
    if (!IS_ELECTRON) {
      dispatch(openDialog({ type: DialogType.Download }))
    } else if (!selfUser) {
      redirectToLogin(push)
    } else {
      action(arg)
    }
  }
}

/** Returns a function that opens the Create lobby screen at `url` (with its search params). */
function useOpenCreateLobby(): (url: string) => void {
  return useAppOnlyAction(push)
}

/** Returns a function that opens the page at `url`, which sets up a sandbox game on a map. */
export function useOpenSandboxSetup(): (url: string) => void {
  return useAppOnlyAction(push)
}

/** Returns how a map is tried out right from where it's shown (see {@link useStartDemo}). */
export function useMapDemoAction(): ReturnType<typeof useStartDemo> {
  const { start, cancel, starting } = useStartDemo()
  return { start: useAppOnlyAction(start), cancel, starting }
}

/**
 * Returns a function that opens the Create lobby screen with a collection's first map selected and
 * its next maps queued.
 */
export function useCollectionHostAction(): (collectionId: MapCollectionId) => void {
  const openCreateLobby = useOpenCreateLobby()
  return collectionId => openCreateLobby(urlPath`/play/lobbies/create?collection=${collectionId}`)
}

/**
 * Returns a function that opens the Create lobby screen with the map file at `path` on this PC
 * selected. It's only uploaded once the lobby is created.
 */
export function useLocalMapHostAction(): (path: string) => void {
  const openCreateLobby = useOpenCreateLobby()
  return path => openCreateLobby(urlPath`/play/lobbies/create?file=${path}`)
}

/**
 * Returns how a map file gets played from a map's page: hosting a lobby with it, or, while the
 * viewer is hosting a lobby in the app, switching that lobby to it. `isLobbyHost` says which.
 */
export function useMapHostAction(): {
  isLobbyHost: boolean
  play: (mapId: SbMapId) => void
} {
  const { t } = useTranslation()
  const dispatch = useAppDispatch()
  const snackbarController = useSnackbarController()
  const selfUser = useSelfUser()
  const openCreateLobby = useOpenCreateLobby()

  const inLobby = useAppSelector(s => isInLobby(s.lobby))
  const lobbyId = useAppSelector(s => s.lobby.info.id)
  const lobbyName = useAppSelector(s => s.lobby.info.name)
  const lobbyHostId = useAppSelector(s => s.lobby.info.host.userId)
  const lobbyMapId = useAppSelector(s => s.lobby.info.map?.id)
  const isLobbyHost = IS_ELECTRON && inLobby && !!selfUser && lobbyHostId === selfUser.id

  const host = (mapId: SbMapId) => openCreateLobby(urlPath`/play/lobbies/create?map=${mapId}`)

  const switchLobbyMap = (mapId: SbMapId) => {
    if (lobbyMapId === mapId) {
      navigateToLobby(lobbyId, lobbyName)
      return
    }
    dispatch(
      changeLobbyMap(mapId, {
        onSuccess: () => navigateToLobby(lobbyId, lobbyName),
        onError: () =>
          snackbarController.showSnackbar(
            t(
              'maps.page.useInLobbyError',
              "Couldn't switch the lobby map. It may not support your current lobby settings.",
            ),
          ),
      }),
    )
  }

  return { isLobbyHost, play: isLobbyHost ? switchLobbyMap : host }
}
