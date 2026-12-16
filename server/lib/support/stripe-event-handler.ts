import Stripe from 'stripe'
import { NotificationType } from '../../../common/notifications'
import { SupportPaymentStatus, SupportSubscriptionStatus } from '../../../common/support/support'
import { SbUserId } from '../../../common/users/sb-user-id'
import { DbClient } from '../db'
import transact from '../db/transaction'
import log from '../logging/logger'
import NotificationService from '../notifications/notification-service'
import { UserService } from '../users/user-service'
import { findFundingGoal } from './funding-goal-models'
import { fundingGoalIdForPayment, monthlyGoalShareChanged } from './funding-goal-rules'
import {
  applySupportPaymentRefund,
  findMonthlyGoalSubscription,
  findUserIdForStripeCustomer,
  insertSupportPayment,
  lockSupportSubscription,
  markStripeEventProcessed,
  markSupportPaymentDisputed,
  UpdatedSupportPayment,
  upsertSupportSubscription,
} from './support-models'
import { refreshCachedSupporter, updateSupporterUntil } from './supporter-status'

/** Sends the funding goals visitors see to the clients following them. Never throws. */
export interface FundingGoalsPublisher {
  publishVisibleGoals(): Promise<void>
}

/** What an event changed besides the support tables, to act on once its transaction commits. */
interface EventEffects {
  /** Whether how much a shown funding goal has raised may have changed. */
  fundingGoalsChanged: boolean
}

/** The Stripe event types that affect support payments. Every other type is acknowledged unread. */
const HANDLED_EVENT_TYPES: ReadonlySet<Stripe.Event.Type> = new Set<Stripe.Event.Type>([
  'checkout.session.completed',
  'checkout.session.async_payment_succeeded',
  'invoice.paid',
  'invoice.payment_failed',
  'customer.subscription.created',
  'customer.subscription.updated',
  'customer.subscription.deleted',
  'charge.refunded',
  'charge.dispute.created',
])

function idOf(value: string | { id: string } | null | undefined): string | undefined {
  return typeof value === 'string' ? value : value?.id
}

function toDate(epochSeconds: number): Date {
  return new Date(epochSeconds * 1000)
}

/**
 * Applies a verified Stripe event to the support tables. The event is marked processed in the same
 * transaction as its effects, and an event that was processed before is skipped, so Stripe's
 * repeated deliveries change nothing.
 *
 * Events that can't be tied to a user (a customer or payment this server didn't create) are logged
 * and marked processed, since retrying won't make them resolvable. Database and Stripe API errors
 * are thrown, so the webhook fails and Stripe delivers the event again later.
 *
 * Every change to a user's payments or subscriptions also updates when their Supporter badge runs
 * out, in the same transaction. A change that can alter what a funding goal has raised publishes the
 * funding goals once the transaction commits.
 */
export async function handleStripeEvent(
  stripe: Stripe,
  event: Stripe.Event,
  notificationService: NotificationService,
  userService: UserService,
  fundingGoalsPublisher: FundingGoalsPublisher,
): Promise<void> {
  if (!HANDLED_EVENT_TYPES.has(event.type)) {
    return
  }

  // Things to tell users' clients about, and cached users to refresh, once the transaction commits.
  // None of it happens for an event whose transaction rolls back, since its writes didn't happen.
  const afterCommit: Array<() => void | Promise<void>> = []
  const refreshSupporterAfterCommit = (userId: SbUserId | undefined) => {
    if (userId !== undefined) {
      afterCommit.push(() => refreshCachedSupporter(userService, userId))
    }
  }
  const effects: EventEffects = { fundingGoalsChanged: false }

  // Stripe is called while the transaction is open: the event id's row lock keeps a concurrent
  // delivery of the same event from calling Stripe and writing too, and subscription events need
  // their Stripe read and their write to happen under one lock (see `syncSubscription`).
  await transact(async client => {
    if (!(await markStripeEventProcessed(event.id, event.type, client))) {
      log.info({ eventId: event.id, eventType: event.type }, 'skipping processed Stripe event')
      return
    }

    switch (event.type) {
      case 'checkout.session.completed':
      case 'checkout.session.async_payment_succeeded':
        refreshSupporterAfterCommit(await handleCheckoutSessionPaid(stripe, event, client, effects))
        break
      case 'invoice.paid':
        refreshSupporterAfterCommit(await handleInvoicePaid(stripe, event, client, effects))
        break
      case 'invoice.payment_failed':
        refreshSupporterAfterCommit(
          await handleInvoicePaymentFailed(
            stripe,
            event,
            client,
            notificationService,
            afterCommit,
            effects,
          ),
        )
        break
      case 'customer.subscription.created':
      case 'customer.subscription.updated':
      case 'customer.subscription.deleted':
        refreshSupporterAfterCommit(
          await syncSubscriptionWithEffects(stripe, event.data.object.id, client, effects),
        )
        break
      case 'charge.refunded':
        refreshSupporterAfterCommit(await handleChargeRefunded(event, client, effects))
        break
      case 'charge.dispute.created':
        refreshSupporterAfterCommit(await handleDisputeCreated(event, client, effects))
        break
    }
  })

  if (effects.fundingGoalsChanged) {
    afterCommit.push(() => fundingGoalsPublisher.publishVisibleGoals())
  }

  for (const fn of afterCommit) {
    await fn()
  }
}

