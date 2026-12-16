import { ReactNode, useEffect, useEffectEvent, useState } from 'react'
import { useTranslation } from 'react-i18next'
import styled, { css } from 'styled-components'
import { ReadonlyDeep } from 'type-fest'
import { Link } from 'wouter'
import { getErrorStack } from '../../common/errors'
import {
  GetSupportStatusResponse,
  SUPPORT_AMOUNT_BOUNDS,
  SupportKind,
} from '../../common/support/support'
import { SelfUserJson } from '../../common/users/sb-user'
import { redirectToLogin } from '../auth/auth-utils'
import { dateTimeFormat, useFormat, useFormatLocale } from '../i18n/locale-formats'
import { MaterialIcon } from '../icons/material/material-icon'
import logger from '../logging/logger'
import { OutlinedButton } from '../material/button'
import { buttonReset } from '../material/button-reset'
import { SegmentedButtonGroup } from '../material/segmented-button'
import { elevationPlus3 } from '../material/shadows'
import { TextField } from '../material/text-field'
import { push } from '../navigation/routing'
import { DotsIndicator } from '../progress/dots'
import { useAppDispatch } from '../redux-hooks'
import { ContainerLevel, containerStyles } from '../styles/colors'
import {
  bodyLarge,
  bodyMedium,
  bodySmall,
  displaySmall,
  labelLarge,
  titleLarge,
  titleSmall,
} from '../styles/typography'
import { navigateToUserProfile } from '../users/action-creators'
import { StaffBadgedAvatar } from '../users/staff-badge'
import { getSupportStatus } from './action-creators'
import { formatUsd, pickedAmountCents } from './support-amounts'
import { CardButton } from './support-card-parts'
import { SupportCheckout } from './support-checkout'
import {
  ConfirmedSupport,
  estimateNextMonthlyPayment,
  findConfirmedSupport,
  PendingSupport,
} from './support-confirmation'

/** How often to ask the server whether it has recorded a payment Stripe confirmed. */
const CONFIRM_POLL_INTERVAL_MS = 2000
/** How long to wait for the server to record a confirmed payment before thanking the user anyway. */
const CONFIRM_POLL_TIMEOUT_MS = 30_000

/** The state of the request for the user's support status. */
export type SupportStatusLoad =
  | { type: 'loading' }
  | { type: 'failed' }
  | { type: 'loaded'; status: GetSupportStatusResponse }

/** What the support card is showing. Paying swaps the card's content, never the page. */
export type SupportCardStep =
  | { type: 'pick' }
  | { type: 'checkout'; kind: SupportKind; amountCents: number }
  | { type: 'confirming'; pending: PendingSupport }
  | { type: 'thanks'; support: ThanksSupport }
  /** The checkout for `retry` couldn't be started (Stripe.js or the server failed). */
  | { type: 'unavailable'; retry: { kind: SupportKind; amountCents: number } }

/** What the thank-you step thanks the user for. */
export type ThanksSupport =
  | { kind: 'oneTime'; amountCents: number }
  | { kind: 'monthly'; amountCents: number; /** Epoch milliseconds. */ nextPaymentAt: number }

/** The choices made on the card's pick step. */
export interface SupportPick {
  kind: SupportKind
  /** Which of the kind's preset amounts is selected (used while `otherText` is empty). */
  presetIndex: number
  /** What's typed in the "Other amount" field. */
  otherText: string
}

const DEFAULT_PICK: SupportPick = { kind: 'oneTime', presetIndex: 1, otherText: '' }

const longDateFormat = dateTimeFormat({ year: 'numeric', month: 'long', day: 'numeric' })

const CardRoot = styled.div`
  ${containerStyles(ContainerLevel.High)};
  ${elevationPlus3};

  min-width: 0;
  padding: 24px;
  border-radius: 8px;

  display: flex;
  flex-direction: column;
  gap: 16px;
`

const FullWidthSegments = styled(SegmentedButtonGroup)`
  display: flex;

  & > button {
    flex: 1 1 0;
  }
` as typeof SegmentedButtonGroup

const AlreadyMonthly = styled.div`
  ${bodyMedium};
  min-height: 42px;
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--theme-on-surface-variant);
`

const Presets = styled.div`
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
`

