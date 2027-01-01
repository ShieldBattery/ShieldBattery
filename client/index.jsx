import { enableArrayMethods, enableMapSet } from 'immer'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { resolveTranslationLanguage } from '../common/i18n'
import { TypedIpcRenderer } from '../common/ipc'
import { App } from './app'
import { audioManager } from './audio/audio-manager'
import { bootstrapSession, getCurrentSession } from './auth/action-creators'
import { isSessionAnswer, restoreSessionInBackground } from './auth/session-restore'
import createStore from './create-store'
import { registerDispatch } from './dispatch-registry'
import './dom/window-focus'
import i18n, { getStartupLanguage, initI18next, rememberLanguage } from './i18n/i18next'
import log from './logging/logger'
import { installHistoryEntryKeys } from './navigation/history-entry-key'
import { fetchJson } from './network/fetch'
import { describeFetchError } from './network/fetch-errors'
import registerSocketHandlers from './network/socket-handlers'
import { setServerConfig } from './server-config-storage'

const isDev = import.meta.env.DEV

// eslint-disable-next-line eslint-core/camelcase
window.__webpack_nonce__ = window.SB_CSP_NONCE

enableArrayMethods()
enableMapSet()
installHistoryEntryKeys()

window.addEventListener('error', event => {
  const messageText = event.error?.message ?? event.message
  if (messageText === 'ResizeObserver loop limit exceeded') {
    // NOTE(tec27): This error is not really an error and is something that unavoidably happens
    // with ResizeObservers in Chromium sometimes, *shrug*
    return
  }
  log.error(`JavaScript error in Renderer: ${messageText}\nStack: ${event.error?.stack}`)
})
window.addEventListener('unhandledrejection', event => {
  log.warning(
    `Unhandled rejection in Renderer: ${event.reason?.message}\n${
      event.reason?.stack ?? event.reason
    }`,
  )
})

if (isDev) {
  // The panel library behind jotai-devtools injects a `<style>` for its drag cursor without a
  // nonce, which our style-src blocks. It appends the element empty and fills it afterwards, so the
  // violation names an empty-content hash and points at whoever appended it rather than at the
  // library.
  //
  // Every un-nonced style gets one, rather than identifying the source from the call stack: a dev
  // server that pre-bundles dependencies puts the package inside a bundled chunk, so the stack
  // names the chunk and matching on a package name silently stops working.
  const headAppendChild = document.head.appendChild.bind(document.head)
  document.head.appendChild = elem => {
    if (elem.tagName === 'STYLE' && !elem.getAttribute('nonce')) {
      elem.setAttribute('nonce', window.SB_CSP_NONCE)
    }
    return headAppendChild(elem)
  }
  // Remove annoying log
  const consoleWarn = console.warn.bind(console)
  console.warn = (...args) => {
    if (args.length > 0) {
      const firstArg = args[0]
      if (
        typeof firstArg === 'string' &&
        firstArg.startsWith('[jotai-devtools]: automatic tree-shaking')
      ) {
        return
      }
    }

    consoleWarn(...args)
  }
}

/**
 * How long startup waits for the server config and for the current session. Nothing is rendered
 * until both settle, so a request that stalls without failing must not hold them open.
 *
 * The config gets less time because giving up on it is cheap: the last one received is usually
 * still stored. Giving up on the session shows the user as logged out until a background retry
 * succeeds, so it gets as long as a slow connection or a busy server could reasonably need.
 */
const CONFIG_TIMEOUT_MS = 10_000
const SESSION_TIMEOUT_MS = 30_000

const rootElemPromise = new Promise((resolve, reject) => {
  const elem = document.getElementById('app')
  if (elem) {
    resolve(elem)
    return
  }

  document.addEventListener('DOMContentLoaded', e => {
    const elem = document.getElementById('app')
    if (elem) {
      resolve(elem)
    } else {
      reject(new Error('app element could not be found'))
    }
  })
})

audioManager.initialize()

