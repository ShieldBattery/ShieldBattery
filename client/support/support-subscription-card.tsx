import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { getErrorStack } from '../../common/errors'
import {
  GetSupportStatusResponse,
  SupportCardJson,
  SupportSubscriptionJson,
} from '../../common/support/support'
import { openDialog } from '../dialogs/action-creators'
import { DialogType } from '../dialogs/dialog-type'
import { dateTimeFormat, useFormat, useFormatLocale } from '../i18n/locale-formats'
import { MaterialIcon } from '../icons/material/material-icon'
import logger from '../logging/logger'
import { FilledButton, IconButton, OutlinedButton } from '../material/button'
import { DestructiveMenuItem } from '../material/menu/item'
import { MenuList } from '../material/menu/menu'
import { Popover, usePopoverController, useRefAnchorPosition } from '../material/popover'
import { Tooltip } from '../material/tooltip'
import { useAppDispatch } from '../redux-hooks'
import { useSnackbarController } from '../snackbars/snackbar-overlay'
import { bodyMedium, displaySmall, titleSmall } from '../styles/typography'
import { SupporterBadge } from '../users/supporter-badge'
import { resumeSupport } from './action-creators'
import { formatUsd } from './support-amounts'
import { SupportCardRoot } from './support-card-parts'

const longDateFormat = dateTimeFormat({ year: 'numeric', month: 'long', day: 'numeric' })

const Header = styled.div`
  min-height: 40px;
  display: flex;
  align-items: center;
  gap: 8px;
`

const TitleGroup = styled.div`
  flex-grow: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 8px;
`

const Title = styled.div`
  ${titleSmall};
  color: var(--theme-on-surface);
`

const MenuButton = styled(IconButton)`
  /* Lines the glyph up with the card's edge instead of its touch target. */
  margin-right: -8px;
`

const Notice = styled.div<{ $error?: boolean }>`
  ${bodyMedium};
  padding: 12px;
  display: flex;
  align-items: flex-start;
  gap: 12px;

  border-radius: 8px;
  background-color: ${props =>
    props.$error
      ? 'rgb(from var(--theme-error) r g b / 0.12)'
      : 'rgb(from var(--theme-on-surface) r g b / 0.06)'};
  color: var(--theme-on-surface);

  & > :first-child {
    flex-shrink: 0;
    color: ${props => (props.$error ? 'var(--theme-error)' : 'var(--theme-on-surface-variant)')};
  }
`

const NoticeText = styled.div`
  display: flex;
  flex-direction: column;
  gap: 4px;
`

const Stat = styled.div<{ $faded?: boolean }>`
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  column-gap: 12px;
  opacity: ${props => (props.$faded ? 0.6 : 1)};
`

const StatValue = styled.span`
  ${displaySmall};
  color: var(--theme-amber);
`

const StatLabel = styled.span`
  ${bodyMedium};
  color: var(--theme-on-surface-variant);
`

const Details = styled.dl`
  ${bodyMedium};
  margin: 0;
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  column-gap: 16px;
  row-gap: 8px;

  & > dt {
    color: var(--theme-on-surface-variant);
  }

  & > dd {
    margin: 0;
    color: var(--theme-on-surface);
    text-align: right;
  }
`

const Expired = styled.span`
  color: var(--theme-error);
`

const Actions = styled.div`
  display: flex;
  flex-wrap: wrap;
  gap: 8px;

  & > * {
    flex: 1 1 auto;
  }
`

const CARD_BRAND_NAMES: Readonly<Record<string, string>> = {
  amex: 'American Express',
  diners: 'Diners Club',
  discover: 'Discover',
  jcb: 'JCB',
  mastercard: 'Mastercard',
  unionpay: 'UnionPay',
  visa: 'Visa',
}

function cardBrandName(brand: string): string {
  return CARD_BRAND_NAMES[brand] ?? brand.charAt(0).toUpperCase() + brand.slice(1)
}

/** Whether `card` can no longer be charged at `nowMs`: cards expire after their last month. */
export function isCardExpired(card: SupportCardJson, nowMs: number): boolean {
  const now = new Date(nowMs)
  const year = now.getFullYear()
  const month = now.getMonth() + 1
  return card.expYear < year || (card.expYear === year && card.expMonth < month)
}

