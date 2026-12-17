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

/**
 * How many days a one-time payment shows the Supporter badge for, counted from when it was paid.
 * Only the latest such payment counts; earlier ones don't add to it.
 */
export const ONE_TIME_SUPPORTER_DAYS = 30

/** The card a monthly subscription is paid with. */
export interface SupportCardJson {
  /** The card network as Stripe names it, e.g. `visa`, `mastercard`, `amex`. */
  brand: string
  last4: string
  /** 1 to 12. */
  expMonth: number
  /** Four digits. */
  expYear: number
}

export interface SupportSubscriptionJson {
  amountCents: number
  currency: string
  status: SupportSubscriptionStatus
  /** When the current paid month ends (and the next payment is due), in epoch milliseconds. */
  currentPeriodEnd?: number
  /** Whether the subscription ends at `currentPeriodEnd` instead of renewing. */
  cancelAtPeriodEnd: boolean
  /** When the subscription started, in epoch milliseconds. */
  startedAt: number
  /** How many monthly payments the subscription has made that weren't refunded or disputed. */
  paidMonths: number
  /** The card the subscription is paid with, if Stripe has one on file for it. */
  card?: SupportCardJson
  /**
   * When Stripe next retries the subscription's latest payment, in epoch milliseconds. Only set
   * while that payment has failed and Stripe still has retries left.
   */
  retryAt?: number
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
  /** The dated funding goal the payment counts toward, if any. */
  fundingGoalId?: string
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
  /**
   * When the user's Supporter badge runs out, in epoch milliseconds. Only set while they have it.
   */
  supporterUntil?: number
}

export interface CreateSupportCheckoutSessionRequest {
  kind: SupportKind
  /** Must be within `SUPPORT_AMOUNT_BOUNDS[kind]`. */
  amountCents: number
  /**
   * The funding goal the payment is made toward. Only for a `oneTime` payment, and the goal must
   * be a `dated` goal that is running; otherwise the request fails with
   * `SupportErrorCode.FundingGoalNotAvailable`. The payment counts toward the goal only if the goal
   * is still running when the payment goes through; if not, it's recorded as ordinary support.
   */
  fundingGoalId?: string
}

export interface CreateSupportCheckoutSessionResponse {
  /** The Checkout Session's client secret, for Stripe.js `initCheckoutElementsSdk`. */
  clientSecret: string
  publishableKey: string
}

/** `POST /support/subscription/amount`: the new monthly amount, charged from the next payment on. */
export interface UpdateSupportAmountRequest {
  /** Must be within `SUPPORT_AMOUNT_BOUNDS.monthly`. */
  amountCents: number
}

/**
 * `POST /support/subscription/card-setup`: a Stripe SetupIntent for collecting a new card for the
 * user's monthly subscription.
 */
export interface CreateSupportCardSetupResponse {
  /** The SetupIntent's client secret, for Stripe.js `elements` and `confirmSetup`. */
  clientSecret: string
  publishableKey: string
}

/**
 * `POST /support/subscription/card`: makes the card collected by a confirmed SetupIntent the one
 * the user's monthly subscription is paid with.
 */
export interface SaveSupportCardRequest {
  setupIntentId: string
}

export interface SaveSupportCardResponse {
  status: GetSupportStatusResponse
  /**
   * Whether the subscription had a failed payment that was retried with the new card and failed
   * again. The card is saved either way.
   */
  retryFailed: boolean
  /**
   * Set when that retry is waiting on the user to authenticate it (e.g. with 3D Secure): the
   * client secret for Stripe.js `handleNextAction`. Once that succeeds, saving the same card again
   * returns the updated status.
   */
  paymentActionClientSecret?: string
}

export enum SupportErrorCode {
  /** The server has no payment provider configured. */
  NotConfigured = 'notConfigured',
  /** The user already has an ongoing monthly subscription and can't start a second one. */
  AlreadySubscribed = 'alreadySubscribed',
  /** The user has no ongoing monthly subscription to change. */
  NoSubscription = 'noSubscription',
  /** The SetupIntent isn't the user's, or hasn't collected a card. */
  InvalidCardSetup = 'invalidCardSetup',
  /**
   * The funding goal a checkout was started for doesn't exist, isn't running, or isn't a goal
   * payments can be made toward (only one-time payments toward a dated goal can).
   */
  FundingGoalNotAvailable = 'fundingGoalNotAvailable',
}