rootElemPromise
  .then(async elem => {
    // Loaded here rather than at module scope so the import can be dynamic: the bundler drops it
    // from builds where this branch is statically false, which is every non-Electron build.
    let ReduxDevTools
    if (IS_ELECTRON && import.meta.env.DEV) {
      ReduxDevTools = (await import('./debug/redux-devtools')).DevTools
    }

    const reduxStore = createStore(ReduxDevTools)
    if (import.meta.env.DEV) {
      // Expose these for dev verification tooling (CDP-driven assertions on app state, and
      // querying the debug-only state of a running game process); compiled out of production
      // bundles.
      window.__sbReduxStore = reduxStore
      window.__sbDebugGame = {
        queryGameState: gameId =>
          new TypedIpcRenderer().invoke('activeGameDebugQueryState', gameId),
        forceUnsyncedLeave: (gameId, slot) =>
          new TypedIpcRenderer().invoke('activeGameForceUnsyncedLeave', gameId, slot),
        forceDesync: gameId => new TypedIpcRenderer().invoke('activeGameForceDesync', gameId),
        crash: (gameId, kind) =>
          new TypedIpcRenderer().invoke('activeGameDebugCrash', gameId, kind),
        sendChat: (gameId, text) =>
          new TypedIpcRenderer().invoke('activeGameSendChat', gameId, text),
        requestDrop: (gameId, slot) =>
          new TypedIpcRenderer().invoke('activeGameRequestDrop', gameId, slot),
        toggleNetStats: gameId => new TypedIpcRenderer().invoke('activeGameToggleNetStats', gameId),
        setRollback: (gameId, depth, delays = {}) =>
          new TypedIpcRenderer().invoke('activeGameSetRollback', gameId, depth, delays),
        forceQuit: gameId => new TypedIpcRenderer().invoke('activeGameForceQuit', gameId),
        screenshot: gameId => new TypedIpcRenderer().invoke('activeGameDebugScreenshot', gameId),
        input: (gameId, events) =>
          new TypedIpcRenderer().invoke('activeGameDebugInput', gameId, events),
        pressKey: (gameId, vkey) =>
          new TypedIpcRenderer().invoke('activeGameDebugInput', gameId, [
            { type: 'key', vkey, down: true },
            { type: 'wait', ms: 30 },
            { type: 'key', vkey, down: false },
          ]),
        click: (gameId, x, y, button = 'left') =>
          new TypedIpcRenderer().invoke('activeGameDebugInput', gameId, [
            { type: 'mouseButton', x, y, button, down: true },
            { type: 'wait', ms: 50 },
            { type: 'mouseButton', x, y, button, down: false },
          ]),
        sandbox: (gameId, action) =>
          new TypedIpcRenderer().invoke('activeGameDebugSandbox', gameId, action),
      }
    }
    registerDispatch(reduxStore.dispatch)
    await registerSocketHandlers()

    let action
    let configPromise
    let sessionPromise

    if (!window._sbInitData) {
      configPromise = fetchJson('/config', { signal: AbortSignal.timeout(CONFIG_TIMEOUT_MS) })
    } else {
      configPromise = Promise.resolve(window._sbInitData.serverConfig)
    }

    // TODO(tec27): Could use a service worker to add the auth header to non-fetch requests to get
    // this working + avoid the extra request for logged out users
    if (!window._sbInitData?.session) {
      sessionPromise = new Promise((resolve, reject) => {
        action = getCurrentSession(
          { locale: getStartupLanguage() },
          {
            signal: AbortSignal.timeout(SESSION_TIMEOUT_MS),
            // Without this a timeout would call neither callback, and this promise would never
            // settle.
            callbackOnAbort: true,
            onSuccess: () => resolve(),
            onError: err => reject(err),
          },
        )
      })
    } else {
      sessionPromise = Promise.resolve()
      action = bootstrapSession(window._sbInitData.session)
    }

    reduxStore.dispatch(action)

    try {
      const config = await configPromise
      setServerConfig(config)
    } catch (err) {
      // Ignoring the error here shouldn't be that big of a deal since the config is usually cached
      // in the client's local storage anyway. But also, most config properties should have some
      // default values to fall back on to ensure things don't break.
      log.warning(`An error when retrieving the server config: ${err?.stack ?? err}`)
    }

    i18n.on('failedLoading', (language, namespace, message) => {
      log.warning(`Failed to load the ${language} ${namespace} translations: ${message}`)
    })
    const i18nextPromise = initI18next()

    try {
      await sessionPromise
    } catch (err) {
      // An answer from the server usually just means we don't have a current session
      // TODO(tec27): Probably we should handle some error codes here specifically
      if (!isSessionAnswer(err)) {
        log.warning(`Couldn't retrieve the current session: ${describeFetchError(err)}`)
        reduxStore.dispatch(restoreSessionInBackground({ locale: getStartupLanguage() }))
      }
    }

    try {
      await i18nextPromise
      let locale
      reduxStore.dispatch((_, getState) => {
        const {
          auth: { self },
        } = getState()
        locale = self?.user?.locale
      })

      if (locale) {
        const language = resolveTranslationLanguage(locale)
        rememberLanguage(language)
        await i18n.changeLanguage(language)
      }
    } catch (err) {
      log.error(`Error initializing i18next: ${err?.stack ?? err}`)
    }

    return { elem, reduxStore }
  })
  .then(({ elem, reduxStore }) => {
    const root = createRoot(elem)
    root.render(
      <StrictMode>
        <App reduxStore={reduxStore} />
      </StrictMode>,
    )

    // The main process holds back startup-sensitive events (e.g. replay files passed as launch
    // args) until this, since anything it sends before our IPC listeners exist is dropped.
    new TypedIpcRenderer().send('rendererReady')
  })
