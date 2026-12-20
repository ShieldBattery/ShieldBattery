import { TypedIpcRenderer } from '../../common/ipc'
import {
  GetScenarioContentResponse,
  PostScenarioAttemptRequest,
  PostScenarioAttemptResponse,
  UploadScenarioResponse,
} from '../../common/sandbox/scenario-api'
import { apiUrl } from '../../common/urls'
import { dispatch } from '../dispatch-registry'
import logger from '../logging/logger'
import { encodeBodyAsParams, fetchJson } from '../network/fetch'
import { SocketHandlerParams } from '../network/socket-handler'
import {
  ScenarioSyncLocal,
  ScenarioSyncRunner,
  ScenarioSyncServer,
  syncScenarios,
} from './scenario-sync'

/** The scenarios folder of the app, over IPC. */
export function ipcScenarioSyncLocal(ipcRenderer: TypedIpcRenderer): ScenarioSyncLocal {
  const invoke = <T>(result: Promise<T> | undefined): Promise<T> =>
    result ?? Promise.reject(new Error('Not running in the app'))
  return {
    pendingUploads: userId => invoke(ipcRenderer.invoke('sandboxScenarioPendingUploads', userId)),
    read: id => invoke(ipcRenderer.invoke('sandboxScenarioRead', id)),
    uploaded: (id, uploaded) => invoke(ipcRenderer.invoke('sandboxScenarioUploaded', id, uploaded)),
    uploadRefused: (id, refused) =>
      invoke(ipcRenderer.invoke('sandboxScenarioUploadRefused', id, refused)),
    remove: id => invoke(ipcRenderer.invoke('sandboxScenarioDelete', id)),
    cache: (scenario, meta, options) =>
      invoke(ipcRenderer.invoke('sandboxScenarioCache', scenario, meta, options)),
    pendingAttempts: userId => invoke(ipcRenderer.invoke('sandboxScenarioPendingAttempts', userId)),
    attemptsSent: ids => invoke(ipcRenderer.invoke('sandboxScenarioAttemptsSent', ids)),
  }
}

/** The server's scenario API, for the sync. */
export const fetchScenarioSyncServer: ScenarioSyncServer = {
  upload(id, content, fromGameId) {
    const body = new FormData()
    // A multipart file rather than a JSON body: the server's JSON body limit is far below the
    // largest scenario it takes.
    body.append('scenario', new Blob([content], { type: 'application/json' }), `${id}.json`)
    if (fromGameId) {
      body.append('fromGameId', fromGameId)
    }
    return fetchJson<UploadScenarioResponse>(apiUrl`scenarios/${id}`, { method: 'PUT', body })
  },
  content(id) {
    return fetchJson<GetScenarioContentResponse>(apiUrl`scenarios/${id}/content`)
  },
  postAttempt(id, request) {
    return fetchJson<PostScenarioAttemptResponse>(apiUrl`scenarios/${id}/attempts`, {
      method: 'POST',
      body: encodeBodyAsParams<PostScenarioAttemptRequest>(request),
    })
  },
}

let runner: ScenarioSyncRunner | undefined

const syncedListeners = new Set<() => void>()

/**
 * Calls `listener` each time a sync changes the account's scenarios or its progress at them on the
 * server or in the scenarios folder (an upload, a removal, a replacement or attempts sent), so
 * lists and pages showing them can be loaded again. Returns a function that stops calling it.
 */
export function onScenarioSyncChanged(listener: () => void): () => void {
  syncedListeners.add(listener)
  return () => {
    syncedListeners.delete(listener)
  }
}

/**
 * Asks for the scenarios folder to be synced with the server soon, for after something changed
 * that the app doesn't tell of itself (such as a scenario deleted on the server). Does nothing
 * outside the app or while logged out.
 */
export function requestScenarioSync() {
  runner?.request()
}

/**
 * Keeps the logged in account's scenarios on the server: tells the app who is logged in, then
 * syncs the scenarios folder (see {@link syncScenarios}) each time the site socket connects (a
 * login, or coming back online), each time a scenario is saved, renamed or deleted, and each time
 * an attempt is queued. Offline, everything stays queued in the folder until the next connect.
 */
export default function scenarioSyncHandler({ siteSocket, ipcRenderer }: SocketHandlerParams) {
  const local = ipcScenarioSyncLocal(ipcRenderer)
  runner = new ScenarioSyncRunner(
    (userId, skipped) =>
      syncScenarios(userId, local, fetchScenarioSyncServer, logger, skipped).then(report => {
        const { uploaded, refused, removed, replaced, attemptsSent } = report
        if (
          uploaded.length ||
          refused.length ||
          removed.length ||
          replaced.length ||
          attemptsSent
        ) {
          logger.verbose(`Scenario sync: ${JSON.stringify(report)}`)
        }
        if (uploaded.length || removed.length || replaced.length || attemptsSent) {
          for (const listener of syncedListeners) {
            listener()
          }
        }
      }),
    logger,
  )
  const syncRunner = runner

  siteSocket
    .on('connect', () => {
      dispatch((_, getState) => {
        const userId = getState().auth.self?.user.id
        if (userId === undefined) {
          return
        }
        ipcRenderer
          .invoke('sandboxScenarioSetAccount', userId)
          ?.then(() => syncRunner.start(userId))
          .catch(err => logger.error(`Couldn't set the scenarios' account: ${err?.stack ?? err}`))
      })
    })
    .on('disconnect', () => {
      syncRunner.stop()
    })

  ipcRenderer.on('sandboxScenariosChanged', () => syncRunner.request())
  ipcRenderer.on('sandboxScenarioAttemptQueued', () => syncRunner.request())
}
