import { useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { ScenarioVisibility } from '../../common/sandbox/scenario-api'
import { useSelfUser } from '../auth/auth-utils'
import { useOpenNewScenario } from '../maps/map-host-action'
import { FilledButton, OutlinedButton } from '../material/button'
import { push } from '../navigation/routing'
import { bodyMedium, singleLine, titleLarge } from '../styles/typography'
import { ScenarioGrid, ScenarioSection } from './scenario-browse'
import { useScenarioList } from './scenario-lists'

const Root = styled.div`
  padding-block: 16px 48px;

  display: flex;
  flex-direction: column;
  gap: 32px;
`

const Header = styled.div`
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 16px;
`

const TitleRow = styled.div`
  width: 100%;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 16px;
`

const TitleBlock = styled.div`
  flex: 1 1 240px;
  min-width: 0;

  display: flex;
  flex-direction: column;
  gap: 2px;
`

const Title = styled.h1`
  ${titleLarge};
  ${singleLine};
  margin: 0;
`

const Subtitle = styled.div`
  ${bodyMedium};
  color: var(--theme-on-surface-variant);
`

/**
 * The Scenarios sub-page of a map's page: the official scenarios on the map, then players' public
 * ones and the viewer's own, and the way to make a new one on it.
 */
export function MapScenariosPage({
  familyId,
  mapName,
  backUrl,
  newScenarioUrl,
}: {
  /** The map family's ID, which covers every file of the map. */
  familyId: string
  /** The map's name, with color codes already removed. */
  mapName: string
  /** The URL of the map's page, which the back button leads to. */
  backUrl: string
  /** The URL of the page that sets up a new scenario on the map's shown file. */
  newScenarioUrl: string
}) {
  const { t } = useTranslation()
  const selfUser = useSelfUser()
  const openNewScenario = useOpenNewScenario()
  const official = useScenarioList({ mapId: familyId, visibility: ScenarioVisibility.Official })
  const publicList = useScenarioList({ mapId: familyId, visibility: ScenarioVisibility.Public })
  const yours = useScenarioList({ mapId: familyId, mine: true }, !selfUser)
  // Listed scenarios of the viewer's own show among the listed ones already.
  const yoursUnlisted = {
    ...yours,
    scenarios: yours.scenarios?.filter(s => s.visibility === ScenarioVisibility.Unlisted),
  }

  const nothingListed = official.scenarios?.length === 0 && publicList.scenarios?.length === 0

  return (
    <Root>
      <Header>
        <OutlinedButton label={mapName} iconStart='arrow_back' onClick={() => push(backUrl)} />
        <TitleRow>
          <TitleBlock>
            <Title>{t('maps.scenarios.title', 'Scenarios on this map')}</Title>
            <Subtitle>
              {t(
                'maps.scenarios.subtitle',
                'Set up a position on {{map}}, play it out and save it as a scenario.',
                { map: mapName },
              )}
            </Subtitle>
          </TitleBlock>
          <FilledButton
            label={t('maps.scenarios.new', 'New scenario')}
            iconStart='add'
            testName='new-scenario'
            onClick={() => openNewScenario(newScenarioUrl)}
          />
        </TitleRow>
      </Header>

      {nothingListed ? null : (
        <>
          {official.scenarios?.length !== 0 ? (
            <ScenarioSection title={t('scenarios.tab.official', 'Official scenarios')}>
              <ScenarioGrid list={official} emptyText='' quietEmpty={true} />
            </ScenarioSection>
          ) : null}
          {publicList.scenarios?.length !== 0 ? (
            <ScenarioSection title={t('scenarios.tab.public', 'From players')}>
              <ScenarioGrid list={publicList} emptyText='' quietEmpty={true} />
            </ScenarioSection>
          ) : null}
        </>
      )}
      {nothingListed ? (
        <ScenarioSection title={t('maps.scenarios.listed', 'Listed scenarios')}>
          <Subtitle>
            {t('maps.scenarios.noneListed', 'Nobody has listed a scenario on this map yet.')}
          </Subtitle>
        </ScenarioSection>
      ) : null}
      {selfUser ? (
        <ScenarioSection
          title={t('scenarios.tab.yours', 'Your scenarios')}
          subtitle={t('maps.scenarios.yoursSubtitle', 'Only people with the link can see these.')}>
          <ScenarioGrid
            list={yoursUnlisted}
            showVisibility={true}
            quietEmpty={true}
            emptyText={t(
              'maps.scenarios.yoursEmpty',
              "You haven't saved an unlisted scenario on this map.",
            )}
          />
        </ScenarioSection>
      ) : null}
    </Root>
  )
}
