import { useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { CommonDialogProps } from '../../../dialogs/common-dialog-props'
import { TextButton } from '../../../material/button'
import { Dialog } from '../../../material/dialog'
import { useAppDispatch, useAppSelector } from '../../../redux-hooks'
import { bodyLarge } from '../../../styles/typography'
import { mergeScrSettings } from '../../action-creators'

const StyledDialog = styled(Dialog)`
  max-width: 440px;
`

const Explanation = styled.div`
  ${bodyLarge};
  color: var(--theme-on-surface-variant);
  text-wrap: pretty;
`

/** Asks before putting every command back on SC:R's default key. */
export function HotkeyRestoreDefaultsDialog({ onCancel, close }: CommonDialogProps) {
  const { t } = useTranslation()
  const dispatch = useAppDispatch()
  const changedCount = useAppSelector(s => Object.keys(s.settings.scr.customHotkeys ?? {}).length)

  const onRestore = () => {
    dispatch(mergeScrSettings({ customHotkeys: {} }, { onSuccess: () => {}, onError: () => {} }))
    close()
  }

  return (
    <StyledDialog
      title={t('settings.game.hotkeys.restoreTitle', 'Restore default keys?')}
      onCancel={onCancel}
      testName='hotkey-restore-dialog'
      buttons={[
        <TextButton label={t('common.actions.cancel', 'Cancel')} key='cancel' onClick={onCancel} />,
        <TextButton
          label={t('settings.game.hotkeys.restoreConfirm', 'Restore')}
          key='restore'
          onClick={onRestore}
          testName='hotkey-restore-confirm'
        />,
      ]}>
      <Explanation>
        {t('settings.game.hotkeys.restoreExplanation', {
          defaultValue_one: "This resets the {{count}} key you've changed.",
          defaultValue_other: "This resets the {{count}} keys you've changed, across all races.",
          count: changedCount,
        })}
      </Explanation>
    </StyledDialog>
  )
}
