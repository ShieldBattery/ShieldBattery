import type { SetupIntent } from '@stripe/stripe-js'
import { loadStripe } from '@stripe/stripe-js/pure'
import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { getErrorStack } from '../../common/errors'
import {
  GetSupportStatusResponse,
  SUPPORT_AMOUNT_BOUNDS,
  SupportSubscriptionJson,
} from '../../common/support/support'
import { closeDialog } from '../dialogs/action-creators'
import { CommonDialogProps } from '../dialogs/common-dialog-props'
import { DialogType } from '../dialogs/dialog-type'
import { dateTimeFormat, useFormat, useFormatLocale } from '../i18n/locale-formats'
import logger from '../logging/logger'
import { FilledButton, TextButton } from '../material/button'
import { Dialog } from '../material/dialog'
import { DotsIndicator } from '../progress/dots'
import { useAppDispatch } from '../redux-hooks'
import { useSnackbarController } from '../snackbars/snackbar-overlay'
import { BodyMedium, bodyMedium, bodySmall } from '../styles/typography'
import {
  cancelSupport,
  createSupportCardSetup,
  saveSupportCard,
  updateSupportAmount,
} from './action-creators'
import { makeStripeAppearance } from './stripe-appearance'
import {
  choiceAmountCents,
  SupportAmountChoice,
  SupportAmountChoices,
} from './support-amount-choices'
import { formatUsd } from './support-amounts'

const DestructiveTextButton = styled(TextButton)`
  color: var(--theme-negative);
`

const longDateFormat = dateTimeFormat({ year: 'numeric', month: 'long', day: 'numeric' })

const Content = styled.div`
  display: flex;
  flex-direction: column;
  gap: 16px;
`

const Summary = styled.div`
  ${bodyMedium};
  color: var(--theme-on-surface-variant);
`

