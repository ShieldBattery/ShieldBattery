import * as React from 'react'
import { useState } from 'react'
import styled from 'styled-components'
import { ReadonlyDeep } from 'type-fest'
import { MapInfoJson } from '../../common/maps'
import { RaceChar } from '../../common/races'
import { RaceButton, RacePickerSize, StyledRaceIcon } from '../lobbies/race-picker'
import { MapInfoImage } from '../maps/map-image'
import { Tooltip } from '../material/tooltip'
import { ContainerLevel, containerStyles } from '../styles/colors'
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

/** The size of a token for one of the map's own computer slots, which sits behind the players. */
const MAP_COMPUTER_TOKEN_SIZE = 32

const Root = styled.div<{ $size: number }>`
  ${containerStyles(ContainerLevel.Low)};
  position: relative;
  flex: 0 0 auto;
  width: ${props => props.$size}px;
  height: ${props => props.$size}px;
  overflow: hidden;

  border: 1px solid var(--theme-outline-variant);
  border-radius: 8px;
`

const Layer = styled.div`
  position: absolute;
  inset: 0;
`

const FreeLocationSpot = styled.div`
  position: absolute;
  z-index: 1;
  width: ${FREE_LOCATION_SIZE}px;
  height: ${FREE_LOCATION_SIZE}px;
`

const FreeLocationLabel = styled.span``

/** The race of whoever clicking the location places there, shown in its place while hovered. */
const FreeLocationRace = styled(StyledRaceIcon)`
  && {
    display: none;
    width: 20px;
    height: 20px;
    margin: 0;
  }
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

  &:hover:not(:disabled) {
    border: 2px solid var(--theme-amber);
    background-color: var(--theme-container-lowest);
  }

  &:hover:not(:disabled):has(${FreeLocationRace}) ${FreeLocationLabel} {
    display: none;
  }

  &:hover:not(:disabled) ${FreeLocationRace} {
    display: block;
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

const Token = styled(RaceButton)<{ $mapComputer?: boolean; $activePlayer?: boolean }>`
  && {
    position: absolute;
    z-index: 2;
    width: ${props => (props.$mapComputer ? MAP_COMPUTER_TOKEN_SIZE : TOKEN_SIZE)}px;
    height: ${props => (props.$mapComputer ? MAP_COMPUTER_TOKEN_SIZE : TOKEN_SIZE)}px;
    margin: 0;

    display: flex;
    align-items: center;
    justify-content: center;

    background-color: var(--theme-container-lowest);
    opacity: ${props => (props.$mapComputer ? 0.6 : 1)};
    outline: ${props => (props.$activePlayer ? '2px solid var(--theme-amber)' : 'none')};
    outline-offset: 2px;
  }

  & svg {
    width: ${props => (props.$mapComputer ? '26px' : '32px')};
    height: ${props => (props.$mapComputer ? '26px' : '32px')};
  }

  &&:focus-visible {
    outline: 3px solid var(--theme-grey-blue);
  }
`

const TokenLabel = styled(LabelMedium)`
  position: absolute;
  z-index: 2;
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

/** Something shown at a point of the map, given in map pixels. */
export type StageMark =
  | {
      /** A start location nobody is at: a numbered circle that does something when clicked. */
      kind: 'free'
      key: string
      x: number
      y: number
      /** The short text in the circle (a clock hour or a number). */
      label: string
      /** The race of whoever clicking the circle places there, which it shows while hovered. */
      race?: RaceChar
      /** The circle's tooltip, which also names it for assistive tech. */
      tooltip: string
      onClick: () => void
    }
  | {
      /** A player at a start location: their race, and their name on a label beside it. */
      kind: 'token'
      key: string
      x: number
      y: number
      race: RaceChar
      /** The player's name. Left out for one of the map's own computer slots. */
      name?: string
      /** Whether this is the player the stage places next, who is ringed. */
      active?: boolean
      /**
       * Whether this is one of the map's own computer slots, which is smaller, faded and does
       * nothing when clicked.
       */
      mapComputer?: boolean
      ariaLabel: string
      onClick?: () => void
    }

