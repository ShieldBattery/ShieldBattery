import { Provider as JotaiProvider } from 'jotai'
import { AnimatePresence, LazyMotion, MotionConfig, Transition } from 'motion/react'
import * as m from 'motion/react-m'
import * as React from 'react'
import { Suspense, useEffect, useLayoutEffect, useMemo, useState } from 'react'
import { Provider as ReduxProvider } from 'react-redux'
import { Store } from 'redux'
import styled, { StyleSheetManager } from 'styled-components'
import { Provider as UrqlProvider } from 'urql'
import { Route, Router, Switch } from 'wouter'
import { ActiveGameBlockSync } from './active-game/active-game-block-sync'
import { ActiveGameReportFiler } from './active-game/active-game-report-filer'
import { AppRoutes } from './app-routes'
import { revokeSession } from './auth/action-creators'
import { useSelfUser } from './auth/auth-utils'
import { RestrictionClearer } from './auth/restriction-clearer'
import './dom/window-focus'
import { ConnectedDialogOverlay } from './dialogs/connected-dialog-overlay'
import { DiscordActivityFirstRunPrompt } from './discord/discord-activity-prompt'
import { DiscordActivitySync } from './discord/discord-activity-sync'
import { UpdateOverlay, UpdateOverlayErrorBoundary } from './download/update-overlay'
import { FileDropZoneProvider } from './file-browser/file-drop-zone'
import { GameplayActivityWidget } from './gameplay-activity/gameplay-activity-widget'
import { jotaiStore } from './jotai-store'
import { KeyListenerBoundary } from './keyboard/key-listener'
import { logger } from './logging/logger'
import { MainLayout, MainLayoutContent, MainLayoutLoadingDotsArea } from './main-layout'
import { AcceptMatchCountdownSounds } from './matchmaking/accept-match-sounds'
import { DraftScreenOverlay } from './matchmaking/draft-screen-overlay'
import { PostGameScreenOverlay } from './matchmaking/post-game-screen-overlay'
import { zIndexSettings } from './material/zindex'
import { UnreadTraySync } from './messaging/unread-tray-sync'
import { NavigationTrapProvider } from './navigation/navigation-trap'
import { UNAUTHORIZED_EMITTER } from './network/fetch'
import { createGraphqlClient } from './network/graphql-client'
import { SiteSocketManager } from './network/site-socket-manager'
import { LoadingDotsArea } from './progress/dots'
import { useAppDispatch, useAppSelector } from './redux-hooks'
import { RootErrorBoundary } from './root-error-boundary'
import { RootState } from './root-reducer'
import { getServerConfig } from './server-config-storage'
import { useIsSettingsOpen } from './settings/action-creators'
import { GameDefaultsFirstRunPrompt } from './settings/game/game-defaults-first-run-prompt'
import { SnackbarOverlay } from './snackbars/snackbar-overlay'
import GlobalStyle from './styles/global'
import ResetStyle from './styles/reset'
import { SystemBarErrorBoundary, SystemBarPlaceholder } from './system-bar/system-bar-placeholder'
import { WindowControls } from './system-bar/window-controls'

const IS_PRODUCTION = import.meta.env.PROD

const JotaiDevTools = import.meta.env.PROD
  ? undefined
  : React.lazy(() => import('./debug/jotai-devtools').then(m => ({ default: m.JotaiDevTools })))

const ReduxDevToolsContainer =
  IS_ELECTRON && import.meta.env.DEV
    ? React.lazy(() => import('./debug/redux-devtools'))
    : undefined

const DevComponent = import.meta.env.PROD ? () => null : React.lazy(() => import('./dev'))

function LoadableDev() {
  return (
    <React.Suspense fallback={<LoadingDotsArea />}>
      <DevComponent />
    </React.Suspense>
  )
}

const LoadableSystemBar = React.lazy(async () => ({
  default: (await import('./system-bar/system-bar')).SystemBar,
}))