const ErrorText = styled.div`
  ${bodySmall};
  color: var(--theme-error);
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

/** Finds which of the monthly presets `amountCents` is, so the dialog can open with it selected. */
function choiceForAmount(amountCents: number): SupportAmountChoice {
  const presetIndex = SUPPORT_AMOUNT_BOUNDS.monthly.presetsCents.indexOf(amountCents)
  return presetIndex !== -1
    ? { presetIndex, otherText: '' }
    : { presetIndex: 0, otherText: (amountCents / 100).toFixed(amountCents % 100 ? 2 : 0) }
}

export interface ChangeSupportAmountDialogProps extends CommonDialogProps {
  subscription: SupportSubscriptionJson
  onStatusChanged: (status: GetSupportStatusResponse) => void
}

export function ChangeSupportAmountDialog({
  subscription,
  onStatusChanged,
  onCancel,
}: ChangeSupportAmountDialogProps) {
  const { t } = useTranslation()
  const dispatch = useAppDispatch()
  const locale = useFormatLocale()
  const dateFormat = useFormat(longDateFormat)
  const [choice, setChoice] = useState(() => choiceForAmount(subscription.amountCents))
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)

  const amountCents = choiceAmountCents('monthly', choice)
  const changed = amountCents !== undefined && amountCents !== subscription.amountCents

  const onSave = () => {
    if (!changed || saving) {
      return
    }

    setSaving(true)
    setFailed(false)
    dispatch(
      updateSupportAmount(
        { amountCents },
        {
          onSuccess: status => {
            onStatusChanged(status)
            dispatch(closeDialog(DialogType.SupportChangeAmount))
          },
          onError: err => {
            logger.error(`Error changing the monthly support amount: ${getErrorStack(err)}`)
            setSaving(false)
            setFailed(true)
          },
        },
      ),
    )
  }

  let summary: string | undefined
  if (changed && subscription.currentPeriodEnd !== undefined) {
    summary = t('support.changeAmount.fromDate', {
      defaultValue: 'You pay {{amount}} a month from {{date}}.',
      amount: formatUsd(amountCents, locale),
      date: dateFormat.format(subscription.currentPeriodEnd),
    })
  } else if (changed) {
    summary = t('support.changeAmount.fromNextPayment', {
      defaultValue: 'You pay {{amount}} a month from your next payment.',
      amount: formatUsd(amountCents, locale),
    })
  } else {
    summary = t('support.changeAmount.current', {
      defaultValue: 'You pay {{amount}} a month now.',
      amount: formatUsd(subscription.amountCents, locale),
    })
  }

  const buttons = [
    <TextButton
      key='cancel'
      label={t('common.actions.cancel', 'Cancel')}
      disabled={saving}
      onClick={onCancel}
    />,
    <FilledButton
      key='save'
      label={t('common.actions.save', 'Save')}
      disabled={!changed || saving}
      onClick={onSave}
    />,
  ]

  return (
    <Dialog
      title={t('support.changeAmount.title', 'Change monthly amount')}
      buttons={buttons}
      onCancel={onCancel}>
      <Content>
        <SupportAmountChoices
          kind='monthly'
          choice={choice}
          onChange={setChoice}
          onSubmit={onSave}
        />
        <Summary>{summary}</Summary>
        {failed ? (
          <ErrorText role='alert'>
            {t('support.changeAmount.error', "The amount couldn't be changed. Try again.")}
          </ErrorText>
        ) : null}
      </Content>
    </Dialog>
  )
}

interface StripeCardActions {
  confirmSetup: () => Promise<{ setupIntent?: SetupIntent; errorMessage?: string }>
  /** Runs the authentication a payment is waiting on. Resolves to whether it succeeded. */
  authenticatePayment: (clientSecret: string) => Promise<boolean>
}

export interface UpdateSupportCardDialogProps extends CommonDialogProps {
  onStatusChanged: (status: GetSupportStatusResponse) => void
  /**
   * Shows a stand-in for Stripe's form instead of starting a card setup, for devonly pages that
   * show the dialog without a payment provider.
   */
  preview?: boolean
}

export function UpdateSupportCardDialog({
  onStatusChanged,
  onCancel,
  preview,
}: UpdateSupportCardDialogProps) {
  const { t } = useTranslation()
  const dispatch = useAppDispatch()
  const snackbarController = useSnackbarController()
  const mountRef = useRef<HTMLDivElement>(null)
  const [stripeActions, setStripeActions] = useState<StripeCardActions>()
  const [elementReady, setElementReady] = useState(false)
  const [loadFailed, setLoadFailed] = useState(false)
  const [saving, setSaving] = useState(false)
  const [errorMessage, setErrorMessage] = useState<string>()
  // The SetupIntent that was confirmed, once it was. Stripe refuses to confirm one again, so saving
  // after a failed attempt to save it must not confirm it a second time.
  const confirmedSetupIntentIdRef = useRef<string | undefined>(undefined)

  const failLoad = useEffectEvent((err: unknown) => {
    logger.error(`Error starting a support card update: ${getErrorStack(err)}`)
    setLoadFailed(true)
  })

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

      const elements = stripe.elements({
        clientSecret,
        appearance: makeStripeAppearance(mountElem),
      })
      // Card fields only: Link would add its own saved details and payment methods to the form
      const paymentElement = elements.create('payment', {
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
          failLoad(event.error)
        }
      })
      paymentElement.mount(mountElem)

      setStripeActions({
        confirmSetup: async () => {
          const result = await stripe.confirmSetup({ elements, redirect: 'if_required' })
          return result.error
            ? { errorMessage: result.error.message }
            : { setupIntent: result.setupIntent }
        },
        authenticatePayment: async clientSecret => {
          const result = await stripe.handleNextAction({ clientSecret })
          return !result.error
        },
      })
    }

    dispatch(
      createSupportCardSetup({
        signal: abortController.signal,
        onSuccess: ({ clientSecret, publishableKey }) => {
          startElement(clientSecret, publishableKey).catch(err => {
            if (!cancelled) {
              failLoad(err)
            }
          })
        },
        onError: err => failLoad(err),
      }),
    )

    return () => {
      cancelled = true
      abortController.abort()
      destroyElement?.()
    }
  }, [dispatch, preview])

  const finish = (status: GetSupportStatusResponse, retryFailed: boolean) => {
    onStatusChanged(status)
    dispatch(closeDialog(DialogType.SupportUpdateCard))
    if (retryFailed) {
      snackbarController.showSnackbar(
        t(
          'support.updateCard.retryFailed',
          "Your card was saved, but the payment we tried again with it didn't go through.",
        ),
      )
    }
  }

  const failSave = (err: unknown) => {
    logger.error(`Error saving a support card: ${getErrorStack(err)}`)
    setErrorMessage(t('support.updateCard.saveError', "Your card couldn't be saved. Try again."))
    setSaving(false)
  }

  const saveCard = (setupIntentId: string, afterPaymentAction: boolean) => {
    dispatch(
      saveSupportCard(
        { setupIntentId },
        {
          onSuccess: ({ status, retryFailed, paymentActionClientSecret }) => {
            // The card is saved now, so an authentication that fails or can't run only means the
            // payment didn't go through
            if (!paymentActionClientSecret || afterPaymentAction || !stripeActions) {
              finish(status, retryFailed || !!paymentActionClientSecret)
              return
            }

            stripeActions.authenticatePayment(paymentActionClientSecret).then(
              authenticated => {
                if (authenticated) {
                  // Saving the same card again finds the payment done and returns the new status
                  saveCard(setupIntentId, true)
                } else {
                  finish(status, true)
                }
              },
              err => {
                logger.error(`Error authenticating a support payment: ${getErrorStack(err)}`)
                finish(status, true)
              },
            )
          },
          onError: failSave,
        },
      ),
    )
  }

  const onSave = () => {
    if (!stripeActions || saving) {
      return
    }

    setSaving(true)
    setErrorMessage(undefined)
    if (confirmedSetupIntentIdRef.current !== undefined) {
      saveCard(confirmedSetupIntentIdRef.current, false)
      return
    }

    stripeActions
      .confirmSetup()
      .then(({ setupIntent, errorMessage }) => {
        if (!setupIntent) {
          setErrorMessage(errorMessage)
          setSaving(false)
          return
        }

        confirmedSetupIntentIdRef.current = setupIntent.id
        saveCard(setupIntent.id, false)
      })
      .catch(failSave)
  }

  const buttons = [
    <TextButton
      key='cancel'
      label={t('common.actions.cancel', 'Cancel')}
      disabled={saving}
      onClick={onCancel}
    />,
    <FilledButton
      key='save'
      label={t('support.updateCard.save', 'Save card')}
      disabled={!preview && (!stripeActions || !elementReady || saving || loadFailed)}
      onClick={onSave}
    />,
  ]

  let form: React.ReactNode
  if (loadFailed) {
    form = (
      <ErrorText role='alert'>
        {t('support.updateCard.loadError', "The card form couldn't be loaded. Try again later.")}
      </ErrorText>
    )
  } else if (preview) {
    form = <PlaceholderElement>Stripe Payment Element</PlaceholderElement>
  } else {
    form = (
      <ElementArea>
        {!elementReady ? (
          <ElementLoading>
            <DotsIndicator showImmediately={true} />
          </ElementLoading>
        ) : null}
        <div ref={mountRef} />
      </ElementArea>
    )
  }

  return (
    <Dialog
      title={t('support.updateCard.title', 'Update card')}
      buttons={buttons}
      onCancel={onCancel}>
      <Content>
        {form}
        {errorMessage ? <ErrorText role='alert'>{errorMessage}</ErrorText> : null}
        <Summary>
          {t(
            'support.updateCard.text',
            'Your monthly support is paid with this card from now on. If a payment failed, we try it again with this card right away.',
          )}
        </Summary>
      </Content>
    </Dialog>
  )
}

const PlaceholderElement = styled.div`
  ${bodyMedium};
  height: 200px;
  display: flex;
  align-items: center;
  justify-content: center;

  border: 1px dashed var(--theme-outline-variant);
  border-radius: 6px;
  color: var(--theme-on-surface-variant);
