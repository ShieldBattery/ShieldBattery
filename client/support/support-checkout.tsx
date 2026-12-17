import type { StripeCheckoutLoadActionsSuccess } from '@stripe/stripe-js'
import { loadStripe } from '@stripe/stripe-js/pure'
import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { getErrorStack } from '../../common/errors'
import { SupportErrorCode, SupportKind } from '../../common/support/support'
import { useFormatLocale } from '../i18n/locale-formats'
import { MaterialIcon } from '../icons/material/material-icon'
import logger from '../logging/logger'
import { IconButton } from '../material/button'
import { Tooltip } from '../material/tooltip'
import { isFetchError } from '../network/fetch-errors'
import { DotsIndicator } from '../progress/dots'
import { useAppDispatch } from '../redux-hooks'
import { bodySmall, labelLarge, titleLarge, titleSmall } from '../styles/typography'
import { createSupportCheckoutSession } from './action-creators'
import { makeStripeAppearance } from './stripe-appearance'
import { formatUsd } from './support-amounts'
import { CardButton, FundingGoalTag } from './support-card-parts'

const Root = styled.div`
  display: flex;
  flex-direction: column;
  gap: 16px;
`

const Header = styled.div`
  display: flex;
  align-items: center;
  gap: 8px;
  /* Lines the back arrow's glyph up with the card's edge instead of its touch target. */
  margin-left: -8px;
`

const HeaderTitle = styled.div`
  ${titleSmall};
  flex-grow: 1;
  color: var(--theme-on-surface);
`

const HeaderAmount = styled.div`
  ${titleLarge};
  font-size: 22px;
  line-height: 28px;
  color: var(--theme-on-surface);
`

const ElementArea = styled.div`
  position: relative;
  min-height: 96px;
`

const ElementLoading = styled.div`
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
`

const ErrorText = styled.div`
  ${bodySmall};
  color: var(--theme-error);
`

const PlaceholderElement = styled.div`
  ${labelLarge};
  height: 240px;
  display: flex;
  align-items: center;
  justify-content: center;

  border: 1px dashed var(--theme-outline-variant);
  border-radius: 6px;
  color: var(--theme-on-surface-variant);
`

export interface SupportCheckoutProps {
  kind: SupportKind
  amountCents: number
  /** The funding goal a one-time payment is made toward, if any. */
  fundingGoalId?: string
  /** The title of `fundingGoalId`, shown in a tag under the header. */
  goalTitle?: string
  /** Called when the user removes the goal the payment is made toward. */
  onRemoveGoal: () => void
  /**
   * Whether Stripe is confirming the payment the user made. Going back and removing the goal are
   * disabled meanwhile, since either would tear down the form the payment is going through.
   */
  paying: boolean
  /**
   * Called with `true` when Stripe starts confirming the payment, and with `false` when Stripe
   * refuses it and the user can try again.
   */
  onPayingChange: (paying: boolean) => void
  /**
   * Shows a stand-in for Stripe's form instead of starting a checkout, for devonly pages that show
   * this step without a payment provider.
   */
  preview?: boolean
  onBack: () => void
  /** Called once Stripe has confirmed the payment. */
  onConfirmed: () => void
  /** Called if the checkout can't be started, with a way to try starting it again. */
  onUnavailable: () => void
  /** Called if the server refuses a monthly checkout because one is already running. */
  onAlreadySubscribed: () => void
  /** Called if the server refuses the checkout because `fundingGoalId` isn't running anymore. */
  onFundingGoalUnavailable: () => void
}

/**
 * The checkout step of the support card: Stripe's Payment Element for the picked amount, under a
 * header naming it, with our own button to pay.
 */
