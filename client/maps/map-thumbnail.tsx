import * as React from 'react'
import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { ReadonlyDeep, Simplify } from 'type-fest'
import { useQuery } from 'urql'
import { LocalMapFileDetails, localMapImageUrl, localMapName } from '../../common/map-library'
import { urlForMap } from '../../common/map-url'
import { MapImageInfo, SbMapId } from '../../common/maps'
import { MatchmakingType, matchmakingTypeToLabel } from '../../common/matchmaking'
import { useSelfPermissions, useSelfUser } from '../auth/auth-utils'
import { openDialog } from '../dialogs/action-creators'
import { DialogType } from '../dialogs/dialog-type'
import { graphql } from '../gql'
import { IconRoot, MaterialIcon } from '../icons/material/material-icon'
import { IconButton } from '../material/button'
import { MenuItem } from '../material/menu/item'
import { MenuList } from '../material/menu/menu'
import { Popover, usePopoverController, useRefAnchorPosition } from '../material/popover'
import { Tooltip } from '../material/tooltip'
import { push } from '../navigation/routing'
import { LoadingDotsArea } from '../progress/dots'
import { useAppDispatch, useAppSelector } from '../redux-hooks'
import { useSnackbarController } from '../snackbars/snackbar-overlay'
import { styledWithAttrs } from '../styles/styled-with-attrs'
import { labelMedium, singleLine, titleMedium } from '../styles/typography'
import {
  batchGetMapInfo,
  openLocalMapPreviewDialog,
  openMapPreviewDialog,
  regenMapImage,
  removeFromMyMaps,
} from './action-creators'
import { useToggleMapFavorite } from './map-favorites'
import { MapInfoImage } from './map-image'

// The overlay chrome self-hides on small tiles so the map art stays recognizable: the two 48px
// corner icon buttons collide with each other below ~176px wide, and the 48px-tall name bar
// swallows nearly half the art below ~120px, so each disappears below its own threshold.
const Container = styled.div`
  position: relative;
  width: 100%;
  height: 100%;
  border-radius: 4px;
  contain: content;
  container-type: inline-size;
`

const TEXT_PROTECTION_HEIGHT_PX = 48

const SelectedIcon = styled.span<{ $isSelected?: boolean; $textProtection?: boolean }>`
  width: var(--sb-map-thumbnail-selected-icon-size, 64px);
  height: var(--sb-map-thumbnail-selected-icon-size, 64px);
  margin-bottom: ${props =>
    props.$textProtection ? Math.floor(TEXT_PROTECTION_HEIGHT_PX / 2) : 0}px;
  opacity: ${props => (props.$isSelected ? 0.5 : 0)};

  transition: opacity 100ms linear;

  & > svg {
    width: 100%;
    height: 100%;
  }

  & > ${IconRoot} {
    width: 100%;
    height: 100%;
    font-size: var(--sb-map-thumbnail-selected-icon-size, 64px);
  }
`

const Overlay = styled.div<{
  $isSelected?: boolean
  $isFocused?: boolean
  $textProtection?: boolean
}>`
  position: absolute;
  top: 0;
  left: 0;
  width: 100%;
  height: 100%;
  display: flex;
  justify-content: center;
  align-items: center;

  &:hover {
    cursor: pointer;

    & > ${SelectedIcon} {
      opacity: 0.25;
    }
  }

  &::before {
    position: absolute;
    top: 0;
    left: 0;
    width: 100%;
    height: 100%;
    content: '';
    pointer-events: none;

    background-color: var(--sb-map-thumbnail-selected-color, var(--color-amber95));
    opacity: ${props => {
      // TODO(tec27): Use a focus outline for :focus-visible instead of changing opacity only
      if (props.$isFocused) {
        return 0.32
      } else if (props.$isSelected) {
        return 0.24
      } else {
        return 0
      }
    }};
    transition: opacity 100ms linear;
  }

  &:hover::before {
    opacity: ${props => {
      if (props.$isFocused) {
        return 0.36
      } else if (props.$isSelected) {
        return 0.28
      } else {
        return 0.12
      }
    }};
  }
`

const MapPreviewIcon = styled(IconButton)`
  position: absolute;
  top: 4px;
  left: 4px;

  @container (max-width: 175px) {
    display: none;
  }
`

