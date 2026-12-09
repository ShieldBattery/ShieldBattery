import { Section } from 'react-email'
import { TransWithoutContext as Trans } from 'react-i18next'
import { EmailProps } from '../email-props'
import { t, TransInterpolation } from '../i18n/i18next'
import { EmailContainer, EmailHeading, EmailSignature, EmailText, SbEmail } from '../ui/email-ui'

/** The subject line of this email, in the current language. */
export function subject() {
  return t('accountDeletionScheduled.title', 'Your ShieldBattery account is scheduled for deletion')
}

export default function AccountDeletionScheduled(props: EmailProps) {
  const title = subject()

  const username = '{{username}}'
  const deletionDate = '{{deletionDate}}'

  return (
    <SbEmail
      {...props}
      title={title}
      preview={t(
        'accountDeletionScheduled.preview',
        'We received a request to delete your ShieldBattery account. It will be deleted on ' +
          '{{deletionDate}}.',
        { deletionDate },
      )}>
      <EmailContainer>
        <EmailHeading>{title}</EmailHeading>

        <Section>
          <EmailText>
            <Trans t={t} i18nKey='accountDeletionScheduled.greeting'>
              Hi <span style={{ fontWeight: 500 }}>{{ username } as TransInterpolation}</span>,
            </Trans>
          </EmailText>

          <EmailText>
            <Trans t={t} i18nKey='accountDeletionScheduled.intro'>
              We received a request to delete your ShieldBattery account. It will be deleted on{' '}
              <span style={{ fontWeight: 500 }}>{{ deletionDate } as TransInterpolation}</span>.
            </Trans>
          </EmailText>

          <EmailText>
            <Trans t={t} i18nKey='accountDeletionScheduled.cancel'>
              If you change your mind, log in before then and the deletion will be canceled.
            </Trans>
          </EmailText>

          <EmailText>
            <Trans t={t} i18nKey='accountDeletionScheduled.accountLimit'>
              Deleting this account will not let you create an extra one. It still counts toward
              your account limit.
            </Trans>
          </EmailText>

          <EmailText>
            <Trans t={t} i18nKey='accountDeletionScheduled.notYou'>
              If you did not request this, log in to cancel the deletion, then change your password.
            </Trans>
          </EmailText>
        </Section>
        <EmailSignature />
      </EmailContainer>
    </SbEmail>
  )
}