/**
 * Updates when the user's Supporter badge runs out after their payments or subscriptions changed in
 * the transaction `client` belongs to. Returns the user if that changed, so their cached info can
 * be refreshed after the transaction commits.
 */
async function updateSupporter(userId: SbUserId, client: DbClient): Promise<SbUserId | undefined> {
  return (await updateSupporterUntil(userId, client)) ? userId : undefined
}

async function findUserForCustomer(
  customer: string | { id: string } | null,
  context: { eventId?: string; objectId: string },
  client: DbClient,
): Promise<SbUserId | undefined> {
  const customerId = idOf(customer)
  const userId = customerId ? await findUserIdForStripeCustomer(customerId, client) : undefined
  if (userId === undefined) {
    log.warn({ ...context, customerId }, 'ignoring Stripe object for an unknown customer')
  }
  return userId
}

interface PaymentIntentCharge {
  receiptUrl?: string
  /** When the charge was made, in epoch seconds. */
  created?: number
  /** The payment's status as of this read: a refund or dispute may already have happened. */
  status: SupportPaymentStatus
  refundedCents: number
}

/**
 * Reads the charge that completed a payment intent. Its refund and dispute state is part of the
 * result because Stripe doesn't deliver events in order: a `charge.refunded` or
 * `charge.dispute.created` handled before the payment is recorded finds nothing to update.
 */
async function getPaymentIntentCharge(
  stripe: Stripe,
  paymentIntentId: string,
): Promise<PaymentIntentCharge> {
  const paymentIntent = await stripe.paymentIntents.retrieve(paymentIntentId, {
    expand: ['latest_charge'],
  })
  const charge = paymentIntent.latest_charge
  if (!charge || typeof charge === 'string') {
    return { status: 'paid', refundedCents: 0 }
  }

  const refundedCents = charge.amount_refunded ?? 0
  let status: SupportPaymentStatus = 'paid'
  if (charge.disputed) {
    status = 'disputed'
  } else if (charge.refunded) {
    status = 'refunded'
  } else if (refundedCents > 0) {
    status = 'partiallyRefunded'
  }
  return {
    receiptUrl: charge.receipt_url ?? undefined,
    created: charge.created,
    status,
    refundedCents,
  }
}

