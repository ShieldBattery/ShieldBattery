import { TFunction } from 'i18next'
import { useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { SbMapId } from '../../common/maps'
import { CampaignInfoJson, CampaignProgress } from '../../common/sandbox/campaign-api'
import { ScenarioVisibility } from '../../common/sandbox/scenario-api'
import { urlForCampaign } from '../../common/sandbox/scenario-url'
import { MaterialIcon } from '../icons/material/material-icon'
import { RoomChip } from '../lobbies/room/room-parts'
import { Grid } from '../maps/map-catalog-list'
import { MapInfoImage } from '../maps/map-image'
import { Rail } from '../maps/map-rail'
import {
  MapRowControlButton,
  MapRowLink,
  MapRowName,
  MapRowText,
  MapRowThumbnail,
} from '../maps/map-row-parts'
import { TileBadge } from '../maps/map-tile'
import { OutlinedButton } from '../material/button'
import { Card } from '../material/card'
import { EllipsizedText } from '../material/ellipsized-text'
import { LinkButton } from '../material/link-button'
import { Tooltip } from '../material/tooltip'
import { LoadingDotsArea } from '../progress/dots'
import { useAppSelector } from '../redux-hooks'
import { bodySmall, labelMedium, labelSmall, singleLine, titleSmall } from '../styles/typography'
import { CampaignList } from './campaign-lists'
import {
  ListPlaceholder,
  LoadMoreRow,
  SCENARIO_RAIL_SIZE,
  SCENARIO_TILE_LAYOUT,
} from './scenario-browse'
import { visibilityLabel } from './scenario-text'

/** "7 of 10 passed", how far a viewer is through a campaign. */
export function campaignProgressText(progress: CampaignProgress, t: TFunction): string {
  return t('campaigns.progress.passed', '{{done}} of {{total}} passed', {
    done: progress.done,
    total: progress.total,
  })
}

/** "10 scenarios", how many scenarios a campaign holds. */
export function campaignCountText(count: number, t: TFunction): string {
  return t('campaigns.scenarioCount', {
    defaultValue: '{{count}} scenarios',
    defaultValue_one: '{{count}} scenario',
    count,
  })
}

const MosaicRoot = styled.div<{ $count: number }>`
  width: 100%;
  height: 100%;

  display: grid;
  grid-template-columns: ${props => (props.$count >= 2 ? '1fr 1fr' : '1fr')};
  grid-template-rows: ${props => (props.$count >= 3 ? '1fr 1fr' : '1fr')};
  gap: 2px;

  background-color: var(--theme-container-low);

  & > :first-child {
    grid-row: ${props => (props.$count === 3 ? 'span 2' : 'auto')};
  }
`

const MosaicCell = styled.div`
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  background-color: var(--theme-container);
`

const MosaicEmpty = styled.div`
  width: 100%;
  height: 100%;

  display: flex;
  align-items: center;
  justify-content: center;

  background-color: var(--theme-container);
  color: var(--theme-on-surface-variant);
`

/**
 * The maps of a campaign's first scenarios, tiled into one square: one map fills it, two split it,
 * three put the first beside the other two, four make a 2x2 grid.
 */
export function CampaignMosaic({
  mapIds,
  size,
  className,
}: {
  mapIds: ReadonlyArray<SbMapId>
  /** The size the square is drawn at, to pick the map images' resolution. */
  size: number
  className?: string
}) {
  const maps = useAppSelector(s => s.maps.byId)
  const count = mapIds.length
  if (!count) {
    return (
      <MosaicEmpty className={className}>
        <MaterialIcon icon='format_list_numbered' size={size >= 96 ? 48 : 24} />
      </MosaicEmpty>
    )
  }
  const cellSize = count === 1 ? size : Math.ceil(size / 2)
  return (
    <MosaicRoot className={className} $count={count}>
      {mapIds.map(id => {
        const map = maps.get(id)
        return (
          <MosaicCell key={id}>
            {map ? (
              <MapInfoImage map={map} size={cellSize} forceAspectRatio={1} noImageElem={<span />} />
            ) : null}
          </MosaicCell>
        )
      })}
    </MosaicRoot>
  )
}

const BarRoot = styled.div`
  width: 100%;
  height: 6px;

  display: flex;
  gap: 2px;
`

const BarSegment = styled.div<{ $done: boolean; $grow?: number }>`
  flex: ${props => props.$grow ?? 1} 1 0;
  min-width: 0;
  height: 100%;

  border-radius: 2px;
  background-color: ${props =>
    props.$done ? 'var(--theme-positive)' : 'rgb(from var(--theme-on-surface) r g b / 0.14)'};
`

/** The most segments a progress bar splits into, one per scenario, before it is drawn whole. */
const MAX_BAR_SEGMENTS = 24

/**
 * How far a viewer is through a campaign, as a bar of one segment per scenario, those done filled,
 * in order. Long campaigns get one bar, filled as far as they are done.
 */
export function CampaignProgressBar({
  done,
  className,
}: {
  /** Whether each playable scenario is done, in order. */
  done: ReadonlyArray<boolean>
  className?: string
}) {
  const total = done.length
  if (!total) {
    return null
  }
  if (total > MAX_BAR_SEGMENTS) {
    const doneCount = done.filter(d => d).length
    return (
      <BarRoot className={className}>
        {doneCount ? <BarSegment $done={true} $grow={doneCount} /> : null}
        {doneCount < total ? <BarSegment $done={false} $grow={total - doneCount} /> : null}
      </BarRoot>
    )
  }
  return (
    <BarRoot className={className}>
      {done.map((d, i) => (
        <BarSegment key={i} $done={d} />
      ))}
    </BarRoot>
  )
}

/** The progress bar of a campaign summed up as counts, done ones first. */
function summaryBar(progress: CampaignProgress): boolean[] {
  return Array.from({ length: progress.total }, (_, i) => i < progress.done)
}

const Root = styled.div`
  position: relative;
  min-width: 0;
`

const TileLink = styled(LinkButton)`
  display: flex;
  flex-direction: column;
  gap: 8px;

  border-radius: 8px;
  outline-offset: 2px;
`

const ImageBox = styled.div`
  position: relative;
  aspect-ratio: 1;
  width: 100%;
  overflow: hidden;

  border: 1px solid rgb(from var(--color-blue80) r g b / 0.12);
  border-radius: 6px;
  background-color: var(--theme-container-low);

  ${TileLink}:hover & {
    outline: 2px solid var(--theme-outline-variant);
  }
`

/** Marks a tile as a campaign rather than a single scenario. */
const CountBadge = styled.div`
  ${labelSmall};
  position: absolute;
  right: 8px;
  bottom: 8px;
  padding: 2px 8px 2px 6px;

  display: flex;
  align-items: center;
  gap: 4px;

  border-radius: 999px;
  background-color: rgb(from var(--theme-container-lowest) r g b / 0.88);
  color: var(--theme-on-surface);
  pointer-events: none;
`

const Text = styled.div`
  min-width: 0;
  padding-inline: 2px;

  display: flex;
  flex-direction: column;
  gap: 4px;
`

const Name = styled(EllipsizedText)`
  ${titleSmall};
  min-width: 0;
  color: var(--theme-on-surface);
`

const Signal = styled.div`
  ${labelSmall};
  ${singleLine};
  min-height: 20px;
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--color-grey-blue70);
`

const SignalText = styled.span`
  ${labelMedium};
  flex-shrink: 0;
  color: var(--theme-on-surface);
`

const SignalBar = styled(CampaignProgressBar)`
  flex: 1 1 auto;
  max-width: 120px;
`

const Footer = styled.div`
  min-height: 28px;
  padding-left: 2px;

  display: flex;
  align-items: center;
  gap: 8px;
`

const VisibilityChip = styled(RoomChip)`
  padding-block: 2px;
`

/**
 * The line that says where the viewer stands in a campaign: how many of its scenarios they passed,
 * once they passed any, or else who made it.
 */
function CampaignSignal({
  campaign,
  showAuthor,
}: {
  campaign: CampaignInfoJson
  showAuthor: boolean
}) {
  const { t } = useTranslation()
  const authorName = useAppSelector(s => s.users.byId.get(campaign.authorId)?.name)
  const progress = campaign.progress
  if (progress && progress.total && (progress.done || campaign.lastPlayedAt)) {
    return (
      <Signal>
        <SignalText>{campaignProgressText(progress, t)}</SignalText>
        <SignalBar done={summaryBar(progress)} />
      </Signal>
    )
  }
  return (
    <Signal>
      {showAuthor && authorName
        ? t('scenarios.tile.byAuthor', 'by {{author}}', { author: authorName })
        : null}
    </Signal>
  )
}

/**
 * A campaign as a tile: the maps of its first scenarios, its name, how many scenarios it holds and
 * where the viewer stands in it, linking to its page.
 */
export function CampaignTile({
  campaign,
  imageSize,
  showVisibility = false,
}: {
  campaign: CampaignInfoJson
  imageSize: number
  /** Whether the tile says who can see the campaign, as the viewer's own campaigns do. */
  showVisibility?: boolean
}) {
  const { t } = useTranslation()
  const official = campaign.visibility === ScenarioVisibility.Official

  return (
    <Root>
      <TileLink href={urlForCampaign(campaign.id, campaign.name)}>
        <ImageBox>
          <CampaignMosaic mapIds={campaign.previewMapIds} size={imageSize} />
          {official ? <TileBadge>{visibilityLabel(campaign.visibility, t)}</TileBadge> : null}
          <CountBadge>
            <MaterialIcon icon='format_list_numbered' size={16} />
            {campaignCountText(campaign.scenarioCount, t)}
          </CountBadge>
        </ImageBox>
        <Text>
          <Name text={campaign.name} />
          <CampaignSignal campaign={campaign} showAuthor={!showVisibility} />
        </Text>
      </TileLink>
      {showVisibility ? (
        <Footer>
          <VisibilityChip>{visibilityLabel(campaign.visibility, t)}</VisibilityChip>
        </Footer>
      ) : null}
    </Root>
  )
}

/** One row of campaign tiles, as many as fit, or the list's placeholder while it has none. */
export function CampaignRail({
  list,
  emptyText,
  emptyAction,
  showVisibility,
}: {
  list: CampaignList
  emptyText: string
  emptyAction?: React.ReactNode
  showVisibility?: boolean
}) {
  const { t } = useTranslation()
  if (!list.campaigns?.length) {
    return (
      <ListPlaceholder
        failed={list.failed}
        loaded={!!list.campaigns}
        onRetry={list.loadMore}
        errorText={t('campaigns.browse.loadError', "Couldn't load these campaigns")}
        emptyText={emptyText}
        emptyAction={emptyAction}
        quiet={true}
      />
    )
  }
  return (
    <Rail minCardWidth={SCENARIO_TILE_LAYOUT.minTileWidth} maxColumns={SCENARIO_RAIL_SIZE}>
      {list.campaigns.slice(0, SCENARIO_RAIL_SIZE).map(c => (
        <CampaignTile
          key={c.id}
          campaign={c}
          imageSize={SCENARIO_TILE_LAYOUT.imageSize}
          showVisibility={showVisibility}
        />
      ))}
    </Rail>
  )
}

/** Every campaign of a list in a grid of tiles, with a button that loads more of them. */
export function CampaignGrid({
  list,
  emptyText,
  emptyAction,
  showVisibility,
  quietEmpty,
}: {
  list: CampaignList
  emptyText: string
  emptyAction?: React.ReactNode
  showVisibility?: boolean
  quietEmpty?: boolean
}) {
  const { t } = useTranslation()
  const errorText = t('campaigns.browse.loadError', "Couldn't load these campaigns")
  if (!list.campaigns?.length) {
    return (
      <ListPlaceholder
        failed={list.failed}
        loaded={!!list.campaigns}
        onRetry={list.loadMore}
        errorText={errorText}
        emptyText={emptyText}
        emptyAction={emptyAction}
        quiet={quietEmpty}
      />
    )
  }
  return (
    <div>
      <Grid $minTileWidth={SCENARIO_TILE_LAYOUT.minTileWidth}>
        {list.campaigns.map(c => (
          <CampaignTile
            key={c.id}
            campaign={c}
            imageSize={SCENARIO_TILE_LAYOUT.imageSize}
            showVisibility={showVisibility}
          />
        ))}
      </Grid>
      {list.failed ? (
        <LoadMoreRow>
          <ListPlaceholder
            failed={true}
            loaded={true}
            onRetry={list.loadMore}
            errorText={errorText}
            emptyText=''
          />
        </LoadMoreRow>
      ) : null}
      {list.loading ? <LoadingDotsArea /> : null}
      {list.hasMore && !list.loading && !list.failed ? (
        <LoadMoreRow>
          <OutlinedButton
            label={t('scenarios.browse.loadMore', 'Load more')}
            onClick={list.loadMore}
          />
        </LoadMoreRow>
      ) : null}
    </div>
  )
}

const RecentRoot = styled(Card)`
  position: relative;
  min-height: 72px;
  padding: 8px 8px 8px 12px;

  display: flex;
  align-items: center;
  gap: 8px;

  border-radius: 6px;

  &:hover {
    background-color: var(--theme-container);
  }

  &:has(a:focus-visible) {
    outline: 2px solid var(--theme-primary);
  }
`

const RecentLink = styled(MapRowLink)`
  flex: 1 1 auto;
`

const RecentThumbnail = styled(MapRowThumbnail)`
  width: 56px;
  height: 56px;
`

const RecentMeta = styled.div`
  ${bodySmall};
  ${singleLine};
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--color-grey-blue80);
`

const RecentBar = styled(CampaignProgressBar)`
  width: 64px;
  flex-shrink: 0;
`

/** Sits above the link that covers the card, so it can be used. */
const RecentPlay = styled.div`
  position: relative;
  z-index: 1;
  flex-shrink: 0;
`

/**
 * A campaign the viewer is part way through, as a compact card linking to its page: its maps, its
 * name and how far they got. In the app it also plays the next scenario.
 */
export function CampaignRecentCard({
  campaign,
  onPlayNext,
  playBlockedReason,
  opening,
}: {
  campaign: CampaignInfoJson
  /** Plays the campaign's next scenario, where the card offers to. */
  onPlayNext?: () => void
  playBlockedReason?: string
  /** Whether the next scenario is being opened. */
  opening?: boolean
}) {
  const { t } = useTranslation()
  const progress = campaign.progress
  const playLabel = t('campaigns.page.playNext', 'Play next')

  return (
    <RecentRoot as='li'>
      <RecentLink href={urlForCampaign(campaign.id, campaign.name)}>
        <RecentThumbnail>
          <CampaignMosaic mapIds={campaign.previewMapIds} size={64} />
        </RecentThumbnail>
        <MapRowText>
          <MapRowName text={campaign.name} />
          <RecentMeta>
            {progress ? <span>{campaignProgressText(progress, t)}</span> : null}
            {progress ? <RecentBar done={summaryBar(progress)} /> : null}
          </RecentMeta>
        </MapRowText>
      </RecentLink>
      {onPlayNext ? (
        <RecentPlay>
          <Tooltip text={playBlockedReason ?? playLabel} position='bottom' tabIndex={-1}>
            <MapRowControlButton
              icon={<MaterialIcon icon={opening ? 'hourglass_top' : 'play_arrow'} />}
              ariaLabel={playLabel}
              disabled={!!playBlockedReason || opening}
              onClick={onPlayNext}
            />
          </Tooltip>
        </RecentPlay>
      ) : null}
    </RecentRoot>
  )
}
