// Stripe's API objects and parameters are snake_case.
/* eslint-disable eslint-core/camelcase */
import Stripe from 'stripe'
import { singleton } from 'tsyringe'
import {
  CreateSupportCardSetupResponse,
  CreateSupportCheckoutSessionResponse,
  GetSupportStatusResponse,
  LIVE_SUPPORT_SUBSCRIPTION_STATUSES,
  SaveSupportCardResponse,
  SUPPORT_CURRENCY,
  SUPPORT_STATUS_PAYMENTS_LIMIT,
  SupportErrorCode,
  SupportKind,
  SupportPaymentJson,
  SupportSubscriptionJson,
} from '../../../common/support/support'
import { SbUserId } from '../../../common/users/sb-user-id'
import transact from '../db/transaction'
import { CodedError } from '../errors/coded-error'
import log from '../logging/logger'
import { RedisSubscriber } from '../redis/redis'
import { findSelfById, findUserSupporterUntil } from '../users/user-model'
import { UserService } from '../users/user-service'
import { findFundingGoal } from './funding-goal-models'
import { isRunningAt } from './funding-goal-rules'
import { FundingGoalService } from './funding-goal-service'
import { StripeClient, StripeSupportConfig } from './stripe-client'
import { syncSubscription } from './stripe-event-handler'
import {
  findLiveSupportSubscription,
  findStripeCustomerId,
  findSupportPayments,
  LiveSupportSubscription,
  markStripeCustomerEmailRemoved,
  saveStripeCustomerId,
  SupportPayment,
} from './support-models'
import { refreshCachedSupporter } from './supporter-status'

export class SupportServiceError extends CodedError<SupportErrorCode> {}

/**
 * The id of the product support payments are made for when `SB_STRIPE_SUPPORT_PRODUCT_ID` isn't
 * set. The product is created under this id the first time it's needed. Test and live mode have
 * separate products, so each gets its own.
 */
export const DEFAULT_SUPPORT_PRODUCT_ID = 'shieldbattery_supporter'
const SUPPORT_PRODUCT_NAME = 'ShieldBattery Supporter'

function toSubscriptionJson(subscription: LiveSupportSubscription): SupportSubscriptionJson {
  const { cardBrand, cardLast4, cardExpMonth, cardExpYear } = subscription
  return {
    amountCents: subscription.amountCents,
    currency: subscription.currency,
    status: subscription.stripeStatus,
    currentPeriodEnd: subscription.currentPeriodEnd
      ? Number(subscription.currentPeriodEnd)
      : undefined,
    cancelAtPeriodEnd: subscription.cancelAtPeriodEnd,
    startedAt: Number(subscription.createdAt),
    paidMonths: subscription.paidMonths,
    card:
      cardBrand && cardLast4 && cardExpMonth && cardExpYear
        ? { brand: cardBrand, last4: cardLast4, expMonth: cardExpMonth, expYear: cardExpYear }
        : undefined,
    retryAt: subscription.retryAt ? Number(subscription.retryAt) : undefined,
  }
}

function toPaymentJson(payment: SupportPayment): SupportPaymentJson {
  return {
    id: payment.id,
    kind: payment.kind,
    amountCents: payment.amountCents,
    currency: payment.currency,
    status: payment.status,
    refundedCents: payment.refundedCents,
    paidAt: Number(payment.paidAt),
    receiptUrl: payment.receiptUrl,
    fundingGoalId: payment.fundingGoalId,
  }
}

function isStripeNotFound(err: unknown): boolean {
  return err instanceof Stripe.errors.StripeError && err.statusCode === 404
}

/** Whether paying an invoice failed because of the card, rather than the request or Stripe. */
function isCardPaymentFailure(err: unknown): boolean {
  return err instanceof Stripe.errors.StripeCardError
}

/** Whether paying an invoice is waiting on the user to authenticate it, e.g. with 3D Secure. */
function isPaymentActionRequired(err: unknown): boolean {
  return (
    err instanceof Stripe.errors.StripeError &&
    err.code === 'invoice_payment_intent_requires_action'
  )
}

function noSubscriptionError() {
  return new SupportServiceError(
    SupportErrorCode.NoSubscription,
    'You have no monthly subscription',
  )
}

