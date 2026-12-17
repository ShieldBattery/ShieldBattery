import { isEqual } from 'lodash-es'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import styled from 'styled-components'
import type { ScrHotkeyAction } from '../../../../common/hotkeys/scr-hotkey-data'
import {
  ALL_SCR_HOTKEY_RACES,
  ALL_SCR_HOTKEY_UNITS,
  findScrHotkeyConflicts,
  resolveScrHotkeys,
  ScrHotkeyRace,
  ScrHotkeyUnit,
} from '../../../../common/hotkeys/scr-hotkeys'
import { RaceChar, raceCharToLabel } from '../../../../common/races'
import { openDialog } from '../../../dialogs/action-creators'
import { DialogType } from '../../../dialogs/dialog-type'
import { RaceIcon } from '../../../lobbies/race-icon'
import { OutlinedButton } from '../../../material/button'
import { SegmentedButtonGroup } from '../../../material/segmented-button'
import { useAppDispatch, useAppSelector } from '../../../redux-hooks'
import { useSnackbarController } from '../../../snackbars/snackbar-overlay'
import { bodyMedium } from '../../../styles/typography'
import { CommandCards, HotkeyChange } from './command-cards'
import { getScrHotkeyKeyLabel } from './keycap'
import { getScrHotkeyActionLabel } from './scr-hotkey-labels'
import { hasHotkeyConflict, UnitList } from './unit-list'

const RACE_CHARS: Readonly<Record<ScrHotkeyRace, RaceChar>> = {
  terran: 't',
  protoss: 'p',
  zerg: 'z',
}

const UNITS_BY_RACE: Readonly<Record<ScrHotkeyRace, ReadonlyArray<ScrHotkeyUnit>>> = {
  terran: ALL_SCR_HOTKEY_UNITS.filter(unit => unit.race === 'terran'),
  protoss: ALL_SCR_HOTKEY_UNITS.filter(unit => unit.race === 'protoss'),
  zerg: ALL_SCR_HOTKEY_UNITS.filter(unit => unit.race === 'zerg'),
}

const Root = styled.div`
  display: grid;
  grid-template-columns: 200px minmax(0, 1fr);
  gap: 16px 20px;
  align-items: start;
`

const TopRow = styled.div`
  grid-column: 1 / -1;

  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 16px;
`

const SegmentRaceIcon = styled(RaceIcon)`
  width: 20px;
  height: 20px;
`

const SegmentIcon = styled.div`
  position: relative;
  display: flex;
`

const ConflictDot = styled.div`
  position: absolute;
  top: -2px;
  right: -4px;
  width: 8px;
  height: 8px;

  border-radius: 50%;
  background: var(--theme-negative);
`

/** Stays in view while the longer unit list scrolls. */
const UnitColumn = styled.div`
  position: sticky;
  top: 0;

  display: flex;
  flex-direction: column;
  gap: 16px;
`

const Hint = styled.div`
  ${bodyMedium};
  color: var(--theme-on-surface-variant);
`

export function GameHotkeySettings() {
  const { t } = useTranslation()
  const dispatch = useAppDispatch()
  const snackbarController = useSnackbarController()
  const bindings = useAppSelector(s => s.settings.scr.customHotkeys) ?? {}
  const [unit, setUnit] = useState<ScrHotkeyUnit>(UNITS_BY_RACE.terran[0])
  const [lastChange, setLastChange] = useState<HotkeyChange>()

  const keys = resolveScrHotkeys(bindings)
  const conflicts = findScrHotkeyConflicts(keys)

  const selectUnit = (newUnit: ScrHotkeyUnit) => {
    setUnit(newUnit)
    setLastChange(undefined)
  }

  const onRebound = (
    action: ScrHotkeyAction,
    swapped: ReadonlyArray<ScrHotkeyAction>,
    swappedKey: string,
  ) => {
    setLastChange(last => ({ id: (last?.id ?? 0) + 1, actions: [action, ...swapped] }))
    const key = getScrHotkeyKeyLabel(swappedKey)
    if (swapped.length === 1) {
      snackbarController.showSnackbar(
        t('settings.game.hotkeys.swappedWith', 'Swapped with {{command}}, which is now {{key}}.', {
          command: getScrHotkeyActionLabel(swapped[0], t),
          key,
        }),
      )
    } else if (swapped.length > 1) {
      snackbarController.showSnackbar(
        t('settings.game.hotkeys.swappedWithMore', {
          defaultValue_one: 'Swapped with {{count}} command, which is now {{key}}.',
          defaultValue_other: 'Swapped with {{count}} commands, which are now {{key}}.',
          count: swapped.length,
          key,
        }),
      )
    }
  }

  return (
    <Root>
      <TopRow>
        <SegmentedButtonGroup<ScrHotkeyRace>
          segments={ALL_SCR_HOTKEY_RACES.map(race => ({
            value: race,
            label: raceCharToLabel(RACE_CHARS[race], t),
            icon: (
              <SegmentIcon>
                <SegmentRaceIcon race={RACE_CHARS[race]} applyRaceColor={race !== unit.race} />
                {UNITS_BY_RACE[race].some(u => hasHotkeyConflict(u, conflicts)) ? (
                  <ConflictDot />
                ) : null}
              </SegmentIcon>
            ),
            testName: `hotkey-race-${race}`,
          }))}
          value={unit.race}
          onChange={race => {
            if (race !== unit.race) {
              selectUnit(UNITS_BY_RACE[race][0])
            }
          }}
          ariaLabel={t('settings.game.hotkeys.race', 'Race')}
        />
        <OutlinedButton
          label={t('settings.game.hotkeys.restoreDefaults', 'Restore defaults')}
          disabled={isEqual(bindings, {})}
          onClick={() => dispatch(openDialog({ type: DialogType.HotkeyRestoreDefaults }))}
          testName='hotkey-restore-defaults'
        />
      </TopRow>

      <UnitList
        units={UNITS_BY_RACE[unit.race]}
        selectedUnit={unit}
        conflicts={conflicts}
        onSelectUnit={selectUnit}
      />

      <UnitColumn>
        <Hint>
          {t(
            'settings.game.hotkeys.hint',
            'Click a command to change its key. Changes apply next game.',
          )}
        </Hint>
        <CommandCards
          unit={unit}
          keys={keys}
          conflicts={conflicts}
          lastChange={lastChange}
          onSelectAction={action => {
            dispatch(
              openDialog({
                type: DialogType.HotkeyRebind,
                initData: {
                  action,
                  onRebound: (swapped, swappedKey) => onRebound(action, swapped, swappedKey),
                },
              }),
            )
          }}
        />
      </UnitColumn>
    </Root>
  )
}
