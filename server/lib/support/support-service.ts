// Stripe's API objects and parameters are snake_case.
/* eslint-disable eslint-core/camelcase */
import Stripe from 'stripe'
import { singleton } from 'tsyringe'
import {
  CreateSupportCheckoutSessionResponse,
  GetSupportStatusResponse,
  LIVE_SUPPORT_SUBSCRIPTION_STATUSES,
  SUPPORT_CURRENCY,
  SUPPORT_STATUS_PAYMENTS_LIMIT,
  SupportErrorCode,
  SupportKind,
  SupportPaymentJson,
  SupportSubscriptionJson,
} from '../../../common/support/support'
import { SbUserId } from '../../../common/users/sb-user-id'
import { CodedError } from '../errors/coded-error'
import { findSelfById } from '../users/user-model'
import { StripeClient, StripeSupportConfig } from './stripe-client'
import {
  findLiveSupportSubscription,
  findStripeCustomerId,
  findSupportPayments,
  saveStripeCustomerId,
  SupportPayment,
  SupportSubscription,
} from './support-models'

export class SupportServiceError extends CodedError<SupportErrorCode> {}

/**
 * The id of the product support payments are made for when `SB_STRIPE_SUPPORT_PRODUCT_ID` isn't
 * set. The product is created under this id the first time it's needed. Test and live mode have
 * separate products, so each gets its own.
 */
export const DEFAULT_SUPPORT_PRODUCT_ID = 'shieldbattery_supporter'
const SUPPORT_PRODUCT_NAME = 'ShieldBattery Supporter'

function toSubscriptionJson(subscription: SupportSubscription): SupportSubscriptionJson {
  return {
    amountCents: subscription.amountCents,
    currency: subscription.currency,
    status: subscription.stripeStatus,
    currentPeriodEnd: subscription.currentPeriodEnd
      ? Number(subscription.currentPeriodEnd)
      : undefined,
    cancelAtPeriodEnd: subscription.cancelAtPeriodEnd,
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
  }
}

function isStripeNotFound(err: unknown): boolean {
  return err instanceof Stripe.errors.StripeError && err.statusCode === 404
}

@singleton()
export class SupportService {
  private productIdPromise: Promise<string> | undefined

  constructor(private stripeClient: StripeClient) {}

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
    const [subscription, payments] = await Promise.all([
      findLiveSupportSubscription(userId),
      findSupportPayments(userId, SUPPORT_STATUS_PAYMENTS_LIMIT),
    ])

    return {
      enabled: !!config,
      publishableKey: config?.publishableKey,
      subscription: subscription ? toSubscriptionJson(subscription) : undefined,
      payments: payments.map(toPaymentJson),
    }
  }

  /**
   * Starts a Stripe Checkout Session for the user to pay `amountCents` once or every month. The
   * amount must already be validated against the bounds for `kind`.
   */
  async createCheckoutSession(
    userId: SbUserId,
    kind: SupportKind,
    amountCents: number,
  ): Promise<CreateSupportCheckoutSessionResponse> {
    const config = this.requireConfig()

    if (kind === 'monthly' && (await findLiveSupportSubscription(userId))) {
      throw new SupportServiceError(
        SupportErrorCode.AlreadySubscribed,
        'You already have a monthly subscription',
      )
    }

    const [customerId, productId] = await Promise.all([
      this.getOrCreateCustomer(config.stripe, userId),
      this.getProductId(config),
    ])

    // Our table only learns of a subscription once its webhook arrives, so a second checkout
    // started right after the first one completed would pass the check above. Stripe's own list
    // has no such delay.
    if (kind === 'monthly' && (await hasLiveStripeSubscription(config.stripe, customerId))) {
      throw new SupportServiceError(
        SupportErrorCode.AlreadySubscribed,
        'You already have a monthly subscription',
      )
    }

    const metadata = { sbUserId: String(userId) }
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
      // Cards (wallets such as Apple Pay and Google Pay included) and Link confirm inside the page.
      // Payment methods that redirect to another site can't work in the Electron app, which keeps
      // its window on ShieldBattery, so the dashboard's other enabled methods are left out.
      allowed_payment_method_types: ['card', 'link'],
      payment_intent_data: kind === 'oneTime' ? { metadata } : undefined,
      subscription_data: kind === 'monthly' ? { metadata } : undefined,
      // Stripe fills in the session id. With only cards and Link, a payment comes back here only
      // when the card's authentication has to leave the page; everything else finishes inside it.
      return_url: `${process.env.SB_CANONICAL_HOST}/support?session_id={CHECKOUT_SESSION_ID}`,
    })

    if (!session.client_secret) {
      throw new Error(`Checkout Session ${session.id} has no client secret`)
    }

    return { clientSecret: session.client_secret, publishableKey: config.publishableKey }
  }

  private async getOrCreateCustomer(stripe: Stripe, userId: SbUserId): Promise<string> {
    const existing = await findStripeCustomerId(userId)
    if (existing) {
      return existing
    }

    const user = await findSelfById(userId)
    const customer = await stripe.customers.create({
      email: user?.email || undefined,
      metadata: { sbUserId: String(userId) },
    })
    // A concurrent request may have stored a customer first; every session then uses that one and
    // the customer created here goes unused.
    return await saveStripeCustomerId(userId, customer.id)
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