function invalidCardSetupError() {
  return new SupportServiceError(SupportErrorCode.InvalidCardSetup, 'The card setup is not valid')
}

function fundingGoalNotAvailableError() {
  return new SupportServiceError(
    SupportErrorCode.FundingGoalNotAvailable,
    'That funding goal is not running',
  )
}

@singleton()
export class SupportService {
  private productIdPromise: Promise<string> | undefined

  constructor(
    private stripeClient: StripeClient,
    private userService: UserService,
    private fundingGoalService: FundingGoalService,
    redisSubscriber: RedisSubscriber,
  ) {
    // Email changes are written by server-rs, which publishes them here once they're committed
    redisSubscriber
      .subscribe('user', message => {
        if (message.type === 'emailChanged') {
          this.syncCustomerEmail(message.data.userId).catch(err => {
            log.error(
              { err, userId: message.data.userId },
              'failed to sync a support customer email',
            )
          })
        }
      })
      .catch(err => {
        log.error({ err }, 'failed to subscribe to Redis user messages')
      })
  }

  private requireConfig(): StripeSupportConfig {
    const config = this.stripeClient.config
    if (!config) {
      throw new SupportServiceError(
        SupportErrorCode.NotConfigured,
        'Support payments are not available',
      )
    }
    return config
  }

  async getStatus(userId: SbUserId): Promise<GetSupportStatusResponse> {
    const config = this.stripeClient.config
    const [subscription, payments, supporterUntil] = await Promise.all([
      findLiveSupportSubscription(userId),
      findSupportPayments(userId, SUPPORT_STATUS_PAYMENTS_LIMIT),
      findUserSupporterUntil(userId),
    ])

    return {
      enabled: !!config,
      publishableKey: config?.publishableKey,
      subscription: subscription ? toSubscriptionJson(subscription) : undefined,
      payments: payments.map(toPaymentJson),
      supporterUntil:
        supporterUntil && Number(supporterUntil) > Date.now() ? Number(supporterUntil) : undefined,
    }
  }

  /**
   * Starts a Stripe Checkout Session for the user to pay `amountCents` once or every month. The
   * amount must already be validated against the bounds for `kind`. A one-time payment can be made
   * toward a running dated funding goal, `fundingGoalId`.
   */
  async createCheckoutSession(
    userId: SbUserId,
    kind: SupportKind,
    amountCents: number,
    fundingGoalId?: string,
  ): Promise<CreateSupportCheckoutSessionResponse> {
    const config = this.requireConfig()

    if (fundingGoalId !== undefined) {
      if (kind !== 'oneTime') {
        throw fundingGoalNotAvailableError()
      }
      const goal = await findFundingGoal(fundingGoalId)
      if (!goal || goal.kind !== 'dated' || !isRunningAt(goal, new Date())) {
        throw fundingGoalNotAvailableError()
      }
    }

    if (kind === 'monthly' && (await findLiveSupportSubscription(userId))) {
      throw new SupportServiceError(
        SupportErrorCode.AlreadySubscribed,
        'You already have a monthly subscription',
      )
    }

    const [customerId, productId] = await Promise.all([
      getOrCreateCustomer(config.stripe, userId),
      this.getProductId(config),
    ])

    if (kind === 'monthly') {
      // Once no other monthly checkout can complete, any that already did has its subscription in
      // Stripe's list read below.
      await expireOpenSubscriptionSessions(config.stripe, customerId)
      // Our table only learns of a subscription once its webhook arrives, so a second checkout
      // started right after the first one completed would pass the check above. Stripe's own list
      // has no such delay.
      if (await hasLiveStripeSubscription(config.stripe, customerId)) {
        throw new SupportServiceError(
          SupportErrorCode.AlreadySubscribed,
          'You already have a monthly subscription',
        )
      }
    }

    // The webhook that records the payment reads the goal from the session's metadata. It's on the
    // payment intent too, so the goal shows on the payment in the Stripe dashboard.
    const metadata: Record<string, string> = { sbUserId: String(userId) }
    if (fundingGoalId !== undefined) {
      metadata.fundingGoalId = fundingGoalId
    }
    const session = await config.stripe.checkout.sessions.create({
      ui_mode: 'elements',
      mode: kind === 'monthly' ? 'subscription' : 'payment',
      customer: customerId,
      client_reference_id: String(userId),
      metadata,
      line_items: [
        {
          quantity: 1,
          price_data: {
            currency: SUPPORT_CURRENCY,
            product: productId,
            unit_amount: amountCents,
            recurring: kind === 'monthly' ? { interval: 'month' } : undefined,
          },
        },
      ],
      // Cards (wallets such as Apple Pay and Google Pay included) confirm inside the page. Payment
      // methods that redirect to another site can't work in the Electron app, which keeps its
      // window on ShieldBattery, so the dashboard's other enabled methods are left out.
      allowed_payment_method_types: ['card'],
      // Support is charged in USD only, so Stripe must not offer to pay in a local currency
      adaptive_pricing: { enabled: false },
      payment_intent_data: kind === 'oneTime' ? { metadata } : undefined,
      subscription_data: kind === 'monthly' ? { metadata } : undefined,
      // Stripe fills in the session id. With only cards, a payment comes back here only when the
      // card's authentication has to leave the page; everything else finishes inside it.
      return_url: `${process.env.SB_CANONICAL_HOST}/support?session_id={CHECKOUT_SESSION_ID}`,
    })

    if (!session.client_secret) {
      throw new Error(`Checkout Session ${session.id} has no client secret`)
    }

    return { clientSecret: session.client_secret, publishableKey: config.publishableKey }
  }