const PresetTile = styled.button<{ $selected: boolean }>`
  ${buttonReset};

  height: 80px;
  padding: 0 4px;

  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;

  border-radius: 8px;
  color: var(--theme-on-surface);
  cursor: pointer;

  transition:
    border-color 150ms linear,
    background-color 150ms linear;

  ${props =>
    props.$selected
      ? css`
          border: 2px solid var(--theme-amber);
          background-color: rgb(from var(--theme-amber) r g b / 0.08);
          color: var(--theme-amber);
        `
      : css`
          border: 1px solid var(--theme-outline-variant);
          background-color: rgb(from var(--theme-surface) r g b / 0.35);

          &:hover {
            background-color: rgb(from var(--theme-on-surface) r g b / 0.04);
          }
        `}

  &:focus-visible {
    outline: 3px solid var(--theme-grey-blue);
    outline-offset: 2px;
  }
`

const PresetAmount = styled.span`
  ${titleLarge};
  font-size: 32px;
  line-height: 36px;
`

const PresetPeriod = styled.span`
  ${bodySmall};
  color: var(--theme-on-surface-variant);
`

const FieldNote = styled.div<{ $error?: boolean }>`
  ${bodySmall};
  padding: 4px 12px 0;
  color: ${props => (props.$error ? 'var(--theme-error)' : 'var(--theme-on-surface-variant)')};
`

const DollarSign = styled.span`
  color: var(--theme-on-surface-variant);
`

const SumRow = styled.div`
  padding-top: 4px;
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 16px;
`

const SumLabel = styled.span`
  ${bodyMedium};
  color: var(--theme-on-surface-variant);
`

const SumValue = styled.span`
  ${titleLarge};
  font-size: 22px;
  line-height: 28px;
  color: var(--theme-on-surface);
`

const FinePrint = styled.div`
  ${bodySmall};
  color: var(--theme-on-surface-variant);
  text-align: center;
`

const StatusRow = styled.div`
  ${bodyMedium};
  display: flex;
  align-items: center;
  gap: 12px;
  color: var(--theme-on-surface);
`

const StatusIcon = styled(MaterialIcon)`
  flex-shrink: 0;
  color: var(--theme-on-surface-variant);
`

const StatusText = styled.div`
  flex-grow: 1;
`

const LoadingRow = styled.div`
  min-height: 120px;
  display: flex;
  align-items: center;
  justify-content: center;
`

const Centered = styled.div`
  padding: 12px 4px 4px;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
  text-align: center;
`

const ConfirmingTitle = styled.div`
  ${titleSmall};
  color: var(--theme-on-surface);
`

const ConfirmingText = styled.div`
  ${bodySmall};
  color: var(--theme-on-surface-variant);
`

const ThanksAvatar = styled(StaffBadgedAvatar)`
  width: 64px;
  height: 64px;
`

const ThanksTitle = styled.div`
  ${displaySmall};
  color: var(--theme-on-surface);
  overflow-wrap: anywhere;
`

const ThanksText = styled.div`
  ${bodyLarge};
  max-width: 340px;
  color: var(--theme-on-surface);
`

const ReceiptText = styled.div`
  ${bodySmall};
  color: var(--theme-on-surface-variant);
`

const ThanksActions = styled.div`
  padding-top: 4px;
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 8px;
`

const DownloadLinkText = styled(Link)`
  ${labelLarge};
  font-size: inherit;
  line-height: inherit;
  letter-spacing: inherit;
`

export interface SupportCardProps {
  /** The logged in user, or undefined when logged out. */
  selfUser?: ReadonlyDeep<SelfUserJson>
  /** The user's support status. Unused when logged out (the server only answers logged in users). */
  statusLoad?: SupportStatusLoad
  /** Called with each support status the card fetches itself (while confirming a payment). */
  onStatusLoaded: (status: GetSupportStatusResponse) => void
  /** Asks for the support status to be fetched again. */
  onRefreshStatus: () => void
  initialStep?: SupportCardStep
  initialPick?: SupportPick
  /**
   * Renders `initialStep` without starting Stripe or polling the server, for devonly pages that
   * show every step side by side.
   */
  preview?: boolean
  className?: string
}

/**
 * The Support page's card: pick an amount, pay for it with Stripe, then get thanked, all in place.
 */