const FavoriteActionIcon = styled(IconButton)`
  position: absolute;
  top: 4px;
  right: 4px;

  @container (max-width: 175px) {
    display: none;
  }
`

const TextProtection = styled.div`
  position: absolute;
  bottom: 0;
  width: 100%;
  height: ${TEXT_PROTECTION_HEIGHT_PX}px;
  padding: 0 4px 0 12px;

  display: flex;
  align-items: center;
  justify-content: space-between;

  background-color: rgb(from var(--color-blue10) r g b / 0.5);

  @container (max-width: 119px) {
    display: none;
  }
`

const MapPoolChips = styled.div<{ $aboveInfoLayer?: boolean }>`
  position: absolute;
  right: 4px;
  bottom: ${props => (props.$aboveInfoLayer ? TEXT_PROTECTION_HEIGHT_PX + 4 : 4)}px;
  max-width: calc(100% - 8px);

  display: flex;
  flex-wrap: wrap-reverse;
  justify-content: flex-end;
  gap: 4px;

  /* Clicks between the chips fall through to the tile's overlay. */
  pointer-events: none;

  @container (max-width: 175px) {
    display: none;
  }
`

const MapPoolChip = styled(Tooltip)<{ $emphasized?: boolean }>`
  ${labelMedium};
  ${singleLine};
  /* The emphasized chip's border takes the place of 1px of padding to keep chip heights equal. */
  padding: ${props => (props.$emphasized ? '1px 7px' : '2px 8px')};
  /* Hoverable so the chip can show its tooltip. */
  pointer-events: auto;

  border: ${props => (props.$emphasized ? '1px solid var(--theme-amber)' : 'none')};
  border-radius: 999px;
  background-color: rgb(from var(--color-blue10) r g b / 0.72);
  color: ${props => (props.$emphasized ? 'var(--theme-amber)' : 'var(--theme-on-surface)')};
  text-transform: ${props => (props.$emphasized ? 'uppercase' : 'none')};
`

const MapName = styled.div`
  ${titleMedium};
  ${singleLine};
  color: var(--theme-on-surface);
`

const MapActionButton = styled(IconButton)`
  flex-shrink: 0;
  min-height: 40px;
  width: 40px;
  margin-left: 4px;
  padding: 0;

  line-height: 40px;
`

const NoImageContainer = styled.div`
  width: 100%;
  height: 100%;

  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;

  background-color: var(--theme-container);
  color: var(--theme-on-surface-variant);
`

const NoImageIcon = styledWithAttrs(MaterialIcon, { icon: 'image', size: 96 })`
  margin-bottom: 24px;
`

const NoImage = () => (
  <NoImageContainer>
    <NoImageIcon />
  </NoImageContainer>
)

export interface MapThumbnailProps {
  map: ReadonlyDeep<MapImageInfo & { id: SbMapId }>
  className?: string
  style?: React.CSSProperties
  forceAspectRatio?: number
  size?: number
  showInfoLayer?: boolean
  isFavorited?: boolean
  isSelected?: boolean
  isFocused?: boolean
  selectedIcon?: React.ReactNode
  /**
   * Labels of the matchmaking modes whose current map pool contains this map, shown as chips in
   * the bottom-right corner.
   */
  mapPoolLabels?: ReadonlyArray<string>
  /** An emphasized chip shown before the map pool chips, e.g. to mark the map as new. */
  highlightChip?: { label: string; tooltip: string }
  onClick?: (event: React.MouseEvent) => void
  onDownload?: (mapId: SbMapId) => void
  onPreview?: () => void
  onAddToFavorites?: (mapId: SbMapId) => void
  onRemoveFromFavorites?: (mapId: SbMapId) => void
  onMapDetails?: (mapId: SbMapId) => void
  /** Removes the map from the current user's own maps. */
  onRemove?: (mapId: SbMapId) => void
  onRegenMapImage?: (mapId: SbMapId) => void
}

