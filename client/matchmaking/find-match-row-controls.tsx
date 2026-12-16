import { TFunction } from 'i18next'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import styled, { css } from 'styled-components'
import { ReadonlyDeep } from 'type-fest'
import { MapSelectionStyle } from '../../common/matchmaking'
import { MapPoolChangeNotice } from '../../common/matchmaking/matchmaking-map-pools'
import { RaceChar, raceCharToLabel } from '../../common/races'
import { useContextMenu } from '../dom/use-context-menu'
import { MaterialIcon } from '../icons/material/material-icon'
import { RaceIcon } from '../lobbies/race-icon'
import { useButtonState } from '../material/button'
import { buttonReset } from '../material/button-reset'
import { CheckableMenuItem } from '../material/menu/checkable-item'
import { MenuList } from '../material/menu/menu'
import { Popover } from '../material/popover'
import { Ripple } from '../material/ripple'
import { Tooltip } from '../material/tooltip'
import { getRaceColor } from '../styles/colors'
import { labelMedium, labelSmall } from '../styles/typography'
import { getMapPoolChangeBadgeText } from './map-pool-change-text'
import {
  AlternateRaceBlocker,
  getActiveAlternateRace,
  getAlternateRaceBlocker,
  RaceSelection,
  selectMainRace,
  toggleAlternateRace,
} from './race-selection'

const RACES: ReadonlyArray<RaceChar> = ['z', 'p', 't', 'r']

/** The most vetoes that are shown as pips. Larger limits don't fit and are shown as a number. */
const MAX_VETO_PIPS = 5

// ─── Race ─────────────────────────────────────────────────────────────────────

const RaceGroup = styled.div`
  display: flex;
  flex-shrink: 0;
  gap: 4px;

  @container find-match-panel (max-width: 862px) {
    gap: 3px;
  }
`

const RaceSlot = styled.div<{ $race: RaceChar }>`
  --sb-race-color: ${props => getRaceColor(props.$race)};
  position: relative;
`

const RaceButton = styled.button<{
  $selected: boolean
  $alternate: boolean
  $menuOpen: boolean
  $locked: boolean
}>`
  ${buttonReset};
  --sb-ripple-color: var(--sb-race-color);

  width: 36px;
  height: 36px;
  padding: 0;
  display: flex;
  align-items: center;
  justify-content: center;

  border: 2px solid transparent;
  border-radius: 8px;
  color: var(--color-grey-blue60);
  transition:
    color 150ms ease,
    opacity 300ms ease;

  ${props => {
    if (props.$selected) {
      return css`
        border-color: var(--sb-race-color);
        background: color-mix(in srgb, var(--sb-race-color) 14%, transparent);
        color: var(--sb-race-color);
      `
    } else if (props.$alternate) {
      return css`
        color: color-mix(in srgb, var(--sb-race-color) 75%, var(--theme-container-low));
      `
    } else if (props.$menuOpen) {
      return css`
        color: var(--sb-race-color);
      `
    } else if (props.$locked) {
      return css`
        opacity: 0.35;
      `
    }
    return ''
  }}

  &:hover:enabled {
    color: var(--sb-race-color);
  }

  &:disabled {
    cursor: default;
  }

  @container find-match-panel (max-width: 862px) {
    width: 32px;
    height: 32px;
  }
`

const StyledRaceIcon = styled(RaceIcon)`
  width: 28px;
  height: 28px;
  flex-shrink: 0;

  @container find-match-panel (max-width: 862px) {
    width: 24px;
    height: 24px;
  }
`

const AlternateMark = styled.div`
  position: absolute;
  right: -5px;
  bottom: -5px;
  width: 16px;
  height: 16px;
  display: flex;
  align-items: center;
  justify-content: center;

  border: 1px solid var(--sb-race-color);
  border-radius: 50%;
  background: var(--theme-container-low);
  color: var(--sb-race-color);
  pointer-events: none;
`