  /** Whether Stripe is configured, so subscriptions can be changed. */
  get enabled(): boolean {
    return !!this.stripeClient.config
  }

  /**
   * Changes how much the user's monthly subscription charges, starting with its next payment. The
   * amount must already be validated against the monthly bounds.
   */
  async updateAmount(userId: SbUserId, amountCents: number): Promise<GetSupportStatusResponse> {
    const config = this.requireConfig()
    const live = await requireLiveSubscription(userId)
    if (live.amountCents === amountCents) {
      return await this.getStatus(userId)
    }

    const subscription = await config.stripe.subscriptions.retrieve(live.stripeSubscriptionId)
    const items = subscription.items.data
    if (items.length !== 1) {
      throw new Error(
        `Subscription ${subscription.id} has ${items.length} items, expected exactly one`,
      )
    }
    const [item] = items
    const product = item.price.product
    await config.stripe.subscriptions.update(subscription.id, {
      items: [
        {
          id: item.id,
          price_data: {
            currency: item.price.currency,
            product: typeof product === 'string' ? product : product.id,
            unit_amount: amountCents,
            recurring: { interval: 'month' },
          },
        },
      ],
      // The month already paid for stays as it was; the new amount is charged from the next one
      proration_behavior: 'none',
    })

    await this.syncAfterChange(config, subscription.id)
    return await this.getStatus(userId)
  }

  /**
   * Sets whether the user's monthly subscription ends when the month already paid for does
   * (instead of renewing). Nothing is refunded.
   */
  async setCancelAtPeriodEnd(
    userId: SbUserId,
    cancelAtPeriodEnd: boolean,
  ): Promise<GetSupportStatusResponse> {
    const config = this.requireConfig()
    const live = await requireLiveSubscription(userId)
    await this.applyCancelAtPeriodEnd(config, live, cancelAtPeriodEnd)
    return await this.getStatus(userId)
  }

  /**
   * Cancels the user's monthly subscription the way `setCancelAtPeriodEnd` does, if there's one
   * that would still charge them. Does nothing when Stripe isn't configured. For an account whose
   * deletion is being scheduled: its owner can't log in to cancel anything until the deletion is
   * either canceled or done, and a renewal could fall in between.
   */
  async stopRenewal(userId: SbUserId): Promise<void> {
    const config = this.stripeClient.config
    if (!config) {
      return
    }
    const live = await findLiveSupportSubscription(userId)
    if (!live || live.cancelAtPeriodEnd) {
      return
    }
    await this.applyCancelAtPeriodEnd(config, live, true)
  }

