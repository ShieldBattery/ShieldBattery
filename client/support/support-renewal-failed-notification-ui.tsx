import { useTranslation } from 'react-i18next'
import { dateTimeFormat, useFormat, useFormatLocale } from '../i18n/locale-formats'
import { MaterialIcon } from '../icons/material/material-icon'
import { TextButton } from '../material/button'
import { push } from '../navigation/routing'
import { ActionableNotification, NotificationDetail } from '../notifications/notifications'
import { styledWithAttrs } from '../styles/styled-with-attrs'
import { formatUsd } from './support-amounts'

const longDateFormat = dateTimeFormat({ year: 'numeric', month: 'long', day: 'numeric' })

const ErrorIcon = styledWithAttrs(MaterialIcon, { size: 36 })`
  flex-shrink: 0;
  color: var(--theme-error);
`

export interface SupportRenewalFailedNotificationUiProps {
  ref?: React.Ref<HTMLDivElement>
  showDivider: boolean
  read: boolean
  amountCents: number
  retryAt?: number
}

export function SupportRenewalFailedNotificationUi({
  ref,
  showDivider,
  read,
  amountCents,
  retryAt,
}: SupportRenewalFailedNotificationUiProps) {
  const { t } = useTranslation()
  const locale = useFormatLocale()
  const dateFormat = useFormat(longDateFormat)

  return (
    <ActionableNotification
      ref={ref}
      showDivider={showDivider}
      read={read}
      icon={<ErrorIcon icon='credit_card_off' />}
      text={
        <>
          <div>
            {t('support.renewalFailedNotification.text', {
              defaultValue:
                "Your {{amount}} monthly support payment didn't go through. Update your card to keep supporting ShieldBattery.",
              amount: formatUsd(amountCents, locale),
            })}
          </div>
          {retryAt !== undefined ? (
            <NotificationDetail
              label={t('support.renewalFailedNotification.retryLabel', "We'll try again on:")}>
              {dateFormat.format(retryAt)}
            </NotificationDetail>
          ) : null}
        </>
      }
      actions={[
        <TextButton
          key='update'
          label={t('support.renewalFailedNotification.updateCard', 'Update card')}
          onClick={() => push('/support')}
        />,
      ]}
    />
  )
}
