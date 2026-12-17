import { useAtomValue } from 'jotai'
import { useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { gameServerRegionsAtom } from '../game-server-regions/game-server-regions-atoms'
import { bodySmall } from '../styles/typography'
import WorldDots from './world-dots.svg?react'

/**
 * Where each known game server region is, as longitude/latitude. Region ids are opaque server
 * strings, so a region missing from here is left off the map rather than guessed at.
 */
const REGION_LOCATIONS: ReadonlyMap<string, { lon: number; lat: number }> = new Map([
  ['us-west', { lon: -122.7, lat: 45.5 }],
  ['us-east', { lon: -77.5, lat: 39 }],
  ['ca-east', { lon: -73.6, lat: 45.5 }],
  ['mx', { lon: -99.1, lat: 19.4 }],
  ['sa-east', { lon: -46.6, lat: -23.5 }],
  ['eu-central', { lon: 8.7, lat: 50.1 }],
  ['eu-north', { lon: 18.1, lat: 59.3 }],
  ['kr', { lon: 127, lat: 37.5 }],
  ['hk', { lon: 114.2, lat: 22.3 }],
  ['sg', { lon: 103.8, lat: 1.35 }],
  ['au', { lon: 151.2, lat: -33.9 }],
])

/**
 * The world map's viewBox. It's an equirectangular projection cropped to the inhabited latitudes:
 * x is longitude and y is negated latitude, so a location's coordinates place it directly.
 */
const MAP_VIEW_BOX = '-180 -75 360 131'

const Root = styled.div`
  display: flex;
  flex-direction: column;
  gap: 10px;
`

const Legend = styled.div`
  ${bodySmall};
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--theme-on-surface-variant);
`

const LegendDot = styled.span`
  width: 8px;
  height: 8px;
  flex-shrink: 0;
  border-radius: 50%;
  background-color: var(--color-blue99);
`

const MapArt = styled.div`
  position: relative;
  aspect-ratio: 360 / 131;
  pointer-events: none;

  & > svg {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
  }
`

const MarkerHalo = styled.circle`
  fill: var(--color-blue95);
  fill-opacity: 0.14;
`

const Marker = styled.circle`
  fill: var(--color-blue99);
`

const Dots = styled(WorldDots)`
  mask-image: linear-gradient(180deg, #000 40%, rgb(0 0 0 / 0.45) 75%);
`

/**
 * A dotted world map marking the game server regions. Purely decorative: the legend's count is the
 * only information it carries, so the map itself is hidden from assistive technology. It fills the
 * width it's given; `className` can limit that.
 *
 * The region list is only known once the server has sent a non-empty one, which happens only in the
 * app while logged in. Until then the map marks every region in `REGION_LOCATIONS` so it isn't
 * empty, and the legend is left out rather than stating a count that isn't known.
 */
export function ServerRegionMap({
  showLegend = true,
  className,
}: {
  /** Whether to show the region count above the map, when the region list is known. */
  showLegend?: boolean
  className?: string
}) {
  const { t } = useTranslation()
  const regions = useAtomValue(gameServerRegionsAtom)
  const regionsKnown = regions.length > 0
  const regionIds = regionsKnown ? regions.map(r => r.id as string) : [...REGION_LOCATIONS.keys()]
  const locations = regionIds.flatMap(id => {
    const location = REGION_LOCATIONS.get(id)
    return location ? [{ id, ...location }] : []
  })

  return (
    <Root className={className}>
      {showLegend && regionsKnown ? (
        <Legend>
          <LegendDot />
          <span>
            {t('support.map.regionCount', {
              defaultValue: '{{count}} server regions',
              defaultValue_one: '{{count}} server region',
              count: regionIds.length,
            })}
          </span>
        </Legend>
      ) : null}
      <MapArt aria-hidden={true}>
        <Dots />
        <svg viewBox={MAP_VIEW_BOX}>
          {locations.map(({ id, lon, lat }) => (
            <g key={id}>
              <MarkerHalo cx={lon} cy={-lat} r={4.2} />
              <Marker cx={lon} cy={-lat} r={1.9} />
            </g>
          ))}
        </svg>
      </MapArt>
    </Root>
  )
}
