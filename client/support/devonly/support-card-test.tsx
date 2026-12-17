import { useState } from 'react'
import styled from 'styled-components'
import {
  GetSupportStatusResponse,
  SupportPaymentJson,
  SupportSubscriptionJson,
} from '../../../common/support/support'
import { SelfUserJson } from '../../../common/users/sb-user'
import { makeSbUserId } from '../../../common/users/sb-user-id'
import { useSelfUser } from '../../auth/auth-utils'
import { openDialog } from '../../dialogs/action-creators'
import { DialogType } from '../../dialogs/dialog-type'
import { OutlinedButton } from '../../material/button'
import { useAppDispatch } from '../../redux-hooks'
import { CenteredContentContainer } from '../../styles/centered-container'
import { labelMedium, titleMedium } from '../../styles/typography'
import { SupportCard, SupportCardProps } from '../support-card'
import { SupportPayments } from '../support-payments'
import { SupportSubscriptionCard } from '../support-subscription-card'
import { SupporterBadgeNotice } from '../supporter-badge-notice'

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
    startedAt: NOW - 62 * DAY_MS,
    paidMonths: 3,
    card: { brand: 'visa', last4: '4242', expMonth: 8, expYear: new Date(NOW).getFullYear() + 2 },
  },
  payments: PAYMENTS,
}

const SUBSCRIPTION = MONTHLY_STATUS.subscription!

/** A one-time payment the thank-you steps thank the user for, before the server recorded it. */
const PENDING_ONE_TIME = {
  expected: { kind: 'oneTime' as const, amountCents: 1000, knownPaymentIds: [] },
  sinceMs: NOW,
}

/** The server having recorded `PENDING_ONE_TIME` without the goal its checkout was made toward. */
const RECORDED_WITHOUT_GOAL_STATUS: GetSupportStatusResponse = {
  ...ENABLED_STATUS,
  payments: [
    {
      id: 'p6',
      kind: 'oneTime',
      amountCents: 1000,
      currency: 'usd',
      status: 'paid',
      refundedCents: 0,
      paidAt: NOW,
    },
  ],
}

const SUBSCRIPTION_STATES: ReadonlyArray<
  [label: string, subscription: SupportSubscriptionJson, supporterUntil?: number]
> = [
  ['Monthly: active', SUBSCRIPTION, SUBSCRIPTION.currentPeriodEnd],
  [
    'Monthly: payment failed, retrying',
    { ...SUBSCRIPTION, status: 'past_due', retryAt: NOW + 3 * DAY_MS },
  ],
  [
    'Monthly: payment failed, badge from a recent one-time payment',
    { ...SUBSCRIPTION, status: 'past_due', retryAt: NOW + 3 * DAY_MS },
    NOW + 12 * DAY_MS,
  ],
  [
    'Monthly: payment failed, expired card, no retries left',
    {
      ...SUBSCRIPTION,
      status: 'past_due',
      card: { brand: 'mastercard', last4: '5454', expMonth: 1, expYear: 2025 },
    },
  ],
  [
    'Monthly: canceled, running out',
    { ...SUBSCRIPTION, cancelAtPeriodEnd: true, card: undefined, paidMonths: 1 },
    SUBSCRIPTION.currentPeriodEnd,
  ],
  [
    'Monthly: canceled, badge lasts past the month from a one-time payment',
    { ...SUBSCRIPTION, cancelAtPeriodEnd: true, card: undefined, paidMonths: 1 },
    NOW + 30 * DAY_MS + 4 * 60 * 60 * 1000,
  ],
  ['Monthly: active, no payment recorded yet (no badge)', { ...SUBSCRIPTION, paidMonths: 0 }],
]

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
  const dispatch = useAppDispatch()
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
          initialStep={{
            type: 'thanks',
            support: { kind: 'oneTime', amountCents: 1000 },
            pending: PENDING_ONE_TIME,
          }}
        />
        <CardCell
          label='Thank-you: one-time, goal ended before the payment went through'
          statusLoad={{ type: 'loaded', status: RECORDED_WITHOUT_GOAL_STATUS }}
          initialStep={{
            type: 'thanks',
            support: { kind: 'oneTime', amountCents: 1000 },
            pending: PENDING_ONE_TIME,
            checkoutGoalId: 'ended-goal',
          }}
        />
        <CardCell
          label='Thank-you: monthly'
          statusLoad={enabled}
          initialStep={{
            type: 'thanks',
            support: { kind: 'monthly', amountCents: 1500, nextPaymentAt: NOW + 31 * DAY_MS },
            pending: {
              expected: { kind: 'monthly', amountCents: 1500, knownPaymentIds: [] },
              sinceMs: NOW,
            },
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
      <SectionTitle>Monthly support</SectionTitle>
      <Grid>
        {SUBSCRIPTION_STATES.map(([label, subscription, supporterUntil]) => (
          <Cell key={label}>
            <CellLabel>{label}</CellLabel>
            <SupportSubscriptionCard
              subscription={subscription}
              supporterUntil={supporterUntil}
              onStatusChanged={() => {}}
            />
          </Cell>
        ))}
        <Cell>
          <CellLabel>Update card, without Stripe</CellLabel>
          <OutlinedButton
            label='Open the update card dialog'
            onClick={() =>
              dispatch(
                openDialog({
                  type: DialogType.SupportUpdateCard,
                  initData: { onStatusChanged: () => {}, preview: true },
                }),
              )
            }
          />
        </Cell>
      </Grid>
      <SectionTitle>Supporter badge, one-time payments only</SectionTitle>
      <Grid>
        <Cell>
          <CellLabel>Paid 9 days ago</CellLabel>
          <SupporterBadgeNotice supporterUntil={NOW + 21 * DAY_MS} />
        </Cell>
      </Grid>
      <SectionTitle>Payments</SectionTitle>
      <SupportPayments payments={PAYMENTS} />
    </Root>
  )
}
