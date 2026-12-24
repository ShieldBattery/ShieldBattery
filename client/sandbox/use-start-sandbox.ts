import { TFunction } from 'i18next'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { MAP_DOWNLOAD_FAILED_MESSAGE } from '../../common/games/game-status'
import { SbMapId } from '../../common/maps'
import { isInNonSandboxGame } from '../active-game/game-client-reducer'
import { ActiveGameError, ActiveGameQuitError } from '../active-game/wait-for-active-game'
import logger from '../logging/logger'
import { getMapInfo } from '../maps/action-creators'
import { useAppDispatch } from '../redux-hooks'
import { useSnackbarController } from '../snackbars/snackbar-overlay'
import { healthChecked } from '../starcraft/health-checked'
import { confirmReplacingSandbox, startSandboxGame } from './action-creators'
import { readRememberedSetup, rememberedChoicesFor, setupFromChoices } from './remembered-setup'

/** Why a sandbox game couldn't be started, as the user is told of it. */
export type SandboxStartFailure = 'mapDownload' | 'start'

/**
 * Returns the failure to tell the user of for `err`, which starting a sandbox game on the map
 * `mapId` failed with, or `undefined` when there's nothing to tell: the app quit the game on
 * purpose (e.g. for a game the user takes part in), or a dialog of its own explains the failure.
 */
export function sandboxStartFailure(err: Error, mapId: SbMapId): SandboxStartFailure | undefined {
  if (
    err instanceof ActiveGameQuitError ||
    (err instanceof ActiveGameError && err.launchErrorKind !== undefined)
  ) {
    return undefined
  }
  logger.error(`Error starting a sandbox game on map [${mapId}]: ${err?.stack ?? err}`)
  return err instanceof ActiveGameError && err.message.includes(MAP_DOWNLOAD_FAILED_MESSAGE)
    ? 'mapDownload'
    : 'start'
}

export function sandboxStartFailureText(failure: SandboxStartFailure, t: TFunction): string {
  switch (failure) {
    case 'mapDownload':
      return t('sandbox.page.mapDownloadFailed', 'The map could not be downloaded.')
    case 'start':
      return t('sandbox.page.startFailed', 'The game could not be started.')
    default:
      return failure satisfies never
  }
}

/**
 * Returns how a game is started on a map to try it out with nothing asked first: set up as the last
 * sandbox game was, as far as the map allows it. `starting` is whether one started here isn't
 * playing yet, which `cancel` gives up on.
 */
export function useStartDemo(): {
  start: (mapId: SbMapId) => void
  cancel: () => void
  starting: boolean
} {
  const { t } = useTranslation()
  const dispatch = useAppDispatch()
  const snackbarController = useSnackbarController()
  /** Gives up on the game being started, while one is. */
  const [startingController, setStartingController] = useState<AbortController>()

  const start = (mapId: SbMapId) => {
    const controller = new AbortController()
    const { signal } = controller
    const finish = () => setStartingController(c => (c === controller ? undefined : c))
    const onError = (err: Error) => {
      finish()
      const failure = sandboxStartFailure(err, mapId)
      if (failure) {
        snackbarController.showSnackbar(sandboxStartFailureText(failure, t))
      }
    }

    dispatch((_, getState) => {
      const { self } = getState().auth
      if (!self) {
        return
      }
      if (isInNonSandboxGame(getState().gameClient)) {
        snackbarController.showSnackbar(
          t('sandbox.page.inGame', "You're in a game. You can start this once it's over."),
        )
        return
      }
      dispatch(
        confirmReplacingSandbox(() => {
          setStartingController(controller)
          dispatch(
            getMapInfo(mapId, {
              signal,
              onSuccess: () => {
                const map = getState().maps.byId.get(mapId)
                if (!map) {
                  onError(new Error('The map is unknown to the server'))
                  return
                }
                const choices = rememberedChoicesFor(map, readRememberedSetup(self.user.id))
                const setup = setupFromChoices(map, choices)
                dispatch(startSandboxGame(map, setup, { signal, onSuccess: finish, onError }))
              },
              onError,
            }),
          )
        }),
      )
    })
  }

  return {
    start: mapId => healthChecked(start)(mapId),
    cancel: () => {
      startingController?.abort()
      setStartingController(undefined)
    },
    starting: startingController !== undefined,
  }
}
