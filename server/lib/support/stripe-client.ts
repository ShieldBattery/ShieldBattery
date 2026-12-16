import Stripe from 'stripe'
import { singleton } from 'tsyringe'

export interface StripeSupportConfig {
  stripe: Stripe
  /**
   * The client for calls made while holding a database connection: webhook handlers, and storing a
   * subscription's state after changing it. Its calls give up quickly and never retry; a failed
   * call fails a webhook delivery, and Stripe delivers the event again later.
   */
  webhookStripe: Stripe
  publishableKey: string
  webhookSecret: string
  /** The product support payments are made for, if one is configured. */
  productId?: string
}

/**
 * Reads the Stripe config from the environment. Returns `undefined` if Stripe isn't configured,
 * which turns support payments off. Throws if it is only partly configured.
 */
export function loadStripeSupportConfigFromEnv(): StripeSupportConfig | undefined {
  const secretKey = process.env.SB_STRIPE_SECRET_KEY
  const publishableKey = process.env.SB_STRIPE_PUBLISHABLE_KEY
  const webhookSecret = process.env.SB_STRIPE_WEBHOOK_SECRET
  if (!secretKey && !publishableKey && !webhookSecret) {
    return undefined
  }
  if (!secretKey || !publishableKey || !webhookSecret) {
    throw new Error(
      'SB_STRIPE_SECRET_KEY, SB_STRIPE_PUBLISHABLE_KEY and SB_STRIPE_WEBHOOK_SECRET must be set ' +
        'together',
    )
  }

  return {
    stripe: new Stripe(secretKey, { timeout: 20_000, maxNetworkRetries: 2 }),
    webhookStripe: new Stripe(secretKey, { timeout: 8_000, maxNetworkRetries: 0 }),
    publishableKey,
    webhookSecret,
    productId: process.env.SB_STRIPE_SUPPORT_PRODUCT_ID || undefined,
  }
}

/** Holds the Stripe client support payments use, or `undefined` when Stripe isn't configured. */
@singleton()
export class StripeClient {
  readonly config: StripeSupportConfig | undefined

  constructor() {
    this.config = loadStripeSupportConfigFromEnv()
  }
}