interface RaceChoiceProps {
  race: RaceChar
  selected: boolean
  alternate: boolean
  menuOpen: boolean
  disabled: boolean
  /** Whether a context menu for picking the alternate race is available. */
  hasMenu: boolean
  onClick: () => void
  onContextMenu: (event: React.MouseEvent) => void
}

function RaceChoice({
  race,
  selected,
  alternate,
  menuOpen,
  disabled,
  hasMenu,
  onClick,
  onContextMenu,
}: RaceChoiceProps) {
  const { t } = useTranslation()
  const [buttonProps, rippleRef] = useButtonState({ disabled, onClick })
  const raceLabel = raceCharToLabel(race, t)
  const label = alternate
    ? t('matchmaking.findMatch.raceAlternateLabel', '{{race}} (alternate race)', {
        race: raceLabel,
      })
    : raceLabel

  return (
    <Tooltip
      text={
        hasMenu ? (
          <div>
            <div>{label}</div>
            <div>
              {t(
                'matchmaking.findMatch.raceMenuHint',
                'Right-click to set your main or alternate race',
              )}
            </div>
          </div>
        ) : (
          label
        )
      }
      position='top'
      tabIndex={-1}
      disabled={disabled || menuOpen}>
      <RaceSlot $race={race}>
        <RaceButton
          type='button'
          aria-label={label}
          aria-pressed={selected}
          $selected={selected}
          $alternate={alternate}
          $menuOpen={menuOpen}
          $locked={disabled}
          onContextMenu={hasMenu && !disabled ? onContextMenu : undefined}
          {...buttonProps}>
          <StyledRaceIcon race={race} applyRaceColor={false} />
          <Ripple ref={rippleRef} disabled={disabled} />
        </RaceButton>
        {alternate ? (
          <AlternateMark>
            <MaterialIcon icon='swap_horiz' size={12} />
          </AlternateMark>
        ) : null}
      </RaceSlot>
    </Tooltip>
  )
}

function alternateRaceToDescription(
  blocker: AlternateRaceBlocker | undefined,
  t: TFunction,
): string {
  switch (blocker) {
    case 'random':
      return t('matchmaking.findMatch.alternateRaceBlocked.random', "Random can't be an alternate")
    case 'noMainRace':
      return t('matchmaking.findMatch.alternateRaceBlocked.noMainRace', 'Choose a main race first')
    case 'mainIsRandom':
      return t(
        'matchmaking.findMatch.alternateRaceBlocked.mainIsRandom',
        'Your main race is Random',
      )
    case 'isMainRace':
      return t('matchmaking.findMatch.alternateRaceBlocked.isMainRace', 'Already your main race')
    case undefined:
      return t('matchmaking.findMatch.alternateRaceUse', 'Played in mirror matchups')
    default:
      return blocker satisfies never
  }
}

export interface RowRacePickerProps {
  selection: RaceSelection
  supportsAlternateRace: boolean
  disabled: boolean
  onChange: (selection: RaceSelection) => void
}

/**
 * Race buttons for a mode's row on the find-match screen. Clicking one makes it the main race, and
 * in modes with an alternate race, right-clicking one opens a menu to make it either of the two.
 */