export function MapThumbnail({
  map,
  className,
  style,
  forceAspectRatio,
  size,
  showInfoLayer,
  isFavorited,
  isSelected,
  isFocused,
  selectedIcon,
  mapPoolLabels,
  highlightChip,
  onClick,
  onDownload,
  onPreview,
  onAddToFavorites,
  onRemoveFromFavorites,
  onMapDetails,
  onRemove,
  onRegenMapImage,
}: MapThumbnailProps) {
  const { t } = useTranslation()
  const [anchorRef, anchorX, anchorY, refreshAnchorPos] = useRefAnchorPosition('right', 'top')
  const [menuOpen, openMenu, closeMenu] = usePopoverController({ refreshAnchorPos })

  const onActionClick = useCallback(
    (handler: () => void) => {
      handler()
      closeMenu()
    },
    [closeMenu],
  )

  const mapActions: Array<[text: string, handler: () => void]> = []
  if (onMapDetails) {
    mapActions.push([
      t('maps.thumbnail.viewMapDetails', 'View map details'),
      () => onMapDetails(map.id),
    ])
  }
  if (onDownload) {
    mapActions.push([t('maps.thumbnail.downloadMap', 'Download'), () => onDownload(map.id)])
  }

  if (onAddToFavorites && onRemoveFromFavorites) {
    mapActions.push([
      isFavorited
        ? t('maps.thumbnail.removeFromStarred', 'Remove from Starred')
        : t('maps.thumbnail.addToStarred', 'Add to Starred'),
      () => (isFavorited ? onRemoveFromFavorites(map.id) : onAddToFavorites(map.id)),
    ])
  }
  if (onRegenMapImage) {
    mapActions.push([
      t('maps.thumbnail.regenerateImage', 'Regenerate image'),
      () => onRegenMapImage(map.id),
    ])
  }
  if (onRemove) {
    mapActions.push([
      t('maps.thumbnail.removeFromMyMaps', 'Remove from Your maps'),
      () => onRemove(map.id),
    ])
  }

  const actions = mapActions.map(([text, handler], i) => (
    <MenuItem key={i} text={text} onClick={() => onActionClick(handler)} />
  ))

  return (
    <Container className={className} style={style}>
      <MapInfoImage
        map={map}
        size={size}
        noImageElem={<NoImage />}
        forceAspectRatio={forceAspectRatio}
      />
      {onClick ? (
        <Overlay
          $isSelected={isSelected}
          $isFocused={isFocused}
          $textProtection={showInfoLayer}
          onClick={onClick}>
          <SelectedIcon $isSelected={isSelected} $textProtection={showInfoLayer}>
            {selectedIcon}
          </SelectedIcon>
        </Overlay>
      ) : null}
      {onPreview ? (
        <MapPreviewIcon
          icon={<MaterialIcon icon='zoom_in' />}
          title={t('maps.thumbnail.showMapPreview', 'Show map preview')}
          onClick={onPreview}
        />
      ) : null}
      {onAddToFavorites && onRemoveFromFavorites ? (
        <FavoriteActionIcon
          icon={<MaterialIcon icon='star' filled={isFavorited} />}
          title={
            isFavorited
              ? t('maps.thumbnail.removeFromStarred', 'Remove from Starred')
              : t('maps.thumbnail.addToStarred', 'Add to Starred')
          }
          onClick={
            isFavorited ? () => onRemoveFromFavorites(map.id) : () => onAddToFavorites(map.id)
          }
        />
      ) : null}
      {highlightChip || mapPoolLabels?.length ? (
        <MapPoolChips $aboveInfoLayer={showInfoLayer} onClick={onClick}>
          {highlightChip ? (
            <MapPoolChip
              text={highlightChip.tooltip}
              position='top'
              tabIndex={-1}
              $emphasized={true}>
              {highlightChip.label}
            </MapPoolChip>
          ) : null}
          {mapPoolLabels?.map(label => (
            <MapPoolChip
              key={label}
              text={t('maps.thumbnail.mapPoolChipTooltip', 'In the current {{mode}} ladder pool', {
                mode: label,
              })}
              position='top'
              tabIndex={-1}>
              {label}
            </MapPoolChip>
          ))}
        </MapPoolChips>
      ) : null}
      {showInfoLayer ? (
        <TextProtection>
          <MapName title={map.name}>{map.name}</MapName>
          {actions.length ? (
            <>
              <MapActionButton
                ref={anchorRef}
                icon={<MaterialIcon icon='more_vert' />}
                title={t('maps.thumbnail.mapActions', 'Map actions')}
                onClick={openMenu}
              />
              <Popover
                open={menuOpen}
                onDismiss={closeMenu}
                anchorX={anchorX ?? 0}
                anchorY={anchorY ?? 0}
                originX='right'
                originY='top'>
                <MenuList>{actions}</MenuList>
              </Popover>
            </>
          ) : null}
        </TextProtection>
      ) : null}
    </Container>
  )
}

