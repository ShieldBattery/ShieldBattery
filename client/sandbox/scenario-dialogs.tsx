import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { TypedIpcRenderer } from '../../common/ipc'
import { MAX_SANDBOX_SCENARIO_NAME_LENGTH } from '../../common/sandbox/scenario'
import { CommonDialogProps } from '../dialogs/common-dialog-props'
import { useForm, useFormCallbacks } from '../forms/form-hook'
import { composeValidators, maxLength, required } from '../forms/validators'
import { useAutoFocusRef } from '../material/auto-focus'
import { TextButton } from '../material/button'
import { Dialog } from '../material/dialog'
import { TextField } from '../material/text-field'
import { LoadingDotsArea } from '../progress/dots'
import { bodyLarge } from '../styles/typography'

const ipcRenderer = new TypedIpcRenderer()

const scenarioNameValidator = composeValidators(
  required(t => t('sandbox.scenario.nameRequired', 'Enter a scenario name')),
  maxLength(MAX_SANDBOX_SCENARIO_NAME_LENGTH),
)

const StyledDialog = styled(Dialog)`
  max-width: 480px;
`

const ErrorText = styled.div`
  ${bodyLarge};
  color: var(--theme-error);
  margin-bottom: 16px;
`

const Body = styled.div`
  ${bodyLarge};
`

interface ScenarioNameFormModel {
  name: string
}

export interface RenameSandboxScenarioDialogProps extends CommonDialogProps {
  scenarioId: string
  currentName: string
}

export function RenameSandboxScenarioDialog({
  onCancel,
  close,
  scenarioId,
  currentName,
}: RenameSandboxScenarioDialogProps) {
  const { t } = useTranslation()
  const inputRef = useAutoFocusRef<HTMLInputElement>()
  const [submitting, setSubmitting] = useState(false)
  const [lastError, setLastError] = useState<Error>()

  const { submit, bindInput, form } = useForm<ScenarioNameFormModel>(
    { name: currentName },
    { name: scenarioNameValidator },
  )

  useFormCallbacks(form, {
    onSubmit: ({ name }) => {
      setSubmitting(true)
      ipcRenderer
        .invoke('sandboxScenarioRename', scenarioId, name)
        ?.then(() => {
          close()
        })
        .catch(err => {
          setSubmitting(false)
          setLastError(err)
        })
    },
  })

  const buttons = [
    <TextButton label={t('common.actions.cancel', 'Cancel')} key='cancel' onClick={onCancel} />,
    <TextButton label={t('common.actions.save', 'Save')} key='save' onClick={submit} />,
  ]

  return (
    <StyledDialog
      title={t('sandbox.scenario.renameTitle', 'Rename scenario')}
      buttons={buttons}
      onCancel={onCancel}>
      {submitting ? (
        <LoadingDotsArea />
      ) : (
        <>
          {lastError ? (
            <ErrorText>
              {t('sandbox.scenario.renameError', {
                defaultValue: "Couldn't rename the scenario: {{errorMessage}}",
                errorMessage: lastError.message,
              })}
            </ErrorText>
          ) : undefined}
          <form noValidate={true} onSubmit={submit}>
            <TextField
              {...bindInput('name')}
              label={t('sandbox.scenario.nameLabel', 'Scenario name')}
              floatingLabel={true}
              ref={inputRef}
              inputProps={{
                autoCapitalize: 'off',
                autoCorrect: 'off',
                spellCheck: false,
                tabIndex: 0,
                maxLength: MAX_SANDBOX_SCENARIO_NAME_LENGTH,
              }}
            />
          </form>
        </>
      )}
    </StyledDialog>
  )
}

export interface DeleteSandboxScenarioDialogProps extends CommonDialogProps {
  scenarioId: string
  name: string
}

export function DeleteSandboxScenarioDialog({
  onCancel,
  close,
  scenarioId,
  name,
}: DeleteSandboxScenarioDialogProps) {
  const { t } = useTranslation()
  const [deleting, setDeleting] = useState(false)
  const [lastError, setLastError] = useState<Error>()

  const onDelete = () => {
    setDeleting(true)
    ipcRenderer
      .invoke('sandboxScenarioDelete', scenarioId)
      ?.then(() => {
        close()
      })
      .catch(err => {
        setDeleting(false)
        setLastError(err)
      })
  }

  const buttons = [
    <TextButton
      label={t('common.actions.cancel', 'Cancel')}
      key='cancel'
      onClick={onCancel}
      disabled={deleting}
    />,
    <TextButton
      label={t('common.actions.delete', 'Delete')}
      key='delete'
      onClick={onDelete}
      disabled={deleting}
    />,
  ]

  return (
    <StyledDialog
      title={t('sandbox.scenario.deleteTitle', 'Delete scenario?')}
      buttons={buttons}
      onCancel={onCancel}>
      {lastError ? (
        <ErrorText>
          {t('sandbox.scenario.deleteError', {
            defaultValue: "Couldn't delete the scenario: {{errorMessage}}",
            errorMessage: lastError.message,
          })}
        </ErrorText>
      ) : undefined}
      <Body>
        {t('sandbox.scenario.deleteBody', 'Delete "{{name}}"? This can\'t be undone.', { name })}
      </Body>
    </StyledDialog>
  )
}
