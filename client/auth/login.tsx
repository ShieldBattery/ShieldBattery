import { useRef, useState } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { Link } from 'wouter'
import { useSearch } from 'wouter/use-browser-location'
import { AccountPendingDeletionErrorData } from '../../common/users/account-deletion'
import { UserErrorCode } from '../../common/users/user-network'
import { useForm, useFormCallbacks } from '../forms/form-hook'
import { longTimestamp } from '../i18n/date-formats'
import i18n from '../i18n/i18next'
import { useFormat } from '../i18n/locale-formats'
import { FilledButton, TextButton } from '../material/button'
import { CheckBox } from '../material/check-box'
import { PasswordTextField } from '../material/password-text-field'
import { TextField } from '../material/text-field'
import { isFetchError } from '../network/fetch-errors'
import { useAppDispatch } from '../redux-hooks'
import { BodyLarge } from '../styles/typography'
import { logIn } from './action-creators'
import { passwordValidator, usernameValidator } from './auth-form-validators'
import { AuthLayout } from './auth-layout'
import { useRedirectAfterLogin } from './auth-utils'
import { SessionRestoreNotice } from './session-restore-notice'
import { UserErrorDisplay } from './user-error-display'

// The recovery links come after the form controls in the DOM so that tabbing (and screen readers)
// move through the controls contiguously, but they're placed visually above their fields.
const StyledForm = styled.form`
  width: 100%;
  margin-bottom: 16px;

  display: grid;
  grid-template-columns: minmax(0, 1fr);
  grid-template-areas:
    'username-link'
    'username'
    'password-link'
    'password'
    'submit';
  row-gap: 4px;
`

const UsernameField = styled(TextField)`
  grid-area: username;
`

const PasswordField = styled(PasswordTextField)`
  grid-area: password;
`

const UsernameRecoveryLink = styled(Link)`
  grid-area: username-link;
  justify-self: end;
`

const PasswordRecoveryLink = styled(Link)`
  grid-area: password-link;
  justify-self: end;
  margin-top: 8px;
`

const RememberAndSubmit = styled.div`
  grid-area: submit;
  margin-top: 8px;

  display: grid;
  grid-template-columns: max-content 1fr max-content;
  gap: 8px;
  align-items: center;
`

const RememberCheckBox = styled(CheckBox)`
  grid-column: 1;
  margin-left: 10px; /* Aligns box at 12px from the left edge, same as text in text field */
`

const SubmitButton = styled(FilledButton)`
  grid-column: -1;
`

const PendingDeletionNotice = styled.div`
  width: 100%;
  margin-bottom: 16px;
`

const PendingDeletionActions = styled.div`
  margin-top: 12px;

  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 8px;
`

interface LoginModel {
  username: string
  password: string
  rememberMe: boolean
}

