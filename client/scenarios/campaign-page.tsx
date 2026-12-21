import { TFunction } from 'i18next'
import * as React from 'react'
import { useEffect, useEffectEvent, useState } from 'react'
import { useTranslation } from 'react-i18next'
import styled, { css } from 'styled-components'
import { Link, useRoute } from 'wouter'
import { filterColorCodes } from '../../common/maps'
import {
  CampaignEntryChange,
  CampaignErrorCode,
  CampaignInfoJson,
  campaignProgress,
  campaignPublishBlock,
  CampaignReportId,
  GetCampaignResponse,
  isCampaignEntryDone,
  SbCampaignId,
} from '../../common/sandbox/campaign-api'
import {
  SbScenarioId,
  ScenarioInfoJson,
  ScenarioProgressJson,
  ScenarioVisibility,
} from '../../common/sandbox/scenario-api'
import {
  CAMPAIGN_REPORT_PARAM,
  campaignIdFromSegment,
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
import { dateTimeFormat, useFormat } from '../i18n/locale-formats'
import { MaterialIcon } from '../icons/material/material-icon'
import { LoadErrorRow } from '../lists/load-error-row'
import { RoomChip, SectionLabel } from '../lobbies/room/room-parts'
import { MapRowControlButton, MapRowLink, MapRowName, MapRowThumbnail } from '../maps/map-row-parts'
import { FilledButton, IconButton, OutlinedButton } from '../material/button'
import { Card } from '../material/card'
import { EllipsizedText } from '../material/ellipsized-text'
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
  bodySmall,
  displayMedium,
  displaySmall,
  labelLarge,
  labelMedium,
  singleLine,
  titleLarge,
} from '../styles/typography'
import { ConnectedUsername } from '../users/connected-username'
import {
  copyCampaign,
  getCampaignPage,
  recordCampaignPlay,
  setCampaignDelisted,
  setCampaignOfficial,
  setCampaignScenarios,
  setCampaignVisibility,
} from './campaign-actions'
import { campaignErrorText } from './campaign-dialogs'
import { campaignCountText, CampaignMosaic, CampaignProgressBar } from './campaign-tile'
import { useScenarioLauncher } from './scenario-launch'
import { ScenarioMapImage } from './scenario-map-image'
import { shownProgress } from './scenario-progress'
import { visibilityLabel } from './scenario-text'
import { ScenarioLevel, ScenarioMatchup } from './scenario-tile'

const dateFormat = dateTimeFormat({ year: 'numeric', month: 'short', day: 'numeric' })