export function RowRacePicker({
  selection,
  supportsAlternateRace,
  disabled,
  onChange,
}: RowRacePickerProps) {
  const { t } = useTranslation()
  const { onContextMenu, contextMenuPopoverProps } = useContextMenu()
  const [menuRace, setMenuRace] = useState<RaceChar>('z')
  const alternateRace = supportsAlternateRace ? getActiveAlternateRace(selection) : undefined
  const blocker = getAlternateRaceBlocker(selection, menuRace)

  const onMenuChoice = (newSelection: RaceSelection) => {
    contextMenuPopoverProps.onDismiss()
    onChange(newSelection)
  }

  return (
    <RaceGroup role='group' aria-label={t('matchmaking.findMatch.race', 'Race')}>
      {RACES.map(race => (
        <RaceChoice
          key={race}
          race={race}
          selected={selection.race === race}
          alternate={alternateRace === race}
          menuOpen={contextMenuPopoverProps.open && menuRace === race}
          disabled={disabled}
          hasMenu={supportsAlternateRace}
          onClick={() => {
            if (selection.race !== race) {
              onChange(selectMainRace(selection, race))
            }
          }}
          onContextMenu={event => {
            setMenuRace(race)
            onContextMenu(event)
          }}
        />
      ))}
      {supportsAlternateRace && !disabled ? (
        <Popover {...contextMenuPopoverProps}>
          <MenuList dense={true}>
            <CheckableMenuItem
              icon={<RaceIcon race={menuRace} />}
              text={t('matchmaking.findMatch.mainRace', 'Main race')}
              secondaryText={raceCharToLabel(menuRace, t)}
              checked={selection.race === menuRace}
              onClick={() => onMenuChoice(selectMainRace(selection, menuRace))}
            />
            <CheckableMenuItem
              icon={<MaterialIcon icon='swap_horiz' />}
              text={t('matchmaking.findMatch.alternateRace', 'Alternate race')}
              secondaryText={alternateRaceToDescription(blocker, t)}
              checked={alternateRace === menuRace}
              disabled={!!blocker}
              onClick={() => onMenuChoice(toggleAlternateRace(selection, menuRace))}
            />
          </MenuList>
        </Popover>
      ) : null}
    </RaceGroup>
  )
}

// ─── Maps ─────────────────────────────────────────────────────────────────────

const MapColumn = styled.div<{ $disabled: boolean }>`
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 7px;
  cursor: ${props => (props.$disabled ? 'default' : 'pointer')};
`

// Slightly narrower than the button below it, which would otherwise look misaligned with the text
// because of its rounded corners.
const MapUsageRow = styled.div`
  ${labelSmall};
  height: 16px;
  padding: 0 6px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  color: var(--theme-on-surface-variant);
  font-feature-settings: 'tnum';
  text-transform: uppercase;
  white-space: nowrap;

  @container find-match-panel (max-width: 862px) {
    padding: 0 4px;
  }
`

const VetoPips = styled.span`
  display: flex;
  gap: 5px;

  @container find-match-panel (max-width: 862px) {
    gap: 4px;
  }
`

const VetoPip = styled.span<{ $used: boolean }>`
  width: 10px;
  height: 10px;
  border: 1.5px solid ${props => (props.$used ? 'var(--color-blue90)' : 'var(--color-grey-blue60)')};
  border-radius: 50%;
  background: ${props => (props.$used ? 'var(--color-blue90)' : 'transparent')};

  @container find-match-panel (max-width: 862px) {
    width: 8px;
    height: 8px;
  }
`

const MapSettingsButton = styled.button<{ $changed: boolean; $invalid: boolean }>`
  ${buttonReset};
  ${labelMedium};

  width: 100%;
  height: 30px;
  padding: 0 4px;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;

  border: 1px solid var(--color-grey-blue50);
  border-radius: 8px;
  color: var(--theme-on-surface-variant);
  white-space: nowrap;

  ${props =>
    props.$changed &&
    css`
      --sb-ripple-color: var(--theme-amber);
      border-color: color-mix(in srgb, var(--theme-amber) 55%, transparent);
      background: color-mix(in srgb, var(--theme-amber) 12%, transparent);
      color: var(--theme-amber);
    `}
  ${props =>
    props.$invalid &&
    css`
      --sb-ripple-color: var(--theme-error);
      border-color: var(--theme-error);
      color: var(--theme-error);
    `}

  &:disabled {
    opacity: 0.38;
    cursor: default;
  }

  @container find-match-panel (max-width: 862px) {
    padding: 0 2px;
  }
`

// The compact layout leaves no room for these next to the longer translations of the button's text.
const ButtonIcon = styled(MaterialIcon)`
  @container find-match-panel (max-width: 862px) {
    display: none;
  }
`