  /**
   * Gives the user's Stripe customer, if they have one, the email the user has now. Stripe sends
   * payment receipts to that address. Does nothing when Stripe isn't configured. A failure to
   * update Stripe is logged rather than thrown: the user's email has already changed by then, and
   * their next change syncs it again.
   */
  async syncCustomerEmail(userId: SbUserId): Promise<void> {
    const config = this.stripeClient.config
    if (!config) {
      return
    }
    const customerId = await findStripeCustomerId(userId)
    if (!customerId) {
      return
    }
    // Read rather than taken from the change, so changes handled out of order still end on the
    // latest email
    const user = await findSelfById(userId)
    if (!user) {
      return
    }

    try {
      await config.stripe.customers.update(customerId, { email: user.email })
    } catch (err) {
      log.error({ err, userId, customerId }, 'failed to update the email of a support customer')
    }
  }

  /**
   * Removes the email from a Stripe customer and records that it's gone. A customer that no longer
   * exists in Stripe has no email left to remove, so it's recorded the same way.
   */
  async removeCustomerEmail(stripeCustomerId: string): Promise<void> {
    const config = this.requireConfig()
    try {
      // An empty string unsets the field
      await config.stripe.customers.update(stripeCustomerId, { email: '' })
    } catch (err) {
      if (!isStripeNotFound(err)) {
        throw err
      }
      log.info({ err, stripeCustomerId }, 'support customer to remove the email from is gone')
    }
    await markStripeCustomerEmailRemoved(stripeCustomerId)
  }

  /** Starts collecting a new card for the user's monthly subscription. */
  async createCardSetup(userId: SbUserId): Promise<CreateSupportCardSetupResponse> {
    const config = this.requireConfig()
    await requireLiveSubscription(userId)
    const customerId = await findStripeCustomerId(userId)
    if (!customerId) {
      throw new Error(`User ${userId} has a subscription but no Stripe customer`)
    }

    const setupIntent = await config.stripe.setupIntents.create({
      customer: customerId,
      allowed_payment_method_types: ['card'],
      usage: 'off_session',
      metadata: { sbUserId: String(userId) },
    })
    if (!setupIntent.client_secret) {
      throw new Error(`SetupIntent ${setupIntent.id} has no client secret`)
    }

    return { clientSecret: setupIntent.client_secret, publishableKey: config.publishableKey }
  }

  /**
   * Makes the card collected by a succeeded SetupIntent the one the user's monthly subscription is
   * paid with. If the subscription's latest payment failed, it's retried with the new card right
   * away.
   */
  async saveCard(userId: SbUserId, setupIntentId: string): Promise<SaveSupportCardResponse> {
    const config = this.requireConfig()
    const live = await requireLiveSubscription(userId)
    const customerId = await findStripeCustomerId(userId)

    let setupIntent: Stripe.SetupIntent
    try {
      setupIntent = await config.stripe.setupIntents.retrieve(setupIntentId)
    } catch (err) {
      if (isStripeNotFound(err)) {
        throw invalidCardSetupError()
      }
      throw err
    }
    const setupCustomer = setupIntent.customer
    const setupCustomerId = typeof setupCustomer === 'string' ? setupCustomer : setupCustomer?.id
    const paymentMethod = setupIntent.payment_method
    const paymentMethodId = typeof paymentMethod === 'string' ? paymentMethod : paymentMethod?.id
    if (
      !customerId ||
      setupCustomerId !== customerId ||
      setupIntent.status !== 'succeeded' ||
      !paymentMethodId
    ) {
      throw invalidCardSetupError()
    }

    const [subscription] = await Promise.all([
      config.stripe.subscriptions.update(live.stripeSubscriptionId, {
        default_payment_method: paymentMethodId,
        expand: ['latest_invoice'],
      }),
      config.stripe.customers.update(customerId, {
        invoice_settings: { default_payment_method: paymentMethodId },
      }),
    ])

    let retryFailed = false
    let paymentActionClientSecret: string | undefined
    const latestInvoice = subscription.latest_invoice
    if (latestInvoice && typeof latestInvoice !== 'string' && latestInvoice.status === 'open') {
      try {
        // On-session: the user is in the dialog and can authenticate the payment if their bank
        // asks for it, which an off-session retry (all Stripe's own retries are) can never satisfy
        await config.stripe.invoices.pay(latestInvoice.id, {
          payment_method: paymentMethodId,
          off_session: false,
        })
      } catch (err) {
        if (isPaymentActionRequired(err)) {
          paymentActionClientSecret = await findInvoiceClientSecret(config, latestInvoice.id)
          retryFailed = !paymentActionClientSecret
        } else if (isCardPaymentFailure(err)) {
          retryFailed = true
        } else {
          throw err
        }
        if (retryFailed) {
          log.info(
            { err, userId, invoiceId: latestInvoice.id },
            'support invoice payment with a new card failed',
          )
        }
      }
    }

    await this.syncAfterChange(config, live.stripeSubscriptionId)
    return { status: await this.getStatus(userId), retryFailed, paymentActionClientSecret }
  }

