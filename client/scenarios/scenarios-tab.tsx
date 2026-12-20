import { useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { useRoute } from 'wouter'
import { MapCatalogTab, urlForMapCatalog } from '../../common/map-url'
import { ScenarioVisibility } from '../../common/sandbox/scenario-api'
import {
  ALL_SCENARIOS_TAB_PAGES,
  ScenariosTabPage,
  urlForScenariosTab,
} from '../../common/sandbox/scenario-url'
import { OutlinedButton } from '../material/button'
import { push } from '../navigation/routing'
import { bodyMedium, titleLarge } from '../styles/typography'
import {
  hasScenarioFilters,
  ScenarioFilters,
  ScenarioGrid,
  ScenarioRail,
  ScenarioSection,
  ShowAllButton,
  useScenarioFilterParams,
} from './scenario-browse'
import { useScenarioLauncher } from './scenario-launch'
import { useScenarioList } from './scenario-lists'
import { ScenarioRecentCard } from './scenario-tile'

/** How many scenarios the viewer played lately the front page offers to carry on with. */
const CONTINUE_COUNT = 6

const Root = styled.div`
  padding-block: 16px 48px;

  display: flex;
  flex-direction: column;
  gap: 32px;
`

const Header = styled.div`
  display: flex;
  align-items: center;
  gap: 16px;
`

const TitleBlock = styled.div`
  flex: 1 1 auto;
  min-width: 0;

  display: flex;
  flex-direction: column;
  gap: 2px;
`

const PageTitle = styled.h1`
  ${titleLarge};
  margin: 0;
`

const Subtitle = styled.div`
  ${bodyMedium};
  color: var(--theme-on-surface-variant);
`

const RecentGridContainer = styled.div`
  container-type: inline-size;
`

const RecentGrid = styled.ol`
  margin: 0;
  padding: 0;
  list-style: none;

  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;

  @container (width < 760px) {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  @container (width < 440px) {
    grid-template-columns: minmax(0, 1fr);
  }
`

/**
 * The Scenarios tab of the Play page: its front page at `/play/scenarios`, and the full lists
 * (official, public, the viewer's own) at the pages below it.
 */
export function ScenariosTab() {
  const [, params] = useRoute<{ page?: string }>('/play/scenarios/:page?/*?')
  const page = ALL_SCENARIOS_TAB_PAGES.find(p => p === params?.page)
  return page ? <ScenarioListPage key={page} page={page} /> : <ScenariosHome />
}

/**
 * The front page: the scenarios the viewer played lately to carry on with, then official
 * scenarios, players' public ones and the viewer's own, each section leading to its whole list.
 */
function ScenariosHome() {
  const { t } = useTranslation()
  const launcher = useScenarioLauncher()
  const played = useScenarioList({ played: true })
  const official = useScenarioList({ visibility: ScenarioVisibility.Official })
  const publicList = useScenarioList({ visibility: ScenarioVisibility.Public })
  const yours = useScenarioList({ mine: true })
  const recent = played.scenarios?.slice(0, CONTINUE_COUNT) ?? []

  return (
    <Root>
      <Header>
        <TitleBlock>
          <PageTitle>{t('scenarios.tab.title', 'Scenarios')}</PageTitle>
          <Subtitle>
            {t(
              'scenarios.tab.subtitle',
              'Positions to practise from, set up by staff and players. Play one to try it, ' +
                'or copy one to make it your own.',
            )}
          </Subtitle>
        </TitleBlock>
      </Header>

      {recent.length ? (
        <ScenarioSection
          title={t('scenarios.tab.continue', 'Continue where you left off')}
          testName='scenarios-continue'>
          <RecentGridContainer>
            <RecentGrid>
              {recent.map(s => (
                <ScenarioRecentCard
                  key={s.id}
                  scenario={s}
                  progress={played.progress.filter(p => p.scenarioId === s.id)}
                  launcher={launcher}
                />
              ))}
            </RecentGrid>
          </RecentGridContainer>
        </ScenarioSection>
      ) : null}

      <ScenarioSection
        title={t('scenarios.tab.official', 'Official scenarios')}
        subtitle={t('scenarios.tab.officialSubtitle', 'Picked by staff')}
        action={
          official.scenarios?.length ? (
            <ShowAllButton onClick={() => push(urlForScenariosTab(ScenariosTabPage.Official))} />
          ) : undefined
        }
        testName='scenarios-official'>
        <ScenarioRail
          list={official}
          emptyText={t('scenarios.tab.officialEmpty', 'There are no official scenarios yet.')}
        />
      </ScenarioSection>

      <ScenarioSection
        title={t('scenarios.tab.public', 'From players')}
        subtitle={t(
          'scenarios.tab.publicSubtitle',
          'Scenarios players made public. Search them by map, race and matchup.',
        )}
        action={
          publicList.scenarios?.length ? (
            <ShowAllButton onClick={() => push(urlForScenariosTab(ScenariosTabPage.Public))} />
          ) : undefined
        }
        testName='scenarios-public'>
        <ScenarioRail
          list={publicList}
          emptyText={t('scenarios.tab.publicEmpty', 'No player has made a scenario public yet.')}
        />
      </ScenarioSection>

      <ScenarioSection
        title={t('scenarios.tab.yours', 'Your scenarios')}
        action={
          yours.scenarios?.length ? (
            <ShowAllButton onClick={() => push(urlForScenariosTab(ScenariosTabPage.Yours))} />
          ) : undefined
        }
        testName='scenarios-yours'>
        <ScenarioRail list={yours} showVisibility={true} {...yoursEmpty(t)} />
      </ScenarioSection>
    </Root>
  )
}

/** What a list of the viewer's own scenarios says while it's empty, and the way to make one. */
function yoursEmpty(t: ReturnType<typeof useTranslation>['t']) {
  return {
    emptyText: t(
      'scenarios.tab.yoursEmpty',
      'Scenarios you save in a sandbox game, and copies you make, show up here. ' +
        "Start one from a map's Scenarios page.",
    ),
    emptyAction: (
      <OutlinedButton
        label={t('scenarios.tab.browseMaps', 'Browse maps')}
        iconStart='map'
        onClick={() => push(urlForMapCatalog(MapCatalogTab.Discover))}
      />
    ),
  }
}

const ListHeader = styled.div`
  display: flex;
  align-items: center;
  gap: 16px;
`

/** One of the tab's whole lists, with a way back to its front page. */
function ScenarioListPage({ page }: { page: ScenariosTabPage }) {
  const { t } = useTranslation()
  const filters = useScenarioFilterParams()
  const filtered = page !== ScenariosTabPage.Yours
  const list = useScenarioList(
    page === ScenariosTabPage.Yours
      ? { mine: true }
      : {
          ...filters,
          visibility:
            page === ScenariosTabPage.Official
              ? ScenarioVisibility.Official
              : ScenarioVisibility.Public,
        },
  )

  let title: string
  let emptyText: string
  switch (page) {
    case ScenariosTabPage.Official:
      title = t('scenarios.tab.official', 'Official scenarios')
      emptyText = t('scenarios.tab.officialEmpty', 'There are no official scenarios yet.')
      break
    case ScenariosTabPage.Public:
      title = t('scenarios.tab.public', 'From players')
      emptyText = t('scenarios.tab.publicEmpty', 'No player has made a scenario public yet.')
      break
    case ScenariosTabPage.Yours:
      title = t('scenarios.tab.yours', 'Your scenarios')
      emptyText = ''
      break
    default:
      return page satisfies never
  }
  if (filtered && hasScenarioFilters(filters)) {
    emptyText = t('scenarios.tab.noMatches', 'No scenarios match these filters.')
  }

  return (
    <Root>
      <ListHeader>
        <OutlinedButton
          label={t('scenarios.tab.title', 'Scenarios')}
          iconStart='arrow_back'
          onClick={() => push(urlForScenariosTab())}
        />
        <PageTitle>{title}</PageTitle>
      </ListHeader>
      {filtered ? <ScenarioFilters /> : null}
      {page === ScenariosTabPage.Yours ? (
        <ScenarioGrid list={list} showVisibility={true} {...yoursEmpty(t)} />
      ) : (
        <ScenarioGrid list={list} emptyText={emptyText} />
      )}
    </Root>
  )
}