const PoolChangeDot = styled.span`
  width: 6px;
  height: 6px;
  flex-shrink: 0;
  border-radius: 50%;
  background: var(--theme-amber);

  @container find-match-panel (max-width: 862px) {
    display: none;
  }
`

export interface RowMapControlsProps {
  modeLabel: string
  mapSelectionStyle: MapSelectionStyle
  mapSelectionCount: number
  vetoLimit: number
  mapPoolSize: number
  /** How the map pool changed since the player last saved these settings, if it did. */
  poolChange?: ReadonlyDeep<MapPoolChangeNotice>
  disabled: boolean
  invalid: boolean
  /** The id of an element describing why these settings are `invalid`. */
  errorId?: string
  onOpenSettings: () => void
}

/**
 * How many of a mode's maps the player has vetoed or picked, above the button that opens the mode's
 * settings.
 */
export function RowMapControls({
  modeLabel,
  mapSelectionStyle,
  mapSelectionCount,
  vetoLimit,
  mapPoolSize,
  poolChange,
  disabled,
  invalid,
  errorId,
  onOpenSettings,
}: RowMapControlsProps) {
  const { t } = useTranslation()
  const [buttonProps, rippleRef] = useButtonState({ disabled })

  let usage: React.ReactNode
  if (mapSelectionStyle === 'veto' && vetoLimit > 0) {
    usage = (
      <MapUsageRow
        role='img'
        aria-label={t('matchmaking.findMatch.vetoedCount', '{{selected}} / {{limit}} vetoed', {
          selected: mapSelectionCount,
          limit: vetoLimit,
        })}>
        <span>{t('matchmaking.findMatch.vetoes', 'Vetoes')}</span>
        {vetoLimit <= MAX_VETO_PIPS ? (
          <VetoPips>
            {Array.from({ length: vetoLimit }, (_, i) => (
              <VetoPip key={i} $used={i < mapSelectionCount} />
            ))}
          </VetoPips>
        ) : (
          <span>
            {mapSelectionCount} / {vetoLimit}
          </span>
        )}
      </MapUsageRow>
    )
  } else if (mapSelectionStyle === 'pick' && mapPoolSize > 0) {
    usage = (
      <MapUsageRow
        role='img'
        aria-label={t('matchmaking.findMatch.selectedCount', '{{selected}} / {{total}} selected', {
          selected: mapSelectionCount,
          total: mapPoolSize,
        })}>
        <span>{t('matchmaking.findMatch.maps', 'Maps')}</span>
        <span>
          {mapSelectionCount} / {mapPoolSize}
        </span>
      </MapUsageRow>
    )
  }

  let buttonText: string
  let buttonIcon: React.ReactNode
  if (poolChange) {
    buttonText = getMapPoolChangeBadgeText(poolChange, t)
    buttonIcon = <PoolChangeDot />
  } else if (mapSelectionStyle === 'fixed') {
    buttonText = t('matchmaking.findMatch.viewMap', 'View map')
    buttonIcon = <ButtonIcon icon='map' size={16} />
  } else {
    buttonText = t('matchmaking.findMatch.settings', 'Settings')
    buttonIcon = <ButtonIcon icon='tune' size={16} />
  }

  return (
    // The button is what keyboards and screen readers use, its clicks bubble up to here. Handling
    // them at this level makes the veto pips open the settings as well.
    <MapColumn $disabled={disabled} onClick={disabled ? undefined : onOpenSettings}>
      {usage}
      <MapSettingsButton
        type='button'
        $changed={!!poolChange}
        $invalid={invalid}
        aria-label={`${buttonText} — ${modeLabel}`}
        aria-invalid={invalid}
        aria-describedby={errorId}
        {...buttonProps}>
        {buttonIcon}
        <span>{buttonText}</span>
        <Ripple ref={rippleRef} disabled={disabled} />
      </MapSettingsButton>
    </MapColumn>
  )
}
