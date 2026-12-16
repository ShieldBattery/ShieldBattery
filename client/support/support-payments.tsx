import { useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { assertUnreachable } from '../../common/assert-unreachable'
import { SupportPaymentJson, SupportPaymentStatus } from '../../common/support/support'
import { dateTimeFormat, useFormat, useFormatLocale } from '../i18n/locale-formats'
import { bodyMedium, labelMedium, titleMedium } from '../styles/typography'
import { formatUsd } from './support-amounts'

const paymentDateFormat = dateTimeFormat({ year: 'numeric', month: 'short', day: 'numeric' })

const Root = styled.section`
  display: flex;
  flex-direction: column;
  gap: 12px;
`

const Heading = styled.h2`
  ${titleMedium};
  margin: 0;
  color: var(--theme-on-surface);
`

const Table = styled.table`
  ${bodyMedium};
  width: 100%;
  border-collapse: collapse;
  color: var(--theme-on-surface);

  & th {
    ${labelMedium};
    height: 32px;
    padding: 0 8px;
    color: var(--theme-on-surface-variant);
    text-align: start;
    white-space: nowrap;
  }

  & td {
    height: 48px;
    padding: 0 8px;
  }

  & th:first-child,
  & td:first-child {
    padding-inline-start: 0;
  }

  & th:last-child,
  & td:last-child {
    padding-inline-end: 0;
    text-align: end;
  }

  & tr {
    border-bottom: 1px solid rgb(from var(--theme-outline) r g b / 0.35);
  }
`

const DateCell = styled.td`
  white-space: nowrap;
`

const AmountCell = styled.td`
  font-variant-numeric: tabular-nums;
  text-align: end;
  white-space: nowrap;
`

const DateHeader = styled.th`
  width: 140px;
`

const AmountHeader = styled.th`
  width: 100px;

  && {
    text-align: end;
  }
`

const StatusHeader = styled.th`
  width: 150px;
`

const ReceiptHeader = styled.th`
  width: 96px;
`

const StatusChip = styled.span`
  ${labelMedium};
  height: 20px;
  padding: 0 8px;
  display: inline-flex;
  align-items: center;

  border-radius: 4px;
  background-color: var(--theme-grey-blue-container);
  color: var(--theme-on-surface-variant);
  white-space: nowrap;
`

function useStatusLabel() {
  const { t } = useTranslation()
  return (status: SupportPaymentStatus) => {
    switch (status) {
      case 'paid':
        return t('support.payments.status.paid', 'Paid')
      case 'refunded':
        return t('support.payments.status.refunded', 'Refunded')
      case 'partiallyRefunded':
        return t('support.payments.status.partiallyRefunded', 'Partially refunded')
      case 'disputed':
        return t('support.payments.status.disputed', 'Disputed')
      default:
        return assertUnreachable(status)
    }
  }
}

/** A table of the user's support payments, newest first. */
export function SupportPayments({ payments }: { payments: ReadonlyArray<SupportPaymentJson> }) {
  const { t } = useTranslation()
  const locale = useFormatLocale()
  const dateFormat = useFormat(paymentDateFormat)
  const statusLabel = useStatusLabel()

  return (
    <Root>
      <Heading>{t('support.payments.title', 'Your payments')}</Heading>
      <Table>
        <thead>
          <tr>
            <DateHeader>{t('support.payments.dateColumn', 'Date')}</DateHeader>
            <th>{t('support.payments.supportColumn', 'Support')}</th>
            <AmountHeader>{t('support.payments.amountColumn', 'Amount')}</AmountHeader>
            <StatusHeader>{t('support.payments.statusColumn', 'Status')}</StatusHeader>
            <ReceiptHeader />
          </tr>
        </thead>
        <tbody>
          {payments.map(payment => (
            <tr key={payment.id}>
              <DateCell>{dateFormat.format(payment.paidAt)}</DateCell>
              <td>
                {payment.kind === 'monthly'
                  ? t('support.payments.monthly', 'Monthly support')
                  : t('support.payments.oneTime', 'One-time support')}
              </td>
              <AmountCell>{formatUsd(payment.amountCents, locale)}</AmountCell>
              <td>
                {payment.status === 'paid' ? (
                  statusLabel(payment.status)
                ) : (
                  <StatusChip>{statusLabel(payment.status)}</StatusChip>
                )}
              </td>
              <td>
                {payment.receiptUrl ? (
                  <a href={payment.receiptUrl} target='_blank' rel='noopener noreferrer'>
                    {t('support.payments.receipt', 'Receipt')}
                  </a>
                ) : null}
              </td>
            </tr>
          ))}
        </tbody>
      </Table>
    </Root>
  )
}