/** Returns the user whose supporter status changed, if it did. */
async function handleCheckoutSessionPaid(
  stripe: Stripe,
  event: Stripe.CheckoutSessionCompletedEvent | Stripe.CheckoutSessionAsyncPaymentSucceededEvent,
  client: DbClient,
  effects: EventEffects,
): Promise<SbUserId | undefined> {
  const session = event.data.object

  if (session.mode === 'subscription') {
    // The subscription's payments arrive as `invoice.paid` events. Storing the subscription here as
    // well shows it to the user without waiting on the subscription's own events.
    const subscriptionId = idOf(session.subscription)
    return subscriptionId
      ? await syncSubscriptionWithEffects(stripe, subscriptionId, client, effects)
      : undefined
  }

  if (session.mode !== 'payment') {
    return undefined
  }
  if (session.payment_status !== 'paid') {
    // A payment method that settles later; `checkout.session.async_payment_succeeded` follows
    return undefined
  }

  const paymentIntentId = idOf(session.payment_intent)
  if (!paymentIntentId || !session.amount_total || !session.currency) {
    log.warn({ eventId: event.id, sessionId: session.id }, 'paid Checkout Session has no payment')
    return undefined
  }
  const userId = await findUserForCustomer(
    session.customer,
    { eventId: event.id, objectId: session.id },
    client,
  )
  if (userId === undefined) {
    return undefined
  }

  const charge = await getPaymentIntentCharge(stripe, paymentIntentId)
  const paidAt = toDate(charge.created ?? event.created)

  // The goal the checkout was started for may have ended (or been deleted, if it hadn't started)
  // by the time the payment went through. The payment is then ordinary support, and is still
  // recorded.
  const requestedGoalId = session.metadata?.fundingGoalId
  const fundingGoalId = requestedGoalId
    ? fundingGoalIdForPayment(await findFundingGoal(requestedGoalId, client), paidAt)
    : undefined
  if (requestedGoalId && !fundingGoalId) {
    log.info(
      { eventId: event.id, sessionId: session.id, fundingGoalId: requestedGoalId },
      'recording a payment without the funding goal it was started for, which was not running',
    )
  }

  const inserted = await insertSupportPayment(
    {
      userId,
      kind: 'oneTime',
      amountCents: session.amount_total,
      currency: session.currency,
      status: charge.status,
      refundedCents: charge.refundedCents,
      stripePaymentIntentId: paymentIntentId,
      receiptUrl: charge.receiptUrl,
      fundingGoalId,
      paidAt,
    },
    client,
  )
  if (inserted && fundingGoalId) {
    effects.fundingGoalsChanged = true
  }
  return await updateSupporter(userId, client)
}

/** Returns the user whose supporter status changed, if it did. */
async function handleInvoicePaid(
  stripe: Stripe,
  event: Stripe.InvoicePaidEvent,
  client: DbClient,
  effects: EventEffects,
): Promise<SbUserId | undefined> {
  const invoice = event.data.object
  const subscriptionId = idOf(invoice.parent?.subscription_details?.subscription)
  if (!subscriptionId) {
    // Only subscriptions produce invoices for support payments
    return undefined
  }
  if (invoice.amount_paid <= 0) {
    // Nothing was charged (e.g. the whole amount came from a credit), so there is no payment
    return undefined
  }

  const userId = await findUserForCustomer(
    invoice.customer,
    { eventId: event.id, objectId: invoice.id },
    client,
  )
  if (userId === undefined) {
    return undefined
  }

  // Invoices carry their payments only when asked to expand them, so they're listed separately
  const invoicePayments = await stripe.invoicePayments.list({
    invoice: invoice.id,
    status: 'paid',
  })
  const paymentIntentId = invoicePayments.data
    .map(p => (p.payment.type === 'payment_intent' ? idOf(p.payment.payment_intent) : undefined))
    .find(id => id !== undefined)
  if (!paymentIntentId) {
    log.warn(
      { eventId: event.id, invoiceId: invoice.id },
      'paid support invoice has no payment intent',
    )
    return undefined
  }

  const charge = await getPaymentIntentCharge(stripe, paymentIntentId)
  // A new month's payment changes what the subscription adds to the monthly goal only when it
  // changes whether the subscription counts, e.g. the first payment of a new subscription
  const monthlyGoalBefore = await findMonthlyGoalSubscription(subscriptionId, client)
  const inserted = await insertSupportPayment(
    {
      userId,
      kind: 'monthly',
      amountCents: invoice.amount_paid,
      currency: invoice.currency,
      status: charge.status,
      refundedCents: charge.refundedCents,
      stripePaymentIntentId: paymentIntentId,
      stripeInvoiceId: invoice.id,
      stripeSubscriptionId: subscriptionId,
      receiptUrl: charge.receiptUrl ?? invoice.hosted_invoice_url ?? undefined,
      paidAt: toDate(invoice.status_transitions.paid_at ?? charge.created ?? event.created),
    },
    client,
  )
  if (
    inserted &&
    monthlyGoalShareChanged(
      monthlyGoalBefore,
      await findMonthlyGoalSubscription(subscriptionId, client),
    )
  ) {
    effects.fundingGoalsChanged = true
  }
  return await updateSupporter(userId, client)
}

