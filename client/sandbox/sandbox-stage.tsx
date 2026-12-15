import * as React from 'react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { ReadonlyDeep } from 'type-fest'
import { MapInfoJson } from '../../common/maps'
import { RaceChar } from '../../common/races'
import { RaceButton, RacePickerSize, StyledRaceIcon } from '../lobbies/race-picker'
import { MapInfoImage } from '../maps/map-image'
import { Tooltip } from '../material/tooltip'
import { LabelMedium, labelMedium } from '../styles/typography'
import {
  FREE_LOCATION_SIZE,
  isTokenLabelAbove,
  layOutStage,
  mapPointToStage,
  StageItem,
  stageMapBox,
  TOKEN_SIZE,
} from './stage-layout'
import { NamedStartLocation, startLocationLabel } from './start-locations'

const Root = styled.div<{ $size: number }>`
  position: relative;
  flex: 0 0 auto;
  width: ${props => props.$size}px;
  height: ${props => props.$size}px;
  overflow: hidden;

  background-color: var(--theme-container-low);

  /* Divides the stage from the controls beside it. */
  &::after {
    position: absolute;
    top: 0;
    right: 0;
    width: 1px;
    height: 100%;

    background-color: var(--theme-outline-variant);
    content: '';
  }
`

const ImageLayer = styled.div`
  position: absolute;
  inset: 0;
`

const FreeLocationSpot = styled.div`
  position: absolute;
  width: ${FREE_LOCATION_SIZE}px;
  height: ${FREE_LOCATION_SIZE}px;
`

const FreeLocation = styled.button`
  ${labelMedium};
  width: ${FREE_LOCATION_SIZE}px;
  height: ${FREE_LOCATION_SIZE}px;
  margin: 0;
  padding: 0;

  display: flex;
  align-items: center;
  justify-content: center;

  border: 1.5px solid rgb(255 255 255 / 0.85);
  border-radius: 50%;
  background-color: rgb(0 0 0 / 0.6);
  color: #fff;
  cursor: pointer;
  outline: none;

  &:hover {
    border-color: #fff;
    background-color: rgb(0 0 0 / 0.8);
  }

  &:focus-visible {
    outline: 3px solid var(--theme-grey-blue);
    outline-offset: 2px;
  }

  &:disabled {
    cursor: default;
    opacity: var(--theme-disabled-opacity);
  }
`

const Token = styled(RaceButton)`
  && {
    position: absolute;
    width: ${TOKEN_SIZE}px;
    height: ${TOKEN_SIZE}px;
    margin: 0;

    display: flex;
    align-items: center;
    justify-content: center;

    background-color: var(--theme-container-lowest);
  }

  &:focus-visible {
    outline: 3px solid var(--theme-grey-blue);
    outline-offset: 2px;
  }
`

const TokenLabel = styled(LabelMedium)`
  position: absolute;
  padding: 2px 8px;

  border: 1px solid var(--theme-outline-variant);
  border-radius: 999px;
  background-color: var(--theme-container-highest);
  color: var(--theme-on-surface);
  pointer-events: none;
  white-space: nowrap;
`

/** The size of a token's label before it has been measured. */
const ESTIMATED_LABEL_SIZE = { width: 72, height: 22 }

/** A side (the local user or the computer) placed at one of the map's start locations. */
export interface StagePick {
  slot: number
  race: RaceChar
  label: string
}

export interface SandboxStageProps {
  map: ReadonlyDeep<MapInfoJson>
  /** The map's start locations to show, or none to show the map alone. */
  locations: ReadonlyArray<NamedStartLocation>
  /** The sides placed at a start location. */
  picks: ReadonlyArray<StagePick>
  size: number
  disabled?: boolean
  /** Called with the slot of a start location that was clicked. */
  onLocationClick: (slot: number) => void
  /** Returns the tooltip for a free start location, which also names it for assistive tech. */
  locationTooltip: (location: NamedStartLocation) => string
}

/**
 * The map, square, with its start locations on it: a numbered circle for each free one and the
 * race of the side placed at each picked one. Everything on it is pushed apart so nothing overlaps.
 */
export function SandboxStage({
  map,
  locations,
  picks,
  size,
  disabled,
  onLocationClick,
  locationTooltip,
}: SandboxStageProps) {
  const { t } = useTranslation()
  const [labelSizes, setLabelSizes] = useState<
    ReadonlyMap<string, { width: number; height: number }>
  >(new Map())
  const measureLabel = (text: string, elem: HTMLElement | null) => {
    if (!elem) {
      return
    }
    const measured = labelSizes.get(text)
    if (measured?.width !== elem.offsetWidth || measured?.height !== elem.offsetHeight) {
      setLabelSizes(
        new Map(labelSizes).set(text, {
          width: elem.offsetWidth,
          height: elem.offsetHeight,
        }),
      )
    }
  }

  const { width, height } = map.mapData
  const box = stageMapBox(width, height, size)
  const items: StageItem[] = locations.map(location => {
    const { x, y } = mapPointToStage(box, width, height, location)
    const pick = picks.find(p => p.slot === location.slot)
    if (!pick) {
      return { kind: 'free', key: String(location.slot), x, y }
    }
    const labelSize = labelSizes.get(pick.label) ?? ESTIMATED_LABEL_SIZE
    return {
      kind: 'token',
      key: String(location.slot),
      x,
      y,
      labelWidth: labelSize.width,
      labelHeight: labelSize.height,
      labelAbove: isTokenLabelAbove(box, y),
    }
  })
  const placed = new Map(layOutStage(items, size).map(p => [p.key, p]))

  return (
    <Root $size={size}>
      <ImageLayer>
        <MapInfoImage
          map={{
            ...map,
            // The stage draws the start locations itself.
            mapData: { width, height, startLocations: [] },
          }}
          showSpawns={true}
          forceAspectRatio={1}
          size={size}
          loading='eager'
        />
      </ImageLayer>
      {locations.map(location => {
        const at = placed.get(String(location.slot))!
        const pick = picks.find(p => p.slot === location.slot)
        if (!pick) {
          const tooltip = locationTooltip(location)
          return (
            <FreeLocationSpot
              key={location.slot}
              style={{ left: at.x - FREE_LOCATION_SIZE / 2, top: at.y - FREE_LOCATION_SIZE / 2 }}>
              <Tooltip text={tooltip} tabIndex={-1} disabled={disabled}>
                <FreeLocation
                  type='button'
                  aria-label={tooltip}
                  disabled={disabled}
                  onClick={() => onLocationClick(location.slot)}>
                  {startLocationLabel(location)}
                </FreeLocation>
              </Tooltip>
            </FreeLocationSpot>
          )
        }

        return (
          <React.Fragment key={location.slot}>
            <Token
              type='button'
              aria-label={t('sandbox.setup.pickedLocation', '{{side}}: start location {{label}}', {
                side: pick.label,
                label: startLocationLabel(location),
              })}
              $size={RacePickerSize.Medium}
              $race={pick.race}
              $active={true}
              $allowInteraction={true}
              disabled={disabled}
              style={{ left: at.x - TOKEN_SIZE / 2, top: at.y - TOKEN_SIZE / 2 }}
              onClick={() => onLocationClick(location.slot)}>
              <StyledRaceIcon
                race={pick.race}
                applyRaceColor={false}
                $size={RacePickerSize.Medium}
              />
            </Token>
            <TokenLabel
              ref={elem => measureLabel(pick.label, elem)}
              style={{ left: at.label!.left, top: at.label!.top }}>
              {pick.label}
            </TokenLabel>
          </React.Fragment>
        )
      })}
    </Root>
  )
}
