import { TFunction } from 'i18next'
import { useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { ScrHotkeyAction } from '../../../../common/hotkeys/scr-hotkey-data'
import {
  ALL_SCR_HOTKEY_UNIT_KINDS,
  ScrHotkeyUnit,
  ScrHotkeyUnitKind,
} from '../../../../common/hotkeys/scr-hotkeys'
import { MaterialIcon } from '../../../icons/material/material-icon'
import { buttonReset } from '../../../material/button-reset'
import { Tooltip } from '../../../material/tooltip'
import { bodyMedium, labelMedium } from '../../../styles/typography'
import { CommandIcon } from './command-icon'
import { getScrHotkeyUnitName } from './scr-hotkey-labels'

function getUnitKindLabel(kind: ScrHotkeyUnitKind, t: TFunction): string {
  switch (kind) {
    case 'ground':
      return t('settings.game.hotkeys.unitKinds.ground', 'Ground units')
    case 'air':
      return t('settings.game.hotkeys.unitKinds.air', 'Air units')
    case 'basicBuilding':
      return t('settings.game.hotkeys.unitKinds.basicBuildings', 'Basic buildings')
    case 'advancedBuilding':
      return t('settings.game.hotkeys.unitKinds.advancedBuildings', 'Advanced buildings')
    default:
      return kind satisfies never
  }
}

const Root = styled.div`
  display: flex;
  flex-direction: column;
  gap: 16px;
`

const UnitGroup = styled.div`
  display: flex;
  flex-direction: column;
`

const UnitGroupTitle = styled.div`
  ${labelMedium};
  padding: 0 8px 4px;
  color: var(--theme-on-surface-variant);
`

const UnitButton = styled.button<{ $selected: boolean }>`
  ${buttonReset};
  ${bodyMedium};
  min-height: 32px;
  padding: 2px 8px;

  display: flex;
  align-items: center;
  gap: 8px;

  border-radius: 4px;
  background: ${props => (props.$selected ? 'var(--theme-container-highest)' : 'transparent')};
  color: var(--theme-on-surface);
  cursor: pointer;
  text-align: left;

  &:hover {
    background: ${props =>
      props.$selected ? 'var(--theme-container-highest)' : 'var(--theme-container)'};
  }

  &:focus-visible {
    outline: 3px solid var(--theme-grey-blue);
    outline-offset: -3px;
  }
`

const UnitName = styled.span`
  flex-grow: 1;
`

const ConflictIcon = styled(MaterialIcon).attrs({ icon: 'error', size: 20 })`
  flex-shrink: 0;
  color: var(--theme-negative);
`

/** Whether any of a unit's command cards has two commands on one key. */
export function hasHotkeyConflict(
  unit: ScrHotkeyUnit,
  conflicts: ReadonlyMap<ScrHotkeyAction, unknown>,
): boolean {
  return unit.cards.some(card => card.actions.some(action => conflicts.has(action)))
}

export function UnitList({
  units,
  selectedUnit,
  conflicts,
  onSelectUnit,
}: {
  units: ReadonlyArray<ScrHotkeyUnit>
  selectedUnit: ScrHotkeyUnit
  conflicts: ReadonlyMap<ScrHotkeyAction, unknown>
  onSelectUnit: (unit: ScrHotkeyUnit) => void
}) {
  const { t } = useTranslation()
  return (
    <Root>
      {ALL_SCR_HOTKEY_UNIT_KINDS.map(kind => (
        <UnitGroup key={kind}>
          <UnitGroupTitle>{getUnitKindLabel(kind, t)}</UnitGroupTitle>
          {units
            .filter(unit => unit.kind === kind)
            .map(unit => (
              <UnitButton
                key={unit.unitId}
                type='button'
                aria-pressed={unit === selectedUnit}
                $selected={unit === selectedUnit}
                onClick={() => onSelectUnit(unit)}
                data-testid={`hotkey-unit-${unit.unitId}`}>
                <CommandIcon frame={unit.icon} size={28} tint='neutral' />
                <UnitName>{getScrHotkeyUnitName(unit.unitId, t)}</UnitName>
                {hasHotkeyConflict(unit, conflicts) ? (
                  <Tooltip
                    text={t('settings.game.hotkeys.conflictTooltip', 'Two commands share a key')}
                    position='right'
                    tabIndex={-1}>
                    <ConflictIcon />
                  </Tooltip>
                ) : null}
              </UnitButton>
            ))}
        </UnitGroup>
      ))}
    </Root>
  )
}
