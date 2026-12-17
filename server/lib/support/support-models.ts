import {
  LIVE_SUPPORT_SUBSCRIPTION_STATUSES,
  SupportKind,
  SupportPaymentStatus,
  SupportSubscriptionStatus,
} from '../../../common/support/support'
import { SbUserId } from '../../../common/users/sb-user-id'
import db, { DbClient } from '../db'
import { sql } from '../db/sql'
import { Dbify } from '../db/types'

/**
 * Advisory lock class for work on one Stripe subscription. The second key is the hash of the
 * subscription's id.
 */
const SUPPORT_SUBSCRIPTION_LOCK = 17328516

/** Returns the Stripe customer a user's support payments are made as, if they have one yet. */
export async function findStripeCustomerId(
  userId: SbUserId,
  withClient?: DbClient,
): Promise<string | undefined> {
  const { client, done } = await db(withClient)
  try {
    const result = await client.query<{ stripe_customer_id: string }>(sql`
      SELECT stripe_customer_id
      FROM support_customers
      WHERE user_id = ${userId}
    `)
    return result.rows[0]?.stripe_customer_id
  } finally {
    done()
  }
}

/** Returns the user a Stripe customer belongs to, if it is one of ours. */
export async function findUserIdForStripeCustomer(
  stripeCustomerId: string,
  withClient?: DbClient,
): Promise<SbUserId | undefined> {
  const { client, done } = await db(withClient)
  try {
    const result = await client.query<{ user_id: SbUserId }>(sql`
      SELECT user_id
      FROM support_customers
      WHERE stripe_customer_id = ${stripeCustomerId}
    `)
    return result.rows[0]?.user_id
  } finally {
    done()
  }
}

/**
 * Stores `stripeCustomerId` as the user's Stripe customer unless they already have one, and
 * returns whichever customer the user ends up with.
 */
export async function saveStripeCustomerId(
  userId: SbUserId,
  stripeCustomerId: string,
  withClient?: DbClient,
): Promise<string> {
  const { client, done } = await db(withClient)
  try {
    // The no-op update makes RETURNING yield the existing row on a conflict, including one a
    // concurrent request committed while this insert waited on it.
    const result = await client.query<{ stripe_customer_id: string }>(sql`
      INSERT INTO support_customers (user_id, stripe_customer_id)
      VALUES (${userId}, ${stripeCustomerId})
      ON CONFLICT (user_id) DO UPDATE SET user_id = EXCLUDED.user_id
      RETURNING stripe_customer_id
    `)
    return result.rows[0].stripe_customer_id
  } finally {
    done()
  }
}

/**
 * Returns the Stripe customers of accounts deleted for good whose email hasn't been removed from
 * them yet, oldest first.
 */
export async function findStripeCustomersWithEmailOfDeletedAccounts(
  withClient?: DbClient,
): Promise<string[]> {
  const { client, done } = await db(withClient)
  try {
    const result = await client.query<{ stripe_customer_id: string }>(sql`
      SELECT c.stripe_customer_id
      FROM support_customers c
      JOIN account_deletions ad ON ad.user_id = c.user_id
      WHERE ad.finalized_at IS NOT NULL
        AND c.email_removed_at IS NULL
      ORDER BY c.created_at
    `)
    return result.rows.map(row => row.stripe_customer_id)
  } finally {
    done()
  }
}

/** Records that Stripe no longer has an email for a customer. */
export async function markStripeCustomerEmailRemoved(
  stripeCustomerId: string,
  withClient?: DbClient,
): Promise<void> {
  const { client, done } = await db(withClient)
  try {
    await client.query(sql`
      UPDATE support_customers
      SET email_removed_at = now()
      WHERE stripe_customer_id = ${stripeCustomerId}
        AND email_removed_at IS NULL
    `)
  } finally {
    done()
  }
}

/**
 * Records that a Stripe event is being processed. Returns false if it was processed before, in
 * which case it must be skipped. Run this in the same transaction as the event's effects, so an
 * event whose processing fails is not marked processed. A concurrent delivery of the same event
 * waits here until the first one's transaction ends.
 */
