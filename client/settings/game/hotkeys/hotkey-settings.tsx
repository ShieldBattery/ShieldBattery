import { useAtom } from 'jotai'
import { isEqual } from 'lodash-es'
import type React from 'react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import styled from 'styled-components'
import {
  countHotkeyProblems,
  findHotkeyProblems,
  HotkeyProblemKind,
  worstHotkeyProblem,
} from '../../../../common/hotkeys/hotkey-problems'
import { SCR_HOTKEY_UNITS } from '../../../../common/hotkeys/scr-hotkey-data'
import {
  ALL_SCR_HOTKEY_RACES,
  rebindScrHotkey,
  resolveScrHotkeys,
  ScrHotkeyRace,
  toScrHotkeyBindings,
} from '../../../../common/hotkeys/scr-hotkeys'
import { RaceChar, raceCharToLabel } from '../../../../common/races'
import { RaceIcon } from '../../../lobbies/race-icon'
import { FilledButton, TextButton } from '../../../material/button'
import { TabItem, Tabs } from '../../../material/tabs'
import { useAppDispatch, useAppSelector } from '../../../redux-hooks'
import { bodyMedium } from '../../../styles/typography'
import { mergeScrSettings } from '../../action-creators'
import { FormContainer } from '../../settings-content'
import { CommandHotkeys } from './command-hotkeys'
import { hotkeyDraftAtom } from './hotkey-atoms'
import { ProblemBadge, problemColor } from './problem-badge'

const RACE_CHARS: Readonly<Record<ScrHotkeyRace, RaceChar>> = {
  terran: 't',
  protoss: 'p',
  zerg: 'z',
}

const TabText = styled.span`
  display: inline-flex;
  align-items: center;
  gap: 6px;
`

const TabRaceIcon = styled(RaceIcon)`
  width: 20px;
  height: 20px;
`

const Footer = styled.div`
  position: sticky;
  bottom: 0;
  padding: 16px 0;

  display: flex;
  align-items: center;
  gap: 8px;

  border-top: 1px solid var(--theme-outline-variant);
  background: var(--theme-container-low);
`

const FooterStatus = styled.div`
  ${bodyMedium};
  flex-grow: 1;

  display: flex;
  flex-wrap: wrap;
  align-items: center;
  column-gap: 16px;
  row-gap: 4px;
  color: var(--theme-on-surface-variant);
`

const StatusProblem = styled.span<{ $kind: HotkeyProblemKind }>`
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: ${props => problemColor(props.$kind)};
`

function RaceTabText({
  race,
  problem,
}: {
  race: ScrHotkeyRace
  problem: HotkeyProblemKind | undefined
}) {
  const { t } = useTranslation()
  return (
    <TabText>
      <TabRaceIcon race={RACE_CHARS[race]} />
      {raceCharToLabel(RACE_CHARS[race], t)}
      {problem ? <ProblemBadge kind={problem} /> : null}
    </TabText>
  )
}

export function GameHotkeySettings() {
  const { t } = useTranslation()
  const dispatch = useAppDispatch()
  const customHotkeys = useAppSelector(s => s.settings.scr.customHotkeys)
  const [draft, setDraft] = useAtom(hotkeyDraftAtom)
  const [race, setRace] = useState<ScrHotkeyRace>('terran')
  const [saving, setSaving] = useState(false)

  const savedBindings = customHotkeys ?? {}
  const keys = draft ?? resolveScrHotkeys(savedBindings)
  const bindings = toScrHotkeyBindings(keys)

  const problems = findHotkeyProblems(keys)
  const counts = countHotkeyProblems(problems)
  const unsaved = !isEqual(bindings, savedBindings)

  const onSave = () => {
    setSaving(true)
    dispatch(
      mergeScrSettings(
        { customHotkeys: bindings },
        {
          onSuccess: () => {
            setSaving(false)
            setDraft(undefined)
          },
          onError: () => setSaving(false),
        },
      ),
    )
  }

  let status: React.ReactNode
  if (problems.size > 0) {
    status = (
      <>
        {counts.unassigned > 0 ? (
          <StatusProblem $kind='unassigned'>
            <ProblemBadge kind='unassigned' />
            {t('settings.game.hotkeys.unassignedBinds', {
              defaultValue_one: '{{count}} unassigned bind',
              defaultValue_other: '{{count}} unassigned binds',
              count: counts.unassigned,
            })}
          </StatusProblem>
        ) : null}
        {counts.conflicting > 0 ? (
          <StatusProblem $kind='conflict'>
            <ProblemBadge kind='conflict' />
            {t('settings.game.hotkeys.conflictingBinds', {
              defaultValue_one: '{{count}} conflicting bind',
              defaultValue_other: '{{count}} conflicting binds',
              count: counts.conflicting,
            })}
          </StatusProblem>
        ) : null}
      </>
    )
  } else if (unsaved) {
    status = t('settings.game.hotkeys.unsaved', 'Unsaved changes')
  } else {
    status = t('settings.game.hotkeys.appliesNextGame', 'Changes apply from your next game.')
  }

  return (
    <FormContainer>
      <Tabs activeTab={race} onChange={setRace}>
        {ALL_SCR_HOTKEY_RACES.map(r => (
          <TabItem
            key={r}
            value={r}
            text={
              <RaceTabText
                race={r}
                problem={worstHotkeyProblem(
                  SCR_HOTKEY_UNITS.filter(unit => unit.race === r),
                  problems,
                )}
              />
            }
            testName={`hotkey-tab-${r}`}
          />
        ))}
      </Tabs>

      <CommandHotkeys
        key={race}
        race={race}
        keys={keys}
        problems={problems}
        onRebind={(action, key) => setDraft(rebindScrHotkey(keys, action, key))}
      />

      <Footer>
        <FooterStatus data-testid='hotkey-status'>{status}</FooterStatus>
        <TextButton
          label={t('settings.game.hotkeys.restoreDefaults', 'Restore defaults')}
          disabled={Object.keys(bindings).length === 0 || saving}
          onClick={() => setDraft(resolveScrHotkeys({}))}
          testName='hotkey-restore-defaults'
        />
        <TextButton
          label={t('settings.game.hotkeys.discard', 'Discard')}
          disabled={draft === undefined || saving}
          onClick={() => setDraft(undefined)}
          testName='hotkey-discard'
        />
        <FilledButton
          label={t('settings.game.hotkeys.save', 'Save')}
          disabled={!unsaved || problems.size > 0 || saving}
          onClick={onSave}
          testName='hotkey-save'
        />
      </Footer>
    </FormContainer>
  )
}