function RedirectOnUnauthorized() {
  const dispatch = useAppDispatch()

  useEffect(() => {
    const handler = (url: string) => {
      logger.debug(`Got 401 Unauthorized response for: ${url}, removing active user session`)
      dispatch(revokeSession())
    }

    UNAUTHORIZED_EMITTER.on('unauthorized', handler)

    return () => {
      UNAUTHORIZED_EMITTER.removeListener('unauthorized', handler)
    }
  }, [dispatch])

  return null
}

/**
 * Returns the current GraphQL client, recreating it if the current user changes. This ensures that
 * any user-specific data in the caches is cleared out.
 */
function useUserSpecificGraphqlClient() {
  const currentUserId = useAppSelector(s => s.auth.self?.user.id)
  const serverConfig = getServerConfig()

  const urqlClient = useMemo(
    () => createGraphqlClient(serverConfig, currentUserId),
    [serverConfig, currentUserId],
  )

  return urqlClient
}

function UserSpecificUrqlProvider({ children }: { children: React.ReactNode }) {
  const graphqlClient = useUserSpecificGraphqlClient()

  return <UrqlProvider value={graphqlClient}>{children}</UrqlProvider>
}

const SettingsLoadingOverlay = styled(m.div)`
  position: fixed;
  top: var(--sb-system-bar-height, 0);
  left: 0;
  right: 0;
  bottom: 0;

  display: flex;
  align-items: center;
  justify-content: center;

  background-color: var(--theme-container-lowest);
  z-index: ${zIndexSettings};
`

/**
 * Renders the settings screens, deferring the load of their code until the first time they're
 * opened. While the code is being fetched, shows an overlay styled to match the settings
 * container so opening settings gives immediate feedback even on slow connections; the overlay
 * cross-fades with the real settings once they arrive. Stays mounted after loading so the close
 * animation can play.
 */
function LazyConnectedSettings() {
  const isOpen = useIsSettingsOpen()
  const [SettingsComponent, setSettingsComponent] = useState<React.ComponentType>()

  useEffect(() => {
    if (isOpen && !SettingsComponent) {
      import('./settings/settings').then(
        module => setSettingsComponent(() => module.ConnectedSettings),
        (err: Error) => {
          // Leaving SettingsComponent unset means closing and reopening settings will retry the
          // load (webpack retries failed chunk requests on the next import() call)
          logger.error(`Failed to load settings: ${err?.stack ?? err}`)
        },
      )
    }
  }, [isOpen, SettingsComponent])

  return (
    <>
      <AnimatePresence>
        {isOpen && !SettingsComponent ? (
          <SettingsLoadingOverlay
            key='settings-loading'
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ type: 'spring', duration: 0.3, bounce: 0 }}>
            <LoadingDotsArea />
          </SettingsLoadingOverlay>
        ) : null}
      </AnimatePresence>
      {SettingsComponent ? <SettingsComponent /> : null}
    </>
  )
}

const loadMotionFeatures = () => import('./motion-features').then(m => m.domMax)

const DEFAULT_MOTION_CONFIG: Transition = {
  default: { type: 'spring', duration: 0.4, bounce: 0.5 },
  opacity: { type: 'spring', duration: 0.3, bounce: 0 },
}

export interface AppProps {
  reduxStore: Store<RootState>
}

export function App({ reduxStore }: AppProps) {
  return (
    <RootErrorBoundary isVeryTopLevel={true}>
      <JotaiProvider store={jotaiStore}>
        <ReduxProvider store={reduxStore}>
          <UserSpecificUrqlProvider>
            <Suspense fallback={<LoadingDotsArea />}>
              <InnerApp />
              {ReduxDevToolsContainer ? <ReduxDevToolsContainer /> : null}
              {JotaiDevTools ? <JotaiDevTools /> : null}
            </Suspense>
          </UserSpecificUrqlProvider>
        </ReduxProvider>
      </JotaiProvider>
    </RootErrorBoundary>
  )
}

