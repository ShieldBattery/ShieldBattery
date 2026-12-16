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
  paidAt: Date
}

/**
 * Adds a payment to the ledger. Does nothing if its payment intent or invoice is already recorded.
 */
export async function insertSupportPayment(
  payment: NewSupportPayment,
  withClient?: DbClient,
): Promise<void> {
  const { client, done } = await db(withClient)
  try {
    await client.query(sql`
      INSERT INTO support_payments (
        user_id, kind, amount_cents, currency, status, refunded_cents, stripe_payment_intent_id,
        stripe_invoice_id, stripe_subscription_id, receipt_url, paid_at
      ) VALUES (
        ${payment.userId}, ${payment.kind}, ${payment.amountCents}, ${payment.currency},
        ${payment.status}, ${payment.refundedCents}, ${payment.stripePaymentIntentId},
        ${payment.stripeInvoiceId ?? null}, ${payment.stripeSubscriptionId ?? null},
        ${payment.receiptUrl ?? null}, ${payment.paidAt}
      )
      ON CONFLICT DO NOTHING
    `)
  } finally {
    done()
  }
}

/**
 * Records a refund of the payment made through a payment intent. `refundedCents` is the total
 * refunded so far, and `fullyRefunded` whether that is all of it. Neither the refunded amount nor a
 * full refund is ever undone, so an older event processed after a newer one changes nothing. A
 * disputed payment stays disputed. Returns false if no payment has that payment intent.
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
): Promise<boolean> {
  const { client, done } = await db(withClient)
  try {
    const result = await client.query(sql`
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
    `)
    return (result.rowCount ?? 0) > 0
  } finally {
    done()
  }
}

/**
 * Marks the payment made through a payment intent as disputed. Returns false if no payment has
 * that payment intent.
 */
export async function markSupportPaymentDisputed(
  stripePaymentIntentId: string,
  withClient?: DbClient,
): Promise<boolean> {
  const { client, done } = await db(withClient)
  try {
    const result = await client.query(sql`
      UPDATE support_payments
      SET status = 'disputed', updated_at = now()
      WHERE stripe_payment_intent_id = ${stripePaymentIntentId}
    `)
    return (result.rowCount ?? 0) > 0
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
}

type DbSupportSubscription = Dbify<SupportSubscription & { updatedAt: Date }>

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
        current_period_end, cancel_at_period_end, canceled_at, ended_at, created_at
      ) VALUES (
        ${subscription.stripeSubscriptionId}, ${subscription.userId}, ${subscription.stripeStatus},
        ${subscription.amountCents}, ${subscription.currency},
        ${subscription.currentPeriodEnd ?? null}, ${subscription.cancelAtPeriodEnd},
        ${subscription.canceledAt ?? null}, ${subscription.endedAt ?? null},
        ${subscription.createdAt}
      )
      ON CONFLICT (stripe_subscription_id) DO UPDATE SET
        stripe_status = EXCLUDED.stripe_status,
        amount_cents = EXCLUDED.amount_cents,
        currency = EXCLUDED.currency,
        current_period_end = EXCLUDED.current_period_end,
        cancel_at_period_end = EXCLUDED.cancel_at_period_end,
        canceled_at = EXCLUDED.canceled_at,
        ended_at = EXCLUDED.ended_at,
        updated_at = now()
    `)
  } finally {
    done()
  }
}

/**
 * Returns the user's newest subscription whose status is in `LIVE_SUPPORT_SUBSCRIPTION_STATUSES`,
 * if they have one.
 */
export async function findLiveSupportSubscription(
  userId: SbUserId,
  withClient?: DbClient,
): Promise<SupportSubscription | undefined> {
  const { client, done } = await db(withClient)
  try {
    const result = await client.query<DbSupportSubscription>(sql`
      SELECT *
      FROM support_subscriptions
      WHERE user_id = ${userId}
        AND stripe_status = ANY(${LIVE_SUPPORT_SUBSCRIPTION_STATUSES})
      ORDER BY created_at DESC
      LIMIT 1
    `)
    return result.rows.length ? convertSubscriptionFromDb(result.rows[0]) : undefined
  } finally {
    done()
  }
}
