import { useState } from 'react'
import styled from 'styled-components'
import { GetSupportStatusResponse, SupportPaymentJson } from '../../../common/support/support'
import { SelfUserJson } from '../../../common/users/sb-user'
import { makeSbUserId } from '../../../common/users/sb-user-id'
import { useSelfUser } from '../../auth/auth-utils'
import { CenteredContentContainer } from '../../styles/centered-container'
import { labelMedium, titleMedium } from '../../styles/typography'
import { SupportCard, SupportCardProps } from '../support-card'
import { SupportPayments } from '../support-payments'

const DAY_MS = 24 * 60 * 60 * 1000
const NOW = Date.now()

const PAYMENTS: SupportPaymentJson[] = [
  {
    id: 'p5',
    kind: 'monthly',
    amountCents: 1500,
    currency: 'usd',
    status: 'paid',
    refundedCents: 0,
    paidAt: NOW - 1 * DAY_MS,
    receiptUrl: 'https://pay.stripe.com/receipts/example',
  },
  {
    id: 'p4',
    kind: 'oneTime',
    amountCents: 2500,
    currency: 'usd',
    status: 'partiallyRefunded',
    refundedCents: 1000,
    paidAt: NOW - 14 * DAY_MS,
    receiptUrl: 'https://pay.stripe.com/receipts/example',
  },
  {
    id: 'p3',
    kind: 'monthly',
    amountCents: 1500,
    currency: 'usd',
    status: 'disputed',
    refundedCents: 0,
    paidAt: NOW - 31 * DAY_MS,
  },
  {
    id: 'p2',
    kind: 'oneTime',
    amountCents: 1000,
    currency: 'usd',
    status: 'refunded',
    refundedCents: 1000,
    paidAt: NOW - 79 * DAY_MS,
    receiptUrl: 'https://pay.stripe.com/receipts/example',
  },
]

/** Stands in for the logged in user when nobody is, since most steps only exist logged in. */
const STAND_IN_USER: SelfUserJson = {
  id: makeSbUserId(1),
  name: 'nightfall',
  created: NOW,
  loginName: 'nightfall',
  email: 'nightfall@example.com',
  emailVerified: true,
  acceptedPrivacyVersion: 0,
  acceptedTermsVersion: 0,
  acceptedUsePolicyVersion: 0,
  acceptedRulesVersion: 0,
  nameChangeTokens: 0,
}

const ENABLED_STATUS: GetSupportStatusResponse = {
  enabled: true,
  publishableKey: 'pk_test_devonly',
  payments: [],
}

const MONTHLY_STATUS: GetSupportStatusResponse = {
  ...ENABLED_STATUS,
  subscription: {
    amountCents: 1500,
    currency: 'usd',
    status: 'active',
    currentPeriodEnd: NOW + 29 * DAY_MS,
    cancelAtPeriodEnd: false,
  },
  payments: PAYMENTS,
}

const Root = styled(CenteredContentContainer)`
  padding-block: 24px 48px;
`

const Grid = styled.div`
  display: grid;
  grid-template-columns: repeat(auto-fill, 400px);
  gap: 32px 24px;
  align-items: start;
`

const Cell = styled.div`
  display: flex;
  flex-direction: column;
  gap: 8px;
`

const CellLabel = styled.div`
  ${labelMedium};
  color: var(--theme-on-surface-variant);
`

const SectionTitle = styled.div`
  ${titleMedium};
  margin: 40px 0 16px;
`

function CardCell({
  label,
  loggedOut,
  ...props
}: Omit<SupportCardProps, 'selfUser' | 'onStatusLoaded' | 'onRefreshStatus'> & {
  label: string
  loggedOut?: boolean
}) {
  const selfUser = useSelfUser()
  // Remounts the card so "Try again"/"Done" can be seen to do something.
  const [key, setKey] = useState(0)

  return (
    <Cell>
      <CellLabel>{label}</CellLabel>
      <SupportCard
        key={key}
        {...props}
        selfUser={loggedOut ? undefined : (selfUser ?? STAND_IN_USER)}
        onStatusLoaded={() => {}}
        onRefreshStatus={() => setKey(k => k + 1)}
        preview={true}
      />
    </Cell>
  )
}

export function SupportCardTest() {
  const enabled = { type: 'loaded', status: ENABLED_STATUS } as const

  return (
    <Root>
      <Grid>
        <CardCell label='Pick: one-time' statusLoad={enabled} />
        <CardCell
          label='Pick: monthly, other amount'
          statusLoad={enabled}
          initialPick={{ kind: 'monthly', presetIndex: 1, otherText: '40' }}
        />
        <CardCell
          label='Pick: out of bounds'
          statusLoad={enabled}
          initialPick={{ kind: 'oneTime', presetIndex: 1, otherText: '2' }}
        />
        <CardCell
          label='Pick: already monthly'
          statusLoad={{ type: 'loaded', status: MONTHLY_STATUS }}
        />
        <CardCell label='Pick: logged out (web)' loggedOut={true} />
        <CardCell label='Status loading' statusLoad={{ type: 'loading' }} />
        <CardCell
          label='Checkout: one-time'
          statusLoad={enabled}
          initialStep={{ type: 'checkout', kind: 'oneTime', amountCents: 1000 }}
        />
        <CardCell
          label='Checkout: monthly'
          statusLoad={enabled}
          initialStep={{ type: 'checkout', kind: 'monthly', amountCents: 1500 }}
        />
        <CardCell
          label='Confirming'
          statusLoad={enabled}
          initialStep={{
            type: 'confirming',
            pending: {
              expected: { kind: 'oneTime', amountCents: 1000, knownPaymentIds: [] },
              sinceMs: NOW,
            },
          }}
        />
        <CardCell
          label='Thank-you: one-time'
          statusLoad={enabled}
          initialStep={{ type: 'thanks', support: { kind: 'oneTime', amountCents: 1000 } }}
        />
        <CardCell
          label='Thank-you: monthly'
          statusLoad={enabled}
          initialStep={{
            type: 'thanks',
            support: { kind: 'monthly', amountCents: 1500, nextPaymentAt: NOW + 31 * DAY_MS },
          }}
        />
        <CardCell
          label='Unavailable: payments turned off'
          statusLoad={{ type: 'loaded', status: { enabled: false, payments: [] } }}
        />
        <CardCell label='Unavailable: status failed' statusLoad={{ type: 'failed' }} />
        <CardCell
          label='Unavailable: checkout failed'
          statusLoad={enabled}
          initialStep={{ type: 'unavailable', retry: { kind: 'oneTime', amountCents: 1000 } }}
        />
      </Grid>
      <SectionTitle>Payments</SectionTitle>
      <SupportPayments payments={PAYMENTS} />
    </Root>
  )
}
