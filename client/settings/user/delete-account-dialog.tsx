import { useEffect, useState } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { getErrorStack } from '../../../common/errors'
import { GetSupportStatusResponse } from '../../../common/support/support'
import { ACCOUNT_DELETION_GRACE_DAYS } from '../../../common/users/account-deletion'
import { UserErrorCode } from '../../../common/users/user-network'
import { requestAccountDeletion } from '../../auth/action-creators'
import { useSelfUser } from '../../auth/auth-utils'
import { openDialog } from '../../dialogs/action-creators'
import { CommonDialogProps } from '../../dialogs/common-dialog-props'
import { DialogType } from '../../dialogs/dialog-type'
import { useForm, useFormCallbacks } from '../../forms/form-hook'
import { Validator } from '../../forms/form-hook'
import { SubmitOnEnter } from '../../forms/submit-on-enter'
import { requireChecked } from '../../forms/validators'
import { longTimestamp } from '../../i18n/date-formats'
import { TransInterpolation } from '../../i18n/i18next'
import { useFormat } from '../../i18n/locale-formats'
import logger from '../../logging/logger'
import { TextButton } from '../../material/button'
import { CheckBoxWithError, CheckIconContainer } from '../../material/check-box'
import { PasswordTextField } from '../../material/password-text-field'
import { TextField } from '../../material/text-field'
import { isFetchError } from '../../network/fetch-errors'
import { useAppDispatch } from '../../redux-hooks'
import { BodyMedium } from '../../styles/typography'
import { getSupportStatus } from '../../support/action-creators'
import { closeSettings } from '../action-creators'
import {
  currentPasswordValidator,
  ErrorMessage,
  FormSpacer,
  StyledDialog,
  TEXT_INPUT_PROPS,
} from './account-settings'

const Paragraph = styled(BodyMedium)`
  margin-bottom: 16px;
`

const Confirmations = styled.div`
  margin-bottom: 8px;
`

// The box stays level with the first line of a label that wraps, rather than centering on all of
// them. The label's line is 2px taller than the box, hence the nudge.
const ConfirmationCheckBox = styled(CheckBoxWithError)`
  align-items: flex-start;

  ${CheckIconContainer} {
    margin-top: 1px;
  }
`

const DestructiveTextButton = styled(TextButton)`
  color: var(--theme-negative);
`

/**
 * What requesting deletion does to the user's monthly support, as the server's
 * `SupportService.stopRenewal` handles it: a renewing subscription is set to end with its paid
 * month, and one whose payment failed ends right away. Support that already ends, or that can't be
 * changed because payments aren't set up, is left alone.
 */
type SupportOnDeletion = 'stopsRenewing' | 'endsNow' | undefined

function getSupportOnDeletion(status: GetSupportStatusResponse): SupportOnDeletion {
  const subscription = status.subscription
  if (!status.enabled || !subscription || subscription.cancelAtPeriodEnd) {
    return undefined
  }
  switch (subscription.status) {
    case 'active':
    case 'trialing':
      return 'stopsRenewing'
    case 'past_due':
      return 'endsNow'
    default:
      return undefined
  }
}

interface DeleteAccountFormModel {
  understandsAccountLimit: boolean
  understandsPermanent: boolean
  understandsGamesRemain: boolean
  displayName: string
  currentPassword: string
}