const LocalMapImg = styled.img`
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
`

/**
 * The thumbnail of a map file on this PC that the server doesn't have, with the image the app draws
 * of it from the StarCraft install.
 */
export function LocalMapThumbnail({
  file,
  showInfoLayer = false,
  hasMapPreviewAction = false,
  onClick,
}: {
  file: LocalMapFileDetails
  showInfoLayer?: boolean
  hasMapPreviewAction?: boolean
  onClick?: (event: React.MouseEvent) => void
}) {
  const { t } = useTranslation()
  const dispatch = useAppDispatch()
  // The save whose image couldn't be made (without a StarCraft folder, none can)
  const [failedHash, setFailedHash] = useState<string>()
  const { hash, format, map } = file
  const name = localMapName(file)
  const hasImage = failedHash !== hash

  return (
    <Container>
      {hasImage ? (
        <LocalMapImg
          src={localMapImageUrl(hash)}
          alt={name}
          draggable={false}
          decoding='async'
          onError={() => setFailedHash(hash)}
        />
      ) : (
        <NoImage />
      )}
      {onClick ? <Overlay $textProtection={showInfoLayer} onClick={onClick} /> : null}
      {hasMapPreviewAction && hasImage ? (
        <MapPreviewIcon
          icon={<MaterialIcon icon='zoom_in' />}
          title={t('maps.thumbnail.showMapPreview', 'Show map preview')}
          onClick={() =>
            dispatch(
              openLocalMapPreviewDialog({
                name,
                hash,
                format,
                width: map.width,
                height: map.height,
              }),
            )
          }
        />
      ) : null}
      {showInfoLayer ? (
        <TextProtection>
          <MapName title={name}>{name}</MapName>
        </TextProtection>
      ) : null}
    </Container>
  )
}

const MapThumbnailLadderPoolsQuery = graphql(/* GraphQL */ `
  query MapThumbnailLadderPools($id: SbMapId!) {
    map(id: $id) {
      id
      ladderPools
    }
  }
`)

/**
 * Requests results without suspending: the thumbnail shows without its chips until they load.
 * Module-level so the query sees the same context every render.
 */
const NO_SUSPENSE_CONTEXT = { suspense: false }

type ReduxMapThumbnailProps = Simplify<
  Omit<
    MapThumbnailProps,
    | 'map'
    | 'isFavorited'
    | 'onMapDetails'
    | 'onRegenMapImage'
    | 'onPreview'
    | 'mapPoolLabels'
    | 'onAddToFavorites'
    | 'onRemoveFromFavorites'
  > & {
    mapId: SbMapId
    hasMapDetailsAction?: boolean
    hasDownloadAction?: boolean
    hasFavoriteAction?: boolean
    hasMapPreviewAction?: boolean
    hasRegenMapImageAction?: boolean
    /** Whether to show a chip for each matchmaking mode whose current map pool has this map. */
    hasMapPoolChips?: boolean
  }
>

type ReduxMapThumbnailContentProps = Omit<ReduxMapThumbnailProps, 'hasMapPoolChips'> & {
  /** The matchmaking modes whose current map pool has this map, each shown as a chip. */
  mapPoolTypes?: ReadonlyArray<MatchmakingType>
}

export function ReduxMapThumbnail({ hasMapPoolChips = false, ...props }: ReduxMapThumbnailProps) {
  return hasMapPoolChips ? (
    <ReduxMapThumbnailWithPools {...props} />
  ) : (
    <ReduxMapThumbnailContent {...props} />
  )
}