/** The page of the campaign the URL names, at `/campaigns/:id/:slug?`. */
export function CampaignPageRoute() {
  const [, params] = useRoute<{ id: string; slug?: string }>('/campaigns/:id/:slug?')
  const id = params ? campaignIdFromSegment(params.id) : undefined
  return id ? <CampaignPage key={id} id={id} /> : <CampaignNotFound />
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

function CampaignNotFound({ deleted = false }: { deleted?: boolean }) {
  const { t } = useTranslation()
  return (
    <CenteredContentContainer>
      <NotFoundRoot>
        <NotFoundText>
          {deleted
            ? t('campaigns.errors.deleted', 'This campaign was deleted.')
            : t('campaigns.errors.notFound', 'This campaign could not be found.')}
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

/** The page's width below which its header stacks the maps above the title. */
const STACKED_BELOW_PX = 640

const PageContent = styled.div`
  padding-block: 24px 48px;
  container: campaign-page / inline-size;

  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 24px;
`

function CampaignPage({ id }: { id: SbCampaignId }) {
  const { t } = useTranslation()
  const dispatch = useAppDispatch()
  const [data, setData] = useState<GetCampaignResponse>()
  const [error, setError] = useState<unknown>()
  const [request, setRequest] = useState(0)

  const load = useEffectEvent((signal: AbortSignal) => {
    dispatch(
      getCampaignPage(id, {
        signal,
        onSuccess: result => {
          setData(result)
          setError(undefined)
          // The URL names the campaign by its current name.
          const url = urlForCampaign(result.campaign.id, result.campaign.name)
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

  // The app's sync changes the viewer's progress at the campaign's scenarios and their versions on
  // the server as it sends their attempts and saves, while this page stays open through the game:
  // load the page again each time.
  useEffect(() => onScenarioSyncChanged(() => setRequest(r => r + 1)), [])

  const reload = () => setRequest(r => r + 1)
  const onChanged = (campaign: CampaignInfoJson) =>
    setData(d => (d ? { ...d, campaign: { ...campaign, progress: d.campaign.progress } } : d))

  if (!data) {
    const code = isFetchError(error) ? error.code : undefined
    if (code === CampaignErrorCode.NotFound || code === CampaignErrorCode.Deleted) {
      return <CampaignNotFound deleted={code === CampaignErrorCode.Deleted} />
    }
    return (
      <CenteredContentContainer>
        <PageContent>
          {error ? (
            <LoadErrorRow message={campaignErrorText(error, t)} onRetry={reload} />
          ) : (
            <LoadingDotsArea />
          )}
        </PageContent>
      </CenteredContentContainer>
    )
  }

  return <LoadedCampaignPage data={data} onChanged={onChanged} onReload={reload} />
}

/** One scenario of the campaign, in its place, with what the viewer needs to show it. */
interface ShownEntry {
  scenarioId: SbScenarioId
  scenario?: ScenarioInfoJson
  change?: CampaignEntryChange
  deleted: boolean
  /** The viewer's progress rows at the scenario, at every version. */
  progress: ScenarioProgressJson[]
  done: boolean
}

function shownEntries(data: GetCampaignResponse): ShownEntry[] {
  const scenarios = new Map(data.scenarios.map(s => [s.id, s]))
  return data.entries.map(entry => {
    const scenario = scenarios.get(entry.scenarioId)
    const progress = data.progress.filter(p => p.scenarioId === entry.scenarioId)
    const deleted = entry.change === CampaignEntryChange.Deleted || !scenario
    return {
      scenarioId: entry.scenarioId,
      scenario,
      change: entry.change,
      deleted,
      progress,
      done:
        !deleted &&
        !!scenario &&
        isCampaignEntryDone(
          scenario,
          progress.find(p => p.version === scenario.version),
        ),
    }
  })
}

function LoadedCampaignPage({
  data,
  onChanged,
  onReload,
}: {
  data: GetCampaignResponse
  onChanged: (campaign: CampaignInfoJson) => void
  onReload: () => void
}) {
  const { t } = useTranslation()
  const dispatch = useAppDispatch()
  const selfUser = useSelfUser()
  const launcher = useScenarioLauncher()
  const { campaign } = data
  const isAuthor = selfUser?.id === campaign.authorId
  const entries = shownEntries(data)
  const progress = campaignProgress(
    entries.map(e => ({
      scenarioId: e.scenarioId,
      deleted: e.deleted,
      hasGoals: e.scenario?.hasGoals ?? false,
      version: e.scenario?.version ?? 0,
    })),
    data.progress,
  )
  const firstPlayable = entries.find(e => !e.deleted)?.scenarioId
  const nextId = selfUser ? (progress.nextScenarioId ?? firstPlayable) : firstPlayable

  const play = (scenarioId: SbScenarioId) => {
    launcher.open(scenarioId, 'play')
    if (IS_ELECTRON && selfUser && !launcher.blockedReason && !launcher.opening) {
      dispatch(recordCampaignPlay(campaign.id, { onSuccess: () => {}, onError: () => {} }))
    }
  }

  return (
    <CenteredContentContainer>
      <PageContent>
        <OutlinedButton
          label={t('scenarios.tab.title', 'Scenarios')}
          iconStart='arrow_back'
          onClick={() => push(urlForScenariosTab())}
        />
        <CampaignHeader
          data={data}
          nextId={nextId}
          allDone={!!selfUser && progress.total > 0 && progress.done === progress.total}
          anyDone={!!selfUser && progress.done > 0}
          launcher={launcher}
          onPlay={play}
          onChanged={onChanged}
          onReload={onReload}
        />
        {selfUser && progress.total ? (
          <ProgressCard entries={entries} done={progress.done} total={progress.total} />
        ) : null}
        {campaign.description ? (
          <ProseCard>
            <SectionLabel>{t('scenarios.page.description', 'Description')}</SectionLabel>
            <ProseText>{campaign.description}</ProseText>
          </ProseCard>
        ) : null}
        <ScenarioListSection
          campaign={campaign}
          entries={entries}
          nextId={selfUser ? progress.nextScenarioId : undefined}
          isAuthor={isAuthor}
          launcher={launcher}
          onPlay={play}
          onReload={onReload}
        />
      </PageContent>
    </CenteredContentContainer>
  )
}

const HeaderGrid = styled.div`
  width: 100%;

  display: grid;
  grid-template-columns: 200px minmax(0, 1fr);
  align-items: start;
  gap: 24px;

  @container campaign-page (width < ${STACKED_BELOW_PX}px) {
    grid-template-columns: minmax(0, 1fr);
    gap: 16px;
  }
`

const HeroFrame = styled.div`
  ${elevationPlus1};
  width: 200px;
  aspect-ratio: 1;

  border-radius: 8px;
  overflow: hidden;
  background-color: var(--theme-container);

  @container campaign-page (width < ${STACKED_BELOW_PX}px) {
    width: 120px;
  }
`

const HeaderText = styled.div`
  min-width: 0;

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

  @container campaign-page (width < 760px) {
    ${displaySmall};
  }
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

const NoticeDetail = styled.div`
  ${bodyMedium};
  padding-left: 28px;
  color: var(--theme-on-surface-variant);
  overflow-wrap: anywhere;
  user-select: text;
`

const ActionRow = styled.div`
  padding-top: 8px;

  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
`

/** Wide enough for a disabled item's reason to read in a line or two. */
const ActionMenuList = styled(MenuList)`
  max-width: 360px;

  & [disabled] div {
    white-space: normal;
  }
`

/** An item of the page's menu: its text, what it does, and why it's disabled, if it is. */
interface MenuEntry {
  text: string
  onClick: () => void
  disabledReason?: string
  destructive?: boolean
}

function CampaignHeader({
  data,
  nextId,
  allDone,
  anyDone,
  launcher,
  onPlay,
  onChanged,
  onReload,
}: {
  data: GetCampaignResponse
  /** The scenario the primary button plays. */
  nextId?: SbScenarioId
  allDone: boolean
  anyDone: boolean
  launcher: ReturnType<typeof useScenarioLauncher>
  onPlay: (scenarioId: SbScenarioId) => void
  onChanged: (campaign: CampaignInfoJson) => void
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
  const [reportParam] = useLocationSearchParam(CAMPAIGN_REPORT_PARAM)
  const [copying, setCopying] = useState(false)
  const [anchorRef, anchorX, anchorY, refreshAnchorPos] = useRefAnchorPosition('right', 'top')
  const [menuOpen, openMenu, closeMenu] = usePopoverController({ refreshAnchorPos })
  const publishedDate = useFormat(dateFormat)

  const { campaign, copiedFrom } = data
  const isAuthor = selfUser?.id === campaign.authorId
  const official = campaign.visibility === ScenarioVisibility.Official
  const unlisted = campaign.visibility === ScenarioVisibility.Unlisted
  const showError = (err: unknown) => snackbarController.showSnackbar(campaignErrorText(err, t))

  const onCopyLink = () => {
    const url = new URL(
      makeServerUrl(urlForCampaign(campaign.id, campaign.name)),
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
      copyCampaign(campaign.id, {
        onSuccess: ({ campaign: copy }) => {
          setCopying(false)
          snackbarController.showSnackbar(
            t('campaigns.page.copied', 'Copied. The copy is in Your campaigns.'),
          )
          push(urlForCampaign(copy.id, copy.name))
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
      const block = campaignPublishBlock({
        restricted,
        delistedByStaff: !!campaign.delisted,
        scenarioCount: campaign.scenarioCount,
      })
      let disabledReason: string | undefined
      switch (block) {
        case CampaignErrorCode.Empty:
          disabledReason = t('campaigns.page.publishEmpty', 'Add a scenario first')
          break
        case CampaignErrorCode.DelistedByStaff:
          disabledReason = t('scenarios.page.publishDelisted', 'Staff took it out of the listings')
          break
        case CampaignErrorCode.PublishingRestricted:
          disabledReason = t(
            'scenarios.page.publishRestricted',
            "You're restricted from publishing",
          )
          break
        case undefined:
          break
        default:
          block satisfies never
      }
      ownerItems.push({
        text: t('scenarios.page.makePublic', 'Make public'),
        disabledReason,
        onClick: () =>
          dispatch(
            openDialog({
              type: DialogType.CampaignPublish,
              initData: { campaignId: campaign.id, name: campaign.name, onPublished: onChanged },
            }),
          ),
      })
    } else if (!official) {
      ownerItems.push({
        text: t('scenarios.page.makeUnlisted', 'Make unlisted'),
        onClick: () =>
          dispatch(
            setCampaignVisibility(campaign.id, ScenarioVisibility.Unlisted, {
              onSuccess: ({ campaign }) => {
                snackbarController.showSnackbar(
                  t('scenarios.page.madeUnlisted', 'Only people with the link can see it now.'),
                )
                onChanged(campaign)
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
              type: DialogType.CampaignEdit,
              initData: {
                campaignId: campaign.id,
                field: 'name',
                value: campaign.name,
                onSaved: renamed => {
                  onChanged(renamed)
                  replace(urlForCampaign(renamed.id, renamed.name))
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
              type: DialogType.CampaignEdit,
              initData: {
                campaignId: campaign.id,
                field: 'description',
                value: campaign.description,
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
              type: DialogType.CampaignDelete,
              initData: {
                campaignId: campaign.id,
                name: campaign.name,
                onDeleted: () => {
                  snackbarController.showSnackbar(t('campaigns.page.deleted', 'Campaign deleted'))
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
          setCampaignOfficial(campaign.id, !official, {
            onSuccess: ({ campaign }) => {
              snackbarController.showSnackbar(
                campaign.visibility === ScenarioVisibility.Official
                  ? 'Made official'
                  : 'No longer official',
              )
              onChanged(campaign)
            },
            onError: err => snackbarController.showSnackbar(`Couldn't change that: ${err.message}`),
          }),
        ),
    })
    if (campaign.delisted) {
      staffItems.push({
        text: 'List again',
        onClick: () =>
          dispatch(
            setCampaignDelisted(
              campaign.id,
              { delisted: false },
              {
                onSuccess: ({ campaign }) => {
                  snackbarController.showSnackbar('Listed again')
                  onChanged(campaign)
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
              type: DialogType.CampaignDelist,
              initData: {
                campaignId: campaign.id,
                name: campaign.name,
                reportId: reportParam ? (reportParam as CampaignReportId) : undefined,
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
          openDialog({ type: DialogType.CampaignReport, initData: { campaignId: campaign.id } }),
        ),
    })
  }
  const menuGroups = [ownerItems, staffItems, otherItems].filter(g => g.length)
  // A menu holding only the report item is shown as a button for it instead
  const reportOnly = menuGroups.length === 1 && menuGroups[0] === otherItems

  let playLabel: string
  if (allDone) {
    playLabel = t('campaigns.page.playAgain', 'Play again')
  } else if (anyDone) {
    playLabel = t('campaigns.page.playNext', 'Play next')
  } else {
    playLabel = t('campaigns.page.start', 'Start')
  }
  const opening = !!nextId && launcher.opening?.id === nextId
  const playButton = nextId ? (
    <FilledButton
      label={playLabel}
      iconStart={opening ? 'hourglass_top' : 'play_arrow'}
      disabled={!!launcher.blockedReason || !!launcher.opening}
      testName='campaign-play-next'
      onClick={() => onPlay(nextId)}
    />
  ) : null

  return (
    <HeaderGrid>
      <HeroFrame>
        <CampaignMosaic mapIds={campaign.previewMapIds} size={200} />
      </HeroFrame>
      <HeaderText>
        <Chips>
          <RoomChip>{t('campaigns.page.chip', 'Campaign')}</RoomChip>
          {official || unlisted ? (
            <RoomChip>{visibilityLabel(campaign.visibility, t)}</RoomChip>
          ) : null}
          {campaign.delisted ? (
            <RoomChip>{t('scenarios.page.delistedChip', 'Delisted')}</RoomChip>
          ) : null}
        </Chips>
        <TitleRow>
          <Title>{campaign.name}</Title>
          <Tooltip text={t('scenarios.page.copyLink', 'Copy link')} position='bottom' tabIndex={-1}>
            <IconButton
              icon={<MaterialIcon icon='link' />}
              ariaLabel={t('scenarios.page.copyLink', 'Copy link')}
              onClick={onCopyLink}
            />
          </Tooltip>
        </TitleRow>
        <Byline>
          <InlineParts>
            {t('scenarios.page.by', 'by')}
            <ConnectedUsername userId={campaign.authorId} />
          </InlineParts>
          <span>{campaignCountText(campaign.scenarioCount, t)}</span>
          {campaign.publishedAt && !unlisted ? (
            <span>
              {t('scenarios.page.publishedOn', 'Published {{date}}', {
                date: publishedDate.format(new Date(campaign.publishedAt)),
              })}
            </span>
          ) : null}
        </Byline>
        {copiedFrom ? (
          <Byline>
            <InlineParts>
              {t('scenarios.page.copiedFrom', 'Copied from')}
              <Link href={urlForCampaign(copiedFrom.id, copiedFrom.name)}>{copiedFrom.name}</Link>
              {t('scenarios.page.copiedFromBy', 'by')}
              <ConnectedUsername userId={copiedFrom.authorId} />
            </InlineParts>
          </Byline>
        ) : null}
        {unlisted && !campaign.delisted ? (
          <Notice>
            <MaterialIcon icon='link' size={20} />
            {t('campaigns.page.unlistedNotice', 'Only people with the link can see this campaign.')}
          </Notice>
        ) : null}
        {campaign.delisted ? (
          <>
            <Notice>
              <MaterialIcon icon='visibility_off' size={20} />
              {t('campaigns.page.delistedNotice', 'Staff took this campaign out of the listings.')}
            </Notice>
            {campaign.delisted.note ? (
              <NoticeDetail>{`“${campaign.delisted.note}”`}</NoticeDetail>
            ) : null}
          </>
        ) : null}

        <ActionRow>
          {playButton && launcher.blockedReason ? (
            <Tooltip text={launcher.blockedReason} position='bottom'>
              {playButton}
            </Tooltip>
          ) : (
            playButton
          )}
          {isAuthor ? null : (
            <OutlinedButton
              label={t('scenarios.page.makeCopy', 'Make a copy')}
              iconStart='content_copy'
              disabled={copying}
              testName='campaign-copy'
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
                testName='campaign-report'
                onClick={otherItems[0].onClick}
              />
            </Tooltip>
          ) : null}
          {!reportOnly && menuGroups.length ? (
            <>
              <Tooltip
                text={t('campaigns.page.actions', 'Campaign actions')}
                position='bottom'
                tabIndex={-1}>
                <IconButton
                  ref={anchorRef}
                  icon={<MaterialIcon icon='more_vert' />}
                  ariaLabel={t('campaigns.page.actions', 'Campaign actions')}
                  ariaHasPopup='menu'
                  ariaExpanded={menuOpen}
                  testName='campaign-actions'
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
      </HeaderText>
    </HeaderGrid>
  )
}

const ProseCard = styled(Card)`
  width: 100%;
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

const ProgressHead = styled.div`
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 4px 12px;
`

const ProgressCount = styled.div`
  ${titleLarge};
  color: var(--theme-on-surface);
`

const ProgressNote = styled.div`
  ${bodyMedium};
  color: var(--theme-on-surface-variant);
`

const ProgressBar = styled(CampaignProgressBar)`
  height: 8px;
`

/** How far the viewer is through the campaign, scenario by scenario. */
function ProgressCard({
  entries,
  done,
  total,
}: {
  entries: ReadonlyArray<ShownEntry>
  done: number
  total: number
}) {
  const { t } = useTranslation()
  let note: string
  if (done === total) {
    note = t('campaigns.page.allPassed', 'You passed every scenario in it.')
  } else if (!done) {
    note = t(
      'campaigns.page.notStarted',
      'Pass each scenario to move along. Play them in any order.',
    )
  } else {
    note = t('campaigns.page.progressNote', 'Play them in any order.')
  }
  return (
    <ProseCard>
      <SectionLabel>{t('scenarios.page.yourProgress', 'Your progress')}</SectionLabel>
      <ProgressHead>
        <ProgressCount data-test='campaign-progress'>
          {t('campaigns.progress.passed', '{{done}} of {{total}} passed', { done, total })}
        </ProgressCount>
        <ProgressNote>{note}</ProgressNote>
      </ProgressHead>
      <ProgressBar done={entries.filter(e => !e.deleted).map(e => e.done)} />
    </ProseCard>
  )
}

const ListSection = styled.section`
  width: 100%;

  display: flex;
  flex-direction: column;
  gap: 12px;
`

const ListHeader = styled.div`
  min-height: 40px;

  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 16px;
`

const ListTitle = styled.h2`
  ${titleLarge};
  flex: 1 1 auto;
  margin: 0;
`

const ListActions = styled.div`
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
`

/** The vertical gap between two scenarios of the list, which the path line between them spans. */
const ROW_GAP_PX = 8
/** The size of a step's marker, and where its center sits from the row's start edge. */
const MARKER_PX = 28
const MARKER_CENTER_X = 12 + MARKER_PX / 2

const EntryList = styled.ol`
  margin: 0;
  padding: 0;
  list-style: none;

  display: flex;
  flex-direction: column;
  gap: ${ROW_GAP_PX}px;
`

const EmptyList = styled.div`
  ${bodyMedium};
  padding: 24px 16px;

  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 12px;

  border: 1px dashed var(--theme-outline-variant);
  border-radius: 8px;
  color: var(--theme-on-surface-variant);
`

/** What the scenarios of the list look like for the viewer and how the owner works on the list. */
function ScenarioListSection({
  campaign,
  entries,
  nextId,
  isAuthor,
  launcher,
  onPlay,
  onReload,
}: {
  campaign: CampaignInfoJson
  entries: ShownEntry[]
  nextId?: SbScenarioId
  isAuthor: boolean
  launcher: ReturnType<typeof useScenarioLauncher>
  onPlay: (scenarioId: SbScenarioId) => void
  onReload: () => void
}) {
  const { t } = useTranslation()
  const dispatch = useAppDispatch()
  const snackbarController = useSnackbarController()
  const [editing, setEditing] = useState(false)
  const [saving, setSaving] = useState(false)
  const ids = entries.map(e => e.scenarioId)

  const save = (next: SbScenarioId[]) => {
    setSaving(true)
    dispatch(
      setCampaignScenarios(campaign.id, next, {
        onSuccess: () => {
          setSaving(false)
          onReload()
        },
        onError: err => {
          setSaving(false)
          snackbarController.showSnackbar(campaignErrorText(err, t))
        },
      }),
    )
  }

  const move = (index: number, by: number) => {
    const next = ids.slice()
    const [moved] = next.splice(index, 1)
    next.splice(index + by, 0, moved)
    save(next)
  }

  const onAdd = () =>
    dispatch(
      openDialog({
        type: DialogType.CampaignAddScenarios,
        initData: { campaignId: campaign.id, scenarioIds: ids, onAdded: onReload },
      }),
    )

  return (
    <ListSection data-test='campaign-scenarios'>
      <ListHeader>
        <ListTitle>{t('campaigns.page.scenarios', 'Scenarios')}</ListTitle>
        {isAuthor && entries.length ? (
          <ListActions>
            {entries.length > 1 || editing ? (
              <OutlinedButton
                label={
                  editing
                    ? t('campaigns.page.doneEditing', 'Done')
                    : t('campaigns.page.editList', 'Edit list')
                }
                iconStart={editing ? 'check' : 'edit'}
                testName='campaign-edit-list'
                onClick={() => setEditing(e => !e)}
              />
            ) : null}
            <OutlinedButton
              label={t('campaigns.page.addScenarios', 'Add scenarios')}
              iconStart='add'
              testName='campaign-add-scenarios'
              onClick={onAdd}
            />
          </ListActions>
        ) : null}
      </ListHeader>
      {entries.length ? (
        <EntryList>
          {entries.map((entry, i) => (
            <EntryRow
              key={entry.scenarioId}
              index={i}
              entry={entry}
              previousDone={i > 0 && entries[i - 1].done}
              isNext={entry.scenarioId === nextId}
              campaignAuthorId={campaign.authorId}
              isAuthor={isAuthor}
              editing={editing}
              saving={saving}
              isFirst={i === 0}
              isLast={i === entries.length - 1}
              launcher={launcher}
              onPlay={onPlay}
              onMove={by => move(i, by)}
              onRemove={() => save(ids.filter(id => id !== entry.scenarioId))}
            />
          ))}
        </EntryList>
      ) : (
        <EmptyList>
          {isAuthor
            ? t(
                'campaigns.page.emptyOwner',
                'No scenarios yet. Add your own, or public and official ones, in the order to ' +
                  'play them.',
              )
            : t('campaigns.page.empty', 'This campaign has no scenarios yet.')}
          {isAuthor ? (
            <OutlinedButton
              label={t('campaigns.page.addScenarios', 'Add scenarios')}
              iconStart='add'
              onClick={onAdd}
            />
          ) : null}
        </EmptyList>
      )}
    </ListSection>
  )
}

const pathLine = css`
  content: '';
  position: absolute;
  left: ${MARKER_CENTER_X - 1}px;
  width: 2px;
  pointer-events: none;
`

const Row = styled.li<{
  $done: boolean
  $previousDone: boolean
  $isFirst: boolean
  $isLast: boolean
  $next: boolean
}>`
  position: relative;
  min-height: 64px;
  padding: 8px 12px;

  display: flex;
  align-items: center;
  gap: 12px;

  border-radius: 6px;
  background-color: ${props =>
    props.$next ? 'var(--theme-container)' : 'var(--theme-container-low)'};
  outline: ${props => (props.$next ? '1px solid var(--theme-outline-variant)' : 'none')};

  &:has(a:hover) {
    background-color: var(--theme-container);
  }

  &:has(a:focus-visible) {
    outline: 2px solid var(--theme-primary);
  }

  /* The path from this step down to the next one */
  &::before {
    ${pathLine};
    display: ${props => (props.$isLast ? 'none' : 'block')};
    top: calc(50% + ${MARKER_PX / 2}px);
    bottom: -${ROW_GAP_PX}px;
    background-color: ${props =>
      props.$done ? 'var(--theme-positive)' : 'var(--theme-outline-variant)'};
  }

  /* The path into this step from the one above */
  &::after {
    ${pathLine};
    display: ${props => (props.$isFirst ? 'none' : 'block')};
    top: 0;
    bottom: calc(50% + ${MARKER_PX / 2}px);
    background-color: ${props =>
      props.$previousDone ? 'var(--theme-positive)' : 'var(--theme-outline-variant)'};
  }
`

const Marker = styled.div<{ $state: 'done' | 'next' | 'todo' | 'deleted' }>`
  ${labelLarge};
  position: relative;
  z-index: 1;
  width: ${MARKER_PX}px;
  height: ${MARKER_PX}px;
  flex-shrink: 0;

  display: flex;
  align-items: center;
  justify-content: center;

  border-radius: 50%;

  ${props => {
    switch (props.$state) {
      case 'done':
        return css`
          background-color: var(--theme-positive);
          color: var(--theme-on-positive, var(--theme-container-lowest));
        `
      case 'next':
        return css`
          border: 2px solid var(--theme-primary);
          background-color: var(--theme-container);
          color: var(--theme-primary);
        `
      case 'deleted':
        return css`
          border: 1px dashed var(--theme-outline);
          background-color: var(--theme-container-low);
          color: var(--theme-on-surface-variant);
        `
      default:
        return css`
          border: 1px solid var(--theme-outline);
          background-color: var(--theme-container-low);
          color: var(--theme-on-surface-variant);
        `
    }
  }}
`

const Thumb = styled(MapRowThumbnail)`
  background-color: var(--theme-container);
`

const EntryLink = styled(MapRowLink)`
  flex: 1 1 auto;
  min-width: 0;
`

/** Above the cover of the link it is in, so its cut-off text shows its Tooltip on hover. */
const EntryText = styled.div`
  position: relative;
  z-index: 1;
  flex: 1 1 auto;
  min-width: 0;

  display: flex;
  flex-direction: column;
  gap: 2px;
`

const DeletedName = styled(EllipsizedText)`
  ${bodyLarge};
  color: var(--theme-on-surface-variant);
  text-decoration: line-through;
`

const EntryMeta = styled.div`
  ${bodySmall};
  ${singleLine};
  min-width: 0;

  display: flex;
  align-items: center;
  gap: 4px;

  color: var(--color-grey-blue80);
`

const ChangeLine = styled.div`
  ${bodySmall};
  min-width: 0;

  display: flex;
  align-items: center;
  gap: 4px;

  color: var(--theme-on-surface-variant);
`

const EntryStatus = styled.div`
  ${labelMedium};
  ${singleLine};
  flex-shrink: 0;
  max-width: 40%;

  position: relative;
  z-index: 1;

  color: var(--theme-on-surface-variant);

  @container campaign-page (width < 520px) {
    display: none;
  }
`

const StatusLevel = styled(ScenarioLevel)`
  ${labelMedium};
  color: var(--theme-on-surface);
`

const NextText = styled.span`
  color: var(--theme-primary);
`

/** Sits above the link that covers the row, so they can be used. */
const EntryControls = styled.div`
  position: relative;
  z-index: 1;
  flex-shrink: 0;

  display: flex;
  align-items: center;
  gap: 2px;
`

/** The quiet line that tells how a scenario changed since it was added. */
function changeText(
  change: CampaignEntryChange,
  version: number | undefined,
  isAuthor: boolean,
  t: TFunction,
): string {
  switch (change) {
    case CampaignEntryChange.Deleted:
      return isAuthor
        ? t(
            'campaigns.change.deletedOwner',
            'This scenario was deleted, so it is skipped. Remove it from the list.',
          )
        : t('campaigns.change.deleted', 'This scenario was deleted, so it is skipped.')
    case CampaignEntryChange.Delisted:
      return t('campaigns.change.delisted', 'Staff took it out of the listings.')
    case CampaignEntryChange.Unlisted:
      return t('campaigns.change.unlisted', 'Its author made it unlisted since it was added.')
    case CampaignEntryChange.NewVersion:
      return t(
        'campaigns.change.newVersion',
        'Changed since it was added: players now play version {{version}}.',
        { version },
      )
    default:
      return change satisfies never
  }
}

function changeIcon(change: CampaignEntryChange): string {
  switch (change) {
    case CampaignEntryChange.Deleted:
      return 'delete'
    case CampaignEntryChange.Delisted:
    case CampaignEntryChange.Unlisted:
      return 'visibility_off'
    case CampaignEntryChange.NewVersion:
      return 'update'
    default:
      return change satisfies never
  }
}

/** One scenario of the list: its place, map, name, what changed, and where the viewer stands. */
function EntryRow({
  index,
  entry,
  previousDone,
  isNext,
  campaignAuthorId,
  isAuthor,
  editing,
  saving,
  isFirst,
  isLast,
  launcher,
  onPlay,
  onMove,
  onRemove,
}: {
  index: number
  entry: ShownEntry
  previousDone: boolean
  isNext: boolean
  campaignAuthorId: ScenarioInfoJson['authorId']
  isAuthor: boolean
  editing: boolean
  saving: boolean
  isFirst: boolean
  isLast: boolean
  launcher: ReturnType<typeof useScenarioLauncher>
  onPlay: (scenarioId: SbScenarioId) => void
  onMove: (by: number) => void
  onRemove: () => void
}) {
  const { t } = useTranslation()
  const selfUser = useSelfUser()
  const { scenario } = entry
  const map = useAppSelector(s => (scenario ? s.maps.byId.get(scenario.mapId) : undefined))
  const authorName = useAppSelector(s =>
    scenario ? s.users.byId.get(scenario.authorId)?.name : undefined,
  )
  const shown = scenario ? shownProgress(scenario.version, entry.progress) : undefined

  let markerState: 'done' | 'next' | 'todo' | 'deleted' = 'todo'
  if (entry.deleted) {
    markerState = 'deleted'
  } else if (entry.done) {
    markerState = 'done'
  } else if (isNext) {
    markerState = 'next'
  }

  let status: React.ReactNode = null
  if (selfUser && scenario && !entry.deleted) {
    if (shown?.best) {
      status = <StatusLevel best={shown.best.best} iconSize={20} />
    } else if (entry.done) {
      status = scenario.hasGoals
        ? t('scenarios.tile.passed', 'Passed')
        : t('campaigns.page.played', 'Played')
    } else if (shown?.row?.attempts && shown.row.version === scenario.version) {
      status = t('scenarios.tile.attempts', {
        defaultValue: '{{count}} attempts',
        defaultValue_one: '{{count}} attempt',
        count: shown.row.attempts,
      })
    } else if (isNext) {
      status = <NextText>{t('campaigns.page.upNext', 'Up next')}</NextText>
    }
  }

  const playLabel = t('scenarios.page.play', 'Play')
  const opening = launcher.opening?.id === entry.scenarioId

  const text = (
    <EntryText>
      {entry.deleted || !scenario ? (
        <DeletedName
          text={scenario?.name ?? t('campaigns.page.deletedScenario', 'Deleted scenario')}
        />
      ) : (
        <MapRowName text={scenario.name} />
      )}
      {scenario ? (
        <EntryMeta>
          <ScenarioMatchup race={scenario.race} opponentRaces={scenario.opponentRaces} />
          {map ? <span>· {filterColorCodes(map.name)}</span> : null}
          {authorName && scenario.authorId !== campaignAuthorId ? (
            <span>· {t('scenarios.tile.byAuthor', 'by {{author}}', { author: authorName })}</span>
          ) : null}
        </EntryMeta>
      ) : null}
      {entry.change ? (
        <ChangeLine data-test='campaign-entry-change'>
          <MaterialIcon icon={changeIcon(entry.change)} size={16} />
          {changeText(entry.change, scenario?.version, isAuthor, t)}
        </ChangeLine>
      ) : null}
    </EntryText>
  )

  return (
    <Row
      $done={entry.done}
      $previousDone={previousDone}
      $isFirst={isFirst}
      $isLast={isLast}
      $next={isNext}
      data-test='campaign-entry'>
      <Marker $state={markerState} aria-hidden={true}>
        {markerState === 'done' ? <MaterialIcon icon='check' size={18} /> : index + 1}
      </Marker>
      <Thumb>
        {scenario && !entry.deleted ? (
          <ScenarioMapImage
            map={map}
            unitBounds={scenario.unitBounds}
            size={48}
            noImageElem={<span />}
          />
        ) : null}
      </Thumb>
      {scenario && !entry.deleted ? (
        <EntryLink href={urlForScenario(scenario.id, scenario.name)}>{text}</EntryLink>
      ) : (
        text
      )}
      {editing ? null : <EntryStatus>{status}</EntryStatus>}
      <EntryControls>
        {editing ? (
          <>
            <Tooltip text={t('campaigns.page.moveUp', 'Move up')} position='bottom' tabIndex={-1}>
              <MapRowControlButton
                icon={<MaterialIcon icon='arrow_upward' />}
                ariaLabel={t('campaigns.page.moveUp', 'Move up')}
                disabled={saving || isFirst}
                testName='campaign-move-up'
                onClick={() => onMove(-1)}
              />
            </Tooltip>
            <Tooltip
              text={t('campaigns.page.moveDown', 'Move down')}
              position='bottom'
              tabIndex={-1}>
              <MapRowControlButton
                icon={<MaterialIcon icon='arrow_downward' />}
                ariaLabel={t('campaigns.page.moveDown', 'Move down')}
                disabled={saving || isLast}
                testName='campaign-move-down'
                onClick={() => onMove(1)}
              />
            </Tooltip>
            <Tooltip
              text={t('campaigns.page.remove', 'Remove from the campaign')}
              position='bottom'
              tabIndex={-1}>
              <MapRowControlButton
                icon={<MaterialIcon icon='close' />}
                ariaLabel={t('campaigns.page.remove', 'Remove from the campaign')}
                disabled={saving}
                testName='campaign-remove'
                onClick={onRemove}
              />
            </Tooltip>
          </>
        ) : null}
        {!editing && isAuthor && entry.deleted ? (
          <Tooltip
            text={t('campaigns.page.remove', 'Remove from the campaign')}
            position='bottom'
            tabIndex={-1}>
            <MapRowControlButton
              icon={<MaterialIcon icon='close' />}
              ariaLabel={t('campaigns.page.remove', 'Remove from the campaign')}
              disabled={saving}
              onClick={onRemove}
            />
          </Tooltip>
        ) : null}
        {!editing && IS_ELECTRON && scenario && !entry.deleted ? (
          <Tooltip text={launcher.blockedReason ?? playLabel} position='bottom' tabIndex={-1}>
            <MapRowControlButton
              icon={<MaterialIcon icon={opening ? 'hourglass_top' : 'play_arrow'} />}
              ariaLabel={playLabel}
              disabled={!!launcher.blockedReason || !!launcher.opening}
              onClick={() => onPlay(scenario.id)}
            />
          </Tooltip>
        ) : null}
      </EntryControls>
    </Row>
  )
}
