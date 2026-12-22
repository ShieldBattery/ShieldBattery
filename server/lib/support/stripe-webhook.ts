import KoaRouter from '@koa/router'
import koaBody from 'koa-body'
import Stripe from 'stripe'
import { container } from 'tsyringe'
import log from '../logging/logger'
import NotificationService from '../notifications/notification-service'
import createThrottle from '../throttle/create-throttle'
import throttleMiddleware, { throttleByIp } from '../throttle/middleware'
import { UserService } from '../users/user-service'
import { FundingGoalService } from './funding-goal-service'
import { StripeClient } from './stripe-client'
import { handleStripeEvent } from './stripe-event-handler'

// Stripe delivers from a small set of addresses, so this budget is shared by all of its events and
// must cover a burst of them (e.g. a batch of monthly renewals).
const stripeWebhookThrottle = createThrottle('stripeWebhook', {
  rate: 50,
  burst: 300,
  window: 1000,
})

// The app-wide body parser runs after the webhook router, so this route parses its own body.
// `includeUnparsed` keeps the raw body for signature verification, which must run over exactly the
// bytes Stripe sent.
const stripeWebhookBody = koaBody({
  json: true,
  multipart: false,
  urlencoded: false,
  text: false,
  jsonLimit: '512kb',
  includeUnparsed: true,
})

/**
 * Registers Stripe's webhook (`POST /stripe`, relative to the webhook router's mount). Requests are
 * authenticated by their `Stripe-Signature` header, signed with `SB_STRIPE_WEBHOOK_SECRET`.
 */
export function registerStripeWebhookRoutes(router: KoaRouter) {
  router.post(
    '/stripe',
    throttleMiddleware(stripeWebhookThrottle, throttleByIp),
    stripeWebhookBody,
    async ctx => {
      const config = container.resolve(StripeClient).config
      if (!config) {
        ctx.status = 503
        return
      }

      let event: Stripe.Event
      try {
        event = Stripe.webhooks.constructEvent(
          ctx.request.rawBody ?? '',
          ctx.get('stripe-signature'),
          config.webhookSecret,
        )
      } catch (err) {
        log.warn({ err }, 'rejecting Stripe webhook with an invalid signature')
        ctx.status = 400
        return
      }

      await handleStripeEvent(
        config.webhookStripe,
        event,
        container.resolve(NotificationService),
        container.resolve(UserService),
        container.resolve(FundingGoalService),
      )
      ctx.status = 200
    },
  )
}
