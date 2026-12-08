import { useTranslation } from 'react-i18next'
import { closeDialog } from '../../dialogs/action-creators'
import { CommonDialogProps } from '../../dialogs/common-dialog-props'
import { DialogType } from '../../dialogs/dialog-type'
import { TextButton } from '../../material/button'
import { Dialog } from '../../material/dialog'
import { useAppDispatch } from '../../redux-hooks'
import { BodyLarge } from '../../styles/typography'

export interface StaffNoteDeleteConfirmationProps extends CommonDialogProps {
  /** Performs the deletion once the user confirms. */
  onConfirm: () => void
}

export function StaffNoteDeleteConfirmation({
  onCancel,
  onConfirm,
}: StaffNoteDeleteConfirmationProps) {
  const { t } = useTranslation()
  const dispatch = useAppDispatch()

  const onConfirmClick = () => {
    dispatch(closeDialog(DialogType.StaffNoteDeleteConfirmation))
    onConfirm()
  }

  const buttons = [
    <TextButton label={t('common.actions.cancel', 'Cancel')} key='cancel' onClick={onCancel} />,
    <TextButton
      label={t('common.actions.delete', 'Delete')}
      key='confirm'
      onClick={onConfirmClick}
      testName='confirm-delete-staff-note'
    />,
  ]

  return (
    <Dialog title='Delete note?' buttons={buttons} onCancel={onCancel}>
      <BodyLarge>This note will be permanently removed. This can't be undone.</BodyLarge>
    </Dialog>
  )
}
