/** The currency every support payment is made in. */
export const SUPPORT_CURRENCY = 'usd'

/** Whether a payment is a single payment or one month of a recurring subscription. */
export type SupportKind = 'oneTime' | 'monthly'

export const ALL_SUPPORT_KINDS: ReadonlyArray<SupportKind> = ['oneTime', 'monthly']

export interface SupportAmountBounds {
  /** Amounts offered as one-click choices, in cents. */
  presetsCents: ReadonlyArray<number>
  /** The smallest amount that can be chosen, in cents. */
  minCents: number
  /** The largest amount that can be chosen, in cents. */
  maxCents: number
}

/** The amounts a user can choose for each kind of support. */
export const SUPPORT_AMOUNT_BOUNDS: Readonly<Record<SupportKind, SupportAmountBounds>> = {
  oneTime: { presetsCents: [500, 1000, 2500], minCents: 300, maxCents: 100_000 },
  monthly: { presetsCents: [500, 1500, 2500], minCents: 300, maxCents: 50_000 },
}

/** Returns whether `amountCents` is a whole number of cents within the bounds for `kind`. */
export function isValidSupportAmount(kind: SupportKind, amountCents: number): boolean {
  const { minCents, maxCents } = SUPPORT_AMOUNT_BOUNDS[kind]
  return Number.isInteger(amountCents) && amountCents >= minCents && amountCents <= maxCents
}

/**
 * The state of a recorded payment. A refund or dispute changes the state of the payment it applies
 * to rather than adding a payment of its own.
 */
export type SupportPaymentStatus = 'paid' | 'refunded' | 'partiallyRefunded' | 'disputed'

/** A subscription status as Stripe reports it. */
export type SupportSubscriptionStatus =
  | 'active'
  | 'canceled'
  | 'incomplete'
  | 'incomplete_expired'
  | 'past_due'
  | 'paused'
  | 'trialing'
  | 'unpaid'

/**
 * Subscription statuses that count as an ongoing monthly subscription: the user is (or will
 * shortly be) charged every month. A user with one of these can't start another.
 */
export const LIVE_SUPPORT_SUBSCRIPTION_STATUSES: ReadonlyArray<SupportSubscriptionStatus> = [
  'active',
  'trialing',
  'past_due',
]

export interface SupportSubscriptionJson {
  amountCents: number
  currency: string
  status: SupportSubscriptionStatus
  /** When the current paid month ends (and the next payment is due), in epoch milliseconds. */
  currentPeriodEnd?: number
  /** Whether the subscription ends at `currentPeriodEnd` instead of renewing. */
  cancelAtPeriodEnd: boolean
}

export interface SupportPaymentJson {
  id: string
  kind: SupportKind
  amountCents: number
  currency: string
  status: SupportPaymentStatus
  /** How much of the payment has been refunded so far, in cents. */
  refundedCents: number
  /** Epoch milliseconds. */
  paidAt: number
  /** A Stripe page showing the payment's receipt, if one is known. */
  receiptUrl?: string
}

/** The most payments `GET /support/status` returns. */
export const SUPPORT_STATUS_PAYMENTS_LIMIT = 50

export interface GetSupportStatusResponse {
  /**
   * Whether payments can be made. False when the server has no payment provider configured; the
   * user's existing subscription and payments are still returned.
   */
  enabled: boolean
  /** The Stripe publishable key to initialize Stripe.js with. Present when `enabled`. */
  publishableKey?: string
  /** The user's ongoing monthly subscription, if they have one. */
  subscription?: SupportSubscriptionJson
  /**
   * The user's payments, newest first, at most `SUPPORT_STATUS_PAYMENTS_LIMIT` of them. Each
   * month of a subscription is its own payment.
   */
  payments: SupportPaymentJson[]
}

export interface CreateSupportCheckoutSessionRequest {
  kind: SupportKind
  /** Must be within `SUPPORT_AMOUNT_BOUNDS[kind]`. */
  amountCents: number
}

export interface CreateSupportCheckoutSessionResponse {
  /** The Checkout Session's client secret, for Stripe.js `initCheckoutElementsSdk`. */
  clientSecret: string
  publishableKey: string
}

export enum SupportErrorCode {
  /** The server has no payment provider configured. */
  NotConfigured = 'notConfigured',
  /** The user already has an ongoing monthly subscription and can't start a second one. */
  AlreadySubscribed = 'alreadySubscribed',
}