export function Login() {
  const { t } = useTranslation()
  const dispatch = useAppDispatch()

  const [isLoading, setIsLoading] = useState(false)
  const [lastError, setLastError] = useState<Error>()
  // Deliberately component state rather than anything in the store: the form's password is only
  // ever read back out of the form when the user confirms.
  const [pendingDeletion, setPendingDeletion] = useState<AccountPendingDeletionErrorData>()
  const cancelDeletionRequestedRef = useRef(false)
  const longTimestampFormat = useFormat(longTimestamp)

  useRedirectAfterLogin()

  const abortControllerRef = useRef<AbortController>(undefined)

  const dismissPendingDeletion = () => {
    cancelDeletionRequestedRef.current = false
    setPendingDeletion(undefined)
  }

  const search = useSearch()
  const searchParams = new URLSearchParams(search)
  const queryModel: { username?: string } = { username: searchParams.get('username') ?? undefined }
  const { submit, bindInput, bindCheckable, getInputValue, form } = useForm<LoginModel>(
    {
      username: queryModel.username ?? '',
      password: '',
      rememberMe: false,
    },
    {
      username: usernameValidator,
      password: passwordValidator,
    },
  )
  useFormCallbacks(form, {
    onSubmit: model => {
      const cancelDeletion = cancelDeletionRequestedRef.current
      cancelDeletionRequestedRef.current = false
      if (pendingDeletion && !cancelDeletion) {
        // A plain submit must never cancel the deletion without the user having said so
        return
      }

      setIsLoading(true)
      setLastError(undefined)

      abortControllerRef.current?.abort()
      abortControllerRef.current = new AbortController()

      dispatch(
        logIn(
          {
            username: model.username,
            password: model.password,
            remember: model.rememberMe,
            locale: i18n.language,
            cancelDeletion,
          },
          {
            onSuccess: () => {},
            onError: err => {
              setIsLoading(false)
              const scheduledFor =
                isFetchError(err) && err.code === UserErrorCode.AccountPendingDeletion
                  ? (err.body as Partial<AccountPendingDeletionErrorData> | undefined)?.scheduledFor
                  : undefined
              if (typeof scheduledFor === 'number') {
                setLastError(undefined)
                setPendingDeletion({ scheduledFor })
              } else {
                setPendingDeletion(undefined)
                setLastError(err)
              }
            },
            signal: abortControllerRef.current.signal,
          },
        ),
      )
    },
  })

  const usernameProps = bindInput('username')
  const passwordProps = bindInput('password')

  const curUsername = getInputValue('username')
  const signupSearchParams = new URLSearchParams(search)
  if (curUsername) {
    signupSearchParams.set('username', curUsername)
  }
  const signupSearch = signupSearchParams.toString() ? '?' + signupSearchParams.toString() : ''

  const pendingDeletionNotice = pendingDeletion ? (
    <PendingDeletionNotice data-testid='pending-deletion-notice'>
      <BodyLarge>
        {t('auth.login.pendingDeletion.notice', {
          defaultValue:
            'This account is scheduled for deletion on {{date}}. Logging in will cancel the deletion and keep the account.',
          date: longTimestampFormat.format(pendingDeletion.scheduledFor),
        })}
      </BodyLarge>
      <PendingDeletionActions>
        <TextButton
          label={t('auth.login.pendingDeletion.goBack', 'Go back')}
          onClick={dismissPendingDeletion}
          disabled={isLoading}
          testName='pending-deletion-back-button'
        />
        <FilledButton
          label={t('auth.login.pendingDeletion.cancelAndLogIn', 'Cancel deletion and log in')}
          onClick={() => {
            cancelDeletionRequestedRef.current = true
            submit()
          }}
          disabled={isLoading}
          testName='cancel-deletion-button'
        />
      </PendingDeletionActions>
    </PendingDeletionNotice>
  ) : null

  return (
    <AuthLayout title={t('auth.login.title', 'Log in to ShieldBattery')}>
      {pendingDeletionNotice ?? (lastError ? <UserErrorDisplay error={lastError} /> : null)}
      <SessionRestoreNotice />
      <StyledForm noValidate={true} onSubmit={submit}>
        <UsernameField
          {...usernameProps}
          onChange={event => {
            dismissPendingDeletion()
            usernameProps.onChange(event)
          }}
          label={t('auth.login.username', 'Username')}
          floatingLabel={true}
          inputProps={{
            tabIndex: 0,
            autoCapitalize: 'off',
            autoCorrect: 'off',
            autoFocus: true,
            spellCheck: false,
          }}
          disabled={isLoading}
        />
        <PasswordField
          {...passwordProps}
          onChange={event => {
            dismissPendingDeletion()
            passwordProps.onChange(event)
          }}
          label={t('auth.login.password', 'Password')}
          floatingLabel={true}
          inputProps={{
            tabIndex: 0,
            autoCapitalize: 'off',
            autoCorrect: 'off',
            spellCheck: false,
          }}
          disabled={isLoading}
        />

        <RememberAndSubmit>
          <RememberCheckBox
            {...bindCheckable('rememberMe')}
            label={t('auth.login.rememberMe', 'Remember me')}
            inputProps={{ tabIndex: 0 }}
            disabled={isLoading}
          />
          <SubmitButton
            type='submit'
            label={t('auth.login.logIn', 'Log in')}
            onClick={submit}
            tabIndex={0}
            testName='submit-button'
            disabled={isLoading || !!pendingDeletion}
          />
        </RememberAndSubmit>

        <UsernameRecoveryLink href='/recover-username'>
          {t('auth.login.forgotUsername', 'Recover username')}
        </UsernameRecoveryLink>
        <PasswordRecoveryLink href='/forgot-password'>
          {t('auth.login.forgotPassword', 'Reset password')}
        </PasswordRecoveryLink>
      </StyledForm>
      <div>
        <Trans t={t} i18nKey='auth.login.createAccountLinkText'>
          Don't have an account? <Link href={`/signup${signupSearch}`}>Create an account</Link>
        </Trans>
      </div>
    </AuthLayout>
  )
}