function InnerApp() {
  useLayoutEffect(() => {
    // Calculate the scrollbar width and set it as a CSS variable so other styles can use it. We
    // directly control this on webkit-ish browsers, but Firefox doesn't have a way of directly
    // specifying the scrollbar width so...

    const outer = document.createElement('div')
    outer.style.visibility = 'hidden'
    outer.style.position = 'fixed'
    outer.style.width = '100px'
    outer.style.overflow = 'scroll'
    document.body.appendChild(outer)

    const inner = document.createElement('div')
    inner.style.width = '100%'
    outer.appendChild(inner)
    const scrollbarWidth = outer.offsetWidth - inner.offsetWidth
    document.body.removeChild(outer)

    document.body.style.setProperty('--scrollbar-width', `${scrollbarWidth}px`)
  }, [])

  return (
    <Router>
      <StyleSheetManager enableVendorPrefixes={!IS_ELECTRON}>
        <>
          <ResetStyle />
          <GlobalStyle />
          <KeyListenerBoundary>
            <LazyMotion strict={true} features={loadMotionFeatures}>
              <MotionConfig
                reducedMotion='user'
                nonce={(window as any).SB_CSP_NONCE}
                transition={DEFAULT_MOTION_CONFIG}>
                {IS_ELECTRON ? (
                  <>
                    <WindowControls />
                    <SystemBarErrorBoundary>
                      <React.Suspense fallback={<SystemBarPlaceholder />}>
                        <LoadableSystemBar />
                      </React.Suspense>
                    </SystemBarErrorBoundary>
                  </>
                ) : null}
                <RootErrorBoundary>
                  <NavigationTrapProvider>
                    <FileDropZoneProvider>
                      <SnackbarOverlay>
                        <React.Suspense fallback={<LoadingDotsArea />}>
                          <AppContent />
                        </React.Suspense>
                      </SnackbarOverlay>
                    </FileDropZoneProvider>
                  </NavigationTrapProvider>
                </RootErrorBoundary>
                <UpdateOverlayErrorBoundary>
                  <UpdateOverlay />
                </UpdateOverlayErrorBoundary>
              </MotionConfig>
            </LazyMotion>
          </KeyListenerBoundary>
        </>
      </StyleSheetManager>
    </Router>
  )
}

const AppContent = React.memo(() => {
  return (
    <>
      <RedirectOnUnauthorized />
      <SiteSocketManager />
      <RestrictionClearer />
      <UnreadTraySync />
      <React.Suspense fallback={<LoadingDotsArea />}>
        <Switch>
          {!IS_PRODUCTION ? <Route path='/dev/*?' component={LoadableDev} /> : <></>}
          <Route>
            <MainLayoutRoute />
          </Route>
        </Switch>
      </React.Suspense>
      <GameplayActivityWidget />
      {IS_ELECTRON ? <AcceptMatchCountdownSounds /> : null}
      {IS_ELECTRON ? <ActiveGameBlockSync /> : null}
      {IS_ELECTRON ? <ActiveGameReportFiler /> : null}
      {IS_ELECTRON ? <GameDefaultsFirstRunPrompt /> : null}
      {IS_ELECTRON ? <DiscordActivityFirstRunPrompt /> : null}
      {IS_ELECTRON ? <DiscordActivitySync /> : null}
      <LazyConnectedSettings />
      {/* Mounted before the draft screen so a draft started from it draws on top. */}
      <PostGameScreenOverlay />
      <DraftScreenOverlay />
      <ConnectedDialogOverlay />
    </>
  )
})

function MainLayoutRoute() {
  const selfUser = useSelfUser()

  // NOTE(tec27): The delay on the transition gives the route a second to settle before we show it,
  // this reduces some of the visual layout changes
  return (
    <MainLayout key={selfUser?.id ?? -1}>
      <React.Suspense fallback={<MainLayoutLoadingDotsArea />}>
        <AppRoutes
          container={
            <MainLayoutContent
              data-testid='main-layout-content'
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              transition={{ duration: 0.3, ease: 'linear', delay: 0.1 }}
            />
          }
        />
      </React.Suspense>
    </MainLayout>
  )
}
