import { useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { useRoute } from 'wouter'
import { MapCatalogTab, urlForMapCatalog } from '../../common/map-url'
import { CampaignInfoJson } from '../../common/sandbox/campaign-api'
import { ScenarioVisibility } from '../../common/sandbox/scenario-api'
import {
  ALL_SCENARIOS_TAB_PAGES,
  ScenariosTabPage,
  urlForCampaign,
  urlForScenariosTab,
} from '../../common/sandbox/scenario-url'
import { useSelfUser } from '../auth/auth-utils'
import { openDialog } from '../dialogs/action-creators'
import { DialogType } from '../dialogs/dialog-type'
import { CatalogSearchInput } from '../maps/map-catalog'
import { OutlinedButton } from '../material/button'
import { useLocationSearchParam } from '../navigation/router-hooks'
import { push } from '../navigation/routing'
import { useAppDispatch } from '../redux-hooks'
import { bodyMedium, titleLarge, titleSmall } from '../styles/typography'
import { recordCampaignPlay } from './campaign-actions'
import { CampaignList, useCampaignList } from './campaign-lists'
import { CampaignGrid, CampaignRail, CampaignRecentCard } from './campaign-tile'
import {
  hasScenarioFilters,
  ScenarioFilters,
  ScenarioGrid,
  ScenarioRail,
  ScenarioSection,
  ShowAllButton,
  useScenarioFilterParams,
} from './scenario-browse'
import { ScenarioLauncher, useScenarioLauncher } from './scenario-launch'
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
  const selfUser = useSelfUser()
  const playedCampaigns = useCampaignList({ played: true }, !selfUser)
  const officialCampaigns = useCampaignList({ visibility: ScenarioVisibility.Official })
  const publicCampaigns = useCampaignList({ visibility: ScenarioVisibility.Public })
  const yourCampaigns = useCampaignList({ mine: true }, !selfUser)
  const recentCampaigns = (playedCampaigns.campaigns ?? [])
    .filter(c => c.progress && c.progress.total > 0 && c.progress.done < c.progress.total)
    .slice(0, CONTINUE_COUNT)
  const recent = played.scenarios?.slice(0, CONTINUE_COUNT - recentCampaigns.length) ?? []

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

      {recent.length || recentCampaigns.length ? (
        <ScenarioSection
          title={t('scenarios.tab.continue', 'Continue where you left off')}
          testName='scenarios-continue'>
          <RecentGridContainer>
            <RecentGrid>
              {recentCampaigns.map(c => (
                <RecentCampaign key={c.id} campaign={c} launcher={launcher} />
              ))}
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

      {officialCampaigns.campaigns?.length ? (
        <ScenarioSection
          title={t('campaigns.tab.official', 'Official campaigns')}
          subtitle={t(
            'campaigns.tab.officialSubtitle',
            'Series of scenarios to play in order, picked by staff',
          )}
          action={
            <ShowAllButton onClick={() => push(urlForScenariosTab(ScenariosTabPage.Campaigns))} />
          }
          testName='campaigns-official'>
          <CampaignRail list={officialCampaigns} emptyText='' />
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
        {publicCampaigns.campaigns?.length ? (
          <SubSection data-test='campaigns-public'>
            <SubSectionHeader>
              <SubSectionTitle>{t('campaigns.tab.publicCampaigns', 'Campaigns')}</SubSectionTitle>
              <ShowAllButton onClick={() => push(urlForScenariosTab(ScenariosTabPage.Campaigns))} />
            </SubSectionHeader>
            <CampaignRail list={publicCampaigns} emptyText='' />
          </SubSection>
        ) : null}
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
        {selfUser ? <YourCampaigns list={yourCampaigns} rail={true} /> : null}
      </ScenarioSection>
    </Root>
  )
}

const SubSection = styled.div`
  padding-top: 8px;

  display: flex;
  flex-direction: column;
  gap: 8px;
`

const SubSectionHeader = styled.div`
  min-height: 40px;

  display: flex;
  align-items: center;
  gap: 16px;
`

const SubSectionTitle = styled.h3`
  ${titleSmall};
  flex: 1 1 auto;
  margin: 0;
  color: var(--theme-on-surface);
`

/** The viewer's campaigns under their scenarios, with the way to start a new one. */
function YourCampaigns({ list, rail }: { list: CampaignList; rail: boolean }) {
  const { t } = useTranslation()
  const dispatch = useAppDispatch()
  const onNew = () =>
    dispatch(
      openDialog({
        type: DialogType.CampaignCreate,
        initData: { onCreated: c => push(urlForCampaign(c.id, c.name)) },
      }),
    )
  const emptyText = t(
    'campaigns.tab.yoursEmpty',
    'Put scenarios in an order to play them as a campaign, for yourself or for others.',
  )
  return (
    <SubSection data-test='campaigns-yours'>
      <SubSectionHeader>
        <SubSectionTitle>{t('campaigns.tab.yours', 'Your campaigns')}</SubSectionTitle>
        <OutlinedButton
          label={t('campaigns.tab.new', 'New campaign')}
          iconStart='add'
          testName='campaign-new'
          onClick={onNew}
        />
      </SubSectionHeader>
      {rail ? (
        <CampaignRail list={list} showVisibility={true} emptyText={emptyText} />
      ) : (
        <CampaignGrid list={list} showVisibility={true} emptyText={emptyText} quietEmpty={true} />
      )}
    </SubSection>
  )
}

/** A campaign the viewer is part way through, on the front page's Continue section. */
function RecentCampaign({
  campaign,
  launcher,
}: {
  campaign: CampaignInfoJson
  launcher: ScenarioLauncher
}) {
  const dispatch = useAppDispatch()
  const nextId = campaign.progress?.nextScenarioId
  const onPlayNext =
    IS_ELECTRON && nextId
      ? () => {
          launcher.open(nextId, 'play')
          dispatch(recordCampaignPlay(campaign.id, { onSuccess: () => {}, onError: () => {} }))
        }
      : undefined
  return (
    <CampaignRecentCard
      campaign={campaign}
      onPlayNext={onPlayNext}
      playBlockedReason={launcher.blockedReason}
      opening={!!nextId && launcher.opening?.id === nextId}
    />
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

function YourCampaignsList() {
  const list = useCampaignList({ mine: true })
  return <YourCampaigns list={list} rail={false} />
}

const ListHeader = styled.div`
  display: flex;
  align-items: center;
  gap: 16px;
`

/** One of the tab's whole lists, with a way back to its front page. */
function ScenarioListPage({ page }: { page: ScenariosTabPage }) {
  return page === ScenariosTabPage.Campaigns ? (
    <CampaignListPage />
  ) : (
    <ScenarioOnlyListPage page={page} />
  )
}

const SearchSlot = styled.div`
  width: min(100%, 360px);
`

/** Every listed campaign, official ones first, searched by name. */
function CampaignListPage() {
  const { t } = useTranslation()
  const [q, setQ] = useLocationSearchParam('q')
  const list = useCampaignList({ q: q.trim() || undefined })
  return (
    <Root>
      <ListHeader>
        <OutlinedButton
          label={t('scenarios.tab.title', 'Scenarios')}
          iconStart='arrow_back'
          onClick={() => push(urlForScenariosTab())}
        />
        <PageTitle>{t('campaigns.tab.all', 'Campaigns')}</PageTitle>
      </ListHeader>
      <SearchSlot>
        <CatalogSearchInput
          value={q}
          label={t('campaigns.tab.search', 'Search campaigns')}
          maxLength={100}
          onChange={setQ}
        />
      </SearchSlot>
      <CampaignGrid
        list={list}
        emptyText={
          q.trim()
            ? t('campaigns.tab.noMatches', 'No campaigns match your search.')
            : t('campaigns.tab.empty', 'There are no public campaigns yet.')
        }
      />
    </Root>
  )
}

function ScenarioOnlyListPage({
  page,
}: {
  page: Exclude<ScenariosTabPage, ScenariosTabPage.Campaigns>
}) {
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
        <>
          <ScenarioGrid list={list} showVisibility={true} {...yoursEmpty(t)} />
          <YourCampaignsList />
        </>
      ) : (
        <ScenarioGrid list={list} emptyText={emptyText} />
      )}
    </Root>
  )
}
