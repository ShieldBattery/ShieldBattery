import { TFunction } from 'i18next'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { Redirect, Route, Switch, useRoute } from 'wouter'
import { useRequireLogin } from '../auth/auth-utils'
import { OnlyInApp } from '../download/only-in-app'
import { LobbyBrowser } from '../lobbies/browser/lobby-browser'
import { HostGame } from '../lobbies/create/host-game'
import { FindMatch } from '../matchmaking/find-match'
import { TabItem, TabItemContainer, Tabs } from '../material/tabs'
import { push } from '../navigation/routing'
import { NotConnected } from '../network/not-connected'
import { useStableCallback, useUserLocalStorageValue } from '../react/state-hooks'
import { useAppSelector } from '../redux-hooks'
import { ScenariosTab } from '../scenarios/scenarios-tab'
import { CenteredContentContainer } from '../styles/centered-container'

enum PlayTab {
  Matchmaking = 'matchmaking',
  Lobbies = 'lobbies',
  Scenarios = 'scenarios',
}

const ALL_TABS: ReadonlyArray<PlayTab> = [PlayTab.Matchmaking, PlayTab.Lobbies, PlayTab.Scenarios]

function normalizeTab(tab: PlayTab | string | undefined): PlayTab | undefined {
  switch (tab) {
    case PlayTab.Matchmaking:
    case PlayTab.Lobbies:
    case PlayTab.Scenarios:
      return tab
    default:
      return undefined
  }
}

function tabToLabel(t: TFunction, tab: PlayTab, lobbyCount: number): string {
  switch (tab) {
    case PlayTab.Matchmaking:
      return t('matchmaking.activity.title', 'Matchmaking')
    case PlayTab.Lobbies:
      return t('lobbies.activity.title', {
        defaultValue: 'Lobbies ({{lobbyCount}})',
        lobbyCount,
      })
    case PlayTab.Scenarios:
      return t('scenarios.tab.practice', 'Practice')
    default:
      return tab satisfies never
  }
}

export function PlayRoot() {
  const isRedirecting = useRequireLogin()
  const [routeMatches, routeParams] = useRoute('/play/:tab?/*?')
  if (!routeMatches || isRedirecting) {
    return undefined
  }

  // NOTE(tec27): We use a key to ensure the whole component gets re-rendered if the tab in the URL
  // changes, so that we don't have to call `setActiveTab` in a `useEffect` if the user hits a
  // matchmaking/lobby hotkey while already under `/play/`
  return <RoutedPlayRoot routeParams={routeParams} key={routeParams.tab} />
}

const ContentGrid = styled.div`
  width: 100%;
  height: 100%;
  padding-top: 24px;

  display: grid;
  grid-template-columns: 1fr;
  grid-template-rows: auto 1fr;
`

// NOTE(tec27): Using a container here instead of styling directly because styling it results in
// TS not being able to figure out the generic param, so it doesn't like our tab change handler
const TabsContainer = styled.div`
  display: flex;
  justify-content: center;

  & ${TabItemContainer} {
    min-width: 268px;
  }
`

function RoutedPlayRoot({ routeParams }: { routeParams: { tab?: string } }) {
  const { t } = useTranslation()
  const routeTab = normalizeTab(routeParams.tab)
  const [storedLastActiveTab, setLastActiveTab] =
    useUserLocalStorageValue<PlayTab>('play.lastActiveTab')
  const lastActiveTab = normalizeTab(storedLastActiveTab) ?? PlayTab.Matchmaking
  const [activeTab, setActiveTab] = useState(routeTab ?? lastActiveTab)
  const onTabChange = useStableCallback((tab: PlayTab) => {
    setLastActiveTab(tab)
    setActiveTab(tab)
    push(`/play/${tab}`)
  })
  const lobbyCount = useAppSelector(s => s.lobbyList.count)
  const isConnected = useAppSelector(s => s.network.isConnected)

  useEffect(() => {
    // Handle tab changes that happen only as URL changes
    if (routeTab && routeTab !== lastActiveTab) {
      setLastActiveTab(routeTab)
    }
  }, [routeTab, lastActiveTab, setLastActiveTab])

  // TODO(tec27): Show different content instead of the normal route if searching for a match?
  return (
    <CenteredContentContainer>
      {isConnected ? (
        <ContentGrid data-play-content=''>
          <TabsContainer>
            <Tabs activeTab={activeTab} onChange={onTabChange}>
              {ALL_TABS.map(tab => (
                <TabItem
                  key={tab}
                  value={tab}
                  text={tabToLabel(t, tab, lobbyCount)}
                  testName={`play-tab-${tab}`}
                />
              ))}
            </Tabs>
          </TabsContainer>
          <Switch>
            <Route path='/play/matchmaking/*?' component={Matchmaking} />
            <Route path='/play/lobbies/*?' component={Lobbies} />
            <Route path='/play/scenarios/*?' component={ScenariosTab} />
            <Redirect to={`/play/${activeTab}`} replace={true} />
          </Switch>
        </ContentGrid>
      ) : (
        <NotConnected />
      )}
    </CenteredContentContainer>
  )
}

function Matchmaking() {
  return IS_ELECTRON ? <FindMatch /> : <OnlyInApp />
}

function Lobbies() {
  return (
    <Switch>
      {IS_ELECTRON ? (
        <Route path='/play/lobbies/create'>
          <HostGame
            onNavigateToList={() => {
              push('/play/lobbies')
            }}
          />
        </Route>
      ) : (
        <></>
      )}
      <Route>
        <LobbyBrowser
          onNavigateToCreate={() => {
            push('/play/lobbies/create')
          }}
        />
      </Route>
    </Switch>
  )
}
