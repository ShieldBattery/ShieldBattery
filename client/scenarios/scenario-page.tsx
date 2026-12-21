import * as React from 'react'
import { useEffect, useEffectEvent, useState } from 'react'
import { useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { Link, useRoute } from 'wouter'
import { urlForMap } from '../../common/map-url'
import { filterColorCodes } from '../../common/maps'
import { MatchmakingDivision } from '../../common/matchmaking'
import { raceCharToLabel } from '../../common/races'
import {
  ALL_LEVEL_TIERS,
  HeadlineMetric,
  isLowerBetter,
  LevelBars,
  LevelTier,
  SandboxScenario,
  ScenarioPlayer,
} from '../../common/sandbox/scenario'
import {
  SbScenarioId,
  ScenarioErrorCode,
  ScenarioInfoJson,
  scenarioPublishBlock,
  ScenarioReportId,
  ScenarioVisibility,
} from '../../common/sandbox/scenario-api'
import {
  SCENARIO_REPORT_PARAM,
  scenarioIdFromSegment,
  ScenariosTabPage,
  urlForCampaign,
  urlForScenario,
  urlForScenariosTab,
} from '../../common/sandbox/scenario-url'
import { RestrictionKind } from '../../common/users/restrictions'
import { useHasAnyPermission } from '../admin/admin-permissions'
import { redirectToLogin, useSelfUser } from '../auth/auth-utils'
import { openDialog } from '../dialogs/action-creators'
import { DialogType } from '../dialogs/dialog-type'
import { dateTimeFormat, numberFormat, relativeTimeFormat, useFormat } from '../i18n/locale-formats'
import { MaterialIcon } from '../icons/material/material-icon'
import { LoadErrorRow } from '../lists/load-error-row'
import { RaceIcon } from '../lobbies/race-icon'
import { RoomChip, SectionLabel } from '../lobbies/room/room-parts'
import { MapInfoImage, MapNoImage } from '../maps/map-image'
import { DivisionIcon } from '../matchmaking/rank-icon'
import { FilledButton, IconButton, OutlinedButton } from '../material/button'
import { Card } from '../material/card'
import { Divider } from '../material/menu/divider'
import { DestructiveMenuItem, MenuItem } from '../material/menu/item'
import { MenuList } from '../material/menu/menu'
import { Popover, usePopoverController, useRefAnchorPosition } from '../material/popover'
import { elevationPlus1 } from '../material/shadows'
import { Tooltip } from '../material/tooltip'
import { useLocationSearchParam } from '../navigation/router-hooks'
import { push, replace } from '../navigation/routing'
import { isFetchError } from '../network/fetch-errors'
import { makeServerUrl } from '../network/server-url'
import { LoadingDotsArea } from '../progress/dots'
import { useAppDispatch, useAppSelector } from '../redux-hooks'
import { onScenarioSyncChanged } from '../sandbox/scenario-sync-handler'
import { useSnackbarController } from '../snackbars/snackbar-overlay'
import { CenteredContentContainer } from '../styles/centered-container'
import {
  bodyLarge,
  bodyMedium,
  displayMedium,
  displaySmall,
  labelLarge,
  titleMedium,
} from '../styles/typography'
import { ConnectedUsername } from '../users/connected-username'
import {
  copyScenario,
  getScenarioPage,
  ScenarioPageData,
  setScenarioDelisted,
  setScenarioOfficial,
  setScenarioVisibility,
} from './action-creators'
import { useCampaignList } from './campaign-lists'
import { scenarioErrorText } from './scenario-dialogs'
import { useScenarioLauncher } from './scenario-launch'
import { shownProgress } from './scenario-progress'
import {
  formatHeadlineValue,
  goalText,
  headlineLabel,
  levelTierLabel,
  visibilityLabel,
} from './scenario-text'
import { ScenarioLevel, ScenarioMatchup } from './scenario-tile'

const statNumberFormat = numberFormat()
const relativeTime = relativeTimeFormat({ numeric: 'auto' })
const dateFormat = dateTimeFormat({ year: 'numeric', month: 'short', day: 'numeric' })

/** The page of the scenario the URL names, at `/scenarios/:id/:slug?`. */
export function ScenarioPageRoute() {
  const [, params] = useRoute<{ id: string; slug?: string }>('/scenarios/:id/:slug?')
  const id = params ? scenarioIdFromSegment(params.id) : undefined
  return id ? <ScenarioPage key={id} id={id} /> : <ScenarioNotFound />
}

const NotFoundRoot = styled.div`
  padding: 64px 16px;

  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 16px;
`

const NotFoundText = styled.div`
  ${bodyLarge};
  color: var(--theme-on-surface-variant);
  text-align: center;
`

function ScenarioNotFound({ deleted = false }: { deleted?: boolean }) {
  const { t } = useTranslation()
  return (
    <CenteredContentContainer>
      <NotFoundRoot>
        <NotFoundText>
          {deleted
            ? t('scenarios.errors.deleted', 'This scenario was deleted.')
            : t('scenarios.errors.notFound', 'This scenario could not be found.')}
        </NotFoundText>
        <OutlinedButton
          label={t('scenarios.page.browse', 'Browse scenarios')}
          iconStart='arrow_back'
          onClick={() => push(urlForScenariosTab())}
        />
      </NotFoundRoot>
    </CenteredContentContainer>
  )
}

/** The page's width below which its two columns stack into one. */
const SINGLE_COLUMN_BELOW_PX = 760

const PageContent = styled.div`
  padding-block: 24px 48px;
  container: scenario-page / inline-size;

  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 16px;
`

const Columns = styled.div`
  width: 100%;

  display: grid;
  grid-template-columns: clamp(220px, 40%, 420px) minmax(0, 1fr);
  align-items: start;
  gap: 32px;

  @container scenario-page (width < ${SINGLE_COLUMN_BELOW_PX}px) {
    grid-template-columns: minmax(0, 1fr);
    gap: 24px;
  }
`

const LeftColumn = styled.div`
  min-width: 0;

  display: flex;
  flex-direction: column;
  gap: 16px;

  @container scenario-page (width < ${SINGLE_COLUMN_BELOW_PX}px) {
    width: 100%;
    max-width: 420px;
  }
`

const RightColumn = styled.div`
  min-width: 0;

  display: flex;
  flex-direction: column;
  gap: 20px;
`

const HeroFrame = styled(Link)`
  ${elevationPlus1};
  width: 100%;
  display: block;

  border-radius: 8px;
  overflow: hidden;
  background-color: var(--theme-container);

  &:focus-visible {
    outline: 2px solid var(--theme-primary);
    outline-offset: 2px;
  }
`

function ScenarioPage({ id }: { id: SbScenarioId }) {
  const { t } = useTranslation()
  const dispatch = useAppDispatch()
  const [data, setData] = useState<ScenarioPageData>()
  const [error, setError] = useState<unknown>()
  const [request, setRequest] = useState(0)

  const load = useEffectEvent((signal: AbortSignal) => {
    dispatch(
      getScenarioPage(id, {
        signal,
        onSuccess: result => {
          setData(result)
          setError(undefined)
          // The URL names the scenario by its current name.
          const url = urlForScenario(result.meta.scenario.id, result.meta.scenario.name)
          if (location.pathname !== url) {
            replace(url + location.search)
          }
        },
        onError: err => setError(err),
      }),
    )
  })

  useEffect(() => {
    const controller = new AbortController()
    load(controller.signal)
    return () => controller.abort()
  }, [request])

  // The app's sync changes the viewer's progress, the versions and the goals on the server as it
  // sends their attempts and saves, while this page stays open through the game: load the page
  // again each time.
  useEffect(() => onScenarioSyncChanged(() => setRequest(r => r + 1)), [])

  const reload = () => setRequest(r => r + 1)
  const onChanged = (scenario: ScenarioInfoJson) =>
    setData(d => (d ? { ...d, meta: { ...d.meta, scenario } } : d))

  if (!data) {
    const code = isFetchError(error) ? error.code : undefined
    if (code === ScenarioErrorCode.NotFound || code === ScenarioErrorCode.Deleted) {
      return <ScenarioNotFound deleted={code === ScenarioErrorCode.Deleted} />
    }
    return (
      <CenteredContentContainer>
        <PageContent>
          {error ? (
            <LoadErrorRow message={scenarioErrorText(error, t)} onRetry={reload} />
          ) : (
            <LoadingDotsArea />
          )}
        </PageContent>
      </CenteredContentContainer>
    )
  }

  return <LoadedScenarioPage data={data} onChanged={onChanged} onReload={reload} />
}

function LoadedScenarioPage({
  data,
  onChanged,
  onReload,
}: {
  data: ScenarioPageData
  onChanged: (scenario: ScenarioInfoJson) => void
  onReload: () => void
}) {
  const { t } = useTranslation()
  const { scenario } = data.meta
  const content = data.content.scenario
  const map = useAppSelector(s => s.maps.byId.get(scenario.mapId)) ?? data.meta.map
  const mapUrl = map ? urlForMap(map.id, map.name) : undefined

  return (
    <CenteredContentContainer>
      <PageContent>
        <OutlinedButton
          label={t('scenarios.tab.title', 'Scenarios')}
          iconStart='arrow_back'
          onClick={() => push(urlForScenariosTab())}
        />
        <Columns>
          <LeftColumn>
            {map && mapUrl ? (
              <HeroFrame
                href={mapUrl}
                aria-label={t('scenarios.page.openMap', 'Open {{map}}', {
                  map: filterColorCodes(map.name),
                })}>
                <MapInfoImage map={map} size={512} forceAspectRatio={1} loading='eager' />
              </HeroFrame>
            ) : (
              <MapNoImage />
            )}
            <PlayersCard scenario={content} />
          </LeftColumn>
          <RightColumn>
            <ScenarioHeader data={data} onChanged={onChanged} onReload={onReload} />
            <ProgressCard data={data} />
            <GoalsCard scenario={content} />
            {scenario.description ? (
              <ProseCard>
                <SectionLabel>{t('scenarios.page.description', 'Description')}</SectionLabel>
                <ProseText>{scenario.description}</ProseText>
              </ProseCard>
            ) : null}
            <VersionLine scenario={scenario} />
          </RightColumn>
        </Columns>
      </PageContent>
    </CenteredContentContainer>
  )
}

const Header = styled.div`
  display: flex;
  flex-direction: column;
  gap: 8px;
`

const Chips = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
`

const TitleRow = styled.div`
  display: flex;
  align-items: center;
  gap: 8px;
`

const Title = styled.h1`
  ${displayMedium};
  min-width: 0;
  margin: 0;
  overflow-wrap: anywhere;
  color: var(--theme-on-surface);

  @container scenario-page (width < ${SINGLE_COLUMN_BELOW_PX}px) {
    ${displaySmall};
  }
`

const CopyLinkButton = styled.div`
  flex-shrink: 0;
`

const Byline = styled.div`
  ${bodyMedium};
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 12px;
  color: var(--theme-on-surface-variant);
`

const InlineParts = styled.span`
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
`

const Notice = styled.div`
  ${bodyMedium};
  display: flex;
  align-items: center;
  gap: 8px;

  color: var(--theme-on-surface-variant);
`

/** Lines up with the text of the notice above it, past its icon. */
const NoticeDetail = styled.div`
  ${bodyMedium};
  padding-left: 28px;

  color: var(--theme-on-surface-variant);
  overflow-wrap: anywhere;
  user-select: text;
`

const ActionRow = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
`

/** An item of the page's menu: its text, what it does, and why it's disabled, if it is. */
interface MenuEntry {
  text: string
  onClick: () => void
  disabledReason?: string
  destructive?: boolean
}

/** How many campaigns the scenario page names before it says how many more there are. */
const NAMED_CAMPAIGNS = 3

/** The listed campaigns a scenario is part of, as a quiet line of links, if there are any. */
function InCampaignsLine({ scenarioId }: { scenarioId: SbScenarioId }) {
  const { t } = useTranslation()
  const list = useCampaignList({ scenarioId })
  const campaigns = list.campaigns ?? []
  if (!campaigns.length) {
    return null
  }
  const named = campaigns.slice(0, NAMED_CAMPAIGNS)
  const more = campaigns.length - named.length
  return (
    <Byline data-test='scenario-in-campaigns'>
      <InlineParts>
        {t('scenarios.page.inCampaigns', 'In campaigns:')}
        {named.map((c, i) => (
          <React.Fragment key={c.id}>
            {i > 0 ? <span aria-hidden={true}>·</span> : null}
            <Link href={urlForCampaign(c.id, c.name)}>{c.name}</Link>
          </React.Fragment>
        ))}
        {more > 0 || list.hasMore ? (
          <span>
            {list.hasMore
              ? t('scenarios.page.inMoreCampaigns', 'and more')
              : t('scenarios.page.inCountMoreCampaigns', {
                  defaultValue: 'and {{count}} more',
                  count: more,
                })}
          </span>
        ) : null}
      </InlineParts>
    </Byline>
  )
}

function ScenarioHeader({
  data,
  onChanged,
  onReload,
}: {
  data: ScenarioPageData
  onChanged: (scenario: ScenarioInfoJson) => void
  onReload: () => void
}) {
  const { t } = useTranslation()
  const dispatch = useAppDispatch()
  const snackbarController = useSnackbarController()
  const selfUser = useSelfUser()
  const restricted = useAppSelector(
    s => !!s.auth.self?.restrictions.has(RestrictionKind.MapPublishing),
  )
  const canManageMaps = useHasAnyPermission('manageMaps')
  const launcher = useScenarioLauncher()
  const [reportParam] = useLocationSearchParam(SCENARIO_REPORT_PARAM)
  const [copying, setCopying] = useState(false)
  const [anchorRef, anchorX, anchorY, refreshAnchorPos] = useRefAnchorPosition('right', 'top')
  const [menuOpen, openMenu, closeMenu] = usePopoverController({ refreshAnchorPos })
  const publishedDate = useFormat(dateFormat)

  const { scenario, versions, creditedPlayers, copiedFrom } = data.meta
  const isAuthor = selfUser?.id === scenario.authorId
  const official = scenario.visibility === ScenarioVisibility.Official
  const unlisted = scenario.visibility === ScenarioVisibility.Unlisted
  const opening = launcher.opening?.id === scenario.id

  const showError = (err: unknown) => snackbarController.showSnackbar(scenarioErrorText(err, t))

  const onCopyLink = () => {
    const url = new URL(
      makeServerUrl(urlForScenario(scenario.id, scenario.name)),
      location.origin,
    ).toString()
    navigator.clipboard
      .writeText(url)
      .then(() => snackbarController.showSnackbar(t('scenarios.page.linkCopied', 'Link copied')))
      .catch(() =>
        snackbarController.showSnackbar(
          t('scenarios.page.linkCopyError', "Couldn't copy the link"),
        ),
      )
  }

  const onCopy = () => {
    if (!selfUser) {
      redirectToLogin(push)
      return
    }
    setCopying(true)
    dispatch(
      copyScenario(scenario.id, {
        onSuccess: ({ scenario: copy }) => {
          setCopying(false)
          snackbarController.showSnackbar(
            t('scenarios.page.copied', 'Copied. The copy is in Your scenarios.'),
          )
          push(urlForScenario(copy.id, copy.name))
        },
        onError: err => {
          setCopying(false)
          showError(err)
        },
      }),
    )
  }

  const ownerItems: MenuEntry[] = []
  const staffItems: MenuEntry[] = []
  const otherItems: MenuEntry[] = []
  if (isAuthor) {
    if (unlisted) {
      const block = scenarioPublishBlock({
        hasGoals: versions?.[0]?.hasGoals ?? scenario.hasGoals,
        authorPassed: !!versions?.[0]?.authorPassedAt,
        delistedByStaff: !!scenario.delisted,
        restricted,
      })
      ownerItems.push({
        text: t('scenarios.page.makePublic', 'Make public'),
        disabledReason: block ? publishBlockText(block, t) : undefined,
        onClick: () =>
          dispatch(
            openDialog({
              type: DialogType.ScenarioPublish,
              initData: { scenarioId: scenario.id, name: scenario.name, onPublished: onChanged },
            }),
          ),
      })
    } else if (!official) {
      ownerItems.push({
        text: t('scenarios.page.makeUnlisted', 'Make unlisted'),
        onClick: () =>
          dispatch(
            setScenarioVisibility(scenario.id, ScenarioVisibility.Unlisted, {
              onSuccess: ({ scenario }) => {
                snackbarController.showSnackbar(
                  t('scenarios.page.madeUnlisted', 'Only people with the link can see it now.'),
                )
                onChanged(scenario)
              },
              onError: showError,
            }),
          ),
      })
    }
    ownerItems.push(
      {
        text: t('scenarios.page.rename', 'Rename'),
        onClick: () =>
          dispatch(
            openDialog({
              type: DialogType.ScenarioRename,
              initData: {
                scenarioId: scenario.id,
                currentName: scenario.name,
                onRenamed: renamed => {
                  onChanged(renamed)
                  replace(urlForScenario(renamed.id, renamed.name))
                },
              },
            }),
          ),
      },
      {
        text: t('scenarios.page.editDescription', 'Edit description'),
        onClick: () =>
          dispatch(
            openDialog({
              type: DialogType.ScenarioDescription,
              initData: {
                scenarioId: scenario.id,
                description: scenario.description,
                onSaved: onChanged,
              },
            }),
          ),
      },
      {
        text: t('common.actions.delete', 'Delete'),
        destructive: true,
        onClick: () =>
          dispatch(
            openDialog({
              type: DialogType.ScenarioDelete,
              initData: {
                scenarioId: scenario.id,
                name: scenario.name,
                onDeleted: () => {
                  snackbarController.showSnackbar(t('scenarios.page.deleted', 'Scenario deleted'))
                  push(urlForScenariosTab(ScenariosTabPage.Yours))
                },
              },
            }),
          ),
      },
    )
  }
  // Only staff use these, so they aren't translated.
  if (canManageMaps) {
    staffItems.push({
      text: official ? 'Remove from official' : 'Make official',
      onClick: () =>
        dispatch(
          setScenarioOfficial(scenario.id, !official, {
            onSuccess: ({ scenario }) => {
              snackbarController.showSnackbar(
                scenario.visibility === ScenarioVisibility.Official
                  ? 'Made official'
                  : 'No longer official',
              )
              onChanged(scenario)
            },
            onError: err => snackbarController.showSnackbar(`Couldn't change that: ${err.message}`),
          }),
        ),
    })
    if (scenario.delisted) {
      staffItems.push({
        text: 'List again',
        onClick: () =>
          dispatch(
            setScenarioDelisted(
              scenario.id,
              { delisted: false },
              {
                onSuccess: ({ scenario }) => {
                  snackbarController.showSnackbar('Listed again')
                  onChanged(scenario)
                },
                onError: err =>
                  snackbarController.showSnackbar(`Couldn't list it again: ${err.message}`),
              },
            ),
          ),
      })
    } else {
      staffItems.push({
        text: 'Delist',
        destructive: true,
        onClick: () =>
          dispatch(
            openDialog({
              type: DialogType.ScenarioDelist,
              initData: {
                scenarioId: scenario.id,
                name: scenario.name,
                reportId: reportParam ? (reportParam as ScenarioReportId) : undefined,
                onDelisted: onReload,
              },
            }),
          ),
      })
    }
  } else if (selfUser && !isAuthor) {
    otherItems.push({
      text: t('scenarios.report.menuItem', 'Report a problem'),
      onClick: () =>
        dispatch(
          openDialog({ type: DialogType.ScenarioReport, initData: { scenarioId: scenario.id } }),
        ),
    })
  }
  const menuGroups = [ownerItems, staffItems, otherItems].filter(g => g.length)
  // A menu holding only the report item is shown as a button for it instead
  const reportOnly = menuGroups.length === 1 && menuGroups[0] === otherItems

  const playLabel = t('scenarios.page.play', 'Play')
  const editLabel = t('scenarios.page.edit', 'Edit')
  const blocked = !!launcher.blockedReason || (!!launcher.opening && !opening)
  const playButton = (
    <FilledButton
      label={playLabel}
      iconStart={opening && launcher.opening?.mode === 'play' ? 'hourglass_top' : 'play_arrow'}
      disabled={blocked || opening}
      testName='scenario-play'
      onClick={() => launcher.open(scenario.id, 'play')}
    />
  )

  return (
    <>
      <Header>
        {official || unlisted || scenario.delisted || scenario.fromGameId ? (
          <Chips>
            {official ? <RoomChip>{visibilityLabel(scenario.visibility, t)}</RoomChip> : null}
            {unlisted ? <RoomChip>{visibilityLabel(scenario.visibility, t)}</RoomChip> : null}
            {scenario.delisted ? (
              <RoomChip>{t('scenarios.page.delistedChip', 'Delisted')}</RoomChip>
            ) : null}
            {scenario.fromGameId ? (
              <RoomChip>{t('scenarios.page.fromReplay', 'From a replay')}</RoomChip>
            ) : null}
          </Chips>
        ) : null}
        <TitleRow>
          <Title>{scenario.name}</Title>
          <CopyLinkButton>
            <Tooltip
              text={t('scenarios.page.copyLink', 'Copy link')}
              position='bottom'
              tabIndex={-1}>
              <IconButton
                icon={<MaterialIcon icon='link' />}
                ariaLabel={t('scenarios.page.copyLink', 'Copy link')}
                onClick={onCopyLink}
              />
            </Tooltip>
          </CopyLinkButton>
        </TitleRow>
        <Byline>
          <InlineParts>
            {t('scenarios.page.by', 'by')}
            <ConnectedUsername userId={scenario.authorId} />
          </InlineParts>
          <ScenarioMatchup race={scenario.race} opponentRaces={scenario.opponentRaces} />
          {scenario.publishedAt && !unlisted ? (
            <span>
              {t('scenarios.page.publishedOn', 'Published {{date}}', {
                date: publishedDate.format(new Date(scenario.publishedAt)),
              })}
            </span>
          ) : null}
        </Byline>
        {creditedPlayers.length ? (
          <Byline>
            <InlineParts>
              {t('scenarios.page.creditPlayers', 'From a game by')}
              {creditedPlayers.map((id, i) => (
                <React.Fragment key={id}>
                  {i > 0 ? <span>·</span> : null}
                  <ConnectedUsername userId={id} />
                </React.Fragment>
              ))}
            </InlineParts>
          </Byline>
        ) : null}
        {copiedFrom ? (
          <Byline>
            <InlineParts>
              {t('scenarios.page.copiedFrom', 'Copied from')}
              <Link href={urlForScenario(copiedFrom.id, copiedFrom.name)}>{copiedFrom.name}</Link>
              {t('scenarios.page.copiedFromBy', 'by')}
              <ConnectedUsername userId={copiedFrom.authorId} />
            </InlineParts>
          </Byline>
        ) : null}
        <InCampaignsLine scenarioId={scenario.id} />
        {unlisted ? (
          <Notice>
            <MaterialIcon icon='link' size={20} />
            {t('scenarios.page.unlistedNotice', 'Only people with the link can see this scenario.')}
          </Notice>
        ) : null}
        {scenario.delisted ? (
          <>
            <Notice>
              <MaterialIcon icon='visibility_off' size={20} />
              {t('scenarios.page.delistedNotice', 'Staff took this scenario out of the listings.')}
            </Notice>
            {scenario.delisted.note ? (
              <NoticeDetail>{`“${scenario.delisted.note}”`}</NoticeDetail>
            ) : null}
          </>
        ) : null}
      </Header>

      <ActionRow>
        {launcher.blockedReason ? (
          <Tooltip text={launcher.blockedReason} position='bottom'>
            {playButton}
          </Tooltip>
        ) : (
          playButton
        )}
        {isAuthor ? (
          <OutlinedButton
            label={editLabel}
            iconStart={opening && launcher.opening?.mode === 'edit' ? 'hourglass_top' : 'edit'}
            disabled={blocked || opening}
            testName='scenario-edit'
            onClick={() => launcher.open(scenario.id, 'edit')}
          />
        ) : (
          <OutlinedButton
            label={t('scenarios.page.makeCopy', 'Make a copy')}
            iconStart='content_copy'
            disabled={copying}
            testName='scenario-copy'
            onClick={onCopy}
          />
        )}
        {reportOnly ? (
          <Tooltip
            text={t('scenarios.report.iconLabel', 'Report a problem')}
            position='bottom'
            tabIndex={-1}>
            <IconButton
              icon={<MaterialIcon icon='flag' />}
              ariaLabel={t('scenarios.report.iconLabel', 'Report a problem')}
              testName='scenario-report'
              onClick={otherItems[0].onClick}
            />
          </Tooltip>
        ) : null}
        {!reportOnly && menuGroups.length ? (
          <>
            <Tooltip
              text={t('scenarios.page.actions', 'Scenario actions')}
              position='bottom'
              tabIndex={-1}>
              <IconButton
                ref={anchorRef}
                icon={<MaterialIcon icon='more_vert' />}
                ariaLabel={t('scenarios.page.actions', 'Scenario actions')}
                ariaHasPopup='menu'
                ariaExpanded={menuOpen}
                testName='scenario-actions'
                onClick={openMenu}
              />
            </Tooltip>
            <Popover
              open={menuOpen}
              onDismiss={closeMenu}
              anchorX={anchorX ?? 0}
              anchorY={anchorY ?? 0}
              originX='right'
              originY='top'>
              <ActionMenuList dense={true}>
                {menuGroups.flatMap((group, i) => [
                  ...(i > 0 ? [<Divider key={`divider-${i}`} $dense={true} />] : []),
                  ...group.map(entry => {
                    const Item = entry.destructive ? DestructiveMenuItem : MenuItem
                    return (
                      <Item
                        key={entry.text}
                        text={entry.text}
                        secondaryText={entry.disabledReason}
                        dense={true}
                        disabled={!!entry.disabledReason}
                        onClick={() => {
                          closeMenu()
                          entry.onClick()
                        }}
                      />
                    )
                  }),
                ])}
              </ActionMenuList>
            </Popover>
          </>
        ) : null}
      </ActionRow>
    </>
  )
}

/** Wide enough for a disabled item's reason to read in a line or two. */
const ActionMenuList = styled(MenuList)`
  max-width: 360px;

  & [disabled] div {
    white-space: normal;
  }
`

function publishBlockText(
  block:
    | ScenarioErrorCode.PublishingRestricted
    | ScenarioErrorCode.DelistedByStaff
    | ScenarioErrorCode.NotPassed,
  t: ReturnType<typeof useTranslation>['t'],
): string {
  switch (block) {
    case ScenarioErrorCode.NotPassed:
      return t('scenarios.page.publishNeedsPass', 'Pass it in Try first')
    case ScenarioErrorCode.DelistedByStaff:
      return t('scenarios.page.publishDelisted', 'Staff took it out of the listings')
    case ScenarioErrorCode.PublishingRestricted:
      return t('scenarios.page.publishRestricted', "You're restricted from publishing")
    default:
      return block satisfies never
  }
}

const ProseCard = styled(Card)`
  padding: 16px 20px;

  display: flex;
  flex-direction: column;
  gap: 8px;

  & ${SectionLabel} {
    padding: 0;
  }
`

const ProseText = styled.div`
  ${bodyMedium};
  color: var(--theme-on-surface);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
`

const StatsRow = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  gap: 16px 32px;
`

const Stat = styled.div`
  display: flex;
  flex-direction: column;
  gap: 2px;
`

const StatValue = styled.div`
  ${titleMedium};
  color: var(--theme-on-surface);
`

const StatLabel = styled.div`
  ${bodyMedium};
  color: var(--theme-on-surface-variant);
`

const LevelValue = styled(ScenarioLevel)`
  ${titleMedium};
  color: var(--theme-on-surface);
`

const QuietText = styled.div`
  ${bodyMedium};
  color: var(--theme-on-surface-variant);
`

/** Where the viewer stands at the scenario: their best level and how often they've played it. */
function ProgressCard({ data }: { data: ScenarioPageData }) {
  const { t } = useTranslation()
  const selfUser = useSelfUser()
  const format = useFormat(statNumberFormat)
  const { scenario, progress } = data.meta
  const shown = shownProgress(scenario.version, progress)
  const relative = useFormat(relativeTime)
  const lastPlayed = relative.format(new Date(shown.lastPlayedAt ?? scenario.updatedAt))
  const levels = data.content.scenario.levels

  if (!selfUser) {
    return null
  }

  const row = shown.row
  return (
    <ProseCard>
      <SectionLabel>{t('scenarios.page.yourProgress', 'Your progress')}</SectionLabel>
      {row ? (
        <>
          <StatsRow>
            {shown.best ? (
              <Stat>
                <LevelValue best={shown.best.best} iconSize={24} />
                <StatLabel>
                  {levels
                    ? t('scenarios.page.bestWith', '{{metric}}: {{value}}', {
                        metric: headlineLabel(levels.headline, t),
                        value: formatHeadlineValue(levels.headline, shown.best.best.value, n =>
                          format.format(n),
                        ),
                      })
                    : t('scenarios.page.yourLevel', 'Your level')}
                </StatLabel>
              </Stat>
            ) : null}
            <Stat>
              <StatValue>{format.format(row.attempts)}</StatValue>
              <StatLabel>{t('scenarios.page.attempts', 'Attempts')}</StatLabel>
            </Stat>
            <Stat>
              <StatValue>{format.format(row.passes)}</StatValue>
              <StatLabel>{t('scenarios.page.passes', 'Passes')}</StatLabel>
            </Stat>
          </StatsRow>
          <QuietText>
            {shown.best && shown.best.version !== scenario.version
              ? t(
                  'scenarios.page.earnedOnVersion',
                  'Level earned on version {{version}}. Play this version to set one for it. ' +
                    'Last played {{time}}.',
                  { version: shown.best.version, time: lastPlayed },
                )
              : t('scenarios.page.lastPlayed', 'Last played {{time}}.', { time: lastPlayed })}
          </QuietText>
        </>
      ) : (
        <QuietText>
          {t('scenarios.page.notPlayed', "You haven't played this scenario yet.")}
        </QuietText>
      )}
    </ProseCard>
  )
}

const GoalList = styled.ul`
  ${bodyMedium};
  margin: 0;
  padding: 0;
  list-style: none;

  display: flex;
  flex-direction: column;
  gap: 6px;
`

const GoalItem = styled.li`
  display: flex;
  align-items: flex-start;
  gap: 8px;
  color: var(--theme-on-surface);

  & > :first-child {
    flex-shrink: 0;
  }
`

const GoalGroups = styled.div`
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: 16px 24px;
`

const GoalGroup = styled.div`
  display: flex;
  flex-direction: column;
  gap: 8px;
`

const GroupTitle = styled.div`
  ${labelLarge};
  color: var(--theme-on-surface-variant);
`

const LevelBarList = styled.div`
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;

  @container scenario-page (width < 520px) {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
`

const LevelBar = styled.div`
  ${bodyMedium};
  padding: 8px;
  border-radius: 6px;
  background-color: rgb(from var(--theme-on-surface) r g b / 0.04);

  display: flex;
  align-items: center;
  gap: 8px;
`

const BarIcon = styled(DivisionIcon)`
  width: 28px;
  height: 28px;
  flex-shrink: 0;
`

const BarText = styled.div`
  min-width: 0;
  display: flex;
  flex-direction: column;
`

const BarValue = styled.span`
  color: var(--theme-on-surface-variant);
`

/** The division whose icon a tier's bar is shown with: the lowest division of the tier. */
function tierDivision(tier: LevelTier): MatchmakingDivision {
  switch (tier) {
    case 'bronze':
      return MatchmakingDivision.Bronze1
    case 'silver':
      return MatchmakingDivision.Silver1
    case 'gold':
      return MatchmakingDivision.Gold1
    case 'platinum':
      return MatchmakingDivision.Platinum1
    case 'diamond':
      return MatchmakingDivision.Diamond1
    case 'champion':
      return MatchmakingDivision.Champion
    default:
      return tier satisfies never
  }
}

/** What a level's bar asks: any pass for Bronze, or a headline value at most or at least. */
function barText(
  tier: LevelTier,
  headline: HeadlineMetric,
  bars: LevelBars,
  formatNumber: (n: number) => string,
  t: ReturnType<typeof useTranslation>['t'],
): string {
  if (tier === 'bronze') {
    return t('scenarios.page.anyPass', 'Any pass')
  }
  const value = formatHeadlineValue(headline, bars[tier], formatNumber)
  return isLowerBetter(headline)
    ? t('scenarios.page.barAtMost', '{{value}} or less', { value })
    : t('scenarios.page.barAtLeast', '{{value}} or more', { value })
}

/** What the scenario asks: what passes and fails an attempt, and the bars of its levels. */
function GoalsCard({ scenario }: { scenario: SandboxScenario }) {
  const { t } = useTranslation()
  const format = useFormat(statNumberFormat)
  const formatNumber = (n: number) => format.format(n)
  const goals = scenario.goals
  const levels = scenario.levels
  const pass = goals?.pass ?? []
  const fail = goals?.fail ?? []

  if (!pass.length && !fail.length) {
    return (
      <ProseCard>
        <SectionLabel>{t('scenarios.page.goals', 'Goals')}</SectionLabel>
        <QuietText>
          {t(
            'scenarios.page.noGoals',
            'No goals: play it out as you like, and rewind to try again.',
          )}
        </QuietText>
      </ProseCard>
    )
  }

  return (
    <ProseCard>
      <SectionLabel>{t('scenarios.page.goals', 'Goals')}</SectionLabel>
      <GoalGroups>
        {pass.length ? (
          <GoalGroup>
            <GroupTitle>{t('scenarios.page.toPass', 'To pass')}</GroupTitle>
            <GoalList>
              {pass.map((g, i) => (
                <GoalItem key={i}>
                  <MaterialIcon icon='flag' size={20} />
                  <span>{goalText(g, scenario, t, formatNumber)}</span>
                </GoalItem>
              ))}
            </GoalList>
          </GoalGroup>
        ) : null}
        {fail.length ? (
          <GoalGroup>
            <GroupTitle>{t('scenarios.page.failsIf', 'Fails if')}</GroupTitle>
            <GoalList>
              {fail.map((g, i) => (
                <GoalItem key={i}>
                  <MaterialIcon icon='close' size={20} />
                  <span>{goalText(g, scenario, t, formatNumber)}</span>
                </GoalItem>
              ))}
            </GoalList>
          </GoalGroup>
        ) : null}
      </GoalGroups>
      {levels && pass.length ? (
        <GoalGroup>
          <GroupTitle>
            {t('scenarios.page.levelsBy', 'Levels · {{metric}}', {
              metric: headlineLabel(levels.headline, t),
            })}
          </GroupTitle>
          <LevelBarList>
            {ALL_LEVEL_TIERS.map(tier => (
              <LevelBar key={tier}>
                <BarIcon division={tierDivision(tier)} size={28} />
                <BarText>
                  <span>{levelTierLabel(tier, t)}</span>
                  <BarValue>
                    {barText(tier, levels.headline, levels.bars, formatNumber, t)}
                  </BarValue>
                </BarText>
              </LevelBar>
            ))}
          </LevelBarList>
        </GoalGroup>
      ) : null}
    </ProseCard>
  )
}

const PlayerList = styled.ul`
  margin: 0;
  padding: 0;
  list-style: none;

  display: flex;
  flex-direction: column;
  gap: 12px;
`

const PlayerRow = styled.li`
  display: flex;
  align-items: flex-start;
  gap: 12px;
`

const PlayerRaceIcon = styled(RaceIcon)`
  width: 24px;
  height: 24px;
  flex-shrink: 0;
`

const PlayerText = styled.div`
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
`

const PlayerName = styled.div`
  ${titleMedium};
  color: var(--theme-on-surface);
`

/** Who is in the scenario: the player and the computers, with what each starts with. */
function PlayersCard({ scenario }: { scenario: SandboxScenario }) {
  const { t } = useTranslation()
  const format = useFormat(statNumberFormat)
  const unitCounts = scenario.players.map(
    (_p, i) => scenario.units.filter(u => u.owner === i).length,
  )

  return (
    <ProseCard>
      <SectionLabel>{t('scenarios.page.players', 'Players')}</SectionLabel>
      <PlayerList>
        {scenario.players.map((p, i) => (
          <PlayerRow key={i}>
            <PlayerRaceIcon race={p.race} />
            <PlayerText>
              <PlayerName>{playerName(p, t)}</PlayerName>
              <QuietText>
                {t(
                  'scenarios.page.playerStart',
                  '{{units}} · {{minerals}} minerals · {{gas}} gas',
                  {
                    units: t('scenarios.page.unitCount', {
                      defaultValue: '{{count}} units',
                      count: unitCounts[i],
                    }),
                    minerals: format.format(p.minerals),
                    gas: format.format(p.gas),
                  },
                )}
              </QuietText>
            </PlayerText>
          </PlayerRow>
        ))}
      </PlayerList>
    </ProseCard>
  )
}

function playerName(player: ScenarioPlayer, t: ReturnType<typeof useTranslation>['t']): string {
  return player.kind === 'you'
    ? t('scenarios.page.you', 'You · {{race}}', { race: raceCharToLabel(player.race, t) })
    : t('scenarios.page.computer', 'Computer · {{race}}', {
        race: raceCharToLabel(player.race, t),
      })
}

/** Which version of the scenario the viewer plays, and for its author, which one players play. */
function VersionLine({ scenario }: { scenario: ScenarioInfoJson }) {
  const { t } = useTranslation()
  const selfUser = useSelfUser()
  const isAuthor = selfUser?.id === scenario.authorId
  const behind =
    isAuthor &&
    scenario.visibility !== ScenarioVisibility.Unlisted &&
    scenario.publishedVersion !== undefined &&
    scenario.publishedVersion !== scenario.version

  return (
    <QuietText>
      {behind
        ? t(
            'scenarios.page.versionBehind',
            'Version {{version}}. Players play version {{published}} until you pass this one.',
            { version: scenario.version, published: scenario.publishedVersion },
          )
        : t('scenarios.page.version', 'Version {{version}}', { version: scenario.version })}
    </QuietText>
  )
}
