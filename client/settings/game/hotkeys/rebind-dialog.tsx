import type React from 'react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import styled, { css } from 'styled-components'
import { SCR_HOTKEY_ACTIONS, ScrHotkeyAction } from '../../../../common/hotkeys/scr-hotkey-data'
import {
  findScrHotkeyConflicts,
  rebindScrHotkey,
  resolveScrHotkeys,
  toScrHotkeyBindings,
  unitsWithScrHotkey,
} from '../../../../common/hotkeys/scr-hotkeys'
import { CommonDialogProps } from '../../../dialogs/common-dialog-props'
import { listFormat, useFormat } from '../../../i18n/locale-formats'
import { MaterialIcon } from '../../../icons/material/material-icon'
import { useKeyListener } from '../../../keyboard/key-listener'
import { TextButton } from '../../../material/button'
import { Dialog } from '../../../material/dialog'
import { useAppDispatch, useAppSelector } from '../../../redux-hooks'
import { bodyMedium, titleLarge, titleMedium } from '../../../styles/typography'
import { mergeScrSettings } from '../../action-creators'
import { CommandIcon } from './command-icon'
import { getScrHotkeyKeyLabel, Keycap, KeycapTone } from './keycap'
import { getPressedScrHotkeyKey } from './pressed-key'
import { getScrHotkeyActionLabel, getScrHotkeyUnitName } from './scr-hotkey-labels'

/** How many other units a command names before summarizing the rest as a count. */
const SHARED_UNITS_NAMED = 3

const nameListFormat = listFormat({ type: 'conjunction' })

/** Why the last key pressed couldn't be used. */
type Rejection =
  | { kind: 'unusable' }
  | { kind: 'blocked'; key: string; takenBy: ScrHotkeyAction; blockedBy: ScrHotkeyAction }

const StyledDialog = styled(Dialog)`
  max-width: 440px;
`

const Content = styled.div`
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 16px;
  text-align: center;
`

const Command = styled.div`
  ${titleMedium};
  display: flex;
  align-items: center;
  gap: 12px;
`

/** Keeps the new key's slot centered on the dialog, with the old key off to its left. */
const Keys = styled.div`
  width: 100%;
  display: grid;
  grid-template-columns: 1fr auto 1fr;
  align-items: center;
  gap: 16px;
`

const OldKey = styled.div`
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 16px;
`

const Arrow = styled(MaterialIcon).attrs({ icon: 'arrow_forward', size: 24 })`
  color: var(--theme-on-surface-variant);
`

const NewKeySlot = styled.div<{ $rejected: boolean }>`
  ${titleLarge};
  width: 72px;
  height: 72px;

  display: flex;
  align-items: center;
  justify-content: center;

  border: 2px solid var(--theme-amber);
  border-radius: 8px;
  background: var(--theme-container-lowest);
  color: var(--theme-amber);

  ${props =>
    props.$rejected &&
    css`
      border-color: var(--theme-error);
      color: var(--theme-error);
    `}
`

const Prompt = styled.div`
  ${titleLarge};
  color: var(--theme-amber);
`

const Detail = styled.div<{ $negative: boolean }>`
  ${bodyMedium};
  /* Room for two lines, so a rejected key's explanation doesn't resize the dialog. */
  min-height: 40px;
  color: ${props => (props.$negative ? 'var(--theme-error)' : 'var(--theme-on-surface-variant)')};
`

