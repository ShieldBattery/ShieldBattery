import { ReactNode, useEffect, useEffectEvent, useState } from 'react'
import { useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { ReadonlyDeep } from 'type-fest'
import { Link } from 'wouter'
import { getErrorStack } from '../../common/errors'
import { FundingGoalJson } from '../../common/support/funding-goals'
import { GetSupportStatusResponse, SupportKind } from '../../common/support/support'
import { SelfUserJson } from '../../common/users/sb-user'
import { redirectToLogin } from '../auth/auth-utils'
import { dateTimeFormat, useFormat, useFormatLocale } from '../i18n/locale-formats'
import { MaterialIcon } from '../icons/material/material-icon'
import logger from '../logging/logger'
import { IconButton, OutlinedButton } from '../material/button'
import { EllipsizedText } from '../material/ellipsized-text'
import { SegmentedButtonGroup } from '../material/segmented-button'
import { Tooltip } from '../material/tooltip'
import { push } from '../navigation/routing'
import { DotsIndicator } from '../progress/dots'
import { useAppDispatch } from '../redux-hooks'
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
import { BadgedAvatar } from '../users/badged-avatar'
import { getSupportStatus } from './action-creators'
import { getThanksFundingGoalId, SupportThanks } from './funding-goal-display'
import { fetchFundingGoals, useFundingGoals } from './funding-goals-atoms'
import {
  choiceAmountCents,
  SupportAmountChoice,
  SupportAmountChoices,
} from './support-amount-choices'
import { formatUsd } from './support-amounts'
import { CardButton, SupportCardRoot } from './support-card-parts'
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

/** A funding goal a payment is made toward, as the card names it. */
type TowardGoal = Pick<FundingGoalJson, 'id' | 'title'>

/** A checkout the support card starts. */
interface CheckoutRequest {
  kind: SupportKind
  amountCents: number
  /**
   * The goal a one-time payment is made toward, if any. A checkout keeps it until the user removes
   * it, even if the goal stops running in the meantime: the server counts a payment made after the
   * goal ended as ordinary support.
   */
  towardGoal?: TowardGoal
}

/** What the support card is showing. Paying swaps the card's content, never the page. */
export type SupportCardStep =
  | { type: 'pick' }
  | ({ type: 'checkout' } & CheckoutRequest)
  /**
   * `checkoutGoalId` is the goal the checkout was made toward, if any. The server may record the
   * payment without it, if the goal had ended by the time the payment went through.
   */
  | { type: 'confirming'; pending: PendingSupport; checkoutGoalId?: string }
  /**
   * `pending` is the payment being thanked for, looked up in each support status the card gets, so
   * the step shows what the server recorded as soon as it has.
   */
  | { type: 'thanks'; support: ThanksSupport; pending: PendingSupport; checkoutGoalId?: string }
  /** The checkout for `retry` couldn't be started (Stripe.js or the server failed). */
  | { type: 'unavailable'; retry: CheckoutRequest }

/** What the thank-you step thanks the user for. */
export type ThanksSupport =
  | { kind: 'oneTime'; amountCents: number }
  | { kind: 'monthly'; amountCents: number; /** Epoch milliseconds. */ nextPaymentAt: number }

/** The choices made on the card's pick step. */
export interface SupportPick extends SupportAmountChoice {
  kind: SupportKind
}

const DEFAULT_PICK: SupportPick = { kind: 'oneTime', presetIndex: 1, otherText: '' }

const longDateFormat = dateTimeFormat({ year: 'numeric', month: 'long', day: 'numeric' })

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

const GoalTagRoot = styled.div`
  ${labelLarge};
  height: 32px;
  padding: 0 2px 0 12px;

  display: flex;
  align-items: center;
  gap: 8px;

  border: 1px solid rgb(from var(--theme-primary) r g b / 0.5);
  border-radius: 8px;
  background-color: rgb(from var(--theme-primary) r g b / 0.16);
  color: var(--theme-on-surface);
`

const GoalTagIcon = styled(MaterialIcon)`
  flex-shrink: 0;
  color: var(--theme-on-surface-variant);
`

const GoalTagText = styled(EllipsizedText)`
  flex: 1 1 auto;
  min-width: 0;
`

const GoalTagRemoveButton = styled(IconButton)`
  width: 28px;
  min-height: 28px;
  flex-shrink: 0;
`

const GoalEndedText = styled.div`
  ${bodySmall};
  color: var(--theme-error);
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

const ThanksAvatar = styled(BadgedAvatar)`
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

const ThanksNote = styled.div`
  ${bodySmall};
  max-width: 340px;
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
   * The running dated goal the user chose to make their next payment toward. While it's set, the
   * card only takes one-time payments, and a checkout started from the card is made toward it.
   */
  towardGoal?: TowardGoal
  /** Called when the card drops `towardGoal`: the user removed it, switched to monthly, or it ended. */
  onTowardGoalRemoved?: () => void
  /** Called with what the thank-you step is thanking the user for when it shows, and when it goes. */
  onThanksChange?: (thanks: SupportThanks | undefined) => void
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
  towardGoal,
  onTowardGoalRemoved,
  onThanksChange,
  preview,
  className,
}: SupportCardProps) {
  const [step, setStep] = useState<SupportCardStep>(initialStep)
  const [pick, setPick] = useState<SupportPick>(initialPick)
  const [goalEnded, setGoalEnded] = useState(false)

  // Choosing a goal to support switches the card to a one-time payment, leaving a monthly
  // checkout (or a monthly one waiting to be retried) and making a one-time one toward the goal. A
  // goal that stops being `towardGoal` without the user removing it (it ended, or staff ended or
  // deleted it) leaves a checkout as it is.
  const [prevTowardGoalId, setPrevTowardGoalId] = useState(towardGoal?.id)
  if (towardGoal?.id !== prevTowardGoalId) {
    setPrevTowardGoalId(towardGoal?.id)
    if (towardGoal) {
      setPick(p => ({ ...p, kind: 'oneTime' }))
      setGoalEnded(false)
      const chosenGoal = { id: towardGoal.id, title: towardGoal.title }
      if (step.type === 'checkout' || step.type === 'unavailable') {
        const request = step.type === 'checkout' ? step : step.retry
        if (request.kind === 'monthly') {
          setStep({ type: 'pick' })
        } else if (request.towardGoal?.id !== towardGoal.id) {
          setStep(
            step.type === 'checkout'
              ? { ...step, towardGoal: chosenGoal }
              : { ...step, retry: { ...step.retry, towardGoal: chosenGoal } },
          )
        }
      }
    }
  }

  const status = statusLoad?.type === 'loaded' ? statusLoad.status : undefined
  const shownGoal = useFundingGoals()

  const recordedPayment =
    step.type === 'thanks' && status ? findConfirmedSupport(status, step.pending) : undefined
  const recordedOneTime = recordedPayment?.kind === 'oneTime' ? recordedPayment : undefined
  const thanksGoalId =
    step.type === 'thanks' && step.support.kind === 'oneTime'
      ? getThanksFundingGoalId(step.checkoutGoalId, recordedOneTime, shownGoal)
      : undefined

  const thanksChanged = useEffectEvent((thanks: SupportThanks | undefined) =>
    onThanksChange?.(thanks),
  )
  useEffect(() => {
    if (step.type !== 'thanks') {
      return undefined
    }
    thanksChanged({
      kind: step.support.kind,
      amountCents: step.support.amountCents,
      fundingGoalId: thanksGoalId,
    })
    return () => thanksChanged(undefined)
  }, [step, thanksGoalId])

  const removeTowardGoal = () => {
    setPick(p => ({ ...p, kind: 'oneTime' }))
    onTowardGoalRemoved?.()
  }
  const goalTag = towardGoal ? (
    <FundingGoalTag title={towardGoal.title} onRemove={removeTowardGoal} />
  ) : null

  let content: ReactNode
  switch (step.type) {
    case 'pick':
      if (!selfUser) {
        content = (
          <PickStep
            pick={pick}
            onPickChange={setPick}
            loggedOut={true}
            goalTag={goalTag}
            onTowardGoalRemoved={towardGoal ? onTowardGoalRemoved : undefined}
          />
        )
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
            onPickChange={newPick => {
              setGoalEnded(false)
              setPick(newPick)
            }}
            alreadyMonthly={!!statusLoad.status.subscription}
            goalTag={goalTag}
            goalEnded={goalEnded}
            onTowardGoalRemoved={towardGoal ? onTowardGoalRemoved : undefined}
            onContinue={(kind, amountCents) => {
              setGoalEnded(false)
              setStep({
                type: 'checkout',
                kind,
                amountCents,
                towardGoal:
                  kind === 'oneTime' && towardGoal
                    ? { id: towardGoal.id, title: towardGoal.title }
                    : undefined,
              })
            }}
          />
        )
      }
      break

    case 'checkout':
      content = (
        <SupportCheckout
          kind={step.kind}
          amountCents={step.amountCents}
          fundingGoalId={step.towardGoal?.id}
          goalTag={
            step.towardGoal ? (
              <FundingGoalTag
                title={step.towardGoal.title}
                onRemove={() => {
                  setStep(s => (s.type === 'checkout' ? { ...s, towardGoal: undefined } : s))
                  removeTowardGoal()
                }}
              />
            ) : undefined
          }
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
              checkoutGoalId: step.towardGoal?.id,
            })
          }
          onUnavailable={() =>
            setStep({
              type: 'unavailable',
              retry: {
                kind: step.kind,
                amountCents: step.amountCents,
                towardGoal: step.towardGoal,
              },
            })
          }
          onAlreadySubscribed={() => {
            setPick(p => ({ ...p, kind: 'oneTime' }))
            setStep({ type: 'pick' })
            onRefreshStatus()
          }}
          onFundingGoalUnavailable={() => {
            setPick(p => ({ ...p, kind: 'oneTime' }))
            setStep({ type: 'pick' })
            setGoalEnded(true)
            onTowardGoalRemoved?.()
            fetchFundingGoals()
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
              setStep({
                type: 'thanks',
                support,
                pending: step.pending,
                checkoutGoalId: step.checkoutGoalId,
              })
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
          countedWithoutGoal={
            step.checkoutGoalId !== undefined &&
            !!recordedOneTime &&
            recordedOneTime.fundingGoalId !== step.checkoutGoalId
          }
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

  return <SupportCardRoot className={className}>{content}</SupportCardRoot>
}

function PickStep({
  pick,
  onPickChange,
  loggedOut,
  alreadyMonthly,
  goalTag,
  goalEnded,
  onTowardGoalRemoved,
  onContinue,
}: {
  pick: SupportPick
  onPickChange: (pick: SupportPick) => void
  loggedOut?: boolean
  alreadyMonthly?: boolean
  /** The goal the payment is made toward, shown under the kind of support. */
  goalTag?: ReactNode
  /** Whether a checkout was just refused because the goal it was for has ended. */
  goalEnded?: boolean
  /** Called when switching to monthly support drops the goal the payment was made toward. */
  onTowardGoalRemoved?: () => void
  onContinue?: (kind: SupportKind, amountCents: number) => void
}) {
  const { t } = useTranslation()
  const locale = useFormatLocale()

  // The server refuses a second monthly subscription, so someone who has one can only add to it
  // with one-time payments. Payments toward a goal are always one-time.
  const kind: SupportKind = alreadyMonthly || goalTag ? 'oneTime' : pick.kind
  const amountCents = choiceAmountCents(kind, pick)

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
          onChange={value => {
            // Monthly support can't count toward a dated goal.
            if (value === 'monthly') {
              onTowardGoalRemoved?.()
            }
            onPickChange({ ...pick, kind: value })
          }}
        />
      )}
      {goalTag}
      {goalEnded ? (
        <GoalEndedText role='alert'>
          {t(
            'support.pick.goalEnded',
            'That goal has ended. You can still support ShieldBattery without it.',
          )}
        </GoalEndedText>
      ) : null}
      <SupportAmountChoices
        kind={kind}
        choice={pick}
        onChange={choice => onPickChange({ ...pick, ...choice })}
        onSubmit={() => {
          if (!loggedOut && amountCents !== undefined) {
            onContinue?.(kind, amountCents)
          }
        }}
      />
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

/** The goal the card's payment goes toward, with a button to stop making it toward the goal. */
function FundingGoalTag({ title, onRemove }: { title: string; onRemove: () => void }) {
  const { t } = useTranslation()
  const removeLabel = t('support.goalTag.remove', 'Remove goal')
  return (
    <GoalTagRoot data-testid='funding-goal-tag'>
      <GoalTagIcon icon='flag' size={18} />
      <GoalTagText
        text={t('support.goalTag.toward', { defaultValue: 'Toward: {{title}}', title })}
        position='bottom'
      />
      <Tooltip text={removeLabel} position='top' tabIndex={-1}>
        <GoalTagRemoveButton
          icon={<MaterialIcon icon='close' size={18} />}
          ariaLabel={removeLabel}
          testName='funding-goal-tag-remove'
          onClick={onRemove}
        />
      </Tooltip>
    </GoalTagRoot>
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
  countedWithoutGoal,
  onDone,
}: {
  selfUser?: ReadonlyDeep<SelfUserJson>
  support: ThanksSupport
  /**
   * Whether the server recorded the payment without the goal its checkout was made toward, since
   * the goal had ended by the time the payment went through.
   */
  countedWithoutGoal: boolean
  onDone: () => void
}) {
  const { t } = useTranslation()
  const locale = useFormatLocale()
  const dateFormat = useFormat(longDateFormat)

  const amount = formatUsd(support.amountCents, locale, { trimWholeDollars: true })

  return (
    <Centered>
      {selfUser ? <ThanksAvatar userId={selfUser.id} forceSupporter={true} /> : null}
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
      {countedWithoutGoal ? (
        <ThanksNote>
          {t(
            'support.thanks.goalEnded',
            'This funding goal ended before your payment went through, so it counts as general support.',
          )}
        </ThanksNote>
      ) : null}
      {selfUser?.email ? (
        <ThanksNote>
          {t('support.thanks.receipt', 'A receipt is on its way to your email.')}
        </ThanksNote>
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
