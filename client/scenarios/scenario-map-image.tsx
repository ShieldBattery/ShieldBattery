import * as React from 'react'
import styled from 'styled-components'
import { ReadonlyDeep } from 'type-fest'
import { MapImageInfo, mapImageSrcSet } from '../../common/maps'
import { ScenarioUnitBounds } from '../../common/sandbox/scenario-api'
import { MapInfoImage, MapNoImage } from '../maps/map-image'
import { scenarioImageCrop } from './scenario-image-crop'

const CropBox = styled.div`
  position: relative;
  width: 100%;
  height: 100%;
  overflow: hidden;
`

/** The whole map's image, scaled and placed so that only the crop shows in its square box. */
const CropImage = styled.img`
  position: absolute;
  display: block;
  max-width: none;
`

/**
 * The image of the map a scenario is on, as a square cropped to where its units start (so the
 * scenarios of one map tell apart), or the whole map's image where that isn't known. Fills its
 * box, which must be square.
 */
export function ScenarioMapImage({
  map,
  unitBounds,
  size,
  noImageElem = <MapNoImage />,
}: {
  map: ReadonlyDeep<MapImageInfo> | undefined
  unitBounds: ReadonlyDeep<ScenarioUnitBounds> | undefined
  /** The width of the box in CSS pixels, which picks the size of the image loaded. */
  size: number
  noImageElem?: React.ReactNode
}) {
  if (!map?.image256Url) {
    return <>{noImageElem}</>
  }
  const { width, height } = map.mapData
  const crop = scenarioImageCrop(unitBounds, width, height)
  if (!crop) {
    return <MapInfoImage map={map} size={size} forceAspectRatio={1} noImageElem={noImageElem} />
  }

  const mapWidth = width * 32
  const mapHeight = height * 32
  const toPercent = (pixels: number) => `${(pixels / crop.size) * 100}%`
  return (
    <CropBox>
      <CropImage
        srcSet={mapImageSrcSet(map)}
        sizes={`${Math.ceil((size * mapWidth) / crop.size)}px`}
        src={map.image256Url}
        alt={map.name}
        draggable={false}
        decoding='async'
        loading='lazy'
        style={{
          width: toPercent(mapWidth),
          height: toPercent(mapHeight),
          left: toPercent(-crop.left),
          top: toPercent(-crop.top),
        }}
      />
    </CropBox>
  )
}