/** Returns the user whose supporter status changed, if it did. */
async function handleInvoicePaymentFailed(
  stripe: Stripe,
  event: Stripe.InvoicePaymentFailedEvent,
  client: DbClient,
  notificationService: NotificationService,
  afterCommit: Array<() => void | Promise<void>>,
  effects: EventEffects,
): Promise<SbUserId | undefined> {
  const invoice = event.data.object
  const subscriptionId = idOf(invoice.parent?.subscription_details?.subscription)
  if (!subscriptionId) {
    return undefined
  }

  // Each failed attempt moves the subscription's next retry
  const supporterChanged = await syncSubscriptionWithEffects(
    stripe,
    subscriptionId,
    client,
    effects,
  )

  // A failed first payment happens while the user is in checkout, which tells them itself. A
  // renewal is retried several times, and only its first failure is worth telling the user about.
  if (invoice.billing_reason !== 'subscription_cycle' || invoice.attempt_count !== 1) {
    return supporterChanged
  }
  const userId = await findUserForCustomer(
    invoice.customer,
    { eventId: event.id, objectId: invoice.id },
    client,
  )
  if (userId === undefined) {
    return supporterChanged
  }

  const notification = await notificationService.saveNotification(
    {
      userId,
      data: {
        type: NotificationType.SupportRenewalFailed,
        amountCents: invoice.amount_due,
        retryAt: invoice.next_payment_attempt ? invoice.next_payment_attempt * 1000 : undefined,
      },
    },
    client,
  )
  afterCommit.push(() => notificationService.publishAdded(notification))
  return supporterChanged
}

/**
 * Stores a subscription's current state as read from Stripe.
 *
 * Stripe doesn't deliver subscription events in order, so the subscription in an event may be
 * older than one already stored. Reading the subscription fresh instead always yields its latest
 * state, and reading and storing under a per-subscription lock makes the last writer also the
 * last reader, so an older read can never overwrite a newer one.
 *
 * Also updates when the subscription's user's Supporter badge runs out, which locks the user's row
 * until the transaction ends: nothing slow may happen after this in the same transaction. Returns
 * the user if that changed, so their cached info can be refreshed after the transaction commits,
 * and whether the change altered what the subscription adds to the monthly funding goal, so the
 * funding goals can be published after the transaction commits.
 */
export async function syncSubscription(
  stripe: Stripe,
  subscriptionId: string,
  client: DbClient,
): Promise<SubscriptionSyncResult> {
  await lockSupportSubscription(subscriptionId, client)
  let subscription: Stripe.Subscription
  try {
    subscription = await stripe.subscriptions.retrieve(subscriptionId, {
      expand: ['default_payment_method', 'latest_invoice'],
    })
  } catch (err) {
    if (err instanceof Stripe.errors.StripeError && err.statusCode === 404) {
      log.warn({ subscriptionId }, 'ignoring event for a subscription Stripe no longer has')
      return { monthlyGoalChanged: false }
    }
    throw err
  }

  const userId = await findUserForCustomer(
    subscription.customer,
    { objectId: subscription.id },
    client,
  )
  if (userId === undefined) {
    return { monthlyGoalChanged: false }
  }

  const items = subscription.items.data
  const amountCents = items.reduce(
    (sum, item) => sum + (item.price.unit_amount ?? 0) * (item.quantity ?? 1),
    0,
  )
  const currentPeriodEnd = items.length
    ? Math.max(...items.map(item => item.current_period_end))
    : undefined

  const paymentMethod = subscription.default_payment_method
  const card =
    paymentMethod && typeof paymentMethod !== 'string' && paymentMethod.type === 'card'
      ? paymentMethod.card
      : undefined

  // An open invoice that has been attempted is a failed payment that Stripe may still retry
  const latestInvoice = subscription.latest_invoice
  const retryAt =
    latestInvoice &&
    typeof latestInvoice !== 'string' &&
    latestInvoice.status === 'open' &&
    latestInvoice.attempt_count > 0 &&
    latestInvoice.next_payment_attempt
      ? toDate(latestInvoice.next_payment_attempt)
      : undefined

  const monthlyGoalBefore = await findMonthlyGoalSubscription(subscription.id, client)
  await upsertSupportSubscription(
    {
      stripeSubscriptionId: subscription.id,
      userId,
      stripeStatus: subscription.status as SupportSubscriptionStatus,
      amountCents,
      currency: subscription.currency,
      currentPeriodEnd: currentPeriodEnd !== undefined ? toDate(currentPeriodEnd) : undefined,
      cancelAtPeriodEnd: subscription.cancel_at_period_end,
      canceledAt: subscription.canceled_at ? toDate(subscription.canceled_at) : undefined,
      endedAt: subscription.ended_at ? toDate(subscription.ended_at) : undefined,
      createdAt: toDate(subscription.created),
      cardBrand: card?.brand,
      cardLast4: card?.last4,
      cardExpMonth: card?.exp_month,
      cardExpYear: card?.exp_year,
      retryAt,
    },
    client,
  )
  const monthlyGoalChanged = monthlyGoalShareChanged(
    monthlyGoalBefore,
    await findMonthlyGoalSubscription(subscription.id, client),
  )
  return { supporterChanged: await updateSupporter(userId, client), monthlyGoalChanged }
}

