import { TFunction } from 'i18next'
import prettyBytes from 'pretty-bytes'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ReadonlyDeep } from 'type-fest'
import { MAP_DOWNLOAD_FAILED_MESSAGE } from '../../common/games/game-status'
import { MapInfoJson, MAX_MAP_FILE_SIZE_BYTES, SbMapId } from '../../common/maps'
import { isInNonSandboxGame } from '../active-game/game-client-reducer'
import { ActiveGameError, ActiveGameQuitError } from '../active-game/wait-for-active-game'
import logger from '../logging/logger'
import { getMapInfo } from '../maps/action-creators'
import { useAppDispatch } from '../redux-hooks'
import { useSnackbarController } from '../snackbars/snackbar-overlay'
import { healthChecked } from '../starcraft/health-checked'
import { confirmReplacingSandbox, startLocalSandboxGame, startSandboxGame } from './action-creators'
import { LocalDemoMapError, LocalDemoMapProblem } from './local-demo-map'
import { readRememberedSetup, rememberedChoicesFor, setupFromChoices } from './remembered-setup'

/** The map a demo is started on: one of the server's, or a map file on this PC. */
export type DemoTarget = { mapId: SbMapId; path?: undefined } | { mapId?: undefined; path: string }

/** Why a sandbox game couldn't be started, as the user is told of it. */
export type SandboxStartFailure = 'mapDownload' | 'start' | LocalDemoMapProblem

/**
 * Returns the failure to tell the user of for `err`, which starting a sandbox game on the map
 * `map` (its id or path) failed with, or `undefined` when there's nothing to tell: the app quit the
 * game on purpose (e.g. for a game the user takes part in), or a dialog of its own explains the
 * failure.
 */
export function sandboxStartFailure(err: Error, map: string): SandboxStartFailure | undefined {
  if (
    err instanceof ActiveGameQuitError ||
    (err instanceof ActiveGameError && err.launchErrorKind !== undefined)
  ) {
    return undefined
  }
  logger.error(`Error starting a sandbox game on map [${map}]: ${err?.stack ?? err}`)
  if (err instanceof LocalDemoMapError) {
    return err.problem
  }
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
    case 'missing':
      return t('maps.local.fileMissing', 'This map file was moved or deleted.')
    case 'unreadable':
      return t('maps.local.fileUnreadable', "Couldn't read this file as a StarCraft map.")
    case 'tooLarge':
      return t('maps.local.mapFileSizeErrorMessage', {
        defaultValue: 'This map file is too large. The limit is {{fileSize}}.',
        fileSize: prettyBytes(MAX_MAP_FILE_SIZE_BYTES),
      })
    case 'noSlots':
      return t(
        'maps.local.uploadMapNoPlayerSlotsError',
        'This map has no start locations or playable slots. Add start locations and try again.',
      )
    default:
      return failure satisfies never
  }
}

/**
 * Returns how a game is started on a map to try it out with nothing asked first: set up as the last
 * sandbox game was, as far as the map allows it. `starting` is whether one started here isn't
 * playing yet.
 */
export function useStartDemo(): {
  start: (target: DemoTarget) => void
  starting: boolean
} {
  const { t } = useTranslation()
  const dispatch = useAppDispatch()
  const snackbarController = useSnackbarController()
  const [starting, setStarting] = useState(false)

  const start = ({ mapId, path }: DemoTarget) => {
    const onSuccess = () => setStarting(false)
    const onError = (err: Error) => {
      setStarting(false)
      const failure = sandboxStartFailure(err, mapId ?? path)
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
          setStarting(true)
          const chooseSetup = (map: ReadonlyDeep<MapInfoJson>) =>
            setupFromChoices(map, rememberedChoicesFor(map, readRememberedSetup(self.user.id)))
          if (path !== undefined) {
            dispatch(startLocalSandboxGame(path, chooseSetup, { onSuccess, onError }))
            return
          }
          dispatch(
            getMapInfo(mapId, {
              onSuccess: () => {
                const map = getState().maps.byId.get(mapId)
                if (!map) {
                  onError(new Error('The map is unknown to the server'))
                  return
                }
                dispatch(startSandboxGame(map, chooseSetup(map), { onSuccess, onError }))
              },
              onError,
            }),
          )
        }),
      )
    })
  }

  return {
    start: target => healthChecked(start)(target),
    starting,
  }
}