export interface SupportSubscriptionCardProps {
  subscription: SupportSubscriptionJson
  /**
   * When the user's Supporter badge runs out, in epoch milliseconds, if they have it. A
   * subscription whose payment failed doesn't give the badge, but a recent one-time payment may.
   */
  supporterUntil?: number
  /** Called with the user's support status after it was changed from this card. */
  onStatusChanged: (status: GetSupportStatusResponse) => void
  className?: string
}

/**
 * Shows a monthly supporter their subscription (how long it's run, its amount, next payment and
 * card) and lets them change its amount or card, cancel it, or keep it after canceling.
 */
export function SupportSubscriptionCard({
  subscription,
  supporterUntil,
  onStatusChanged,
  className,
}: SupportSubscriptionCardProps) {
  const { t } = useTranslation()
  const dispatch = useAppDispatch()
  const locale = useFormatLocale()
  const dateFormat = useFormat(longDateFormat)
  const snackbarController = useSnackbarController()
  const [anchor, anchorX, anchorY, refreshAnchorPos] = useRefAnchorPosition('right', 'bottom')
  const [menuOpen, openMenu, closeMenu] = usePopoverController({ refreshAnchorPos })
  const [resuming, setResuming] = useState(false)
  const [nowMs] = useState(() => Date.now())

  const ending = subscription.cancelAtPeriodEnd
  const paymentFailed = subscription.status === 'past_due'
  const card = subscription.card
  const cardExpired = card ? isCardExpired(card, nowMs) : false
  const periodEnd =
    subscription.currentPeriodEnd !== undefined
      ? dateFormat.format(subscription.currentPeriodEnd)
      : undefined
  const badgeEnd = supporterUntil !== undefined ? dateFormat.format(supporterUntil) : undefined

  const onChangeAmount = () => {
    dispatch(
      openDialog({
        type: DialogType.SupportChangeAmount,
        initData: { subscription, onStatusChanged },
      }),
    )
  }
  const onUpdateCard = () => {
    dispatch(
      openDialog({
        type: DialogType.SupportUpdateCard,
        initData: { onStatusChanged },
      }),
    )
  }
  const onCancel = () => {
    closeMenu()
    dispatch(
      openDialog({
        type: DialogType.SupportCancel,
        initData: { subscription, onStatusChanged },
      }),
    )
  }
  const onResume = () => {
    setResuming(true)
    dispatch(
      resumeSupport({
        onSuccess: status => {
          setResuming(false)
          onStatusChanged(status)
        },
        onError: err => {
          setResuming(false)
          logger.error(`Error resuming monthly support: ${getErrorStack(err)}`)
          snackbarController.showSnackbar(
            t('support.subscription.resumeError', "Your monthly support couldn't be resumed."),
          )
        },
      }),
    )
  }

  let notice: React.ReactNode
  if (ending) {
    let endingText: string
    // Shown on a line of its own, when it isn't already part of `endingText`
    let badgeText: string | undefined
    if (periodEnd && badgeEnd === periodEnd) {
      endingText = t('support.subscription.endingOnWithBadge', {
        defaultValue:
          "Your monthly support ends on {{date}}. It won't renew, and your Supporter badge stays until then.",
        date: periodEnd,
      })
    } else {
      endingText = periodEnd
        ? t('support.subscription.endingOn', {
            defaultValue: "Your monthly support ends on {{date}}. It won't renew.",
            date: periodEnd,
          })
        : t('support.subscription.ending', "Your monthly support won't renew.")
      badgeText =
        badgeEnd !== undefined
          ? t('support.subscription.badgeUntil', {
              defaultValue: 'Your Supporter badge stays until {{date}}.',
              date: badgeEnd,
            })
          : undefined
    }
    notice = (
      <Notice>
        <MaterialIcon icon='event' size={20} />
        <NoticeText>
          <div>{endingText}</div>
          {badgeText ? <div>{badgeText}</div> : null}
        </NoticeText>
      </Notice>
    )
  } else if (paymentFailed) {
    notice = (
      <Notice $error={true} role='alert'>
        <MaterialIcon icon='error' size={20} />
        <span>
          {subscription.retryAt !== undefined
            ? t('support.subscription.paymentFailedRetry', {
                defaultValue:
                  "Your last payment didn't go through. We'll try again on {{date}}, or you can update your card now.",
                date: dateFormat.format(subscription.retryAt),
              })
            : t(
                'support.subscription.paymentFailed',
                "Your last payment didn't go through. Update your card to keep supporting.",
              )}
        </span>
      </Notice>
    )
  }

  const changeAmountButton = (
    <OutlinedButton
      key='changeAmount'
      label={t('support.subscription.changeAmount', 'Change amount')}
      onClick={onChangeAmount}
    />
  )
  let actions: React.ReactNode
  if (ending) {
    actions = (
      <OutlinedButton
        label={t('support.subscription.resume', 'Keep monthly support')}
        disabled={resuming}
        onClick={onResume}
      />
    )
  } else if (paymentFailed) {
    // Fixing the card is what keeps the subscription going, so it leads.
    actions = [
      <FilledButton
        key='updateCard'
        label={t('support.subscription.updateCard', 'Update card')}
        onClick={onUpdateCard}
      />,
      changeAmountButton,
    ]
  } else {
    actions = [
      changeAmountButton,
      <OutlinedButton
        key='updateCard'
        label={t('support.subscription.updateCard', 'Update card')}
        onClick={onUpdateCard}
      />,
    ]
  }

  return (
    <SupportCardRoot className={className}>
      <Header>
        <TitleGroup>
          <Title>{t('support.subscription.title', 'Monthly support')}</Title>
          {supporterUntil !== undefined ? <SupporterBadge /> : null}
        </TitleGroup>
        {!ending ? (
          <Tooltip
            text={t('support.subscription.moreActions', 'More actions')}
            position='top'
            tabIndex={-1}>
            <MenuButton
              ref={anchor}
              icon={<MaterialIcon icon='more_vert' />}
              ariaLabel={t('support.subscription.moreActions', 'More actions')}
              onClick={openMenu}
            />
          </Tooltip>
        ) : null}
      </Header>
      <Popover
        open={menuOpen}
        onDismiss={closeMenu}
        anchorX={anchorX ?? 0}
        anchorY={anchorY ?? 0}
        originX='right'
        originY='top'>
        <MenuList dense={true}>
          <DestructiveMenuItem
            text={t('support.subscription.cancel', 'Cancel monthly support')}
            onClick={onCancel}
          />
        </MenuList>
      </Popover>
      {notice}
      <Stat $faded={ending}>
        <StatValue>
          {t('support.subscription.months', {
            defaultValue_one: '{{count}} month',
            defaultValue_other: '{{count}} months',
            count: subscription.paidMonths,
          })}
        </StatValue>
        <StatLabel>
          {t('support.subscription.since', {
            defaultValue: 'since {{date}}',
            date: dateFormat.format(subscription.startedAt),
          })}
        </StatLabel>
      </Stat>
      <Details>
        <dt>{t('support.subscription.amount', 'Amount')}</dt>
        <dd>
          {t('support.subscription.amountPerMonth', {
            defaultValue: '{{amount}} a month',
            amount: formatUsd(subscription.amountCents, locale),
          })}
        </dd>
        {!ending && paymentFailed && subscription.retryAt !== undefined ? (
          <>
            <dt>{t('support.subscription.nextTry', 'Next try')}</dt>
            <dd>{dateFormat.format(subscription.retryAt)}</dd>
          </>
        ) : null}
        {!ending && !paymentFailed && periodEnd ? (
          <>
            <dt>{t('support.subscription.nextPayment', 'Next payment')}</dt>
            <dd>{periodEnd}</dd>
          </>
        ) : null}
        {card ? (
          <>
            <dt>{t('support.subscription.card', 'Card')}</dt>
            <dd>
              {t('support.subscription.cardEnding', {
                defaultValue: '{{brand}} ending in {{last4}}',
                brand: cardBrandName(card.brand),
                last4: card.last4,
              })}
              {cardExpired ? (
                <>
                  {' · '}
                  <Expired>{t('support.subscription.cardExpired', 'Expired')}</Expired>
                </>
              ) : null}
            </dd>
          </>
        ) : null}
      </Details>
      <Actions>{actions}</Actions>
    </SupportCardRoot>
  )
}