export interface SubscriptionSyncResult {
  /** The subscription's user, if when their Supporter badge runs out changed. */
  supporterChanged?: SbUserId
  /** Whether what the subscription adds to the monthly funding goal changed. */
  monthlyGoalChanged: boolean
}

/** Runs `syncSubscription` for an event, noting a change to the monthly goal in `effects`. */
async function syncSubscriptionWithEffects(
  stripe: Stripe,
  subscriptionId: string,
  client: DbClient,
  effects: EventEffects,
): Promise<SbUserId | undefined> {
  const { supporterChanged, monthlyGoalChanged } = await syncSubscription(
    stripe,
    subscriptionId,
    client,
  )
  if (monthlyGoalChanged) {
    effects.fundingGoalsChanged = true
  }
  return supporterChanged
}

/**
 * Notes in `effects` whether a refund or dispute of `payment` may change what a funding goal has
 * raised: it was made toward a dated goal, or it was a month of a subscription, whose latest
 * payment no longer counting stops it counting toward the monthly goal.
 */
function noteFundingGoalPaymentChange(payment: UpdatedSupportPayment, effects: EventEffects) {
  if (payment.fundingGoalId !== undefined || payment.stripeSubscriptionId !== undefined) {
    effects.fundingGoalsChanged = true
  }
}

/** Returns the user whose supporter status changed, if it did. */
async function handleChargeRefunded(
  event: Stripe.ChargeRefundedEvent,
  client: DbClient,
  effects: EventEffects,
): Promise<SbUserId | undefined> {
  const charge = event.data.object
  const paymentIntentId = idOf(charge.payment_intent)
  if (!paymentIntentId || charge.amount_refunded <= 0) {
    return undefined
  }

  const payment = await applySupportPaymentRefund(
    {
      stripePaymentIntentId: paymentIntentId,
      refundedCents: charge.amount_refunded,
      fullyRefunded: charge.refunded,
      receiptUrl: charge.receipt_url ?? undefined,
    },
    client,
  )
  if (payment === undefined) {
    log.warn(
      { eventId: event.id, chargeId: charge.id, paymentIntentId },
      'ignoring refund of an unknown support payment',
    )
    return undefined
  }
  noteFundingGoalPaymentChange(payment, effects)
  return await updateSupporter(payment.userId, client)
}

/** Returns the user whose supporter status changed, if it did. */
async function handleDisputeCreated(
  event: Stripe.ChargeDisputeCreatedEvent,
  client: DbClient,
  effects: EventEffects,
): Promise<SbUserId | undefined> {
  const dispute = event.data.object
  const paymentIntentId = idOf(dispute.payment_intent)
  const payment = paymentIntentId
    ? await markSupportPaymentDisputed(paymentIntentId, client)
    : undefined
  if (payment === undefined) {
    log.warn(
      { eventId: event.id, disputeId: dispute.id, paymentIntentId },
      'ignoring dispute of an unknown support payment',
    )
    return undefined
  }
  noteFundingGoalPaymentChange(payment, effects)
  return await updateSupporter(payment.userId, client)
}
