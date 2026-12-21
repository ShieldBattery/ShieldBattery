import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { getErrorStack } from '../../common/errors'
import { MAP_DOWNLOAD_FAILED_MESSAGE } from '../../common/games/game-status'
import { SbScenarioId } from '../../common/sandbox/scenario-api'
import { ActiveGameError, ActiveGameQuitError } from '../active-game/wait-for-active-game'
import { redirectToLogin, useSelfUser } from '../auth/auth-utils'
import { openDialog } from '../dialogs/action-creators'
import { DialogType } from '../dialogs/dialog-type'
import logger from '../logging/logger'
import { push } from '../navigation/routing'
import { useAppDispatch, useAppSelector } from '../redux-hooks'
import { isInNonSandboxGame, startSandboxGame } from '../sandbox/action-creators'
import { cacheServerScenario } from '../sandbox/server-scenarios'
import { useSnackbarController } from '../snackbars/snackbar-overlay'
import { healthChecked } from '../starcraft/health-checked'

/**
 * How a scenario is opened: played (paused at its start, to watch or try), played straight in an
 * attempt, or edited.
 */
export type ScenarioOpenMode = 'play' | 'try' | 'edit'

export interface ScenarioLauncher {
  /**
   * Opens the scenario `id` in a sandbox game. Outside the app it offers the download instead, and
   * a logged out viewer is sent to log in.
   */
  open: (id: SbScenarioId, mode: ScenarioOpenMode) => void
  /** The scenario being opened, and how, while its game is starting. */
  opening?: { id: SbScenarioId; mode: ScenarioOpenMode }
  /** Why no scenario can be opened right now, if one can't. */
  blockedReason?: string
}

/**
 * Opens scenarios from the server in sandbox games: each is fetched in the version the viewer plays
 * and written to the app's scenarios folder first, so its game saves and keeps attempts as that
 * scenario of its author's.
 */
export function useScenarioLauncher(): ScenarioLauncher {
  const { t } = useTranslation()
  const dispatch = useAppDispatch()
  const selfUser = useSelfUser()
  const snackbarController = useSnackbarController()
  const inNonSandboxGame = useAppSelector(s => isInNonSandboxGame(s.gameClient))
  const [opening, setOpening] = useState<ScenarioLauncher['opening']>()
  const controllerRef = useRef<AbortController>(undefined)

  useEffect(() => {
    return () => controllerRef.current?.abort()
  }, [])

  const onError = (id: SbScenarioId, err: unknown) => {
    setOpening(undefined)
    if (err instanceof ActiveGameQuitError) {
      // The app quit the game on purpose (e.g. for a game the user takes part in).
      return
    }
    if (err instanceof ActiveGameError && err.launchErrorKind !== undefined) {
      // A dialog of its own explains this failure.
      return
    }
    logger.error(`Error opening scenario [${id}]: ${getErrorStack(err)}`)
    snackbarController.showSnackbar(
      err instanceof ActiveGameError && err.message.includes(MAP_DOWNLOAD_FAILED_MESSAGE)
        ? t('scenarios.open.mapDownloadFailed', "The scenario's map couldn't be downloaded.")
        : t('scenarios.open.failed', "The scenario couldn't be opened."),
    )
  }

  const start = (id: SbScenarioId, mode: ScenarioOpenMode) => {
    controllerRef.current?.abort()
    const controller = new AbortController()
    controllerRef.current = controller
    setOpening({ id, mode })
    cacheServerScenario(id, controller.signal)
      .then(({ scenario, meta }) => {
        if (!meta.map) {
          throw new Error("The scenario's map isn't on the server")
        }
        dispatch(
          startSandboxGame(
            meta.map,
            {
              rules: 'scenario',
              scenario,
              play: mode !== 'edit',
              tryAtOnce: mode === 'try',
              cheats: scenario.cheats,
            },
            {
              signal: controller.signal,
              onSuccess: () => setOpening(undefined),
              onError: err => onError(id, err),
            },
          ),
        )
      })
      .catch(err => {
        if (!controller.signal.aborted) {
          onError(id, err)
        }
      })
  }

  const open = (id: SbScenarioId, mode: ScenarioOpenMode) => {
    if (!IS_ELECTRON) {
      dispatch(openDialog({ type: DialogType.Download }))
    } else if (!selfUser) {
      redirectToLogin(push)
    } else if (!inNonSandboxGame && !opening) {
      healthChecked(() => start(id, mode))()
    }
  }

  return {
    open,
    opening,
    blockedReason:
      IS_ELECTRON && inNonSandboxGame
        ? t('scenarios.open.inGame', "You're in a game. A scenario can open once it's over.")
        : undefined,
  }
}
