import * as React from 'react'
import { useEffect } from 'react'
import styled from 'styled-components'
import { ReadonlyDeep } from 'type-fest'
import { localMapLargeImageUrl } from '../../common/map-library'
import { MapInfoJson, SbMapId } from '../../common/maps'
import { CommonDialogProps } from '../dialogs/common-dialog-props'
import { LocalMapPreviewFile } from '../dialogs/dialog-type'
import { Dialog } from '../material/dialog'
import { useAppDispatch, useAppSelector } from '../redux-hooks'
import { batchGetMapInfo } from './action-creators'
import { useMapTileSource } from './map-tile-source'
import {
  FloatingZoomControls,
  MapImageBox,
  MapViewImage,
  useViewTransform,
  Viewport,
} from './map-viewport'

const StyledDialog = styled(Dialog)`
  --sb-map-preview-aspect-ratio: calc(var(--sb-map-width, 1) / var(--sb-map-height, 1));

  --sb-map-preview-height-restricted: calc((100vh - 160px) * var(--sb-map-preview-aspect-ratio));
  --sb-map-preview-width-restricted: calc(100% - 160px);

  /**
    We remove the background here and put it on the image instead, because sometimes rounding leads
    to them being different heights. This does cause an artifact with the shadow (it appears to
    start several pixels after the image), but this is less noticeable than the background color.
  */
  background-color: transparent;
  max-width: min(var(--sb-map-preview-height-restricted), var(--sb-map-preview-width-restricted));
`

/** The frame of a preview dialog: as large as the window allows for a map of this size in tiles. */
function PreviewDialog({
  title,
  width,
  height,
  onCancel,
  children,
}: {
  title: string
  width: number | undefined
  height: number | undefined
  onCancel: CommonDialogProps['onCancel']
  children: React.ReactNode
}) {
  const style = {
    '--sb-map-width': width,
    '--sb-map-height': height,
  } as React.CSSProperties
  return (
    <StyledDialog
      style={style}
      onCancel={onCancel}
      fullBleed={true}
      showCloseButton={true}
      title={title}>
      {children}
    </StyledDialog>
  )
}

export interface MapPreviewDialogProps extends CommonDialogProps {
  mapId: SbMapId
}

export function MapPreviewDialog({ mapId, onCancel }: MapPreviewDialogProps) {
  const dispatch = useAppDispatch()
  const map = useAppSelector(s => s.maps.byId.get(mapId))
  useEffect(() => {
    dispatch(batchGetMapInfo(mapId))
  }, [dispatch, mapId])

  return (
    <PreviewDialog
      title={map?.name ?? ''}
      width={map?.mapData.width}
      height={map?.mapData.height}
      onCancel={onCancel}>
      {map ? <ZoomableMap mapId={mapId} map={map} /> : null}
    </PreviewDialog>
  )
}

export interface LocalMapPreviewDialogProps extends CommonDialogProps {
  file: LocalMapPreviewFile
}

/** The preview of a map file on this PC, which the server doesn't need to have. */
export function LocalMapPreviewDialog({ file, onCancel }: LocalMapPreviewDialogProps) {
  const { name, hash, format, width, height } = file
  return (
    <PreviewDialog title={name} width={width} height={height} onCancel={onCancel}>
      <ZoomableImage
        view={useViewTransform()}
        size={{ width, height }}
        image={{
          name,
          imageUrl: localMapLargeImageUrl(hash),
          width,
          height,
          imageInfo: { name, mapData: { width, height } },
          tiles: { hash, format },
        }}
      />
    </PreviewDialog>
  )
}

const ViewerRoot = styled.div`
  position: relative;
  width: 100%;
`

/** Shaped like the map, so at zoom 1 the map fills it exactly. */
const PreviewViewport = styled(Viewport)`
  width: 100%;
  aspect-ratio: var(--sb-map-width, 1) / var(--sb-map-height, 1);
  border-radius: 4px;
  background-color: var(--theme-container-low);
`

function ZoomableMap({ mapId, map }: { mapId: SbMapId; map: ReadonlyDeep<MapInfoJson> }) {
  const view = useViewTransform()
  // The full-detail tiles need the map file, which isn't worth downloading for a look at the map.
  const tiles = useMapTileSource(mapId, view.transform.zoom > 1)

  const imageUrl = map.image2048Url ?? map.image1024Url ?? map.image512Url ?? map.image256Url
  const image: MapViewImage | undefined = imageUrl
    ? {
        name: map.name,
        imageUrl,
        width: map.mapData.width,
        height: map.mapData.height,
        imageInfo: map,
        tiles,
      }
    : undefined

  return <ZoomableImage view={view} size={map.mapData} image={image} />
}

function ZoomableImage({
  view,
  size,
  image,
}: {
  view: ReturnType<typeof useViewTransform>
  /** Map size in tiles. */
  size: { width: number; height: number }
  image: MapViewImage | undefined
}) {
  return (
    <ViewerRoot>
      <PreviewViewport
        transform={view.transform}
        onTransform={view.onTransform}
        onSize={view.onSize}
        tiles={size}
        content={frame =>
          image ? <MapImageBox image={image} frame={frame} showSpawns={true} /> : null
        }
      />
      <FloatingZoomControls view={view} />
    </ViewerRoot>
  )
}
