import { useEffect, useState } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { UserErrorCode } from '../../common/users/user-network'
import { CommonDialogProps } from '../dialogs/common-dialog-props'
import { useForm, useFormCallbacks } from '../forms/form-hook'
import { composeValidators, required } from '../forms/validators'
import { TransInterpolation } from '../i18n/i18next'
import { TextButton } from '../material/button'
import { Dialog } from '../material/dialog'
import { TextField } from '../material/text-field'
import { isFetchError } from '../network/fetch-errors'
import { useAppDispatch } from '../redux-hooks'
import { bodyLarge, BodyLarge, bodyMedium, titleMedium } from '../styles/typography'
import { sendVerificationEmail, verifyEmail } from './action-creators'
import { randomCodeValidator } from './auth-form-validators'
import { useSelfUser } from './auth-utils'
import { RevealEmailLink, useRevealableEmail } from './email-masking'

const StyledDialog = styled(Dialog)`
  max-width: 540px;
`

const ErrorText = styled.div`
  ${bodyLarge};
  color: var(--theme-error);
  margin-bottom: 12px;
`

const Explanation = styled.div`
  ${bodyMedium};
  margin-bottom: 24px;
`

const Instructions = styled.div`
  ${bodyLarge};
  margin-bottom: 12px;
`

const EmailText = styled.span`
  ${titleMedium};
`

const ResendContainer = styled.div`
  margin-top: 12px;
  display: flex;
  align-items: center;
  gap: 8px;
`

const ResentMsg = styled.span`
  ${bodyLarge};
  color: var(--theme-success);
`

interface EmailVerificationDialogProps extends CommonDialogProps {
  showExplanation?: boolean
  /** Whether the dialog was opened because a matchmaking search needs a verified email. */
  requiredForMatchmaking?: boolean
}

interface EmailVerificationModel {
  code: string
}

export function EmailVerificationDialog({
  showExplanation,
  requiredForMatchmaking,
  onCancel,
}: EmailVerificationDialogProps) {
  const { t } = useTranslation()
  const dispatch = useAppDispatch()
  const selfUser = useSelfUser()
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [isResending, setIsResending] = useState(false)
  const [resent, setResent] = useState(false)
  const [submitError, setSubmitError] = useState<Error | undefined>()

  const { submit, bindInput, getInputValue, form } = useForm<EmailVerificationModel>(
    { code: '' },
    {
      code: composeValidators(
        required(t => t('auth.emailVerification.codeRequired', 'Enter your verification code')),
        randomCodeValidator,
      ),
    },
  )

  useEffect(() => {
    if (selfUser && selfUser.emailVerified) {
      onCancel()
    }
  }, [selfUser, onCancel])

  useFormCallbacks(form, {
    onSubmit: model => {
      if (!selfUser) {
        return
      }

      setIsSubmitting(true)
      setSubmitError(undefined)
      setResent(false)
      dispatch(
        verifyEmail(
          { userId: selfUser.id, code: model.code },
          {
            onSuccess: () => {
              setIsSubmitting(false)
              onCancel()
            },
            onError: err => {
              setIsSubmitting(false)
              setSubmitError(err)
            },
          },
        ),
      )
    },
  })

  const handleResend = () => {
    if (!selfUser) {
      return
    }

    setIsResending(true)
    setResent(false)
    setSubmitError(undefined)
    dispatch(
      sendVerificationEmail(selfUser.id, {
        onSuccess: () => {
          setIsResending(false)
          setResent(true)
        },
        onError: err => {
          setIsResending(false)
          setSubmitError(err)
        },
      }),
    )
  }

  const buttons = [
    <TextButton
      label={t('common.actions.cancel', 'Cancel')}
      key='cancel'
      onClick={onCancel}
      testName='cancel-button'
    />,
    <TextButton
      label={t('auth.emailVerification.verify', 'Verify')}
      key='verify'
      onClick={submit}
      disabled={isSubmitting || !getInputValue('code')}
      testName='verify-button'
    />,
  ]

  const { emailText, revealed, toggleRevealed } = useRevealableEmail(selfUser?.email)

  let submitErrorText: string | undefined
  if (submitError) {
    const code = isFetchError(submitError) ? submitError.code : undefined
    if (code === UserErrorCode.EmailBanned) {
      submitErrorText = t(
        'auth.emailVerification.emailBanned',
        "This email address can't be used. Try a different one.",
      )
    } else if (code === UserErrorCode.InvalidCode) {
      submitErrorText = t(
        'auth.userErrorDisplay.invalidCode',
        'The provided code is invalid. It may have expired.',
      )
    } else {
      submitErrorText = t(
        'auth.emailVerification.submitError',
        'There was a problem verifying your email. Please try again later.',
      )
    }
  }

  return (
    <StyledDialog
      title={t('auth.emailVerification.title', 'Verify your email')}
      onCancel={onCancel}
      showCloseButton={true}
      buttons={buttons}
      testName='email-verification-dialog'>
      {requiredForMatchmaking ? (
        <Instructions>
          {t(
            'auth.emailVerification.requiredForMatchmaking',
            'Verify your email address to search for a match.',
          )}
        </Instructions>
      ) : null}
      {showExplanation ? (
        <Explanation>
          <Trans i18nKey='auth.emailVerification.explanation'>
            Your email address has not been verified. Verifying your email helps us keep your
            account secure and allows us to assist you if you forget your login information.
          </Trans>
        </Explanation>
      ) : null}
      <Instructions>
        <Trans i18nKey='auth.emailVerification.instructions'>
          Enter the verification code sent to{' '}
          <EmailText>{{ email: emailText } as TransInterpolation}</EmailText>.
        </Trans>{' '}
        <RevealEmailLink revealed={revealed} onClick={toggleRevealed} />
      </Instructions>
      {submitErrorText ? <ErrorText data-testid='submit-error'>{submitErrorText}</ErrorText> : null}
      <form onSubmit={submit}>
        <TextField
          {...bindInput('code')}
          label={t('auth.emailVerification.codeLabel', 'Verification code')}
          disabled={isSubmitting}
          inputProps={{ tabIndex: 0, autoCapitalize: 'off', autoCorrect: 'off', spellCheck: false }}
        />
        <ResendContainer>
          <BodyLarge>{t('auth.emailVerification.resendText', "Don't see the email?")}</BodyLarge>
          <TextButton
            label={t('auth.emailVerification.resend', 'Resend email')}
            onClick={handleResend}
            disabled={isResending || resent}
          />
          {resent ? (
            <ResentMsg>
              {t('auth.emailVerification.resent', 'Verification email resent!')}
            </ResentMsg>
          ) : null}
        </ResendContainer>
      </form>
    </StyledDialog>
  )
}