/** Waits for the player to press a command's new key, and binds the command to it. */
export function HotkeyRebindDialog({
  action,
  onRebound,
  onCancel,
  close,
}: CommonDialogProps & {
  action: ScrHotkeyAction
  onRebound: (swapped: ReadonlyArray<ScrHotkeyAction>, swappedKey: string) => void
}) {
  const { t } = useTranslation()
  const dispatch = useAppDispatch()
  const lists = useFormat(nameListFormat)
  const bindings = useAppSelector(s => s.settings.scr.customHotkeys) ?? {}
  const [rejection, setRejection] = useState<Rejection>()

  const keys = resolveScrHotkeys(bindings)
  const conflicts = findScrHotkeyConflicts(keys).get(action)
  const { icon, defaultKey } = SCR_HOTKEY_ACTIONS[action]
  let tone: KeycapTone = keys[action] === defaultKey ? 'default' : 'changed'
  if (conflicts) {
    tone = 'conflict'
  }

  const rebind = (key: string) => {
    if (key === keys[action]) {
      close()
      return
    }
    const result = rebindScrHotkey(keys, action, key)
    if (result.kind === 'blocked') {
      setRejection({ ...result, key })
      return
    }
    dispatch(
      mergeScrSettings(
        { customHotkeys: toScrHotkeyBindings(result.keys) },
        { onSuccess: () => {}, onError: () => {} },
      ),
    )
    onRebound(result.swapped, keys[action])
    close()
  }

  useKeyListener({
    onKeyDown: event => {
      // These work the dialog itself: canceling it, and reaching and pressing its buttons.
      if (
        event.key === 'Escape' ||
        event.key === 'Tab' ||
        ((event.key === 'Enter' || event.key === ' ') && event.target instanceof HTMLButtonElement)
      ) {
        return false
      }
      event.preventDefault()
      if (!event.repeat) {
        const pressed = getPressedScrHotkeyKey(event)
        if (pressed.kind === 'key') {
          rebind(pressed.key)
        } else if (pressed.kind === 'unusable') {
          setRejection({ kind: 'unusable' })
        }
      }
      return true
    },
  })

  let detail: React.ReactNode
  if (rejection?.kind === 'blocked') {
    detail = t('settings.game.hotkeys.blocked', {
      defaultValue:
        "{{key}} is taken by {{takenBy}}, which can't swap to {{ownKey}} because {{blockedBy}} " +
        'uses it.',
      key: getScrHotkeyKeyLabel(rejection.key),
      takenBy: getScrHotkeyActionLabel(rejection.takenBy, t),
      ownKey: getScrHotkeyKeyLabel(keys[action]),
      blockedBy: getScrHotkeyActionLabel(rejection.blockedBy, t),
    })
  } else if (rejection?.kind === 'unusable') {
    detail = t(
      'settings.game.hotkeys.commandKeyRule',
      "StarCraft only accepts A-Z or ` ' , . ; [ \\ ].",
    )
  } else {
    const units = unitsWithScrHotkey(action)
    const named = units
      .slice(0, SHARED_UNITS_NAMED)
      .map(unit => getScrHotkeyUnitName(unit.unitId, t))
    if (conflicts) {
      detail = t('settings.game.hotkeys.conflictsWith', 'Conflicts with {{commands}}.', {
        commands: lists.format(conflicts.map(other => getScrHotkeyActionLabel(other, t))),
      })
    } else if (units.length > SHARED_UNITS_NAMED) {
      detail = t('settings.game.hotkeys.usedByMore', {
        defaultValue_one: 'Shared by {{units}}, and {{count}} more unit.',
        defaultValue_other: 'Shared by {{units}}, and {{count}} more units.',
        units: named.join(', '),
        count: units.length - SHARED_UNITS_NAMED,
      })
    } else if (units.length > 1) {
      detail = t('settings.game.hotkeys.usedBy', 'Shared by {{units}}.', {
        units: lists.format(named),
      })
    }
  }

  const buttons = [
    <TextButton label={t('common.actions.cancel', 'Cancel')} key='cancel' onClick={onCancel} />,
  ]
  if (keys[action] !== defaultKey) {
    buttons.unshift(
      <TextButton
        label={t('settings.game.hotkeys.useDefaultKey', 'Use default ({{key}})', {
          key: getScrHotkeyKeyLabel(defaultKey),
        })}
        key='default'
        onClick={() => rebind(defaultKey)}
        testName='hotkey-use-default'
      />,
    )
  }

  return (
    <StyledDialog
      title={t('settings.game.hotkeys.rebindTitle', 'Change key')}
      buttons={buttons}
      onCancel={onCancel}
      testName='hotkey-rebind-dialog'>
      <Content>
        <Command>
          <CommandIcon frame={icon} size={40} />
          {getScrHotkeyActionLabel(action, t)}
        </Command>
        <Keys>
          <OldKey>
            <Keycap hotkey={keys[action]} tone={tone} size='large' />
            <Arrow />
          </OldKey>
          <NewKeySlot $rejected={!!rejection}>
            {rejection?.kind === 'blocked' ? getScrHotkeyKeyLabel(rejection.key) : null}
          </NewKeySlot>
        </Keys>
        <Prompt>
          {rejection
            ? t('settings.game.hotkeys.pressAnotherKey', 'Press another key')
            : t('settings.game.hotkeys.pressNewKey', 'Press a new key')}
        </Prompt>
        <Detail $negative={!!rejection || !!conflicts}>{detail}</Detail>
      </Content>
    </StyledDialog>
  )
}
