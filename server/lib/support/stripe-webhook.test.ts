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
import { asMockedFunction } from '../../../common/testing/mocks'
import { makeSbUserId } from '../../../common/users/sb-user-id'
import transact from '../db/transaction'
import { StripeClient } from './stripe-client'
import { registerStripeWebhookRoutes } from './stripe-webhook'
import {
  applySupportPaymentRefund,
  findUserIdForStripeCustomer,
  insertSupportPayment,
  lockSupportSubscription,
  markStripeEventProcessed,
  markSupportPaymentDisputed,
  upsertSupportSubscription,
} from './support-models'

vi.mock('../throttle/create-throttle', () => ({
  default: () => ({ rateLimitWithWait: async () => ({ limited: false, waitMs: 0 }) }),
}))
vi.mock('../logging/logger', () => ({ default: { info: vi.fn(), warn: vi.fn() } }))
vi.mock('../db/transaction', () => ({ default: vi.fn() }))
vi.mock('./support-models', () => ({
  applySupportPaymentRefund: vi.fn(),
  findUserIdForStripeCustomer: vi.fn(),
  insertSupportPayment: vi.fn(),
  lockSupportSubscription: vi.fn(),
  markStripeEventProcessed: vi.fn(),
  markSupportPaymentDisputed: vi.fn(),
  upsertSupportSubscription: vi.fn(),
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
  asMockedFunction(applySupportPaymentRefund).mockResolvedValue(true)
  asMockedFunction(markSupportPaymentDisputed).mockResolvedValue(true)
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
    asMockedFunction(applySupportPaymentRefund).mockResolvedValue(false)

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
    expect(fakeStripe.subscriptions.retrieve).toHaveBeenCalledWith('sub_1')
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
      },
      DB_CLIENT,
    )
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
