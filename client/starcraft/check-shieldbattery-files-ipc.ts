import swallowNonBuiltins from '../../common/async/swallow-non-builtins'
import { TypedIpcRenderer } from '../../common/ipc'
import { ShieldBatteryFile } from '../../common/shieldbattery-file'
import { jotaiStore } from '../jotai-store'
import { gameConnectionAvailable, shieldBatteryFilesState } from './health-state'

const ipcRenderer = new TypedIpcRenderer()

/** Refreshes the ShieldBattery health state: the installed files and the game connection. */
export function checkShieldBatteryFiles() {
  ipcRenderer
    .invoke('shieldbatteryCheckFiles')
    ?.then(fileResults => {
      const filesMap = new Map(fileResults)
      jotaiStore.set(shieldBatteryFilesState, {
        init: filesMap.get(ShieldBatteryFile.Init) ?? false,
        main: filesMap.get(ShieldBatteryFile.Main) ?? false,
        init64: filesMap.get(ShieldBatteryFile.Init64) ?? false,
        main64: filesMap.get(ShieldBatteryFile.Main64) ?? false,
      })
    })
    .catch(swallowNonBuiltins)
  ipcRenderer
    .invoke('shieldbatteryCheckGameConnection')
    ?.then(available => {
      jotaiStore.set(gameConnectionAvailable, available)
    })
    .catch(swallowNonBuiltins)
}