export function SupportCard({
  selfUser,
  statusLoad,
  onStatusLoaded,
  onRefreshStatus,
  initialStep = { type: 'pick' },
  initialPick = DEFAULT_PICK,
  preview,
  className,
}: SupportCardProps) {
  const [step, setStep] = useState<SupportCardStep>(initialStep)
  const [pick, setPick] = useState<SupportPick>(initialPick)

  const status = statusLoad?.type === 'loaded' ? statusLoad.status : undefined

  let content: ReactNode
  switch (step.type) {
    case 'pick':
      if (!selfUser) {
        content = <PickStep pick={pick} onPickChange={setPick} loggedOut={true} />
      } else if (!statusLoad || statusLoad.type === 'loading') {
        content = (
          <LoadingRow>
            <DotsIndicator />
          </LoadingRow>
        )
      } else if (statusLoad.type === 'failed') {
        content = <UnavailableRow onTryAgain={onRefreshStatus} />
      } else if (!statusLoad.status.enabled) {
        content = <UnavailableRow />
      } else {
        content = (
          <PickStep
            pick={pick}
            onPickChange={setPick}
            alreadyMonthly={!!statusLoad.status.subscription}
            onContinue={(kind, amountCents) => setStep({ type: 'checkout', kind, amountCents })}
          />
        )
      }
      break

    case 'checkout':
      content = (
        <SupportCheckout
          kind={step.kind}
          amountCents={step.amountCents}
          preview={preview}
          onBack={() => setStep({ type: 'pick' })}
          onConfirmed={() =>
            setStep({
              type: 'confirming',
              pending: {
                expected: {
                  kind: step.kind,
                  amountCents: step.amountCents,
                  knownPaymentIds: status?.payments.map(p => p.id) ?? [],
                },
                sinceMs: Date.now(),
              },
            })
          }
          onUnavailable={() =>
            setStep({
              type: 'unavailable',
              retry: { kind: step.kind, amountCents: step.amountCents },
            })
          }
          onAlreadySubscribed={() => {
            setPick(p => ({ ...p, kind: 'oneTime' }))
            setStep({ type: 'pick' })
            onRefreshStatus()
          }}
        />
      )
      break

    case 'confirming':
      content = (
        <ConfirmingStep
          pending={step.pending}
          preview={preview}
          onStatusLoaded={onStatusLoaded}
          onFinished={support => {
            if (support) {
              setStep({ type: 'thanks', support })
            } else {
              setStep({ type: 'pick' })
            }
          }}
        />
      )
      break

    case 'thanks':
      content = (
        <ThanksStep
          selfUser={selfUser}
          support={step.support}
          onDone={() => {
            setStep({ type: 'pick' })
            onRefreshStatus()
          }}
        />
      )
      break

    case 'unavailable':
      content = <UnavailableRow onTryAgain={() => setStep({ type: 'checkout', ...step.retry })} />
      break
  }

  return <CardRoot className={className}>{content}</CardRoot>
}