export async function markStripeEventProcessed(
  eventId: string,
  kind: string,
  withClient?: DbClient,
): Promise<boolean> {
  const { client, done } = await db(withClient)
  try {
    const result = await client.query(sql`
      INSERT INTO stripe_processed_events (event_id, kind)
      VALUES (${eventId}, ${kind})
      ON CONFLICT (event_id) DO NOTHING
    `)
    return (result.rowCount ?? 0) > 0
  } finally {
    done()
  }
}

export interface SupportPayment {
  id: string
  userId: SbUserId
  kind: SupportKind
  amountCents: number
  currency: string
  status: SupportPaymentStatus
  refundedCents: number
  stripePaymentIntentId: string
  stripeInvoiceId?: string
  stripeSubscriptionId?: string
  receiptUrl?: string
  /** The dated funding goal the payment was made toward, if any. */
  fundingGoalId?: string
  paidAt: Date
  createdAt: Date
  updatedAt: Date
}

type DbSupportPayment = Dbify<SupportPayment>

function convertPaymentFromDb(row: DbSupportPayment): SupportPayment {
  return {
    id: row.id,
    userId: row.user_id,
    kind: row.kind,
    amountCents: row.amount_cents,
    currency: row.currency,
    status: row.status,
    refundedCents: row.refunded_cents,
    stripePaymentIntentId: row.stripe_payment_intent_id,
    stripeInvoiceId: row.stripe_invoice_id ?? undefined,
    stripeSubscriptionId: row.stripe_subscription_id ?? undefined,
    receiptUrl: row.receipt_url ?? undefined,
    fundingGoalId: row.funding_goal_id ?? undefined,
    paidAt: row.paid_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export interface NewSupportPayment {
  userId: SbUserId
  kind: SupportKind
  amountCents: number
  currency: string
  status: SupportPaymentStatus
  refundedCents: number
  stripePaymentIntentId: string
  stripeInvoiceId?: string
  stripeSubscriptionId?: string
  receiptUrl?: string
  /** Only for a one-time payment made toward a dated goal that was running when it was paid. */
  fundingGoalId?: string
  paidAt: Date
}

/**
 * Adds a payment to the ledger. Does nothing if its payment intent or invoice is already recorded.
 * Returns whether the payment was added.
 */
export async function insertSupportPayment(
  payment: NewSupportPayment,
  withClient?: DbClient,
): Promise<boolean> {
  const { client, done } = await db(withClient)
  try {
    const result = await client.query(sql`
      INSERT INTO support_payments (
        user_id, kind, amount_cents, currency, status, refunded_cents, stripe_payment_intent_id,
        stripe_invoice_id, stripe_subscription_id, receipt_url, funding_goal_id, paid_at
      ) VALUES (
        ${payment.userId}, ${payment.kind}, ${payment.amountCents}, ${payment.currency},
        ${payment.status}, ${payment.refundedCents}, ${payment.stripePaymentIntentId},
        ${payment.stripeInvoiceId ?? null}, ${payment.stripeSubscriptionId ?? null},
        ${payment.receiptUrl ?? null}, ${payment.fundingGoalId ?? null}, ${payment.paidAt}
      )
      ON CONFLICT DO NOTHING
    `)
    return (result.rowCount ?? 0) > 0
  } finally {
    done()
  }
}

/** Who made a payment and what it went toward, for an update to the payment. */
export interface UpdatedSupportPayment {
  userId: SbUserId
  /** The dated funding goal the payment was made toward, if any. */
  fundingGoalId?: string
  /** The subscription the payment was a month of, if it was a monthly payment. */
  stripeSubscriptionId?: string
}

type DbUpdatedSupportPayment = Dbify<UpdatedSupportPayment>

function convertUpdatedPaymentFromDb(row: DbUpdatedSupportPayment): UpdatedSupportPayment {
  return {
    userId: row.user_id,
    fundingGoalId: row.funding_goal_id ?? undefined,
    stripeSubscriptionId: row.stripe_subscription_id ?? undefined,
  }
}

/**
 * Records a refund of the payment made through a payment intent. `refundedCents` is the total
 * refunded so far, and `fullyRefunded` whether that is all of it. Neither the refunded amount nor a
 * full refund is ever undone, so an older event processed after a newer one changes nothing. A
 * disputed payment stays disputed. Returns who made the payment and what it went toward, or
 * `undefined` if no payment has that payment intent.
 */
export async function applySupportPaymentRefund(
  {
    stripePaymentIntentId,
    refundedCents,
    fullyRefunded,
    receiptUrl,
  }: {
    stripePaymentIntentId: string
    refundedCents: number
    fullyRefunded: boolean
    receiptUrl?: string
  },
  withClient?: DbClient,
): Promise<UpdatedSupportPayment | undefined> {
  const { client, done } = await db(withClient)
  try {
    const result = await client.query<DbUpdatedSupportPayment>(sql`
      UPDATE support_payments
      SET
        refunded_cents = GREATEST(refunded_cents, ${refundedCents}),
        status = CASE
          WHEN status = 'disputed' THEN status
          WHEN status = 'refunded' OR ${fullyRefunded} THEN 'refunded'
          ELSE 'partiallyRefunded'
        END,
        receipt_url = COALESCE(receipt_url, ${receiptUrl ?? null}),
        updated_at = now()
      WHERE stripe_payment_intent_id = ${stripePaymentIntentId}
      RETURNING user_id, funding_goal_id, stripe_subscription_id
    `)
    return result.rows.length ? convertUpdatedPaymentFromDb(result.rows[0]) : undefined
  } finally {
    done()
  }
}

/**
 * Marks the payment made through a payment intent as disputed. Returns who made the payment and
 * what it went toward, or `undefined` if no payment has that payment intent.
 */
export async function markSupportPaymentDisputed(
  stripePaymentIntentId: string,
  withClient?: DbClient,
): Promise<UpdatedSupportPayment | undefined> {
  const { client, done } = await db(withClient)
  try {
    const result = await client.query<DbUpdatedSupportPayment>(sql`
      UPDATE support_payments
      SET status = 'disputed', updated_at = now()
      WHERE stripe_payment_intent_id = ${stripePaymentIntentId}
      RETURNING user_id, funding_goal_id, stripe_subscription_id
    `)
    return result.rows.length ? convertUpdatedPaymentFromDb(result.rows[0]) : undefined
  } finally {
    done()
  }
}

/** Returns a user's payments, newest first. */
export async function findSupportPayments(
  userId: SbUserId,
  limit: number,
  withClient?: DbClient,
): Promise<SupportPayment[]> {
  const { client, done } = await db(withClient)
  try {
    const result = await client.query<DbSupportPayment>(sql`
      SELECT *
      FROM support_payments
      WHERE user_id = ${userId}
      ORDER BY paid_at DESC, id DESC
      LIMIT ${limit}
    `)
    return result.rows.map(convertPaymentFromDb)
  } finally {
    done()
  }
}

export interface SupportSubscription {
  stripeSubscriptionId: string
  userId: SbUserId
  stripeStatus: SupportSubscriptionStatus
  amountCents: number
  currency: string
  currentPeriodEnd?: Date
  cancelAtPeriodEnd: boolean
  canceledAt?: Date
  endedAt?: Date
  createdAt: Date
  /** Set, along with the other card fields, when the subscription is paid with a card. */
  cardBrand?: string
  cardLast4?: string
  cardExpMonth?: number
  cardExpYear?: number
  /** When Stripe next retries the subscription's latest payment, if it failed. */
  retryAt?: Date
}

type DbSupportSubscription = Dbify<
  SupportSubscription & {
    updatedAt: Date
    /** The renewal invoice the user was last told had failed to be paid. */
    failureNotifiedInvoiceId?: string
  }
>

/** A user's ongoing subscription, with how many of its months were paid for. */
export interface LiveSupportSubscription extends SupportSubscription {
  /** How many of the subscription's payments are recorded as paid or partially refunded. */
  paidMonths: number
}

function convertSubscriptionFromDb(row: DbSupportSubscription): SupportSubscription {
  return {
    stripeSubscriptionId: row.stripe_subscription_id,
    userId: row.user_id,
    stripeStatus: row.stripe_status,
    amountCents: row.amount_cents,
    currency: row.currency,
    currentPeriodEnd: row.current_period_end ?? undefined,
    cancelAtPeriodEnd: row.cancel_at_period_end,
    canceledAt: row.canceled_at ?? undefined,
    endedAt: row.ended_at ?? undefined,
    createdAt: row.created_at,
    cardBrand: row.card_brand ?? undefined,
    cardLast4: row.card_last4 ?? undefined,
    cardExpMonth: row.card_exp_month ?? undefined,
    cardExpYear: row.card_exp_year ?? undefined,
    retryAt: row.retry_at ?? undefined,
  }
}

/**
 * Takes a lock on a subscription that is held until the transaction `withClient` belongs to ends,
 * so reading the subscription from Stripe and storing it can't interleave with another reader.
 */
export async function lockSupportSubscription(
  stripeSubscriptionId: string,
  withClient: DbClient,
): Promise<void> {
  await withClient.query(sql`
    SELECT pg_advisory_xact_lock(${SUPPORT_SUBSCRIPTION_LOCK}, hashtext(${stripeSubscriptionId}))
  `)
}

/** Stores a subscription's current state, replacing whatever was stored for it before. */
export async function upsertSupportSubscription(
  subscription: SupportSubscription,
  withClient?: DbClient,
): Promise<void> {
  const { client, done } = await db(withClient)
  try {
    await client.query(sql`
      INSERT INTO support_subscriptions (
        stripe_subscription_id, user_id, stripe_status, amount_cents, currency,
        current_period_end, cancel_at_period_end, canceled_at, ended_at, created_at, card_brand,
        card_last4, card_exp_month, card_exp_year, retry_at
      ) VALUES (
        ${subscription.stripeSubscriptionId}, ${subscription.userId}, ${subscription.stripeStatus},
        ${subscription.amountCents}, ${subscription.currency},
        ${subscription.currentPeriodEnd ?? null}, ${subscription.cancelAtPeriodEnd},
        ${subscription.canceledAt ?? null}, ${subscription.endedAt ?? null},
        ${subscription.createdAt}, ${subscription.cardBrand ?? null},
        ${subscription.cardLast4 ?? null}, ${subscription.cardExpMonth ?? null},
        ${subscription.cardExpYear ?? null}, ${subscription.retryAt ?? null}
      )
      ON CONFLICT (stripe_subscription_id) DO UPDATE SET
        stripe_status = EXCLUDED.stripe_status,
        amount_cents = EXCLUDED.amount_cents,
        currency = EXCLUDED.currency,
        current_period_end = EXCLUDED.current_period_end,
        cancel_at_period_end = EXCLUDED.cancel_at_period_end,
        canceled_at = EXCLUDED.canceled_at,
        ended_at = EXCLUDED.ended_at,
        card_brand = EXCLUDED.card_brand,
        card_last4 = EXCLUDED.card_last4,
        card_exp_month = EXCLUDED.card_exp_month,
        card_exp_year = EXCLUDED.card_exp_year,
        retry_at = EXCLUDED.retry_at,
        updated_at = now()
    `)
  } finally {
    done()
  }
}

/**
 * Records that the user is being told a subscription's renewal invoice failed to be paid. Returns
 * false if they were already told about that invoice, or the subscription isn't stored, in which
 * case they must not be told again. Run this in the same transaction as the notification is saved
 * in, so a failure whose notification is never saved is not recorded either.
 */
export async function claimSupportRenewalFailureNotification(
  stripeSubscriptionId: string,
  stripeInvoiceId: string,
  withClient: DbClient,
): Promise<boolean> {
  const result = await withClient.query(sql`
    UPDATE support_subscriptions
    SET failure_notified_invoice_id = ${stripeInvoiceId}
    WHERE stripe_subscription_id = ${stripeSubscriptionId}
      AND failure_notified_invoice_id IS DISTINCT FROM ${stripeInvoiceId}
    RETURNING stripe_subscription_id
  `)
  return (result.rowCount ?? 0) > 0
}

/**
 * Returns the user's newest subscription whose status is in `LIVE_SUPPORT_SUBSCRIPTION_STATUSES`,
 * if they have one.
 */
export async function findLiveSupportSubscription(
  userId: SbUserId,
  withClient?: DbClient,
): Promise<LiveSupportSubscription | undefined> {
  const { client, done } = await db(withClient)
  try {
    const result = await client.query<DbSupportSubscription & { paid_months: number }>(sql`
      SELECT s.*, (
        SELECT count(*)::int
        FROM support_payments p
        WHERE p.user_id = s.user_id
          AND p.stripe_subscription_id = s.stripe_subscription_id
          AND p.status IN ('paid', 'partiallyRefunded')
      ) AS paid_months
      FROM support_subscriptions s
      WHERE s.user_id = ${userId}
        AND s.stripe_status = ANY(${LIVE_SUPPORT_SUBSCRIPTION_STATUSES})
      ORDER BY s.created_at DESC
      LIMIT 1
    `)
    if (!result.rows.length) {
      return undefined
    }
    const row = result.rows[0]
    return { ...convertSubscriptionFromDb(row), paidMonths: row.paid_months }
  } finally {
    done()
  }
}

/**
 * Returns the subscriptions of accounts deleted for good that may still be charged: those with a
 * live status, and those that haven't ended yet but are set to end at the close of their period.
 */
export async function findChargeableSupportSubscriptionsOfDeletedAccounts(
  withClient?: DbClient,
): Promise<string[]> {
  const { client, done } = await db(withClient)
  try {
    const result = await client.query<{ stripe_subscription_id: string }>(sql`
      SELECT s.stripe_subscription_id
      FROM support_subscriptions s
      JOIN account_deletions ad ON ad.user_id = s.user_id
      WHERE ad.finalized_at IS NOT NULL
        AND (
          s.stripe_status = ANY(${LIVE_SUPPORT_SUBSCRIPTION_STATUSES})
          OR (
            s.cancel_at_period_end
            AND s.ended_at IS NULL
            AND s.stripe_status NOT IN ('canceled', 'incomplete_expired')
          )
        )
      ORDER BY s.created_at
    `)
    return result.rows.map(row => row.stripe_subscription_id)
  } finally {
    done()
  }
}

/** A subscription of a user, as far as whether it makes them a supporter goes. */
export interface SupporterSubscriptionInput {
  stripeStatus: SupportSubscriptionStatus
  currentPeriodEnd?: Date
  /** The status of the subscription's most recently paid payment, if it has made any. */
  latestPaymentStatus?: SupportPaymentStatus
}

/** A one-time payment of a user, as far as whether it makes them a supporter goes. */
export interface SupporterOneTimePaymentInput {
  status: SupportPaymentStatus
  paidAt: Date
}

export interface SupporterInputs {
  subscriptions: SupporterSubscriptionInput[]
  oneTimePayments: SupporterOneTimePaymentInput[]
}

/** Returns all of a user's subscriptions and one-time payments, to work out their supporter status. */
export async function findSupporterInputs(
  userId: SbUserId,
  withClient?: DbClient,
): Promise<SupporterInputs> {
  const { client, done } = await db(withClient)
  try {
    const subscriptions = await client.query<{
      stripe_status: SupportSubscriptionStatus
      current_period_end: Date | null
      latest_payment_status: SupportPaymentStatus | null
    }>(sql`
      SELECT s.stripe_status, s.current_period_end, latest.status AS latest_payment_status
      FROM support_subscriptions s
      LEFT JOIN LATERAL (
        SELECT p.status
        FROM support_payments p
        WHERE p.user_id = s.user_id
          AND p.stripe_subscription_id = s.stripe_subscription_id
        ORDER BY p.paid_at DESC, p.id DESC
        LIMIT 1
      ) latest ON true
      WHERE s.user_id = ${userId}
    `)
    const oneTimePayments = await client.query<{ status: SupportPaymentStatus; paid_at: Date }>(sql`
      SELECT status, paid_at
      FROM support_payments
      WHERE user_id = ${userId}
        AND kind = 'oneTime'
    `)

    return {
      subscriptions: subscriptions.rows.map(row => ({
        stripeStatus: row.stripe_status,
        currentPeriodEnd: row.current_period_end ?? undefined,
        latestPaymentStatus: row.latest_payment_status ?? undefined,
      })),
      oneTimePayments: oneTimePayments.rows.map(row => ({
        status: row.status,
        paidAt: row.paid_at,
      })),
    }
  } finally {
    done()
  }
}

/**
 * The payments made toward one dated funding goal that share a status, added up. How many and how
 * much of them count toward the goal depends on the status.
 */
export interface FundingGoalPaymentGroup {
  fundingGoalId: string
  status: SupportPaymentStatus
  payments: number
  /** The total of the payments' amounts minus what was refunded of them, in cents. */
  netCents: number
}

/** Returns the payments made toward each of `fundingGoalIds`, added up per goal and status. */
export async function findFundingGoalPaymentGroups(
  fundingGoalIds: ReadonlyArray<string>,
  withClient?: DbClient,
): Promise<FundingGoalPaymentGroup[]> {
  if (!fundingGoalIds.length) {
    return []
  }

  const { client, done } = await db(withClient)
  try {
    const result = await client.query<{
      funding_goal_id: string
      status: SupportPaymentStatus
      payments: number
      net_cents: string
    }>(sql`
      SELECT funding_goal_id, status, count(*)::int AS payments,
        sum(amount_cents - refunded_cents) AS net_cents
      FROM support_payments
      WHERE funding_goal_id = ANY(${fundingGoalIds})
      GROUP BY funding_goal_id, status
    `)
    return result.rows.map(row => ({
      fundingGoalId: row.funding_goal_id,
      status: row.status,
      payments: row.payments,
      netCents: Number(row.net_cents),
    }))
  } finally {
    done()
  }
}

/** A subscription, as far as whether and how much it adds to the monthly funding goal. */
export interface MonthlyGoalSubscriptionInput extends SupporterSubscriptionInput {
  /**
   * What the subscription's latest payment was worth after refunds, in cents. Unset if it has no
   * payment.
   */
  latestPaymentNetCents?: number
}

type DbMonthlyGoalSubscriptionInput = Dbify<MonthlyGoalSubscriptionInput>

function convertMonthlyGoalInputFromDb(
  row: DbMonthlyGoalSubscriptionInput,
): MonthlyGoalSubscriptionInput {
  return {
    stripeStatus: row.stripe_status,
    currentPeriodEnd: row.current_period_end ?? undefined,
    latestPaymentStatus: row.latest_payment_status ?? undefined,
    latestPaymentNetCents:
      row.latest_payment_net_cents !== null ? Number(row.latest_payment_net_cents) : undefined,
  }
}

/**
 * Returns every subscription that may count toward the monthly funding goal: those Stripe has as
 * `active`, since no other subscription counts. Each carries what its latest payment was worth, not
 * the subscription's current price, since the price can change without anything being paid.
 */
export async function findActiveMonthlyGoalSubscriptions(
  withClient?: DbClient,
): Promise<MonthlyGoalSubscriptionInput[]> {
  const { client, done } = await db(withClient)
  try {
    const result = await client.query<DbMonthlyGoalSubscriptionInput>(sql`
      SELECT s.stripe_status, s.current_period_end,
        latest.status AS latest_payment_status,
        latest.net_cents AS latest_payment_net_cents
      FROM support_subscriptions s
      LEFT JOIN LATERAL (
        SELECT p.status, p.amount_cents - p.refunded_cents AS net_cents
        FROM support_payments p
        WHERE p.user_id = s.user_id
          AND p.stripe_subscription_id = s.stripe_subscription_id
        ORDER BY p.paid_at DESC, p.id DESC
        LIMIT 1
      ) latest ON true
      WHERE s.stripe_status = 'active'
    `)
    return result.rows.map(convertMonthlyGoalInputFromDb)
  } finally {
    done()
  }
}

/**
 * Whether any payment was made toward a funding goal, whatever its status: refunded and disputed
 * payments still reference the goal.
 */
export async function hasFundingGoalPayments(
  fundingGoalId: string,
  withClient?: DbClient,
): Promise<boolean> {
  const { client, done } = await db(withClient)
  try {
    const result = await client.query<{ has_payments: boolean }>(sql`
      SELECT EXISTS (
        SELECT 1 FROM support_payments WHERE funding_goal_id = ${fundingGoalId}
      ) AS has_payments
    `)
    return result.rows[0].has_payments
  } finally {
    done()
  }
}