export function SupportCheckout({
  kind,
  amountCents,
  fundingGoalId,
  goalTitle,
  onRemoveGoal,
  paying,
  onPayingChange,
  preview,
  onBack,
  onConfirmed,
  onUnavailable,
  onAlreadySubscribed,
  onFundingGoalUnavailable,
}: SupportCheckoutProps) {
  const { t } = useTranslation()
  const dispatch = useAppDispatch()
  const locale = useFormatLocale()
  const mountRef = useRef<HTMLDivElement>(null)
  const [actions, setActions] = useState<StripeCheckoutLoadActionsSuccess>()
  const [elementReady, setElementReady] = useState(false)
  const [errorMessage, setErrorMessage] = useState<string>()

  const failCheckout = useEffectEvent((err: unknown) => {
    logger.error(`Error starting a support checkout: ${getErrorStack(err)}`)
    onUnavailable()
  })
  const refuseCheckout = useEffectEvent(() => onAlreadySubscribed())
  const refuseGoal = useEffectEvent(() => onFundingGoalUnavailable())

  useEffect(() => {
    if (preview) {
      return undefined
    }

    const abortController = new AbortController()
    let cancelled = false
    let destroyElement: (() => void) | undefined

    const startElement = async (clientSecret: string, publishableKey: string) => {
      const stripe = await loadStripe(publishableKey)
      if (cancelled) {
        return
      }
      const mountElem = mountRef.current
      if (!stripe || !mountElem) {
        throw new Error('Stripe.js could not be loaded')
      }

      const checkout = stripe.initCheckoutElementsSdk({
        clientSecret,
        elementsOptions: { appearance: makeStripeAppearance(mountElem) },
      })
      // Card fields only: Link would add its own saved details and payment methods to the form
      const paymentElement = checkout.createPaymentElement({
        layout: 'tabs',
        wallets: { link: 'never' },
      })
      destroyElement = () => paymentElement.destroy()
      paymentElement.on('ready', () => {
        if (!cancelled) {
          setElementReady(true)
        }
      })
      paymentElement.on('loaderror', event => {
        if (!cancelled) {
          failCheckout(event.error)
        }
      })
      paymentElement.mount(mountElem)

      const result = await checkout.loadActions()
      if (cancelled) {
        return
      }
      if (result.type === 'error') {
        throw new Error(result.error.message)
      }
      setActions(result.actions)
    }

    dispatch(
      createSupportCheckoutSession(
        { kind, amountCents, fundingGoalId },
        {
          signal: abortController.signal,
          onSuccess: ({ clientSecret, publishableKey }) => {
            startElement(clientSecret, publishableKey).catch(err => {
              if (!cancelled) {
                failCheckout(err)
              }
            })
          },
          onError: err => {
            if (isFetchError(err) && err.code === SupportErrorCode.AlreadySubscribed) {
              refuseCheckout()
            } else if (isFetchError(err) && err.code === SupportErrorCode.FundingGoalNotAvailable) {
              refuseGoal()
            } else {
              failCheckout(err)
            }
          },
        },
      ),
    )

    return () => {
      cancelled = true
      abortController.abort()
      destroyElement?.()
    }
  }, [dispatch, preview, kind, amountCents, fundingGoalId])

  const onPay = () => {
    if (!actions || paying) {
      return
    }

    onPayingChange(true)
    setErrorMessage(undefined)
    actions
      .confirm({ redirect: 'if_required' })
      .then(result => {
        if (result.type === 'error') {
          setErrorMessage(result.error.message)
          onPayingChange(false)
        } else {
          onConfirmed()
        }
      })
      .catch(err => {
        logger.error(`Error confirming a support checkout: ${getErrorStack(err)}`)
        onUnavailable()
      })
  }

  const backLabel = t('common.actions.back', 'Back')
  const amount = formatUsd(amountCents, locale)

  return (
    <Root>
      <Header>
        <Tooltip text={backLabel} position='top' tabIndex={-1}>
          <IconButton
            icon={<MaterialIcon icon='arrow_back' />}
            ariaLabel={backLabel}
            disabled={paying}
            onClick={onBack}
          />
        </Tooltip>
        <HeaderTitle>
          {kind === 'monthly'
            ? t('support.checkout.monthlyTitle', 'Monthly support')
            : t('support.checkout.oneTimeTitle', 'One-time support')}
        </HeaderTitle>
        <HeaderAmount>{amount}</HeaderAmount>
      </Header>
      {goalTitle !== undefined ? (
        <FundingGoalTag title={goalTitle} disabled={paying} onRemove={onRemoveGoal} />
      ) : null}
      {preview ? (
        <PlaceholderElement>Stripe Payment Element</PlaceholderElement>
      ) : (
        <ElementArea>
          {!elementReady ? (
            <ElementLoading>
              <DotsIndicator showImmediately={true} />
            </ElementLoading>
          ) : null}
          <div ref={mountRef} />
        </ElementArea>
      )}
      {errorMessage ? <ErrorText role='alert'>{errorMessage}</ErrorText> : null}
      <CardButton
        label={
          kind === 'monthly'
            ? t('support.checkout.startMonthly', 'Start monthly support')
            : t('support.checkout.pay', {
                defaultValue: 'Pay {{amount}}',
                amount,
              })
        }
        disabled={paying || (!preview && !actions)}
        onClick={onPay}
      />
    </Root>
  )
}