function PickStep({
  pick,
  onPickChange,
  loggedOut,
  alreadyMonthly,
  onContinue,
}: {
  pick: SupportPick
  onPickChange: (pick: SupportPick) => void
  loggedOut?: boolean
  alreadyMonthly?: boolean
  onContinue?: (kind: SupportKind, amountCents: number) => void
}) {
  const { t } = useTranslation()
  const locale = useFormatLocale()
  const [otherFocused, setOtherFocused] = useState(false)

  // The server refuses a second monthly subscription, so someone who has one can only add to it
  // with one-time payments.
  const kind: SupportKind = alreadyMonthly ? 'oneTime' : pick.kind
  const bounds = SUPPORT_AMOUNT_BOUNDS[kind]
  const presetIndex = Math.min(pick.presetIndex, bounds.presetsCents.length - 1)
  const hasOtherAmount = !!pick.otherText.trim()
  const amountCents = pickedAmountCents(kind, bounds.presetsCents[presetIndex], pick.otherText)

  const min = formatUsd(bounds.minCents, locale, { trimWholeDollars: true })
  const max = formatUsd(bounds.maxCents, locale, { trimWholeDollars: true })
  const otherError =
    hasOtherAmount && amountCents === undefined
      ? t('support.pick.otherAmountError', {
          defaultValue: 'Enter an amount between {{min}} and {{max}}',
          min,
          max,
        })
      : undefined
  const otherHelper =
    kind === 'monthly'
      ? t('support.pick.otherAmountHelperMonthly', {
          defaultValue: 'Between {{min}} and {{max}} a month',
          min,
          max,
        })
      : t('support.pick.otherAmountHelper', {
          defaultValue: 'Between {{min}} and {{max}}',
          min,
          max,
        })

  let buttonLabel: string
  if (loggedOut) {
    buttonLabel = t('support.pick.logInToContinue', 'Log in to continue')
  } else if (amountCents !== undefined) {
    buttonLabel = t('support.pick.continueWithAmount', {
      defaultValue: 'Continue with {{amount}}',
      amount: formatUsd(amountCents, locale, { trimWholeDollars: true }),
    })
  } else {
    buttonLabel = t('support.pick.continue', 'Continue')
  }

  let finePrint: ReactNode
  if (loggedOut) {
    finePrint = (
      <>
        {t('support.pick.accountsInApp', 'Accounts are created in the ShieldBattery app.')}{' '}
        <DownloadLinkText href='/download'>
          {t('common.actions.download', 'Download')}
        </DownloadLinkText>
      </>
    )
  } else if (kind === 'monthly') {
    finePrint = t(
      'support.pick.finePrintMonthly',
      "You'll be charged every month until you cancel. You can cancel here at any time.",
    )
  } else {
    finePrint = t('support.pick.finePrintOneTime', "You'll only be charged once.")
  }

  return (
    <>
      {alreadyMonthly ? (
        <AlreadyMonthly>
          <MaterialIcon icon='favorite' size={20} />
          {t('support.pick.alreadyMonthly', "You're already supporting monthly.")}
        </AlreadyMonthly>
      ) : (
        <FullWidthSegments<SupportKind>
          segments={[
            { value: 'oneTime', label: t('support.pick.oneTime', 'One-time') },
            { value: 'monthly', label: t('support.pick.monthly', 'Monthly') },
          ]}
          value={kind}
          onChange={value => onPickChange({ ...pick, kind: value })}
        />
      )}
      <Presets role='radiogroup'>
        {bounds.presetsCents.map((cents, i) => {
          const selected = !hasOtherAmount && i === presetIndex
          return (
            <PresetTile
              key={cents}
              type='button'
              role='radio'
              aria-checked={selected}
              $selected={selected}
              onClick={() => onPickChange({ ...pick, presetIndex: i, otherText: '' })}>
              <PresetAmount>{formatUsd(cents, locale, { trimWholeDollars: true })}</PresetAmount>
              {kind === 'monthly' ? (
                <PresetPeriod>{t('support.pick.presetPerMonth', 'a month')}</PresetPeriod>
              ) : null}
            </PresetTile>
          )
        })}
      </Presets>
      <div>
        <TextField
          label={t('support.pick.otherAmount', 'Other amount')}
          floatingLabel={true}
          value={pick.otherText}
          errorText={otherError}
          allowErrors={false}
          leadingContent={
            otherFocused || hasOtherAmount ? <DollarSign aria-hidden={true}>$</DollarSign> : null
          }
          inputProps={{ inputMode: 'decimal', autoComplete: 'off' }}
          onFocus={() => setOtherFocused(true)}
          onBlur={() => setOtherFocused(false)}
          onChange={event => onPickChange({ ...pick, otherText: event.target.value })}
          onEnterKeyDown={() => {
            if (!loggedOut && amountCents !== undefined) {
              onContinue?.(kind, amountCents)
            }
          }}
        />
        <FieldNote $error={!!otherError} aria-live='polite'>
          {otherError ?? otherHelper}
        </FieldNote>
      </div>
      <SumRow>
        <SumLabel>
          {kind === 'monthly'
            ? t('support.pick.sumMonthly', 'Each month')
            : t('support.pick.sumOneTime', 'Total')}
        </SumLabel>
        <SumValue>{amountCents !== undefined ? formatUsd(amountCents, locale) : '—'}</SumValue>
      </SumRow>
      <CardButton
        label={buttonLabel}
        disabled={!loggedOut && amountCents === undefined}
        onClick={() => {
          if (loggedOut) {
            redirectToLogin(push)
          } else if (amountCents !== undefined) {
            onContinue?.(kind, amountCents)
          }
        }}
      />
      <FinePrint>{finePrint}</FinePrint>
    </>
  )
}

function UnavailableRow({ onTryAgain }: { onTryAgain?: () => void }) {
  const { t } = useTranslation()
  return (
    <StatusRow role='status'>
      <StatusIcon icon='info' size={20} />
      <StatusText>{t('support.unavailable.text', "Support isn't available right now.")}</StatusText>
      {onTryAgain ? (
        <OutlinedButton
          label={t('support.unavailable.tryAgain', 'Try again')}
          onClick={onTryAgain}
        />
      ) : null}
    </StatusRow>
  )
}

