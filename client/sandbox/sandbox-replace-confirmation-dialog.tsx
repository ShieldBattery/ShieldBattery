import { useTranslation } from 'react-i18next'
import { CommonDialogProps } from '../dialogs/common-dialog-props'
import { TextButton } from '../material/button'
import { Dialog } from '../material/dialog'
import { BodyLarge } from '../styles/typography'

export interface SandboxReplaceConfirmationProps extends CommonDialogProps {
  /** Starts the sandbox game that replaces the open one. */
  onConfirm: () => void
}

/**
 * Asks before a new sandbox game replaces the one that's open. The app isn't told what is unsaved
 * in a sandbox game, so this is asked of every one that got as far as playing.
 */
export function SandboxReplaceConfirmation({
  onCancel,
  close,
  onConfirm,
}: SandboxReplaceConfirmationProps) {
  const { t } = useTranslation()

  const onConfirmClick = () => {
    onConfirm()
    close()
  }

  return (
    <Dialog
      title={t('sandbox.replace.title', 'Replace the open sandbox?')}
      buttons={[
        <TextButton label={t('common.actions.cancel', 'Cancel')} key='cancel' onClick={onCancel} />,
        <TextButton
          label={t('sandbox.replace.confirm', 'Replace')}
          key='replace'
          onClick={onConfirmClick}
          testName='sandbox-replace-button'
        />,
      ]}
      onCancel={onCancel}>
      <BodyLarge>
        {t('sandbox.replace.body', "Anything you haven't saved in it will be lost.")}
      </BodyLarge>
    </Dialog>
  )
}