  /**
   * Ends a subscription right away, without refunding any of the month already paid for, and
   * stores its new state.
   */
  async cancelSubscriptionNow(subscriptionId: string): Promise<void> {
    const config = this.requireConfig()
    try {
      await config.stripe.subscriptions.cancel(subscriptionId, {
        invoice_now: false,
        prorate: false,
      })
    } catch (err) {
      if (err instanceof Stripe.errors.StripeInvalidRequestError) {
        // Typically a subscription that already ended in Stripe while the stored one hasn't caught
        // up. Storing its current state keeps it from being tried again.
        await this.syncAfterChange(config, subscriptionId)
      }
      throw err
    }
    const supporterChanged = await transact(client =>
      syncSubscription(config.webhookStripe, subscriptionId, client),
    )
    await this.afterSubscriptionSync(supporterChanged)
  }

  private async applyCancelAtPeriodEnd(
    config: StripeSupportConfig,
    live: LiveSupportSubscription,
    cancelAtPeriodEnd: boolean,
  ) {
    if (cancelAtPeriodEnd && live.stripeStatus === 'past_due') {
      // The month whose payment failed was never paid for, and Stripe would keep retrying that
      // payment until the period ends. Canceling has to mean no more charges, so the subscription
      // ends now and the failed payment is called off.
      await endPastDueSubscription(config, live.stripeSubscriptionId)
    } else {
      await config.stripe.subscriptions.update(live.stripeSubscriptionId, {
        cancel_at_period_end: cancelAtPeriodEnd,
      })
    }

    await this.syncAfterChange(config, live.stripeSubscriptionId)
  }

  /**
   * Stores a subscription's state after this server changed it, so the user sees the change without
   * waiting on Stripe's webhook. The change itself already happened, so a failure here is only
   * logged: the webhook stores the state later.
   */
  private async syncAfterChange(config: StripeSupportConfig, subscriptionId: string) {
    let supporterChanged: SbUserId | undefined
    try {
      supporterChanged = await transact(client =>
        syncSubscription(config.webhookStripe, subscriptionId, client),
      )
    } catch (err) {
      log.error({ err, subscriptionId }, 'failed to store a support subscription after changing it')
      return
    }
    await this.afterSubscriptionSync(supporterChanged)
  }

  /**
   * Follows up on a stored subscription change once its transaction has committed. The funding
   * goals are published after every change: what a subscription adds to the monthly goal can come
   * from two transactions together (this one and a concurrent webhook event's), and neither sees
   * the other's uncommitted write, so no single transaction can tell from its own reads whether the
   * total changed. Publishing reads committed state, and a publish is never sent over one that
   * started after it, so the publish that follows the last commit leaves clients with the complete
   * total.
   */
  private async afterSubscriptionSync(supporterChanged: SbUserId | undefined) {
    if (supporterChanged !== undefined) {
      await refreshCachedSupporter(this.userService, supporterChanged)
    }
    await this.fundingGoalService.publishVisibleGoals()
  }

  private getProductId(config: StripeSupportConfig): Promise<string> {
    if (config.productId) {
      return Promise.resolve(config.productId)
    }

    if (!this.productIdPromise) {
      this.productIdPromise = findOrCreateDefaultProduct(config.stripe).catch(err => {
        this.productIdPromise = undefined
        throw err
      })
    }
    return this.productIdPromise
  }
}

/** Returns the client secret Stripe.js needs to finish paying an invoice, if it has one. */
async function findInvoiceClientSecret(
  config: StripeSupportConfig,
  invoiceId: string,
): Promise<string | undefined> {
  const invoice = await config.stripe.invoices.retrieve(invoiceId, {
    expand: ['confirmation_secret'],
  })
  return invoice.confirmation_secret?.client_secret
}

