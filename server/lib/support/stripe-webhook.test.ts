// Stripe's API objects and parameters are snake_case.
/* eslint-disable eslint-core/camelcase */
import KoaRouter from '@koa/router'
import got from 'got'
import Koa from 'koa'
import { Server } from 'node:http'
import { AddressInfo } from 'node:net'
import Stripe from 'stripe'
import { container } from 'tsyringe'
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { NotificationType } from '../../../common/notifications'
import { asMockedFunction } from '../../../common/testing/mocks'
import { makeSbUserId } from '../../../common/users/sb-user-id'
import transact from '../db/transaction'
import NotificationService from '../notifications/notification-service'
import { CacheBehavior, UserService } from '../users/user-service'
import { findFundingGoal, FundingGoal } from './funding-goal-models'
import { FundingGoalService } from './funding-goal-service'
import { StripeClient } from './stripe-client'
import { registerStripeWebhookRoutes } from './stripe-webhook'
import {
  applySupportPaymentRefund,
  claimSupportRenewalFailureNotification,
  findUserIdForStripeCustomer,
  insertSupportPayment,
  lockSupportSubscription,
  markStripeEventProcessed,
  markSupportPaymentDisputed,
  upsertSupportSubscription,
} from './support-models'
import { updateSupporterUntil } from './supporter-status'

