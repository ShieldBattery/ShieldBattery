import { Section } from 'react-email'
import { TransWithoutContext as Trans } from 'react-i18next'
import { EmailProps } from '../email-props'
import { t, TransInterpolation } from '../i18n/i18next'
import { EmailContainer, EmailHeading, EmailSignature, EmailText, SbEmail } from '../ui/email-ui'

/** The subject line of this email, in the current language. */
export function subject() {
  return t('accountDeletionCanceled.title', 'Your ShieldBattery account deletion was canceled')
}

export default function AccountDeletionCanceled(props: EmailProps) {
  const title = subject()

  const username = '{{username}}'

  return (
    <SbEmail
      {...props}
      title={title}
      preview={t(
        'accountDeletionCanceled.preview',
        'Someone logged in to your account, {{username}}, so its scheduled deletion was canceled ' +
          'and the account will not be deleted.',
        { username },
      )}>
      <EmailContainer>
        <EmailHeading>{title}</EmailHeading>

        <Section>
          <EmailText>
            <Trans t={t} i18nKey='accountDeletionCanceled.intro'>
              Someone logged in to your account,{' '}
              <span style={{ fontWeight: 500 }}>{{ username } as TransInterpolation}</span>, so its
              scheduled deletion was canceled and the account will not be deleted.
            </Trans>
          </EmailText>

          <EmailText>
            <Trans t={t} i18nKey='accountDeletionCanceled.notYou'>
              If this wasn't you, change your password.
            </Trans>
          </EmailText>
        </Section>
        <EmailSignature />
      </EmailContainer>
    </SbEmail>
  )
}