async function endPastDueSubscription(config: StripeSupportConfig, subscriptionId: string) {
  const subscription = await config.stripe.subscriptions.cancel(subscriptionId, {
    invoice_now: false,
    prorate: false,
    expand: ['latest_invoice'],
  })
  const latestInvoice = subscription.latest_invoice
  if (latestInvoice && typeof latestInvoice !== 'string' && latestInvoice.status === 'open') {
    await config.stripe.invoices.voidInvoice(latestInvoice.id)
  }
}

async function requireLiveSubscription(userId: SbUserId): Promise<LiveSupportSubscription> {
  const subscription = await findLiveSupportSubscription(userId)
  if (!subscription) {
    throw noSubscriptionError()
  }
  return subscription
}

async function getOrCreateCustomer(stripe: Stripe, userId: SbUserId): Promise<string> {
  const existing = await findStripeCustomerId(userId)
  if (existing) {
    return existing
  }

  const user = await findSelfById(userId)
  const customer = await stripe.customers.create({
    email: user?.email || undefined,
    metadata: { sbUserId: String(userId) },
  })
  // A concurrent request may have stored a customer first; every session then uses that one. The
  // customer created here would be recorded nowhere, so removing a deleted account's email from
  // Stripe would miss it. It's deleted instead; if that fails it's left unused.
  const storedId = await saveStripeCustomerId(userId, customer.id)
  if (storedId !== customer.id) {
    try {
      await stripe.customers.del(customer.id)
    } catch (err) {
      log.error({ err, userId, customerId: customer.id }, 'failed to delete an unused customer')
    }
  }
  return storedId
}

/**
 * Expires every open subscription-mode Checkout Session of a customer, so that a monthly checkout
 * about to be created is the only one of theirs that can still be completed. Without this, a
 * session left open elsewhere (another client, or a tab that stayed open) could still be paid after
 * the user subscribed, giving them a second subscription. One-time payment sessions are left open.
 *
 * A session that stopped being open after it was listed (completed or expired on its own) can't be
 * expired, which is logged and otherwise ignored: a completed one shows up as a live subscription.
 */
async function expireOpenSubscriptionSessions(stripe: Stripe, customerId: string): Promise<void> {
  // Every session is listed before any is expired, so expiring can't move the list's pages
  const sessionIds: string[] = []
  let startingAfter: string | undefined
  let hasMore = true
  while (hasMore) {
    const page = await stripe.checkout.sessions.list({
      customer: customerId,
      status: 'open',
      limit: 100,
      starting_after: startingAfter,
    })
    for (const session of page.data) {
      if (session.mode === 'subscription') {
        sessionIds.push(session.id)
      }
    }
    hasMore = page.has_more && page.data.length > 0
    startingAfter = page.data.at(-1)?.id
  }

  // One at a time: every monthly checkout expires the ones before it, so there's normally at most
  // one
  for (const sessionId of sessionIds) {
    try {
      await stripe.checkout.sessions.expire(sessionId)
    } catch (err) {
      if (!(err instanceof Stripe.errors.StripeInvalidRequestError)) {
        throw err
      }
      log.info(
        { err, customerId, sessionId },
        'support checkout session could not be expired, it is no longer open',
      )
    }
  }
}

async function hasLiveStripeSubscription(stripe: Stripe, customerId: string): Promise<boolean> {
  const subscriptions = await stripe.subscriptions.list({
    customer: customerId,
    status: 'all',
    limit: 20,
  })
  return subscriptions.data.some(s =>
    (LIVE_SUPPORT_SUBSCRIPTION_STATUSES as ReadonlyArray<string>).includes(s.status),
  )
}

async function findOrCreateDefaultProduct(stripe: Stripe): Promise<string> {
  try {
    await stripe.products.retrieve(DEFAULT_SUPPORT_PRODUCT_ID)
    return DEFAULT_SUPPORT_PRODUCT_ID
  } catch (err) {
    if (!isStripeNotFound(err)) {
      throw err
    }
  }

  try {
    await stripe.products.create({ id: DEFAULT_SUPPORT_PRODUCT_ID, name: SUPPORT_PRODUCT_NAME })
  } catch (err) {
    // Another server process created it between the lookup and this create
    if (!(err instanceof Stripe.errors.StripeError && err.code === 'resource_already_exists')) {
      throw err
    }
  }
  return DEFAULT_SUPPORT_PRODUCT_ID
}