function ConfirmingStep({
  pending,
  preview,
  onStatusLoaded,
  onFinished,
}: {
  pending: PendingSupport
  preview?: boolean
  onStatusLoaded: (status: GetSupportStatusResponse) => void
  /** Called with what was paid for, or undefined if it's unknown and the server never recorded it. */
  onFinished: (support: ThanksSupport | undefined) => void
}) {
  const { t } = useTranslation()
  const dispatch = useAppDispatch()

  const statusLoaded = useEffectEvent((status: GetSupportStatusResponse) => onStatusLoaded(status))
  const finish = useEffectEvent((confirmed: ConfirmedSupport | undefined) => {
    // Without the server's word, Stripe's confirmation is enough to know the payment went
    // through (the server learns of it from a webhook, which can lag behind).
    const support = confirmed ?? pending.expected
    if (!support) {
      onFinished(undefined)
    } else if (support.kind === 'monthly') {
      onFinished({
        kind: 'monthly',
        amountCents: support.amountCents,
        nextPaymentAt: confirmed?.nextPaymentAt ?? estimateNextMonthlyPayment(pending.sinceMs),
      })
    } else {
      onFinished({ kind: 'oneTime', amountCents: support.amountCents })
    }
  })

  useEffect(() => {
    if (preview) {
      return undefined
    }

    const abortController = new AbortController()
    const deadline = Date.now() + CONFIRM_POLL_TIMEOUT_MS
    let timeout: ReturnType<typeof setTimeout> | undefined

    const scheduleNext = () => {
      if (Date.now() + CONFIRM_POLL_INTERVAL_MS > deadline) {
        finish(undefined)
      } else {
        timeout = setTimeout(poll, CONFIRM_POLL_INTERVAL_MS)
      }
    }
    const poll = () => {
      dispatch(
        getSupportStatus({
          signal: abortController.signal,
          onSuccess: status => {
            statusLoaded(status)
            const support = findConfirmedSupport(status, pending)
            if (support) {
              finish(support)
            } else {
              scheduleNext()
            }
          },
          onError: err => {
            logger.warning(`Error checking for a confirmed support payment: ${getErrorStack(err)}`)
            scheduleNext()
          },
        }),
      )
    }

    poll()

    return () => {
      abortController.abort()
      clearTimeout(timeout)
    }
  }, [dispatch, preview, pending])

  return (
    <Centered role='status'>
      <DotsIndicator showImmediately={true} />
      <ConfirmingTitle>{t('support.confirming.title', 'Processing your payment…')}</ConfirmingTitle>
      <ConfirmingText>
        {t('support.confirming.text', 'This should only take a few seconds.')}
      </ConfirmingText>
    </Centered>
  )
}

function ThanksStep({
  selfUser,
  support,
  onDone,
}: {
  selfUser?: ReadonlyDeep<SelfUserJson>
  support: ThanksSupport
  onDone: () => void
}) {
  const { t } = useTranslation()
  const locale = useFormatLocale()
  const dateFormat = useFormat(longDateFormat)

  const amount = formatUsd(support.amountCents, locale, { trimWholeDollars: true })

  return (
    <Centered>
      {selfUser ? <ThanksAvatar userId={selfUser.id} /> : null}
      <ThanksTitle>
        {t('support.thanks.title', {
          defaultValue: 'Thanks for your support, {{name}}!',
          name: selfUser?.name ?? '',
        })}
      </ThanksTitle>
      <ThanksText>
        {support.kind === 'monthly'
          ? t('support.thanks.monthly', {
              defaultValue:
                "You're now supporting ShieldBattery with {{amount}} a month. Your next payment is on {{date}}.",
              amount,
              date: dateFormat.format(support.nextPaymentAt),
            })
          : t('support.thanks.oneTime', {
              defaultValue: 'Your {{amount}} payment went through.',
              amount,
            })}
      </ThanksText>
      {selfUser?.email ? (
        <ReceiptText>
          {t('support.thanks.receipt', 'A receipt is on its way to your email.')}
        </ReceiptText>
      ) : null}
      <ThanksActions>
        {selfUser ? (
          <OutlinedButton
            label={t('support.thanks.viewProfile', 'View profile')}
            onClick={() => navigateToUserProfile(selfUser.id, selfUser.name)}
          />
        ) : null}
        <OutlinedButton label={t('common.actions.done', 'Done')} onClick={onDone} />
      </ThanksActions>
    </Centered>
  )
}