export function DeleteAccountDialog({ onCancel }: CommonDialogProps) {
  const { t } = useTranslation()
  const dispatch = useAppDispatch()
  const selfUser = useSelfUser()
  const longTimestampFormat = useFormat(longTimestamp)
  const [isLoading, setIsLoading] = useState(false)
  const [errorMessage, setErrorMessage] = useState<string>()
  const [supportOnDeletion, setSupportOnDeletion] = useState<SupportOnDeletion>()

  useEffect(() => {
    const abortController = new AbortController()
    dispatch(
      getSupportStatus({
        signal: abortController.signal,
        onSuccess: status => setSupportOnDeletion(getSupportOnDeletion(status)),
        // Only adds a note to the dialog, so a failure leaves it out rather than getting in the way
        onError: err => {
          logger.warning(`Error loading support status: ${getErrorStack(err)}`)
        },
      }),
    )
    return () => abortController.abort()
  }, [dispatch])

  const currentName = selfUser?.name ?? ''
  const displayNameValidator: Validator<string, DeleteAccountFormModel> = (
    value,
    _model,
    _dirty,
    t,
  ) =>
    value === currentName
      ? undefined
      : t(
          'settings.user.account.deleteAccount.displayNameError',
          'Enter your display name exactly as shown',
        )

  const { submit, bindInput, bindCheckable, setInputError, form } = useForm<DeleteAccountFormModel>(
    {
      understandsAccountLimit: false,
      understandsPermanent: false,
      understandsGamesRemain: false,
      displayName: '',
      currentPassword: '',
    },
    {
      understandsAccountLimit: requireChecked(),
      understandsPermanent: requireChecked(),
      understandsGamesRemain: requireChecked(),
      displayName: displayNameValidator,
      currentPassword: currentPasswordValidator,
    },
  )

  useFormCallbacks(form, {
    onSubmit: model => {
      setIsLoading(true)
      setErrorMessage(undefined)

      // No abort signal is used: once the server has accepted the request the local session has to
      // be torn down, so the request must run to completion even if the dialog is dismissed.
      dispatch(
        requestAccountDeletion(
          { password: model.currentPassword },
          {
            onSuccess: scheduledFor => {
              onCancel()
              dispatch(closeSettings())
              dispatch(
                openDialog({
                  type: DialogType.Simple,
                  initData: {
                    simpleTitle: t(
                      'settings.user.account.deleteAccount.scheduledTitle',
                      'Account deletion scheduled',
                    ),
                    simpleContent: t('settings.user.account.deleteAccount.scheduledContent', {
                      defaultValue:
                        'Your account will be deleted on {{date}}. To keep it, log in before then. We also sent these details to your email address.',
                      date: longTimestampFormat.format(scheduledFor),
                    }),
                    hasButton: true,
                  },
                  // Logging out drops the server connection, which would otherwise close this.
                  keepOnDisconnect: true,
                }),
              )
            },
            onError: err => {
              setIsLoading(false)
              if (isFetchError(err) && err.code === UserErrorCode.InvalidCredentials) {
                setInputError(
                  'currentPassword',
                  t(
                    'settings.user.account.invalidCurrentPassword',
                    'Current password is incorrect',
                  ),
                )
              } else {
                logger.error(`Error requesting account deletion: ${err.stack ?? String(err)}`)
                setErrorMessage(
                  t(
                    'settings.user.account.unknownError',
                    'Something went wrong, please try again later.',
                  ),
                )
              }
            },
          },
        ),
      )
    },
  })

  const buttons = [
    <TextButton
      label={t('common.actions.cancel', 'Cancel')}
      key='cancel'
      onClick={onCancel}
      disabled={isLoading}
      testName='cancel-delete-account-button'
    />,
    <DestructiveTextButton
      label={t('settings.user.account.deleteAccount.confirmButton', 'Delete account')}
      key='delete'
      onClick={submit}
      disabled={isLoading}
      testName='confirm-delete-account-button'
    />,
  ]

  return (
    <StyledDialog
      title={t('settings.user.account.deleteAccount.dialogTitle', 'Delete your account?')}
      onCancel={onCancel}
      showCloseButton={true}
      buttons={buttons}
      testName='delete-account-dialog'>
      {errorMessage ? <ErrorMessage>{errorMessage}</ErrorMessage> : null}
      <Paragraph>
        {t('settings.user.account.deleteAccount.intro', {
          defaultValue_one:
            'Your account will be deleted in {{count}} day. You will be logged out everywhere right away. Logging back in before then cancels the deletion.',
          defaultValue:
            'Your account will be deleted in {{count}} days. You will be logged out everywhere right away. Logging back in before then cancels the deletion.',
          count: ACCOUNT_DELETION_GRACE_DAYS,
        })}
      </Paragraph>
      {supportOnDeletion === 'stopsRenewing' ? (
        <Paragraph>
          {t(
            'settings.user.account.deleteAccount.supportStopsRenewing',
            'Your monthly support will stop renewing right away. If you keep your account, you can turn it back on from the Support page.',
          )}
        </Paragraph>
      ) : null}
      {supportOnDeletion === 'endsNow' ? (
        <Paragraph>
          {t(
            'settings.user.account.deleteAccount.supportEndsNow',
            "Your monthly support will end right away, and the payment that didn't go through won't be tried again.",
          )}
        </Paragraph>
      ) : null}
      <form noValidate={true} onSubmit={submit}>
        <SubmitOnEnter disabled={isLoading} />
        <Paragraph>
          {t(
            'settings.user.account.deleteAccount.checkEach',
            'Check each box to confirm you understand:',
          )}
        </Paragraph>
        <Confirmations>
          <ConfirmationCheckBox
            {...bindCheckable('understandsAccountLimit')}
            label={t(
              'settings.user.account.deleteAccount.understandsAccountLimit',
              'Deleting this account will not let you create an extra one. It still counts toward your account limit.',
            )}
            inputProps={{ tabIndex: 0 }}
            disabled={isLoading}
          />
          <ConfirmationCheckBox
            {...bindCheckable('understandsPermanent')}
            label={t('settings.user.account.deleteAccount.understandsPermanent', {
              defaultValue_one:
                "After {{count}} day this can't be undone. You won't be able to recover this account, its name, or its stats.",
              defaultValue:
                "After {{count}} days this can't be undone. You won't be able to recover this account, its name, or its stats.",
              count: ACCOUNT_DELETION_GRACE_DAYS,
            })}
            inputProps={{ tabIndex: 0 }}
            disabled={isLoading}
          />
          <ConfirmationCheckBox
            {...bindCheckable('understandsGamesRemain')}
            label={t(
              'settings.user.account.deleteAccount.understandsGamesRemain',
              'Games you played stay visible to other players under an anonymous name, and replays of those games are not changed.',
            )}
            inputProps={{ tabIndex: 0 }}
            disabled={isLoading}
          />
        </Confirmations>

        <Paragraph>
          <Trans t={t} i18nKey='settings.user.account.deleteAccount.confirmInstructions'>
            To confirm, type your display name (
            <strong>{{ name: currentName } as TransInterpolation}</strong>) and enter your password.
          </Trans>
        </Paragraph>
        <TextField
          {...bindInput('displayName')}
          label={t('settings.user.account.displayName', 'Display name')}
          inputProps={TEXT_INPUT_PROPS}
          floatingLabel={true}
          disabled={isLoading}
          testName='delete-account-display-name-field'
        />

        <FormSpacer />

        <PasswordTextField
          {...bindInput('currentPassword')}
          label={t('settings.user.account.currentPassword', 'Current password')}
          inputProps={TEXT_INPUT_PROPS}
          floatingLabel={true}
          disabled={isLoading}
          testName='delete-account-password-field'
        />
      </form>
    </StyledDialog>
  )
}