`

export interface CancelSupportDialogProps extends CommonDialogProps {
  subscription: SupportSubscriptionJson
  onStatusChanged: (status: GetSupportStatusResponse) => void
}

export function CancelSupportDialog({
  subscription,
  onStatusChanged,
  onCancel,
}: CancelSupportDialogProps) {
  const { t } = useTranslation()
  const dispatch = useAppDispatch()
  const dateFormat = useFormat(longDateFormat)
  const [canceling, setCanceling] = useState(false)
  const [failed, setFailed] = useState(false)

  const onConfirm = () => {
    setCanceling(true)
    setFailed(false)
    dispatch(
      cancelSupport({
        onSuccess: status => {
          onStatusChanged(status)
          dispatch(closeDialog(DialogType.SupportCancel))
        },
        onError: err => {
          logger.error(`Error canceling monthly support: ${getErrorStack(err)}`)
          setCanceling(false)
          setFailed(true)
        },
      }),
    )
  }

  let text: string
  if (subscription.status === 'past_due') {
    // The server ends a subscription with a failed payment right away and calls that payment off.
    text = t(
      'support.cancel.textPastDue',
      "Your monthly support ends now, and the payment that didn't go through won't be tried again.",
    )
  } else if (subscription.currentPeriodEnd !== undefined) {
    text = t('support.cancel.textWithDate', {
      defaultValue:
        "You won't be charged again. Your support keeps running until {{date}}, the end of the month you've already paid for.",
      date: dateFormat.format(subscription.currentPeriodEnd),
    })
  } else {
    text = t('support.cancel.text', "You won't be charged again.")
  }

  const buttons = [
    <TextButton
      key='keep'
      label={t('support.cancel.keep', 'Keep supporting')}
      disabled={canceling}
      onClick={onCancel}
    />,
    <DestructiveTextButton
      key='cancel'
      label={t('support.cancel.confirm', 'Cancel support')}
      disabled={canceling}
      onClick={onConfirm}
    />,
  ]

  return (
    <Dialog
      title={t('support.cancel.title', 'Cancel monthly support?')}
      buttons={buttons}
      onCancel={onCancel}>
      <Content>
        <BodyMedium>{text}</BodyMedium>
        {failed ? (
          <ErrorText role='alert'>
            {t('support.cancel.error', "Your monthly support couldn't be canceled. Try again.")}
          </ErrorText>
        ) : null}
      </Content>
    </Dialog>
  )
}
