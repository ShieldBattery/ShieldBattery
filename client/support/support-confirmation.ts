import { GetSupportStatusResponse, SupportKind } from '../../common/support/support'

/**
 * A payment Stripe has confirmed but the server may not have recorded yet (it learns of payments
 * from Stripe's webhooks).
 */
export interface PendingSupport {
  /** What was paid for. Unknown when the user comes back from a payment method's own page. */
  expected?: {
    kind: SupportKind
    amountCents: number
    /** The ids of the payments the user had before this one. */
    knownPaymentIds: ReadonlyArray<string>
  }
  /** When the payment was made, in epoch milliseconds (or the earliest it could have been). */
  sinceMs: number
}

export interface ConfirmedSupport {
  kind: SupportKind
  amountCents: number
  /** When the next monthly payment is due, in epoch milliseconds, if known. */
  nextPaymentAt?: number
  /** For a one-time payment, the dated funding goal the server counted it toward, if any. */
  fundingGoalId?: string
}

/**
 * Looks for `pending` in a support status, returning what was paid once the server has recorded
 * it.
 */
export function findConfirmedSupport(
  status: GetSupportStatusResponse,
  pending: PendingSupport,
): ConfirmedSupport | undefined {
  const { expected, sinceMs } = pending
  const knownIds = expected ? new Set(expected.knownPaymentIds) : undefined
  const newPayments = status.payments.filter(p =>
    knownIds ? !knownIds.has(p.id) : p.paidAt >= sinceMs,
  )
  const subscription = status.subscription

  if (expected?.kind === 'monthly') {
    // Monthly support can only be started without a subscription already running, so any
    // subscription now is the new one, even if its first payment hasn't been recorded yet.
    return subscription
      ? {
          kind: 'monthly',
          amountCents: subscription.amountCents,
          nextPaymentAt: subscription.currentPeriodEnd,
        }
      : undefined
  }

  const payment = newPayments.find(p => !expected || p.kind === expected.kind)
  if (!payment) {
    return undefined
  }

  return payment.kind === 'monthly'
    ? {
        kind: 'monthly',
        amountCents: payment.amountCents,
        nextPaymentAt: subscription?.currentPeriodEnd,
      }
    : { kind: 'oneTime', amountCents: payment.amountCents, fundingGoalId: payment.fundingGoalId }
}

/** The date a monthly payment made at `fromMs` next renews, when the server hasn't said yet. */
export function estimateNextMonthlyPayment(fromMs: number): number {
  const date = new Date(fromMs)
  const day = date.getDate()
  date.setDate(1)
  date.setMonth(date.getMonth() + 1)
  // Billing on the 31st renews on the last day of shorter months.
  const daysInMonth = new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate()
  date.setDate(Math.min(day, daysInMonth))
  return date.getTime()
}