/** A thumbnail with a chip for each matchmaking mode whose current map pool has the map. */
function ReduxMapThumbnailWithPools(props: Omit<ReduxMapThumbnailProps, 'hasMapPoolChips'>) {
  const [{ data }] = useQuery({
    query: MapThumbnailLadderPoolsQuery,
    variables: { id: props.mapId },
    requestPolicy: 'cache-and-network',
    context: NO_SUSPENSE_CONTEXT,
  })
  return <ReduxMapThumbnailContent {...props} mapPoolTypes={data?.map?.ladderPools} />
}

function ReduxMapThumbnailContent({
  mapId,
  hasMapDetailsAction = true,
  hasDownloadAction = true,
  hasFavoriteAction = true,
  hasMapPreviewAction = true,
  hasRegenMapImageAction = true,
  mapPoolTypes,
  ...props
}: ReduxMapThumbnailContentProps) {
  const { t } = useTranslation()
  const dispatch = useAppDispatch()
  const selfUser = useSelfUser()
  const selfPermissions = useSelfPermissions()

  const snackbarController = useSnackbarController()

  const map = useAppSelector(s => s.maps.byId.get(mapId))
  const favoritedMapIds = useAppSelector(s => s.maps.favoritedMapIds)
  const libraryMapIds = useAppSelector(s => s.maps.libraryMapIds)
  // A favorite is of the map a file is in, so this goes through the same path as the map page and
  // catalog, which keeps every file of the map (in Redux and the GraphQL cache) in step
  const [toggleFavorite] = useToggleMapFavorite()

  useEffect(() => {
    dispatch(batchGetMapInfo(mapId))
  }, [dispatch, mapId])

  if (!map) {
    // TODO(tec27): Build a loading skeleton for this instead
    return (
      <Container className={props.className} style={props.style}>
        <LoadingDotsArea />
      </Container>
    )
  }
  const isFavorited = favoritedMapIds.has(map.id)
  const canOpenMapDetails = hasMapDetailsAction
  const canFavorite = selfUser && hasFavoriteAction
  const canPreviewMap = hasMapPreviewAction
  const canManageMaps = !!selfPermissions?.manageMaps
  const canRemoveMap = !!selfUser && !!props.onRemove && libraryMapIds.has(map.id)
  const canRegenMapImage = selfUser && canManageMaps && hasRegenMapImageAction

  return (
    <MapThumbnail
      {...props}
      map={map}
      isFavorited={isFavorited}
      mapPoolLabels={mapPoolTypes?.map(type => matchmakingTypeToLabel(type, t))}
      onMapDetails={canOpenMapDetails ? () => push(urlForMap(map.id, map.name)) : undefined}
      onDownload={
        hasDownloadAction
          ? mapId => {
              dispatch(openDialog({ type: DialogType.MapDownload, initData: { mapId } }))
            }
          : undefined
      }
      onAddToFavorites={
        canFavorite ? mapId => toggleFavorite({ id: mapId, isFavorited: false }) : undefined
      }
      onRemoveFromFavorites={
        canFavorite ? mapId => toggleFavorite({ id: mapId, isFavorited: true }) : undefined
      }
      onPreview={canPreviewMap ? () => dispatch(openMapPreviewDialog(map.id)) : undefined}
      onRemove={
        canRemoveMap
          ? mapId => {
              dispatch(
                removeFromMyMaps(
                  mapId,
                  { allVersions: false },
                  {
                    onSuccess: () => {
                      props.onRemove?.(mapId)
                      snackbarController.showSnackbar(
                        t('maps.server.removedFromMyMaps', 'Removed from Your maps'),
                      )
                    },
                    onError: () => {
                      snackbarController.showSnackbar(
                        t('maps.server.removeFromMyMapsError', "Couldn't remove from Your maps"),
                      )
                    },
                  },
                ),
              )
            }
          : undefined
      }
      onRegenMapImage={
        canRegenMapImage
          ? mapId => {
              dispatch(
                regenMapImage(mapId, {
                  onSuccess: () => {
                    snackbarController.showSnackbar(
                      t('maps.server.regenerated', 'Images regenerated'),
                    )
                  },
                  onError: () => {
                    snackbarController.showSnackbar(
                      t('maps.server.regenerateError', "Couldn't regenerate map images"),
                    )
                  },
                }),
              )
            }
          : undefined
      }
    />
  )
}
