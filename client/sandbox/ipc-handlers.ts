import swallowNonBuiltins from '../../common/async/swallow-non-builtins'
import { TypedIpcRenderer } from '../../common/ipc'
import { dispatch } from '../dispatch-registry'
import i18n from '../i18n/i18next'
import logger from '../logging/logger'
import { onMapMeasuring } from '../maps/map-mining'
import { externalShowSnackbar } from '../snackbars/snackbar-controller-registry'
import { LocalDemoMapError } from './local-demo-map'
import { askMiningRatesServer } from './mining-rates-server'
import { restartLocalSandboxGame } from './restart-local-sandbox'
import { sandboxStartFailure, sandboxStartFailureText } from './use-start-sandbox'

export default function ({ ipcRenderer }: { ipcRenderer: TypedIpcRenderer }) {
  ipcRenderer.on('activeGameSandboxRestart', (_event, gameId, mapPath, request) => {
    dispatch(
      restartLocalSandboxGame(gameId, mapPath, request, {
        onSuccess: () => {},
        onError: err => {
          if (err instanceof LocalDemoMapError) {
            // The game is still running, and asks again after the next save
            logger.warning(`Not restarting game ${gameId}: ${err.message}`)
            return
          }
          const failure = sandboxStartFailure(err, mapPath)
          if (failure) {
            externalShowSnackbar(sandboxStartFailureText(failure, i18n.t))
          }
        },
      }),
    )
  })
  ipcRenderer.on('miningRatesMeasuring', (_event, hash, measuring) =>
    onMapMeasuring(hash, measuring),
  )
  ipcRenderer.on('miningRatesRequest', (_event, id, request) => {
    askMiningRatesServer(request)
      .then(answer => ipcRenderer.send('miningRatesAnswer', id, answer))
      .catch(swallowNonBuiltins)
  })
}