vi.mock('../throttle/create-throttle', () => ({
  default: () => ({ rateLimitWithWait: async () => ({ limited: false, waitMs: 0 }) }),
}))
vi.mock('../logging/logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('../db/transaction', () => ({ default: vi.fn() }))
vi.mock('../notifications/notification-service', () => ({ default: class {} }))
vi.mock('./funding-goal-models', () => ({ findFundingGoal: vi.fn() }))
vi.mock('./funding-goal-service', () => ({ FundingGoalService: class {} }))
vi.mock('./support-models', () => ({
  applySupportPaymentRefund: vi.fn(),
  claimSupportRenewalFailureNotification: vi.fn(),
  findUserIdForStripeCustomer: vi.fn(),
  insertSupportPayment: vi.fn(),
  lockSupportSubscription: vi.fn(),
  markStripeEventProcessed: vi.fn(),
  markSupportPaymentDisputed: vi.fn(),
  upsertSupportSubscription: vi.fn(),
}))
vi.mock('./supporter-status', async importOriginal => ({
  ...(await importOriginal<typeof import('./supporter-status')>()),
  updateSupporterUntil: vi.fn(),
}))

const WEBHOOK_SECRET = 'whsec_test_secret'
const USER_ID = makeSbUserId(42)
const CUSTOMER_ID = 'cus_123'
const DB_CLIENT = { fake: 'client' }

const fakeStripe = {
  paymentIntents: { retrieve: vi.fn() },
  invoicePayments: { list: vi.fn() },
  subscriptions: { retrieve: vi.fn() },
}

const fakeNotificationService = { saveNotification: vi.fn(), publishAdded: vi.fn() }
const fakeUserService = { getSelfUserInfo: vi.fn() }
const fakeFundingGoalService = { publishVisibleGoals: vi.fn() }

let server: Server
let url: string
let configured = true

beforeAll(async () => {
  container.register(StripeClient, {
    useValue: {
      get config() {
        return configured
          ? {
              stripe: {} as Stripe,
              webhookStripe: fakeStripe as unknown as Stripe,
              publishableKey: 'pk_test',
              webhookSecret: WEBHOOK_SECRET,
            }
          : undefined
      },
    } as StripeClient,
  })

  container.register(NotificationService, {
    useValue: fakeNotificationService as unknown as NotificationService,
  })
  container.register(UserService, { useValue: fakeUserService as unknown as UserService })
  container.register(FundingGoalService, {
    useValue: fakeFundingGoalService as unknown as FundingGoalService,
  })

  const router = new KoaRouter({ prefix: '/webhooks' })
  registerStripeWebhookRoutes(router)
  const app = new Koa()
  app.use(router.routes()).use(router.allowedMethods())
  server = app.listen(0, '127.0.0.1')
  await new Promise<void>(resolve => server.once('listening', resolve))
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/webhooks/stripe`
})

afterAll(
  () => new Promise<void>((resolve, reject) => server.close(e => (e ? reject(e) : resolve()))),
)

beforeEach(() => {
  vi.resetAllMocks()
  configured = true
  asMockedFunction(transact).mockImplementation(async fn => await fn(DB_CLIENT as any))
  asMockedFunction(markStripeEventProcessed).mockResolvedValue(true)
  asMockedFunction(findUserIdForStripeCustomer).mockImplementation(async customerId =>
    customerId === CUSTOMER_ID ? USER_ID : undefined,
  )
  asMockedFunction(insertSupportPayment).mockResolvedValue(true)
  asMockedFunction(applySupportPaymentRefund).mockResolvedValue({ userId: USER_ID })
  asMockedFunction(markSupportPaymentDisputed).mockResolvedValue({ userId: USER_ID })
  fakeFundingGoalService.publishVisibleGoals.mockResolvedValue(undefined)
  asMockedFunction(updateSupporterUntil).mockResolvedValue(false)
  fakeUserService.getSelfUserInfo.mockResolvedValue({})
  fakeStripe.paymentIntents.retrieve.mockResolvedValue({
    id: 'pi_1',
    latest_charge: { id: 'ch_1', receipt_url: 'https://pay.stripe.com/receipts/1', created: 1000 },
  })
})

let eventCounter = 0

function makeEvent(type: string, object: unknown, created = 2000) {
  eventCounter += 1
  return { id: `evt_${eventCounter}`, object: 'event', type, created, data: { object } }
}

function send(event: unknown, secret = WEBHOOK_SECRET) {
  const payload = JSON.stringify(event)
  const signature = Stripe.webhooks.generateTestHeaderString({ payload, secret })
  return got.post(url, {
    body: payload,
    headers: { 'content-type': 'application/json', 'stripe-signature': signature },
    throwHttpErrors: false,
    retry: { limit: 0 },
  })
}

function invoicePaidEvent() {
  return makeEvent('invoice.paid', {
    id: 'in_1',
    object: 'invoice',
    customer: CUSTOMER_ID,
    amount_paid: 1500,
    currency: 'usd',
    hosted_invoice_url: 'https://invoice.stripe.com/i/1',
    status_transitions: { paid_at: 3000 },
    parent: {
      type: 'subscription_details',
      quote_details: null,
      subscription_details: { subscription: 'sub_1', metadata: null },
    },
  })
}

function subscriptionObject(overrides: Record<string, unknown> = {}) {
  return {
    id: 'sub_1',
    object: 'subscription',
    customer: CUSTOMER_ID,
    status: 'active',
    currency: 'usd',
    cancel_at_period_end: false,
    canceled_at: null,
    ended_at: null,
    created: 1000,
    items: {
      data: [{ price: { unit_amount: 1500 }, quantity: 1, current_period_end: 5000 }],
    },
    ...overrides,
  }
}

describe('signature verification', () => {
  test('rejects a request signed with the wrong secret', async () => {
    const response = await send(invoicePaidEvent(), 'whsec_wrong')

    expect(response.statusCode).toBe(400)
    expect(transact).not.toHaveBeenCalled()
  })

  test('rejects a request without a signature', async () => {
    const response = await got.post(url, {
      json: invoicePaidEvent(),
      throwHttpErrors: false,
      retry: { limit: 0 },
    })

    expect(response.statusCode).toBe(400)
    expect(transact).not.toHaveBeenCalled()
  })

  test('answers 503 when Stripe is not configured', async () => {
    configured = false

    expect((await send(invoicePaidEvent())).statusCode).toBe(503)
    expect(transact).not.toHaveBeenCalled()
  })
})

test('acknowledges event types it does not handle without processing them', async () => {
  const response = await send(makeEvent('customer.created', { id: CUSTOMER_ID }))

  expect(response.statusCode).toBe(200)
  expect(transact).not.toHaveBeenCalled()
})

test('skips an event that was already processed', async () => {
  asMockedFunction(markStripeEventProcessed).mockResolvedValue(false)
  const event = invoicePaidEvent()

  const response = await send(event)

  expect(response.statusCode).toBe(200)
  expect(markStripeEventProcessed).toHaveBeenCalledWith(event.id, 'invoice.paid', DB_CLIENT)
  expect(fakeStripe.invoicePayments.list).not.toHaveBeenCalled()
  expect(insertSupportPayment).not.toHaveBeenCalled()
})

describe('invoice.paid', () => {
  test('adds a monthly payment to the ledger', async () => {
    fakeStripe.invoicePayments.list.mockResolvedValue({
      data: [{ payment: { type: 'payment_intent', payment_intent: 'pi_1' } }],
    })
    const event = invoicePaidEvent()

    const response = await send(event)

    expect(response.statusCode).toBe(200)
    expect(markStripeEventProcessed).toHaveBeenCalledWith(event.id, 'invoice.paid', DB_CLIENT)
    expect(fakeStripe.invoicePayments.list).toHaveBeenCalledWith({
      invoice: 'in_1',
      status: 'paid',
    })
    expect(insertSupportPayment).toHaveBeenCalledWith(
      {
        userId: USER_ID,
        kind: 'monthly',
        amountCents: 1500,
        currency: 'usd',
        status: 'paid',
        refundedCents: 0,
        stripePaymentIntentId: 'pi_1',
        stripeInvoiceId: 'in_1',
        stripeSubscriptionId: 'sub_1',
        receiptUrl: 'https://pay.stripe.com/receipts/1',
        paidAt: new Date(3000 * 1000),
      },
      DB_CLIENT,
    )
  })

  test("uses the invoice's page as the receipt when the charge has none", async () => {
    fakeStripe.invoicePayments.list.mockResolvedValue({
      data: [{ payment: { type: 'payment_intent', payment_intent: 'pi_1' } }],
    })
    fakeStripe.paymentIntents.retrieve.mockResolvedValue({ id: 'pi_1', latest_charge: null })

    expect((await send(invoicePaidEvent())).statusCode).toBe(200)
    expect(insertSupportPayment).toHaveBeenCalledWith(
      expect.objectContaining({ receiptUrl: 'https://invoice.stripe.com/i/1' }),
      DB_CLIENT,
    )
  })

  test('records a full refund that happened before the payment was recorded', async () => {
    fakeStripe.invoicePayments.list.mockResolvedValue({
      data: [{ payment: { type: 'payment_intent', payment_intent: 'pi_1' } }],
    })
    fakeStripe.paymentIntents.retrieve.mockResolvedValue({
      id: 'pi_1',
      latest_charge: {
        id: 'ch_1',
        receipt_url: null,
        created: 1000,
        amount_refunded: 1500,
        refunded: true,
        disputed: false,
      },
    })

    expect((await send(invoicePaidEvent())).statusCode).toBe(200)
    expect(insertSupportPayment).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'refunded', refundedCents: 1500 }),
      DB_CLIENT,
    )
  })

  test('ignores an invoice of an unknown customer', async () => {
    const event = invoicePaidEvent()
    ;(event.data.object as any).customer = 'cus_unknown'

    const response = await send(event)

    expect(response.statusCode).toBe(200)
    expect(markStripeEventProcessed).toHaveBeenCalled()
    expect(insertSupportPayment).not.toHaveBeenCalled()
  })

  test('fails so Stripe retries when the database errors', async () => {
    fakeStripe.invoicePayments.list.mockResolvedValue({
      data: [{ payment: { type: 'payment_intent', payment_intent: 'pi_1' } }],
    })
    asMockedFunction(insertSupportPayment).mockRejectedValue(new Error('connection reset'))

    expect((await send(invoicePaidEvent())).statusCode).toBe(500)
  })
})

describe('checkout.session.completed', () => {
  test('adds a paid one-time payment to the ledger', async () => {
    const response = await send(
      makeEvent('checkout.session.completed', {
        id: 'cs_1',
        object: 'checkout.session',
        mode: 'payment',
        payment_status: 'paid',
        customer: CUSTOMER_ID,
        amount_total: 2500,
        currency: 'usd',
        payment_intent: 'pi_1',
        subscription: null,
      }),
    )

    expect(response.statusCode).toBe(200)
    expect(fakeStripe.paymentIntents.retrieve).toHaveBeenCalledWith('pi_1', {
      expand: ['latest_charge'],
    })
    expect(insertSupportPayment).toHaveBeenCalledWith(
      {
        userId: USER_ID,
        kind: 'oneTime',
        amountCents: 2500,
        currency: 'usd',
        status: 'paid',
        refundedCents: 0,
        stripePaymentIntentId: 'pi_1',
        receiptUrl: 'https://pay.stripe.com/receipts/1',
        paidAt: new Date(1000 * 1000),
      },
      DB_CLIENT,
    )
  })

  function paidOneTimeSessionEvent() {
    return makeEvent('checkout.session.completed', {
      id: 'cs_1',
      object: 'checkout.session',
      mode: 'payment',
      payment_status: 'paid',
      customer: CUSTOMER_ID,
      amount_total: 2500,
      currency: 'usd',
      payment_intent: 'pi_1',
      subscription: null,
    })
  }

  test('records a refund that happened before the payment was recorded', async () => {
    fakeStripe.paymentIntents.retrieve.mockResolvedValue({
      id: 'pi_1',
      latest_charge: {
        id: 'ch_1',
        receipt_url: null,
        created: 1000,
        amount_refunded: 1000,
        refunded: false,
        disputed: false,
      },
    })

    expect((await send(paidOneTimeSessionEvent())).statusCode).toBe(200)
    expect(insertSupportPayment).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'partiallyRefunded', refundedCents: 1000 }),
      DB_CLIENT,
    )
  })

  test('records a dispute that happened before the payment was recorded', async () => {
    fakeStripe.paymentIntents.retrieve.mockResolvedValue({
      id: 'pi_1',
      latest_charge: {
        id: 'ch_1',
        receipt_url: null,
        created: 1000,
        amount_refunded: 0,
        refunded: false,
        disputed: true,
      },
    })

    expect((await send(paidOneTimeSessionEvent())).statusCode).toBe(200)
    expect(insertSupportPayment).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'disputed', refundedCents: 0 }),
      DB_CLIENT,
    )
  })

  test('waits for the payment to settle before recording it', async () => {
    const response = await send(
      makeEvent('checkout.session.completed', {
        id: 'cs_1',
        object: 'checkout.session',
        mode: 'payment',
        payment_status: 'unpaid',
        customer: CUSTOMER_ID,
        amount_total: 2500,
        currency: 'usd',
        payment_intent: 'pi_1',
      }),
    )

    expect(response.statusCode).toBe(200)
    expect(insertSupportPayment).not.toHaveBeenCalled()
  })

  test('stores the subscription a monthly checkout started', async () => {
    fakeStripe.subscriptions.retrieve.mockResolvedValue(subscriptionObject())

    const response = await send(
      makeEvent('checkout.session.completed', {
        id: 'cs_1',
        object: 'checkout.session',
        mode: 'subscription',
        payment_status: 'paid',
        customer: CUSTOMER_ID,
        subscription: 'sub_1',
        payment_intent: null,
      }),
    )

    expect(response.statusCode).toBe(200)
    expect(insertSupportPayment).not.toHaveBeenCalled()
    expect(upsertSupportSubscription).toHaveBeenCalledWith(
      expect.objectContaining({ stripeSubscriptionId: 'sub_1', stripeStatus: 'active' }),
      DB_CLIENT,
    )
  })
})

describe('charge.refunded', () => {
  function refundEvent(amountRefunded: number, refunded: boolean) {
    return makeEvent('charge.refunded', {
      id: 'ch_1',
      object: 'charge',
      amount: 2500,
      amount_refunded: amountRefunded,
      refunded,
      payment_intent: 'pi_1',
      receipt_url: 'https://pay.stripe.com/receipts/1',
    })
  }

  test('marks a fully refunded payment as refunded', async () => {
    expect((await send(refundEvent(2500, true))).statusCode).toBe(200)
    expect(applySupportPaymentRefund).toHaveBeenCalledWith(
      {
        stripePaymentIntentId: 'pi_1',
        refundedCents: 2500,
        fullyRefunded: true,
        receiptUrl: 'https://pay.stripe.com/receipts/1',
      },
      DB_CLIENT,
    )
  })

  test('marks a partly refunded payment as partially refunded', async () => {
    expect((await send(refundEvent(1000, false))).statusCode).toBe(200)
    expect(applySupportPaymentRefund).toHaveBeenCalledWith(
      expect.objectContaining({ refundedCents: 1000, fullyRefunded: false }),
      DB_CLIENT,
    )
  })

  test('acknowledges a refund of a payment that is not in the ledger', async () => {
    asMockedFunction(applySupportPaymentRefund).mockResolvedValue(undefined)

    expect((await send(refundEvent(2500, true))).statusCode).toBe(200)
  })
})

test('charge.dispute.created marks the payment disputed', async () => {
  const response = await send(
    makeEvent('charge.dispute.created', {
      id: 'dp_1',
      object: 'dispute',
      charge: 'ch_1',
      payment_intent: 'pi_1',
      amount: 2500,
    }),
  )

  expect(response.statusCode).toBe(200)
  expect(markSupportPaymentDisputed).toHaveBeenCalledWith('pi_1', DB_CLIENT)
})

describe('customer.subscription events', () => {
  test('deleted ends the subscription, using its state as read from Stripe', async () => {
    fakeStripe.subscriptions.retrieve.mockResolvedValue(
      subscriptionObject({ status: 'canceled', canceled_at: 6000, ended_at: 6000 }),
    )
    // The event's own copy is stale; the stored state comes from the fresh read
    const event = makeEvent('customer.subscription.deleted', subscriptionObject())

    const response = await send(event)

    expect(response.statusCode).toBe(200)
    expect(lockSupportSubscription).toHaveBeenCalledWith('sub_1', DB_CLIENT)
    expect(fakeStripe.subscriptions.retrieve).toHaveBeenCalledWith('sub_1', {
      expand: ['default_payment_method', 'latest_invoice'],
    })
    expect(upsertSupportSubscription).toHaveBeenCalledWith(
      {
        stripeSubscriptionId: 'sub_1',
        userId: USER_ID,
        stripeStatus: 'canceled',
        amountCents: 1500,
        currency: 'usd',
        currentPeriodEnd: new Date(5000 * 1000),
        cancelAtPeriodEnd: false,
        canceledAt: new Date(6000 * 1000),
        endedAt: new Date(6000 * 1000),
        createdAt: new Date(1000 * 1000),
        cardBrand: undefined,
        cardLast4: undefined,
        cardExpMonth: undefined,
        cardExpYear: undefined,
        retryAt: undefined,
      },
      DB_CLIENT,
    )
  })

  test("stores the subscription's card", async () => {
    fakeStripe.subscriptions.retrieve.mockResolvedValue(
      subscriptionObject({
        default_payment_method: {
          id: 'pm_1',
          type: 'card',
          card: { brand: 'visa', last4: '4242', exp_month: 12, exp_year: 2030 },
        },
      }),
    )

    expect(
      (await send(makeEvent('customer.subscription.updated', subscriptionObject()))).statusCode,
    ).toBe(200)
    expect(upsertSupportSubscription).toHaveBeenCalledWith(
      expect.objectContaining({
        cardBrand: 'visa',
        cardLast4: '4242',
        cardExpMonth: 12,
        cardExpYear: 2030,
      }),
      DB_CLIENT,
    )
  })

  test('stores no card for a subscription paid with something else', async () => {
    fakeStripe.subscriptions.retrieve.mockResolvedValue(
      subscriptionObject({ default_payment_method: { id: 'pm_1', type: 'link', link: {} } }),
    )

    expect(
      (await send(makeEvent('customer.subscription.updated', subscriptionObject()))).statusCode,
    ).toBe(200)
    expect(asMockedFunction(upsertSupportSubscription).mock.calls[0][0]).toMatchObject({
      cardBrand: undefined,
      cardLast4: undefined,
    })
  })

  test('stores when a failed payment is retried', async () => {
    fakeStripe.subscriptions.retrieve.mockResolvedValue(
      subscriptionObject({
        status: 'past_due',
        latest_invoice: {
          id: 'in_1',
          status: 'open',
          attempt_count: 2,
          next_payment_attempt: 9000,
        },
      }),
    )

    expect(
      (await send(makeEvent('customer.subscription.updated', subscriptionObject()))).statusCode,
    ).toBe(200)
    expect(upsertSupportSubscription).toHaveBeenCalledWith(
      expect.objectContaining({ stripeStatus: 'past_due', retryAt: new Date(9000 * 1000) }),
      DB_CLIENT,
    )
  })

  test.each([
    ['is paid', { id: 'in_1', status: 'paid', attempt_count: 1, next_payment_attempt: null }],
    [
      'has not been attempted',
      { id: 'in_1', status: 'open', attempt_count: 0, next_payment_attempt: 9000 },
    ],
  ])('stores no retry when the latest invoice %s', async (_, latestInvoice) => {
    fakeStripe.subscriptions.retrieve.mockResolvedValue(
      subscriptionObject({ latest_invoice: latestInvoice }),
    )

    expect(
      (await send(makeEvent('customer.subscription.updated', subscriptionObject()))).statusCode,
    ).toBe(200)
    expect(asMockedFunction(upsertSupportSubscription).mock.calls[0][0].retryAt).toBeUndefined()
  })

  test('ignores a subscription of an unknown customer', async () => {
    fakeStripe.subscriptions.retrieve.mockResolvedValue(
      subscriptionObject({ customer: 'cus_unknown' }),
    )

    const response = await send(makeEvent('customer.subscription.updated', subscriptionObject()))

    expect(response.statusCode).toBe(200)
    expect(upsertSupportSubscription).not.toHaveBeenCalled()
  })

  test('fails so Stripe retries when Stripe cannot be reached', async () => {
    fakeStripe.subscriptions.retrieve.mockRejectedValue(
      new Stripe.errors.StripeConnectionError({ message: 'socket hang up' }),
    )

    const response = await send(makeEvent('customer.subscription.updated', subscriptionObject()))

    expect(response.statusCode).toBe(500)
    expect(upsertSupportSubscription).not.toHaveBeenCalled()
  })
})

describe('invoice.payment_failed', () => {
  const SAVED_NOTIFICATION = { id: 'notification-1', userId: USER_ID }

  function paymentFailedEvent(overrides: Record<string, unknown> = {}) {
    return makeEvent('invoice.payment_failed', {
      id: 'in_2',
      object: 'invoice',
      customer: CUSTOMER_ID,
      amount_due: 1500,
      currency: 'usd',
      status: 'open',
      billing_reason: 'subscription_cycle',
      attempt_count: 1,
      next_payment_attempt: 9000,
      parent: {
        type: 'subscription_details',
        quote_details: null,
        subscription_details: { subscription: 'sub_1', metadata: null },
      },
      ...overrides,
    })
  }

  beforeEach(() => {
    fakeStripe.subscriptions.retrieve.mockResolvedValue(
      subscriptionObject({
        status: 'past_due',
        latest_invoice: {
          id: 'in_2',
          status: 'open',
          attempt_count: 1,
          next_payment_attempt: 9000,
        },
      }),
    )
    fakeNotificationService.saveNotification.mockResolvedValue(SAVED_NOTIFICATION)

    // Mirrors the stored column: the invoice each subscription's user was last told about
    const notifiedInvoices = new Map<string, string>()
    asMockedFunction(claimSupportRenewalFailureNotification).mockImplementation(
      async (subscriptionId, invoiceId) => {
        if (notifiedInvoices.get(subscriptionId) === invoiceId) {
          return false
        }
        notifiedInvoices.set(subscriptionId, invoiceId)
        return true
      },
    )
  })

  test("tells the user their renewal failed, after the event's transaction commits", async () => {
    let committed = false
    asMockedFunction(transact).mockImplementation(async fn => {
      const result = await fn(DB_CLIENT as any)
      expect(fakeNotificationService.publishAdded).not.toHaveBeenCalled()
      committed = true
      return result
    })
    fakeNotificationService.publishAdded.mockImplementation(() => {
      expect(committed).toBe(true)
    })

    const response = await send(paymentFailedEvent())

    expect(response.statusCode).toBe(200)
    expect(fakeNotificationService.saveNotification).toHaveBeenCalledExactlyOnceWith(
      {
        userId: USER_ID,
        data: {
          type: NotificationType.SupportRenewalFailed,
          amountCents: 1500,
          retryAt: 9000 * 1000,
        },
      },
      DB_CLIENT,
    )
    expect(fakeNotificationService.publishAdded).toHaveBeenCalledExactlyOnceWith(SAVED_NOTIFICATION)
    expect(upsertSupportSubscription).toHaveBeenCalledWith(
      expect.objectContaining({ stripeStatus: 'past_due', retryAt: new Date(9000 * 1000) }),
      DB_CLIENT,
    )
    expect(claimSupportRenewalFailureNotification).toHaveBeenCalledExactlyOnceWith(
      'sub_1',
      'in_2',
      DB_CLIENT,
    )
  })

  test('tells the user about a renewal that needs them to authenticate', async () => {
    const response = await send(
      paymentFailedEvent({ attempt_count: 0, next_payment_attempt: null }),
    )

    expect(response.statusCode).toBe(200)
    expect(fakeNotificationService.saveNotification).toHaveBeenCalledExactlyOnceWith(
      {
        userId: USER_ID,
        data: { type: NotificationType.SupportRenewalFailed, amountCents: 1500 },
      },
      DB_CLIENT,
    )
    expect(fakeNotificationService.publishAdded).toHaveBeenCalledOnce()
  })

  test('tells the user only once about an invoice that keeps failing', async () => {
    expect((await send(paymentFailedEvent({ attempt_count: 1 }))).statusCode).toBe(200)
    // The user retrying the same invoice themselves, which doesn't change its attempt count
    expect((await send(paymentFailedEvent({ attempt_count: 1 }))).statusCode).toBe(200)
    // Stripe's own retry
    expect((await send(paymentFailedEvent({ attempt_count: 2 }))).statusCode).toBe(200)

    expect(upsertSupportSubscription).toHaveBeenCalledTimes(3)
    expect(fakeNotificationService.saveNotification).toHaveBeenCalledOnce()
    expect(fakeNotificationService.publishAdded).toHaveBeenCalledOnce()
  })

  test("tells the user again when a later month's renewal fails", async () => {
    expect((await send(paymentFailedEvent({ id: 'in_2' }))).statusCode).toBe(200)
    expect((await send(paymentFailedEvent({ id: 'in_3' }))).statusCode).toBe(200)

    expect(fakeNotificationService.saveNotification).toHaveBeenCalledTimes(2)
    expect(fakeNotificationService.publishAdded).toHaveBeenCalledTimes(2)
  })

  test('leaves out the retry when Stripe will not retry', async () => {
    expect((await send(paymentFailedEvent({ next_payment_attempt: null }))).statusCode).toBe(200)
    expect(fakeNotificationService.saveNotification).toHaveBeenCalledWith(
      {
        userId: USER_ID,
        data: { type: NotificationType.SupportRenewalFailed, amountCents: 1500 },
      },
      DB_CLIENT,
    )
  })

  test.each(['subscription_create', 'subscription_update', 'manual'])(
    'only stores the subscription for a %s invoice',
    async billingReason => {
      const response = await send(paymentFailedEvent({ billing_reason: billingReason }))

      expect(response.statusCode).toBe(200)
      expect(upsertSupportSubscription).toHaveBeenCalledOnce()
      expect(claimSupportRenewalFailureNotification).not.toHaveBeenCalled()
      expect(fakeNotificationService.saveNotification).not.toHaveBeenCalled()
      expect(fakeNotificationService.publishAdded).not.toHaveBeenCalled()
    },
  )

  test('ignores an invoice that is not for a subscription', async () => {
    const response = await send(paymentFailedEvent({ parent: null }))

    expect(response.statusCode).toBe(200)
    expect(fakeStripe.subscriptions.retrieve).not.toHaveBeenCalled()
    expect(fakeNotificationService.saveNotification).not.toHaveBeenCalled()
  })

  test('does not notify for an unknown customer', async () => {
    const response = await send(paymentFailedEvent({ customer: 'cus_unknown' }))

    expect(response.statusCode).toBe(200)
    expect(fakeNotificationService.saveNotification).not.toHaveBeenCalled()
  })

  test('does not tell the user when the transaction rolls back', async () => {
    asMockedFunction(transact).mockImplementation(async fn => {
      await fn(DB_CLIENT as any)
      throw new Error('commit failed')
    })

    const response = await send(paymentFailedEvent())

    expect(response.statusCode).toBe(500)
    expect(fakeNotificationService.saveNotification).toHaveBeenCalledOnce()
    expect(fakeNotificationService.publishAdded).not.toHaveBeenCalled()
  })

  test('skips a failure that was already processed', async () => {
    asMockedFunction(markStripeEventProcessed).mockResolvedValue(false)

    expect((await send(paymentFailedEvent())).statusCode).toBe(200)
    expect(fakeNotificationService.saveNotification).not.toHaveBeenCalled()
    expect(fakeNotificationService.publishAdded).not.toHaveBeenCalled()
  })
})

describe('supporter status', () => {
  function paidOneTimeSessionEvent() {
    return makeEvent('checkout.session.completed', {
      id: 'cs_1',
      object: 'checkout.session',
      mode: 'payment',
      payment_status: 'paid',
      customer: CUSTOMER_ID,
      amount_total: 2500,
      currency: 'usd',
      payment_intent: 'pi_1',
      subscription: null,
    })
  }

  const LEDGER_EVENTS: ReadonlyArray<[name: string, makeLedgerEvent: () => unknown]> = [
    ['checkout.session.completed (one-time)', paidOneTimeSessionEvent],
    [
      'checkout.session.completed (monthly)',
      () =>
        makeEvent('checkout.session.completed', {
          id: 'cs_1',
          object: 'checkout.session',
          mode: 'subscription',
          payment_status: 'paid',
          customer: CUSTOMER_ID,
          subscription: 'sub_1',
          payment_intent: null,
        }),
    ],
    ['invoice.paid', invoicePaidEvent],
    [
      'invoice.payment_failed',
      () =>
        makeEvent('invoice.payment_failed', {
          id: 'in_2',
          object: 'invoice',
          customer: CUSTOMER_ID,
          amount_due: 1500,
          currency: 'usd',
          status: 'open',
          billing_reason: 'subscription_cycle',
          attempt_count: 2,
          next_payment_attempt: 9000,
          parent: {
            type: 'subscription_details',
            quote_details: null,
            subscription_details: { subscription: 'sub_1', metadata: null },
          },
        }),
    ],
    [
      'customer.subscription.updated',
      () => makeEvent('customer.subscription.updated', subscriptionObject()),
    ],
    [
      'customer.subscription.deleted',
      () => makeEvent('customer.subscription.deleted', subscriptionObject()),
    ],
    [
      'charge.refunded',
      () =>
        makeEvent('charge.refunded', {
          id: 'ch_1',
          object: 'charge',
          amount: 2500,
          amount_refunded: 2500,
          refunded: true,
          payment_intent: 'pi_1',
          receipt_url: null,
        }),
    ],
    [
      'charge.dispute.created',
      () =>
        makeEvent('charge.dispute.created', {
          id: 'dp_1',
          object: 'dispute',
          charge: 'ch_1',
          payment_intent: 'pi_1',
          amount: 2500,
        }),
    ],
  ]

  beforeEach(() => {
    fakeStripe.invoicePayments.list.mockResolvedValue({
      data: [{ payment: { type: 'payment_intent', payment_intent: 'pi_1' } }],
    })
    fakeStripe.subscriptions.retrieve.mockResolvedValue(subscriptionObject())
  })

  test.each(LEDGER_EVENTS)(
    '%s updates the supporter status last, and refreshes the cached user after commit',
    async (_, makeLedgerEvent) => {
      const steps: string[] = []
      const record = (step: string) => async () => {
        steps.push(step)
      }
      asMockedFunction(insertSupportPayment).mockImplementation(async () => {
        steps.push('write')
        return true
      })
      asMockedFunction(upsertSupportSubscription).mockImplementation(record('write'))
      asMockedFunction(applySupportPaymentRefund).mockImplementation(async () => {
        steps.push('write')
        return { userId: USER_ID }
      })
      asMockedFunction(markSupportPaymentDisputed).mockImplementation(async () => {
        steps.push('write')
        return { userId: USER_ID }
      })
      fakeStripe.paymentIntents.retrieve.mockImplementation(async () => {
        steps.push('stripe')
        return { id: 'pi_1', latest_charge: null }
      })
      fakeStripe.subscriptions.retrieve.mockImplementation(async () => {
        steps.push('stripe')
        return subscriptionObject()
      })
      asMockedFunction(updateSupporterUntil).mockImplementation(async () => {
        steps.push('supporter')
        return true
      })
      asMockedFunction(transact).mockImplementation(async fn => {
        const result = await fn(DB_CLIENT as any)
        steps.push('commit')
        return result
      })
      fakeUserService.getSelfUserInfo.mockImplementation(async () => {
        steps.push('refresh')
        return {}
      })

      expect((await send(makeLedgerEvent())).statusCode).toBe(200)

      expect(updateSupporterUntil).toHaveBeenCalledExactlyOnceWith(USER_ID, DB_CLIENT)
      expect(fakeUserService.getSelfUserInfo).toHaveBeenCalledExactlyOnceWith(
        USER_ID,
        CacheBehavior.ForceRefresh,
      )
      // The user's row stays locked from the update until commit, so Stripe isn't called after it
      const supporterIndex = steps.indexOf('supporter')
      expect(steps.lastIndexOf('write')).toBeLessThan(supporterIndex)
      expect(steps.lastIndexOf('stripe')).toBeLessThan(supporterIndex)
      expect(steps.slice(supporterIndex + 1)).toEqual(['commit', 'refresh'])
    },
  )

  test.each(LEDGER_EVENTS)(
    '%s leaves the cached user alone when the status did not change',
    async (_, makeLedgerEvent) => {
      expect((await send(makeLedgerEvent())).statusCode).toBe(200)

      expect(updateSupporterUntil).toHaveBeenCalledExactlyOnceWith(USER_ID, DB_CLIENT)
      expect(fakeUserService.getSelfUserInfo).not.toHaveBeenCalled()
    },
  )

  test('does not refresh the cached user when the transaction rolls back', async () => {
    asMockedFunction(updateSupporterUntil).mockResolvedValue(true)
    asMockedFunction(transact).mockImplementation(async fn => {
      await fn(DB_CLIENT as any)
      throw new Error('commit failed')
    })

    expect((await send(paidOneTimeSessionEvent())).statusCode).toBe(500)
    expect(fakeUserService.getSelfUserInfo).not.toHaveBeenCalled()
  })

  test('still succeeds when refreshing the cached user fails', async () => {
    asMockedFunction(updateSupporterUntil).mockResolvedValue(true)
    fakeUserService.getSelfUserInfo.mockRejectedValue(new Error('redis down'))

    expect((await send(paidOneTimeSessionEvent())).statusCode).toBe(200)
    expect(fakeUserService.getSelfUserInfo).toHaveBeenCalledOnce()
  })

  test('a refund of an unknown payment updates nobody', async () => {
    asMockedFunction(applySupportPaymentRefund).mockResolvedValue(undefined)

    const response = await send(
      makeEvent('charge.refunded', {
        id: 'ch_1',
        object: 'charge',
        amount: 2500,
        amount_refunded: 2500,
        refunded: true,
        payment_intent: 'pi_unknown',
        receipt_url: null,
      }),
    )

    expect(response.statusCode).toBe(200)
    expect(updateSupporterUntil).not.toHaveBeenCalled()
  })

  test('a dispute of an unknown payment updates nobody', async () => {
    asMockedFunction(markSupportPaymentDisputed).mockResolvedValue(undefined)

    const response = await send(
      makeEvent('charge.dispute.created', {
        id: 'dp_1',
        object: 'dispute',
        charge: 'ch_1',
        payment_intent: 'pi_unknown',
        amount: 2500,
      }),
    )

    expect(response.statusCode).toBe(200)
    expect(updateSupporterUntil).not.toHaveBeenCalled()
  })

  test('a subscription of an unknown customer updates nobody', async () => {
    fakeStripe.subscriptions.retrieve.mockResolvedValue(
      subscriptionObject({ customer: 'cus_unknown' }),
    )

    expect(
      (await send(makeEvent('customer.subscription.updated', subscriptionObject()))).statusCode,
    ).toBe(200)
    expect(updateSupporterUntil).not.toHaveBeenCalled()
  })
})

describe('funding goals', () => {
  const GOAL_ID = '11111111-2222-4333-8444-555555555555'
  // The charge used for a checkout is made at 1000 seconds
  const PAID_AT_MS = 1000 * 1000

  function goal(overrides: Partial<FundingGoal> = {}): FundingGoal {
    return {
      id: GOAL_ID,
      kind: 'dated',
      title: 'New servers',
      description: '',
      targetCents: 100_000,
      startsAt: new Date(PAID_AT_MS - 60_000),
      endsAt: new Date(PAID_AT_MS + 60_000),
      createdAt: new Date(0),
      updatedAt: new Date(0),
      ...overrides,
    }
  }

  function goalSessionEvent(metadata: Record<string, string> | null = { fundingGoalId: GOAL_ID }) {
    return makeEvent('checkout.session.completed', {
      id: 'cs_1',
      object: 'checkout.session',
      mode: 'payment',
      payment_status: 'paid',
      customer: CUSTOMER_ID,
      amount_total: 2500,
      currency: 'usd',
      payment_intent: 'pi_1',
      subscription: null,
      metadata,
    })
  }

  describe('tagging a one-time payment', () => {
    test('tags it with a dated goal that was running when it was paid', async () => {
      asMockedFunction(findFundingGoal).mockResolvedValue(goal())

      expect((await send(goalSessionEvent())).statusCode).toBe(200)
      expect(findFundingGoal).toHaveBeenCalledWith(GOAL_ID, DB_CLIENT)
      expect(insertSupportPayment).toHaveBeenCalledWith(
        expect.objectContaining({ kind: 'oneTime', fundingGoalId: GOAL_ID }),
        DB_CLIENT,
      )
    })

    test.each<[name: string, found: FundingGoal | undefined]>([
      ['that ended before it was paid', goal({ endsAt: new Date(PAID_AT_MS - 1) })],
      ['that ends the moment it was paid', goal({ endsAt: new Date(PAID_AT_MS) })],
      ['that had not started when it was paid', goal({ startsAt: new Date(PAID_AT_MS + 1) })],
      ['that does not exist', undefined],
      ['that is a monthly goal', goal({ kind: 'monthly', endsAt: undefined })],
    ])('records it as ordinary support for a goal %s', async (_, found) => {
      asMockedFunction(findFundingGoal).mockResolvedValue(found)

      expect((await send(goalSessionEvent())).statusCode).toBe(200)
      expect(insertSupportPayment).toHaveBeenCalledWith(
        expect.objectContaining({ kind: 'oneTime', amountCents: 2500, fundingGoalId: undefined }),
        DB_CLIENT,
      )
      expect(fakeFundingGoalService.publishVisibleGoals).not.toHaveBeenCalled()
    })

    test('does not look for a goal when the checkout was not for one', async () => {
      expect((await send(goalSessionEvent(null))).statusCode).toBe(200)
      expect(findFundingGoal).not.toHaveBeenCalled()
      expect(insertSupportPayment).toHaveBeenCalledWith(
        expect.objectContaining({ fundingGoalId: undefined }),
        DB_CLIENT,
      )
    })

    test('never tags a monthly payment', async () => {
      fakeStripe.invoicePayments.list.mockResolvedValue({
        data: [{ payment: { type: 'payment_intent', payment_intent: 'pi_1' } }],
      })

      expect((await send(invoicePaidEvent())).statusCode).toBe(200)
      expect(findFundingGoal).not.toHaveBeenCalled()
      const [payment] = asMockedFunction(insertSupportPayment).mock.calls[0]
      expect(payment.kind).toBe('monthly')
      expect(payment.fundingGoalId).toBeUndefined()
    })
  })

  describe('publishing', () => {
    test('publishes after the transaction commits when a payment toward a goal is recorded', async () => {
      asMockedFunction(findFundingGoal).mockResolvedValue(goal())
      let committed = false
      asMockedFunction(transact).mockImplementation(async fn => {
        const result = await fn(DB_CLIENT as any)
        expect(fakeFundingGoalService.publishVisibleGoals).not.toHaveBeenCalled()
        committed = true
        return result
      })
      fakeFundingGoalService.publishVisibleGoals.mockImplementation(async () => {
        expect(committed).toBe(true)
      })

      expect((await send(goalSessionEvent())).statusCode).toBe(200)
      expect(fakeFundingGoalService.publishVisibleGoals).toHaveBeenCalledOnce()
    })

    test('does not publish when the transaction rolls back', async () => {
      asMockedFunction(findFundingGoal).mockResolvedValue(goal())
      asMockedFunction(transact).mockImplementation(async fn => {
        await fn(DB_CLIENT as any)
        throw new Error('commit failed')
      })

      expect((await send(goalSessionEvent())).statusCode).toBe(500)
      expect(fakeFundingGoalService.publishVisibleGoals).not.toHaveBeenCalled()
    })

    test('does not publish for a payment toward a goal that was already recorded', async () => {
      asMockedFunction(findFundingGoal).mockResolvedValue(goal())
      asMockedFunction(insertSupportPayment).mockResolvedValue(false)

      expect((await send(goalSessionEvent())).statusCode).toBe(200)
      expect(fakeFundingGoalService.publishVisibleGoals).not.toHaveBeenCalled()
    })

    test('does not publish for a one-time payment toward no goal', async () => {
      expect((await send(goalSessionEvent(null))).statusCode).toBe(200)
      expect(fakeFundingGoalService.publishVisibleGoals).not.toHaveBeenCalled()
    })

    function refundEvent() {
      return makeEvent('charge.refunded', {
        id: 'ch_1',
        object: 'charge',
        amount: 2500,
        amount_refunded: 1000,
        refunded: false,
        payment_intent: 'pi_1',
        receipt_url: null,
      })
    }

    function disputeEvent() {
      return makeEvent('charge.dispute.created', {
        id: 'dp_1',
        object: 'dispute',
        charge: 'ch_1',
        payment_intent: 'pi_1',
        amount: 2500,
      })
    }

    test.each([
      ['a refund', refundEvent],
      ['a dispute', disputeEvent],
    ])('publishes for %s of a payment toward a goal', async (_, makePaymentEvent) => {
      asMockedFunction(applySupportPaymentRefund).mockResolvedValue({
        userId: USER_ID,
        fundingGoalId: GOAL_ID,
      })
      asMockedFunction(markSupportPaymentDisputed).mockResolvedValue({
        userId: USER_ID,
        fundingGoalId: GOAL_ID,
      })

      expect((await send(makePaymentEvent())).statusCode).toBe(200)
      expect(fakeFundingGoalService.publishVisibleGoals).toHaveBeenCalledOnce()
    })

    test.each([
      ['a refund', refundEvent],
      ['a dispute', disputeEvent],
    ])('publishes for %s of a monthly payment', async (_, makePaymentEvent) => {
      asMockedFunction(applySupportPaymentRefund).mockResolvedValue({
        userId: USER_ID,
        stripeSubscriptionId: 'sub_1',
      })
      asMockedFunction(markSupportPaymentDisputed).mockResolvedValue({
        userId: USER_ID,
        stripeSubscriptionId: 'sub_1',
      })

      expect((await send(makePaymentEvent())).statusCode).toBe(200)
      expect(fakeFundingGoalService.publishVisibleGoals).toHaveBeenCalledOnce()
    })

    test.each([
      ['a refund', refundEvent],
      ['a dispute', disputeEvent],
    ])(
      'does not publish for %s of a one-time payment toward no goal',
      async (_, makePaymentEvent) => {
        expect((await send(makePaymentEvent())).statusCode).toBe(200)
        expect(fakeFundingGoalService.publishVisibleGoals).not.toHaveBeenCalled()
      },
    )

    describe('monthly support', () => {
      beforeEach(() => {
        fakeStripe.invoicePayments.list.mockResolvedValue({
          data: [{ payment: { type: 'payment_intent', payment_intent: 'pi_1' } }],
        })
        fakeStripe.subscriptions.retrieve.mockResolvedValue(subscriptionObject())
      })

      test('publishes for a recorded monthly payment, renewals included', async () => {
        expect((await send(invoicePaidEvent())).statusCode).toBe(200)
        expect(fakeFundingGoalService.publishVisibleGoals).toHaveBeenCalledOnce()
      })

      test('does not publish for a monthly payment that was already recorded', async () => {
        asMockedFunction(insertSupportPayment).mockResolvedValue(false)

        expect((await send(invoicePaidEvent())).statusCode).toBe(200)
        expect(fakeFundingGoalService.publishVisibleGoals).not.toHaveBeenCalled()
      })

      test.each([
        'customer.subscription.created',
        'customer.subscription.updated',
        'customer.subscription.deleted',
      ])('publishes for every %s event', async type => {
        expect((await send(makeEvent(type, subscriptionObject()))).statusCode).toBe(200)
        expect(upsertSupportSubscription).toHaveBeenCalledOnce()
        expect(fakeFundingGoalService.publishVisibleGoals).toHaveBeenCalledOnce()
      })

      test('publishes for a monthly checkout', async () => {
        const event = makeEvent('checkout.session.completed', {
          id: 'cs_1',
          object: 'checkout.session',
          mode: 'subscription',
          payment_status: 'paid',
          customer: CUSTOMER_ID,
          subscription: 'sub_1',
          payment_intent: null,
        })
        expect((await send(event)).statusCode).toBe(200)
        expect(fakeFundingGoalService.publishVisibleGoals).toHaveBeenCalledOnce()
      })

      test('publishes for a failed monthly payment', async () => {
        const event = makeEvent('invoice.payment_failed', {
          id: 'in_2',
          object: 'invoice',
          customer: CUSTOMER_ID,
          amount_due: 1500,
          currency: 'usd',
          status: 'open',
          billing_reason: 'subscription_cycle',
          attempt_count: 2,
          next_payment_attempt: 9000,
          parent: {
            type: 'subscription_details',
            quote_details: null,
            subscription_details: { subscription: 'sub_1', metadata: null },
          },
        })
        expect((await send(event)).statusCode).toBe(200)
        expect(fakeFundingGoalService.publishVisibleGoals).toHaveBeenCalledOnce()
      })

      test('does not publish for a subscription event that was already processed', async () => {
        asMockedFunction(markStripeEventProcessed).mockResolvedValue(false)

        const event = makeEvent('customer.subscription.updated', subscriptionObject())
        expect((await send(event)).statusCode).toBe(200)
        expect(fakeFundingGoalService.publishVisibleGoals).not.toHaveBeenCalled()
      })

      test("does not publish when a subscription event's transaction rolls back", async () => {
        asMockedFunction(transact).mockImplementation(async fn => {
          await fn(DB_CLIENT as any)
          throw new Error('commit failed')
        })

        const event = makeEvent('customer.subscription.updated', subscriptionObject())
        expect((await send(event)).statusCode).toBe(500)
        expect(fakeFundingGoalService.publishVisibleGoals).not.toHaveBeenCalled()
      })
    })
  })
})