export interface SandboxStageProps {
  map: ReadonlyDeep<MapInfoJson>
  marks: ReadonlyArray<StageMark>
  /** The stage's width and height, its 1px border included. */
  size: number
  disabled?: boolean
}

/**
 * The map in a square frame, letterboxed if it isn't square, with marks at points of it: free start
 * locations as numbered circles and players as race tokens. Everything on it is pushed apart so
 * nothing overlaps.
 */
export function SandboxStage({ map, marks, size, disabled }: SandboxStageProps) {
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

  // Marks are laid out inside the frame's border.
  const area = size - 2
  const { width, height } = map.mapData
  const box = stageMapBox(width, height, area)
  const items: StageItem[] = marks.map(mark => {
    const { x, y } = mapPointToStage(box, width, height, mark)
    if (mark.kind === 'free') {
      return { kind: 'free', key: mark.key, x, y }
    }
    // A map computer's smaller token keeps the clearance of a full one.
    const labelSize = mark.name
      ? (labelSizes.get(mark.name) ?? ESTIMATED_LABEL_SIZE)
      : { width: 0, height: 0 }
    return {
      kind: 'token',
      key: mark.key,
      x,
      y,
      labelWidth: labelSize.width,
      labelHeight: labelSize.height,
      labelAbove: isTokenLabelAbove(y, area),
    }
  })
  const placed = new Map(layOutStage(items, area).map(p => [p.key, p]))

  return (
    <Root $size={size}>
      <Layer>
        <MapInfoImage
          map={{
            ...map,
            // The stage draws the start locations itself.
            mapData: { width, height, startLocations: [] },
          }}
          showSpawns={true}
          forceAspectRatio={1}
          size={1024}
          loading='eager'
        />
      </Layer>
      <Layer>
        {marks.map(mark => {
          const at = placed.get(mark.key)!
          if (mark.kind === 'free') {
            return (
              <FreeLocationSpot
                key={mark.key}
                style={{ left: at.x - FREE_LOCATION_SIZE / 2, top: at.y - FREE_LOCATION_SIZE / 2 }}>
                <Tooltip text={mark.tooltip} tabIndex={-1} disabled={disabled}>
                  <FreeLocation
                    type='button'
                    aria-label={mark.tooltip}
                    disabled={disabled}
                    onClick={mark.onClick}>
                    <FreeLocationLabel>{mark.label}</FreeLocationLabel>
                    {mark.race ? (
                      <FreeLocationRace race={mark.race} $size={RacePickerSize.Medium} />
                    ) : null}
                  </FreeLocation>
                </Tooltip>
              </FreeLocationSpot>
            )
          }

          const tokenSize = mark.mapComputer ? MAP_COMPUTER_TOKEN_SIZE : TOKEN_SIZE
          return (
            <React.Fragment key={mark.key}>
              <Token
                type='button'
                aria-label={mark.ariaLabel}
                $size={RacePickerSize.Medium}
                $race={mark.race}
                $active={true}
                $allowInteraction={true}
                $mapComputer={mark.mapComputer}
                $activePlayer={mark.active}
                disabled={disabled || !mark.onClick}
                style={{ left: at.x - tokenSize / 2, top: at.y - tokenSize / 2 }}
                onClick={mark.onClick}>
                <StyledRaceIcon
                  race={mark.race}
                  applyRaceColor={false}
                  $size={RacePickerSize.Medium}
                />
              </Token>
              {mark.name ? (
                <TokenLabel
                  ref={elem => measureLabel(mark.name!, elem)}
                  style={{ left: at.label!.left, top: at.label!.top }}>
                  {mark.name}
                </TokenLabel>
              ) : null}
            </React.Fragment>
          )
        })}
      </Layer>
    </Root>
  )
}
