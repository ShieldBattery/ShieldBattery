// Stripe's API objects and parameters are snake_case.
/* eslint-disable eslint-core/camelcase */
import Router from '@koa/router'
import got from 'got'
import Koa from 'koa'
import koaBody from 'koa-body'
import { Server } from 'node:http'
import { AddressInfo } from 'node:net'
import Stripe from 'stripe'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { SupportErrorCode, SupportKind } from '../../../common/support/support'
import { asMockedFunction } from '../../../common/testing/mocks'
import { makeSbUserId } from '../../../common/users/sb-user-id'
import transact from '../db/transaction'
import { errorPayloadMiddleware } from '../errors/error-payload-middleware'
import { applyApiRoutes } from '../http/http-api'
import log from '../logging/logger'
import { RedisSubscriber } from '../redis/redis'
import { findSelfById, findUserSupporterUntil } from '../users/user-model'
import { CacheBehavior, UserService } from '../users/user-service'
import { findFundingGoal, FundingGoal } from './funding-goal-models'
import { FundingGoalService } from './funding-goal-service'
import { StripeClient, StripeSupportConfig } from './stripe-client'
import { syncSubscription } from './stripe-event-handler'
import { createCheckoutSessionSchema, SupportApi, updateAmountSchema } from './support-api'
import {
  findLiveSupportSubscription,
  findStripeCustomerId,
  findSupportPayments,
  LiveSupportSubscription,
  markStripeCustomerEmailRemoved,
  saveStripeCustomerId,
} from './support-models'
import { DEFAULT_SUPPORT_PRODUCT_ID, SupportService } from './support-service'

vi.mock('../throttle/create-throttle', () => ({
  default: () => ({ rateLimitWithWait: async () => ({ limited: false, waitMs: 0 }) }),
}))
vi.mock('../users/user-model', () => ({ findSelfById: vi.fn(), findUserSupporterUntil: vi.fn() }))
vi.mock('../logging/logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('../db/transaction', () => ({ default: vi.fn() }))
vi.mock('./stripe-event-handler', () => ({ syncSubscription: vi.fn() }))
vi.mock('./funding-goal-models', () => ({ findFundingGoal: vi.fn() }))
vi.mock('./funding-goal-service', () => ({ FundingGoalService: class {} }))
vi.mock('./support-models', () => ({
  findLiveSupportSubscription: vi.fn(),
  findStripeCustomerId: vi.fn(),
  findSupportPayments: vi.fn(),
  markStripeCustomerEmailRemoved: vi.fn(),
  saveStripeCustomerId: vi.fn(),
}))

const USER_ID = makeSbUserId(42)
const DB_CLIENT = { fake: 'client' }

const fakeStripe = {
  checkout: { sessions: { create: vi.fn(), list: vi.fn(), expire: vi.fn() } },
  customers: { create: vi.fn(), update: vi.fn(), del: vi.fn() },
  subscriptions: { list: vi.fn(), retrieve: vi.fn(), update: vi.fn(), cancel: vi.fn() },
  products: { retrieve: vi.fn(), create: vi.fn() },
  setupIntents: { create: vi.fn(), retrieve: vi.fn() },
  invoices: { pay: vi.fn(), retrieve: vi.fn(), voidInvoice: vi.fn() },
}
const fakeWebhookStripe = { webhook: 'stripe' }
const fakeUserService = { getSelfUserInfo: vi.fn() }
const fakeFundingGoalService = { publishVisibleGoals: vi.fn() }
/** The handlers of every service made, for messages published to the `user` channel. */
const userMessageHandlers: Array<(message: unknown) => void> = []
const fakeRedisSubscriber = {
  subscribe: async (channel: string, handler: (message: unknown) => void) => {
    if (channel === 'user') {
      userMessageHandlers.push(handler)
    }
  },
}

function makeService() {
  return new SupportService(
    stripeClient as StripeClient,
    fakeUserService as unknown as UserService,
    fakeFundingGoalService as unknown as FundingGoalService,
    fakeRedisSubscriber as unknown as RedisSubscriber,
  )
}

const stripeClient: { config: StripeSupportConfig | undefined } = { config: undefined }

function configure(productId?: string) {
  stripeClient.config = {
    stripe: fakeStripe as unknown as Stripe,
    webhookStripe: fakeWebhookStripe as unknown as Stripe,
    publishableKey: 'pk_test_123',
    webhookSecret: 'whsec_test',
    productId,
  }
}

let server: Server
let baseUrl: string

beforeAll(async () => {
  const app = new Koa()
  const router = new Router()
  applyApiRoutes(router, new SupportApi(makeService()))
  app.use(errorPayloadMiddleware())
  app.use(koaBody())
  app.use(async (ctx, next) => {
    if (ctx.get('x-test-logged-in')) {
      ctx.session = { user: { id: USER_ID } } as any
    }
    await next()
  })
  app.use(router.routes()).use(router.allowedMethods())
  server = app.listen(0, '127.0.0.1')
  await new Promise<void>(resolve => server.once('listening', resolve))
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/1/support`
})

afterAll(
  () => new Promise<void>((resolve, reject) => server.close(e => (e ? reject(e) : resolve()))),
)

beforeEach(() => {
  vi.resetAllMocks()
  configure('prod_configured')
  vi.stubEnv('SB_CANONICAL_HOST', 'https://example.test')
  asMockedFunction(transact).mockImplementation(async fn => await fn(DB_CLIENT as any))
  asMockedFunction(findLiveSupportSubscription).mockResolvedValue(undefined)
  asMockedFunction(findStripeCustomerId).mockResolvedValue('cus_existing')
  asMockedFunction(findSupportPayments).mockResolvedValue([])
  asMockedFunction(findUserSupporterUntil).mockResolvedValue(undefined)
  fakeUserService.getSelfUserInfo.mockResolvedValue({})
  fakeFundingGoalService.publishVisibleGoals.mockResolvedValue(undefined)
  fakeStripe.subscriptions.list.mockResolvedValue({ data: [] })
  fakeStripe.checkout.sessions.list.mockResolvedValue({ data: [], has_more: false })
  fakeStripe.checkout.sessions.create.mockResolvedValue({
    id: 'cs_1',
    client_secret: 'cs_1_secret',
  })
})

afterEach(() => {
  vi.unstubAllEnvs()
})

function liveSubscription(
  overrides: Partial<LiveSupportSubscription> = {},
): LiveSupportSubscription {
  return {
    stripeSubscriptionId: 'sub_1',
    userId: USER_ID,
    stripeStatus: 'active',
    amountCents: 1500,
    currency: 'usd',
    cancelAtPeriodEnd: false,
    createdAt: new Date(1_000_000),
    paidMonths: 0,
    ...overrides,
  }
}

function post(path: string, form?: Record<string, string | number>, loggedIn = true) {
  return got.post(`${baseUrl}${path}`, {
    form,
    headers: loggedIn ? { 'x-test-logged-in': '1' } : {},
    throwHttpErrors: false,
    retry: { limit: 0 },
  })
}

function checkout(form: Record<string, string | number>, loggedIn = true) {
  return got.post(`${baseUrl}/checkout-session`, {
    form,
    headers: loggedIn ? { 'x-test-logged-in': '1' } : {},
    throwHttpErrors: false,
    retry: { limit: 0 },
  })
}

function getStatus(loggedIn = true) {
  return got(`${baseUrl}/status`, {
    headers: loggedIn ? { 'x-test-logged-in': '1' } : {},
    throwHttpErrors: false,
    retry: { limit: 0 },
  })
}

describe('createCheckoutSessionSchema', () => {
  test.each<[SupportKind, number]>([
    ['oneTime', 300],
    ['oneTime', 500],
    ['oneTime', 100_000],
    ['monthly', 300],
    ['monthly', 50_000],
  ])('accepts %s of %i cents', (kind, amountCents) => {
    expect(createCheckoutSessionSchema.validate({ kind, amountCents }).error).toBeUndefined()
  })

  test.each<[string, unknown]>([
    ['oneTime', 299],
    ['oneTime', 100_001],
    ['oneTime', 500.5],
    ['monthly', 299],
    ['monthly', 50_001],
    ['monthly', 100_000],
    ['yearly', 500],
    ['oneTime', undefined],
    [undefined as any, 500],
  ])('rejects %s of %s cents', (kind, amountCents) => {
    expect(createCheckoutSessionSchema.validate({ kind, amountCents }).error).toBeDefined()
  })
})

describe('POST /checkout-session', () => {
  test('requires a logged in user', async () => {
    expect((await checkout({ kind: 'oneTime', amountCents: 500 }, false)).statusCode).toBe(401)
    expect(fakeStripe.checkout.sessions.create).not.toHaveBeenCalled()
  })

  test.each([
    { kind: 'oneTime', amountCents: 200 },
    { kind: 'monthly', amountCents: 60_000 },
    { kind: 'lifetime', amountCents: 500 },
  ])('rejects an invalid request %o', async form => {
    expect((await checkout(form)).statusCode).toBe(400)
    expect(fakeStripe.checkout.sessions.create).not.toHaveBeenCalled()
  })

  test("creates a one-time payment session for the user's existing customer", async () => {
    const response = await checkout({ kind: 'oneTime', amountCents: 2500 })

    expect(response.statusCode).toBe(200)
    expect(JSON.parse(response.body)).toEqual({
      clientSecret: 'cs_1_secret',
      publishableKey: 'pk_test_123',
    })
    expect(fakeStripe.customers.create).not.toHaveBeenCalled()
    expect(fakeStripe.checkout.sessions.create).toHaveBeenCalledWith({
      ui_mode: 'elements',
      mode: 'payment',
      customer: 'cus_existing',
      client_reference_id: '42',
      metadata: { sbUserId: '42' },
      line_items: [
        {
          quantity: 1,
          price_data: {
            currency: 'usd',
            product: 'prod_configured',
            unit_amount: 2500,
            recurring: undefined,
          },
        },
      ],
      allowed_payment_method_types: ['card'],
      adaptive_pricing: { enabled: false },
      payment_intent_data: { metadata: { sbUserId: '42' } },
      subscription_data: undefined,
      return_url: 'https://example.test/support?session_id={CHECKOUT_SESSION_ID}',
    })
  })

  test('creates a monthly subscription session', async () => {
    const response = await checkout({ kind: 'monthly', amountCents: 1500 })

    expect(response.statusCode).toBe(200)
    expect(fakeStripe.checkout.sessions.create).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: 'subscription',
        line_items: [
          {
            quantity: 1,
            price_data: {
              currency: 'usd',
              product: 'prod_configured',
              unit_amount: 1500,
              recurring: { interval: 'month' },
            },
          },
        ],
        payment_intent_data: undefined,
        subscription_data: { metadata: { sbUserId: '42' } },
      }),
    )
  })

  test('refuses a second monthly subscription', async () => {
    asMockedFunction(findLiveSupportSubscription).mockResolvedValue(liveSubscription())

    const response = await checkout({ kind: 'monthly', amountCents: 1500 })

    expect(response.statusCode).toBe(409)
    expect(JSON.parse(response.body)).toMatchObject({ code: SupportErrorCode.AlreadySubscribed })
    expect(fakeStripe.checkout.sessions.create).not.toHaveBeenCalled()
  })

  test('refuses a second monthly subscription that Stripe has but we have not stored yet', async () => {
    fakeStripe.subscriptions.list.mockResolvedValue({
      data: [
        { id: 'sub_canceled', status: 'canceled' },
        { id: 'sub_new', status: 'active' },
      ],
    })

    const response = await checkout({ kind: 'monthly', amountCents: 1500 })

    expect(response.statusCode).toBe(409)
    expect(JSON.parse(response.body)).toMatchObject({ code: SupportErrorCode.AlreadySubscribed })
    expect(fakeStripe.checkout.sessions.create).not.toHaveBeenCalled()
  })

  test('expires the open monthly checkouts of the customer before creating a monthly one', async () => {
    fakeStripe.checkout.sessions.list.mockResolvedValue({
      data: [
        { id: 'cs_old_monthly', mode: 'subscription' },
        { id: 'cs_one_time', mode: 'payment' },
        { id: 'cs_older_monthly', mode: 'subscription' },
      ],
      has_more: false,
    })

    const response = await checkout({ kind: 'monthly', amountCents: 1500 })

    expect(response.statusCode).toBe(200)
    expect(fakeStripe.checkout.sessions.list).toHaveBeenCalledExactlyOnceWith({
      customer: 'cus_existing',
      status: 'open',
      limit: 100,
      starting_after: undefined,
    })
    expect(fakeStripe.checkout.sessions.expire.mock.calls).toEqual([
      ['cs_old_monthly'],
      ['cs_older_monthly'],
    ])
    expect(fakeStripe.checkout.sessions.expire.mock.invocationCallOrder.at(-1)).toBeLessThan(
      fakeStripe.subscriptions.list.mock.invocationCallOrder[0],
    )
    expect(fakeStripe.checkout.sessions.create).toHaveBeenCalledOnce()
  })

  test('lists every page of open checkouts before expiring any', async () => {
    fakeStripe.checkout.sessions.list
      .mockResolvedValueOnce({ data: [{ id: 'cs_a', mode: 'subscription' }], has_more: true })
      .mockResolvedValueOnce({ data: [{ id: 'cs_b', mode: 'subscription' }], has_more: false })

    expect((await checkout({ kind: 'monthly', amountCents: 1500 })).statusCode).toBe(200)

    expect(fakeStripe.checkout.sessions.list).toHaveBeenLastCalledWith(
      expect.objectContaining({ starting_after: 'cs_a' }),
    )
    expect(fakeStripe.checkout.sessions.list.mock.invocationCallOrder[1]).toBeLessThan(
      fakeStripe.checkout.sessions.expire.mock.invocationCallOrder[0],
    )
    expect(fakeStripe.checkout.sessions.expire.mock.calls).toEqual([['cs_a'], ['cs_b']])
  })

  test('creates a monthly checkout when an old one is no longer open to expire', async () => {
    fakeStripe.checkout.sessions.list.mockResolvedValue({
      data: [
        { id: 'cs_completed', mode: 'subscription' },
        { id: 'cs_old_monthly', mode: 'subscription' },
      ],
      has_more: false,
    })
    fakeStripe.checkout.sessions.expire.mockRejectedValueOnce(
      new Stripe.errors.StripeInvalidRequestError({
        message: 'Only Checkout Sessions with a status of open can be expired',
        type: 'invalid_request_error',
        statusCode: 400,
      } as any),
    )

    const response = await checkout({ kind: 'monthly', amountCents: 1500 })

    expect(response.statusCode).toBe(200)
    expect(fakeStripe.checkout.sessions.expire).toHaveBeenCalledTimes(2)
    expect(fakeStripe.checkout.sessions.create).toHaveBeenCalledOnce()
  })

  test('refuses a monthly checkout when an old one completed before it could be expired', async () => {
    fakeStripe.checkout.sessions.list.mockResolvedValue({
      data: [{ id: 'cs_completed', mode: 'subscription' }],
      has_more: false,
    })
    fakeStripe.checkout.sessions.expire.mockRejectedValue(
      new Stripe.errors.StripeInvalidRequestError({
        message: 'Only Checkout Sessions with a status of open can be expired',
        type: 'invalid_request_error',
        statusCode: 400,
      } as any),
    )
    fakeStripe.subscriptions.list.mockResolvedValue({
      data: [{ id: 'sub_from_old_checkout', status: 'active' }],
    })

    const response = await checkout({ kind: 'monthly', amountCents: 1500 })

    expect(response.statusCode).toBe(409)
    expect(JSON.parse(response.body)).toMatchObject({ code: SupportErrorCode.AlreadySubscribed })
    expect(fakeStripe.checkout.sessions.create).not.toHaveBeenCalled()
  })

  test('fails a monthly checkout when Stripe fails to expire an old one', async () => {
    fakeStripe.checkout.sessions.list.mockResolvedValue({
      data: [{ id: 'cs_old_monthly', mode: 'subscription' }],
      has_more: false,
    })
    fakeStripe.checkout.sessions.expire.mockRejectedValue(
      new Stripe.errors.StripeAPIError({ message: 'Stripe is down', type: 'api_error' } as any),
    )

    const response = await checkout({ kind: 'monthly', amountCents: 1500 })

    expect(response.statusCode).toBe(500)
    expect(fakeStripe.checkout.sessions.create).not.toHaveBeenCalled()
  })

  test('leaves open checkouts alone when creating a one-time one', async () => {
    expect((await checkout({ kind: 'oneTime', amountCents: 500 })).statusCode).toBe(200)

    expect(fakeStripe.checkout.sessions.list).not.toHaveBeenCalled()
    expect(fakeStripe.checkout.sessions.expire).not.toHaveBeenCalled()
  })

  test('creates and stores a customer for a user without one', async () => {
    asMockedFunction(findStripeCustomerId).mockResolvedValue(undefined)
    asMockedFunction(findSelfById).mockResolvedValue({ email: 'user@example.test' } as any)
    fakeStripe.customers.create.mockResolvedValue({ id: 'cus_new' })
    asMockedFunction(saveStripeCustomerId).mockResolvedValue('cus_new')

    expect((await checkout({ kind: 'oneTime', amountCents: 500 })).statusCode).toBe(200)
    expect(fakeStripe.customers.create).toHaveBeenCalledWith({
      email: 'user@example.test',
      metadata: { sbUserId: '42' },
    })
    expect(saveStripeCustomerId).toHaveBeenCalledWith(USER_ID, 'cus_new')
    expect(fakeStripe.checkout.sessions.create).toHaveBeenCalledWith(
      expect.objectContaining({ customer: 'cus_new' }),
    )
  })

  test('deletes the customer it created when another request stored one first', async () => {
    asMockedFunction(findStripeCustomerId).mockResolvedValue(undefined)
    asMockedFunction(findSelfById).mockResolvedValue({ email: 'user@example.test' } as any)
    fakeStripe.customers.create.mockResolvedValue({ id: 'cus_new' })
    fakeStripe.customers.del.mockResolvedValue({ id: 'cus_new', deleted: true })
    asMockedFunction(saveStripeCustomerId).mockResolvedValue('cus_stored')

    expect((await checkout({ kind: 'oneTime', amountCents: 500 })).statusCode).toBe(200)
    expect(fakeStripe.customers.del).toHaveBeenCalledExactlyOnceWith('cus_new')
    expect(fakeStripe.checkout.sessions.create).toHaveBeenCalledWith(
      expect.objectContaining({ customer: 'cus_stored' }),
    )
  })

  test('uses the stored customer even if deleting the one it created fails', async () => {
    asMockedFunction(findStripeCustomerId).mockResolvedValue(undefined)
    asMockedFunction(findSelfById).mockResolvedValue({ email: 'user@example.test' } as any)
    fakeStripe.customers.create.mockResolvedValue({ id: 'cus_new' })
    fakeStripe.customers.del.mockRejectedValue(new Error('stripe down'))
    asMockedFunction(saveStripeCustomerId).mockResolvedValue('cus_stored')

    expect((await checkout({ kind: 'oneTime', amountCents: 500 })).statusCode).toBe(200)
    expect(fakeStripe.customers.del).toHaveBeenCalledExactlyOnceWith('cus_new')
    expect(log.error).toHaveBeenCalled()
    expect(fakeStripe.checkout.sessions.create).toHaveBeenCalledWith(
      expect.objectContaining({ customer: 'cus_stored' }),
    )
  })

  test('creates the default product when none is configured, once', async () => {
    configure(undefined)
    fakeStripe.products.retrieve.mockRejectedValue(
      new Stripe.errors.StripeInvalidRequestError({
        message: 'No such product',
        type: 'invalid_request_error',
        statusCode: 404,
      } as any),
    )
    fakeStripe.products.create.mockResolvedValue({ id: DEFAULT_SUPPORT_PRODUCT_ID })

    expect((await checkout({ kind: 'oneTime', amountCents: 500 })).statusCode).toBe(200)
    expect((await checkout({ kind: 'oneTime', amountCents: 1000 })).statusCode).toBe(200)

    expect(fakeStripe.products.create).toHaveBeenCalledExactlyOnceWith({
      id: DEFAULT_SUPPORT_PRODUCT_ID,
      name: 'ShieldBattery Supporter',
    })
    expect(fakeStripe.checkout.sessions.create).toHaveBeenLastCalledWith(
      expect.objectContaining({
        line_items: [
          expect.objectContaining({
            price_data: expect.objectContaining({ product: DEFAULT_SUPPORT_PRODUCT_ID }),
          }),
        ],
      }),
    )
  })

  test('answers 503 when Stripe is not configured', async () => {
    stripeClient.config = undefined

    const response = await checkout({ kind: 'oneTime', amountCents: 500 })

    expect(response.statusCode).toBe(503)
    expect(JSON.parse(response.body)).toMatchObject({ code: SupportErrorCode.NotConfigured })
  })
})

describe('GET /status', () => {
  test('requires a logged in user', async () => {
    expect((await getStatus(false)).statusCode).toBe(401)
  })

  test("returns the user's subscription and payments", async () => {
    asMockedFunction(findLiveSupportSubscription).mockResolvedValue(
      liveSubscription({
        stripeStatus: 'past_due',
        currentPeriodEnd: new Date(5_000_000),
        cancelAtPeriodEnd: true,
        paidMonths: 3,
        cardBrand: 'visa',
        cardLast4: '4242',
        cardExpMonth: 12,
        cardExpYear: 2030,
        retryAt: new Date(6_000_000),
      }),
    )
    asMockedFunction(findSupportPayments).mockResolvedValue([
      {
        id: '7',
        userId: USER_ID,
        kind: 'monthly',
        amountCents: 1500,
        currency: 'usd',
        status: 'partiallyRefunded',
        refundedCents: 500,
        stripePaymentIntentId: 'pi_1',
        stripeInvoiceId: 'in_1',
        stripeSubscriptionId: 'sub_1',
        receiptUrl: 'https://pay.stripe.com/receipts/1',
        paidAt: new Date(2_000_000),
        createdAt: new Date(2_000_000),
        updatedAt: new Date(3_000_000),
      },
      {
        id: '6',
        userId: USER_ID,
        kind: 'oneTime',
        amountCents: 1000,
        currency: 'usd',
        status: 'paid',
        refundedCents: 0,
        stripePaymentIntentId: 'pi_0',
        fundingGoalId: 'goal-1',
        paidAt: new Date(1_500_000),
        createdAt: new Date(1_500_000),
        updatedAt: new Date(1_500_000),
      },
    ])

    const response = await getStatus()

    expect(response.statusCode).toBe(200)
    expect(findSupportPayments).toHaveBeenCalledWith(USER_ID, 50)
    expect(JSON.parse(response.body)).toEqual({
      enabled: true,
      publishableKey: 'pk_test_123',
      subscription: {
        amountCents: 1500,
        currency: 'usd',
        status: 'past_due',
        currentPeriodEnd: 5_000_000,
        cancelAtPeriodEnd: true,
        startedAt: 1_000_000,
        paidMonths: 3,
        card: { brand: 'visa', last4: '4242', expMonth: 12, expYear: 2030 },
        retryAt: 6_000_000,
      },
      payments: [
        {
          id: '7',
          kind: 'monthly',
          amountCents: 1500,
          currency: 'usd',
          status: 'partiallyRefunded',
          refundedCents: 500,
          paidAt: 2_000_000,
          receiptUrl: 'https://pay.stripe.com/receipts/1',
        },
        {
          id: '6',
          kind: 'oneTime',
          amountCents: 1000,
          currency: 'usd',
          status: 'paid',
          refundedCents: 0,
          paidAt: 1_500_000,
          fundingGoalId: 'goal-1',
        },
      ],
    })
  })

  test('says until when the user has the Supporter badge', async () => {
    const supporterUntil = new Date(Date.now() + 10 * 24 * 60 * 60 * 1000)
    asMockedFunction(findUserSupporterUntil).mockResolvedValue(supporterUntil)

    const response = await getStatus()

    expect(response.statusCode).toBe(200)
    expect(findUserSupporterUntil).toHaveBeenCalledWith(USER_ID)
    expect(JSON.parse(response.body).supporterUntil).toBe(Number(supporterUntil))
  })

  test('leaves out a Supporter badge that has run out', async () => {
    asMockedFunction(findUserSupporterUntil).mockResolvedValue(new Date(Date.now() - 1000))

    const response = await getStatus()

    expect(response.statusCode).toBe(200)
    expect(JSON.parse(response.body)).not.toHaveProperty('supporterUntil')
  })

  test('says payments are disabled when Stripe is not configured', async () => {
    stripeClient.config = undefined

    const response = await getStatus()

    expect(response.statusCode).toBe(200)
    expect(JSON.parse(response.body)).toEqual({ enabled: false, payments: [] })
  })
})

describe('updateAmountSchema', () => {
  test.each([300, 1500, 50_000])('accepts %i cents', amountCents => {
    expect(updateAmountSchema.validate({ amountCents }).error).toBeUndefined()
  })

  test.each([299, 50_001, 500.5, undefined])('rejects %s cents', amountCents => {
    expect(updateAmountSchema.validate({ amountCents }).error).toBeDefined()
  })
})

describe('POST /subscription/amount', () => {
  beforeEach(() => {
    asMockedFunction(findLiveSupportSubscription).mockResolvedValue(liveSubscription())
    fakeStripe.subscriptions.retrieve.mockResolvedValue({
      id: 'sub_1',
      items: { data: [{ id: 'si_1', price: { product: 'prod_old', currency: 'usd' } }] },
    })
    fakeStripe.subscriptions.update.mockResolvedValue({ id: 'sub_1' })
  })

  test('requires a logged in user', async () => {
    expect((await post('/subscription/amount', { amountCents: 2500 }, false)).statusCode).toBe(401)
  })

  test('changes the amount from the next payment on, then stores the subscription', async () => {
    const response = await post('/subscription/amount', { amountCents: 2500 })

    expect(response.statusCode).toBe(200)
    expect(fakeStripe.subscriptions.update).toHaveBeenCalledExactlyOnceWith('sub_1', {
      items: [
        {
          id: 'si_1',
          price_data: {
            currency: 'usd',
            product: 'prod_old',
            unit_amount: 2500,
            recurring: { interval: 'month' },
          },
        },
      ],
      proration_behavior: 'none',
    })
    expect(syncSubscription).toHaveBeenCalledExactlyOnceWith(fakeWebhookStripe, 'sub_1', DB_CLIENT)
    expect(asMockedFunction(syncSubscription).mock.invocationCallOrder[0]).toBeGreaterThan(
      fakeStripe.subscriptions.update.mock.invocationCallOrder[0],
    )
    expect(JSON.parse(response.body)).toMatchObject({
      enabled: true,
      subscription: { amountCents: 1500, status: 'active' },
    })
  })

  test('changes nothing in Stripe when the amount is the same', async () => {
    const response = await post('/subscription/amount', { amountCents: 1500 })

    expect(response.statusCode).toBe(200)
    expect(fakeStripe.subscriptions.retrieve).not.toHaveBeenCalled()
    expect(fakeStripe.subscriptions.update).not.toHaveBeenCalled()
    expect(JSON.parse(response.body)).toMatchObject({ subscription: { amountCents: 1500 } })
  })

  test.each([299, 50_001, 'abc'])('rejects an amount of %s', async amountCents => {
    expect((await post('/subscription/amount', { amountCents })).statusCode).toBe(400)
    expect(fakeStripe.subscriptions.update).not.toHaveBeenCalled()
  })

  test('answers 409 for a user without a subscription', async () => {
    asMockedFunction(findLiveSupportSubscription).mockResolvedValue(undefined)

    const response = await post('/subscription/amount', { amountCents: 2500 })

    expect(response.statusCode).toBe(409)
    expect(JSON.parse(response.body)).toMatchObject({ code: SupportErrorCode.NoSubscription })
    expect(fakeStripe.subscriptions.update).not.toHaveBeenCalled()
  })

  test('answers 503 when Stripe is not configured', async () => {
    stripeClient.config = undefined

    const response = await post('/subscription/amount', { amountCents: 2500 })

    expect(response.statusCode).toBe(503)
    expect(JSON.parse(response.body)).toMatchObject({ code: SupportErrorCode.NotConfigured })
  })

  test('still answers with the status when storing the changed subscription fails', async () => {
    asMockedFunction(syncSubscription).mockRejectedValue(new Error('timed out'))

    expect((await post('/subscription/amount', { amountCents: 2500 })).statusCode).toBe(200)
    expect(fakeStripe.subscriptions.update).toHaveBeenCalledOnce()
  })
})

describe('POST /subscription/cancel and /subscription/resume', () => {
  beforeEach(() => {
    asMockedFunction(findLiveSupportSubscription).mockResolvedValue(liveSubscription())
    fakeStripe.subscriptions.update.mockResolvedValue({ id: 'sub_1' })
  })

  test('cancel ends the subscription with the month already paid for', async () => {
    const response = await post('/subscription/cancel')

    expect(response.statusCode).toBe(200)
    expect(fakeStripe.subscriptions.update).toHaveBeenCalledExactlyOnceWith('sub_1', {
      cancel_at_period_end: true,
    })
    expect(fakeStripe.subscriptions.cancel).not.toHaveBeenCalled()
    expect(syncSubscription).toHaveBeenCalledExactlyOnceWith(fakeWebhookStripe, 'sub_1', DB_CLIENT)
    expect(JSON.parse(response.body)).toMatchObject({ subscription: { amountCents: 1500 } })
  })

  test('cancel ends a past-due subscription now and calls off its failed payment', async () => {
    asMockedFunction(findLiveSupportSubscription).mockResolvedValue(
      liveSubscription({ stripeStatus: 'past_due' }),
    )
    fakeStripe.subscriptions.cancel.mockResolvedValue({
      id: 'sub_1',
      status: 'canceled',
      latest_invoice: { id: 'in_failed', status: 'open' },
    })

    const response = await post('/subscription/cancel')

    expect(response.statusCode).toBe(200)
    expect(fakeStripe.subscriptions.update).not.toHaveBeenCalled()
    expect(fakeStripe.subscriptions.cancel).toHaveBeenCalledExactlyOnceWith('sub_1', {
      invoice_now: false,
      prorate: false,
      expand: ['latest_invoice'],
    })
    expect(fakeStripe.invoices.voidInvoice).toHaveBeenCalledExactlyOnceWith('in_failed')
    expect(syncSubscription).toHaveBeenCalledOnce()
  })

  test("refreshes the user's cached info when their supporter status changed", async () => {
    asMockedFunction(syncSubscription).mockResolvedValue(USER_ID)

    expect((await post('/subscription/cancel')).statusCode).toBe(200)
    expect(fakeUserService.getSelfUserInfo).toHaveBeenCalledExactlyOnceWith(
      USER_ID,
      CacheBehavior.ForceRefresh,
    )
  })

  test("leaves the user's cached info alone when their supporter status did not change", async () => {
    asMockedFunction(syncSubscription).mockResolvedValue(undefined)

    expect((await post('/subscription/cancel')).statusCode).toBe(200)
    expect(fakeUserService.getSelfUserInfo).not.toHaveBeenCalled()
  })

  test('still succeeds when refreshing the cached info fails', async () => {
    asMockedFunction(syncSubscription).mockResolvedValue(USER_ID)
    fakeUserService.getSelfUserInfo.mockRejectedValue(new Error('redis down'))

    expect((await post('/subscription/cancel')).statusCode).toBe(200)
    expect(fakeUserService.getSelfUserInfo).toHaveBeenCalledOnce()
  })

  test('resume keeps the subscription renewing', async () => {
    asMockedFunction(findLiveSupportSubscription).mockResolvedValue(
      liveSubscription({ cancelAtPeriodEnd: true }),
    )

    const response = await post('/subscription/resume')

    expect(response.statusCode).toBe(200)
    expect(fakeStripe.subscriptions.update).toHaveBeenCalledExactlyOnceWith('sub_1', {
      cancel_at_period_end: false,
    })
    expect(syncSubscription).toHaveBeenCalledOnce()
  })

  test.each(['/subscription/cancel', '/subscription/resume'])(
    '%s answers 409 for a user without a subscription',
    async path => {
      asMockedFunction(findLiveSupportSubscription).mockResolvedValue(undefined)

      const response = await post(path)

      expect(response.statusCode).toBe(409)
      expect(JSON.parse(response.body)).toMatchObject({ code: SupportErrorCode.NoSubscription })
      expect(fakeStripe.subscriptions.update).not.toHaveBeenCalled()
    },
  )
})

describe('POST /subscription/card-setup', () => {
  test("creates a card SetupIntent for the user's customer", async () => {
    asMockedFunction(findLiveSupportSubscription).mockResolvedValue(liveSubscription())
    fakeStripe.setupIntents.create.mockResolvedValue({ id: 'seti_1', client_secret: 'seti_secret' })

    const response = await post('/subscription/card-setup')

    expect(response.statusCode).toBe(200)
    expect(JSON.parse(response.body)).toEqual({
      clientSecret: 'seti_secret',
      publishableKey: 'pk_test_123',
    })
    expect(fakeStripe.setupIntents.create).toHaveBeenCalledExactlyOnceWith({
      customer: 'cus_existing',
      allowed_payment_method_types: ['card'],
      usage: 'off_session',
      metadata: { sbUserId: '42' },
    })
  })

  test('answers 409 for a user without a subscription', async () => {
    const response = await post('/subscription/card-setup')

    expect(response.statusCode).toBe(409)
    expect(fakeStripe.setupIntents.create).not.toHaveBeenCalled()
  })
})

describe('POST /subscription/card', () => {
  function succeededSetupIntent(overrides: Record<string, unknown> = {}) {
    return {
      id: 'seti_1',
      customer: 'cus_existing',
      status: 'succeeded',
      payment_method: 'pm_new',
      ...overrides,
    }
  }

  beforeEach(() => {
    asMockedFunction(findLiveSupportSubscription).mockResolvedValue(liveSubscription())
    fakeStripe.setupIntents.retrieve.mockResolvedValue(succeededSetupIntent())
    fakeStripe.subscriptions.update.mockResolvedValue({
      id: 'sub_1',
      latest_invoice: { id: 'in_1', status: 'paid' },
    })
    fakeStripe.customers.update.mockResolvedValue({ id: 'cus_existing' })
  })

  test("makes the card the subscription's and the customer's default", async () => {
    const response = await post('/subscription/card', { setupIntentId: 'seti_1' })

    expect(response.statusCode).toBe(200)
    expect(fakeStripe.setupIntents.retrieve).toHaveBeenCalledWith('seti_1')
    expect(fakeStripe.subscriptions.update).toHaveBeenCalledExactlyOnceWith('sub_1', {
      default_payment_method: 'pm_new',
      expand: ['latest_invoice'],
    })
    expect(fakeStripe.customers.update).toHaveBeenCalledExactlyOnceWith('cus_existing', {
      invoice_settings: { default_payment_method: 'pm_new' },
    })
    expect(fakeStripe.invoices.pay).not.toHaveBeenCalled()
    expect(syncSubscription).toHaveBeenCalledExactlyOnceWith(fakeWebhookStripe, 'sub_1', DB_CLIENT)
    expect(JSON.parse(response.body)).toMatchObject({
      status: { enabled: true, subscription: { amountCents: 1500 } },
      retryFailed: false,
    })
  })

  test('pays a failed renewal with the new card', async () => {
    fakeStripe.subscriptions.update.mockResolvedValue({
      id: 'sub_1',
      latest_invoice: { id: 'in_1', status: 'open' },
    })
    fakeStripe.invoices.pay.mockResolvedValue({ id: 'in_1', status: 'paid' })

    const response = await post('/subscription/card', { setupIntentId: 'seti_1' })

    expect(response.statusCode).toBe(200)
    expect(fakeStripe.invoices.pay).toHaveBeenCalledExactlyOnceWith('in_1', {
      payment_method: 'pm_new',
      off_session: false,
    })
    expect(JSON.parse(response.body)).toMatchObject({ retryFailed: false })
    expect(JSON.parse(response.body).paymentActionClientSecret).toBeUndefined()
  })

  test('hands back the payment to authenticate when the bank asks for it', async () => {
    fakeStripe.subscriptions.update.mockResolvedValue({
      id: 'sub_1',
      latest_invoice: { id: 'in_1', status: 'open' },
    })
    fakeStripe.invoices.pay.mockRejectedValue(
      new Stripe.errors.StripeInvalidRequestError({
        message: 'This payment requires additional user action before it can be completed.',
        type: 'invalid_request_error',
        code: 'invoice_payment_intent_requires_action',
        statusCode: 402,
      } as any),
    )
    fakeStripe.invoices.retrieve.mockResolvedValue({
      id: 'in_1',
      confirmation_secret: { client_secret: 'pi_secret', type: 'payment_intent' },
    })

    const response = await post('/subscription/card', { setupIntentId: 'seti_1' })

    expect(response.statusCode).toBe(200)
    expect(fakeStripe.invoices.retrieve).toHaveBeenCalledExactlyOnceWith('in_1', {
      expand: ['confirmation_secret'],
    })
    expect(JSON.parse(response.body)).toMatchObject({
      retryFailed: false,
      paymentActionClientSecret: 'pi_secret',
    })
    expect(syncSubscription).toHaveBeenCalledOnce()
  })

  test('reports a failed retry when the payment to authenticate has no client secret', async () => {
    fakeStripe.subscriptions.update.mockResolvedValue({
      id: 'sub_1',
      latest_invoice: { id: 'in_1', status: 'open' },
    })
    fakeStripe.invoices.pay.mockRejectedValue(
      new Stripe.errors.StripeInvalidRequestError({
        message: 'This payment requires additional user action before it can be completed.',
        type: 'invalid_request_error',
        code: 'invoice_payment_intent_requires_action',
        statusCode: 402,
      } as any),
    )
    fakeStripe.invoices.retrieve.mockResolvedValue({ id: 'in_1', confirmation_secret: null })

    const response = await post('/subscription/card', { setupIntentId: 'seti_1' })

    expect(response.statusCode).toBe(200)
    expect(JSON.parse(response.body)).toMatchObject({ retryFailed: true })
    expect(JSON.parse(response.body).paymentActionClientSecret).toBeUndefined()
  })

  test('saves the card and says so when paying the failed renewal is declined', async () => {
    fakeStripe.subscriptions.update.mockResolvedValue({
      id: 'sub_1',
      latest_invoice: { id: 'in_1', status: 'open' },
    })
    fakeStripe.invoices.pay.mockRejectedValue(
      new Stripe.errors.StripeCardError({
        message: 'Your card was declined.',
        type: 'card_error',
        code: 'card_declined',
      } as any),
    )

    const response = await post('/subscription/card', { setupIntentId: 'seti_1' })

    expect(response.statusCode).toBe(200)
    expect(JSON.parse(response.body)).toMatchObject({ retryFailed: true })
    expect(syncSubscription).toHaveBeenCalledOnce()
  })

  test('fails when paying the failed renewal fails for another reason', async () => {
    fakeStripe.subscriptions.update.mockResolvedValue({
      id: 'sub_1',
      latest_invoice: { id: 'in_1', status: 'open' },
    })
    fakeStripe.invoices.pay.mockRejectedValue(
      new Stripe.errors.StripeAPIError({ message: 'Stripe is down', type: 'api_error' } as any),
    )

    expect((await post('/subscription/card', { setupIntentId: 'seti_1' })).statusCode).toBe(500)
  })

  test.each([
    ['belongs to another customer', { customer: 'cus_other' }],
    ['has no customer', { customer: null }],
    ['has not succeeded', { status: 'requires_payment_method' }],
    ['has no payment method', { payment_method: null }],
  ])('refuses a SetupIntent that %s', async (_, overrides) => {
    fakeStripe.setupIntents.retrieve.mockResolvedValue(succeededSetupIntent(overrides))

    const response = await post('/subscription/card', { setupIntentId: 'seti_1' })

    expect(response.statusCode).toBe(400)
    expect(JSON.parse(response.body)).toMatchObject({ code: SupportErrorCode.InvalidCardSetup })
    expect(fakeStripe.subscriptions.update).not.toHaveBeenCalled()
    expect(fakeStripe.customers.update).not.toHaveBeenCalled()
  })

  test('refuses a SetupIntent that Stripe does not have', async () => {
    fakeStripe.setupIntents.retrieve.mockRejectedValue(
      new Stripe.errors.StripeInvalidRequestError({
        message: 'No such setupintent',
        type: 'invalid_request_error',
        statusCode: 404,
      } as any),
    )

    const response = await post('/subscription/card', { setupIntentId: 'seti_missing' })

    expect(response.statusCode).toBe(400)
    expect(JSON.parse(response.body)).toMatchObject({ code: SupportErrorCode.InvalidCardSetup })
  })

  test.each(['', 'pm_123', 'seti_../../customers'])(
    'rejects a SetupIntent id of %j',
    async setupIntentId => {
      expect((await post('/subscription/card', { setupIntentId })).statusCode).toBe(400)
      expect(fakeStripe.setupIntents.retrieve).not.toHaveBeenCalled()
    },
  )

  test('answers 409 for a user without a subscription', async () => {
    asMockedFunction(findLiveSupportSubscription).mockResolvedValue(undefined)

    const response = await post('/subscription/card', { setupIntentId: 'seti_1' })

    expect(response.statusCode).toBe(409)
    expect(fakeStripe.setupIntents.retrieve).not.toHaveBeenCalled()
  })
})

describe('SupportService.stopRenewal', () => {
  test('sets a renewing subscription to end with the month already paid for', async () => {
    asMockedFunction(findLiveSupportSubscription).mockResolvedValue(liveSubscription())
    fakeStripe.subscriptions.update.mockResolvedValue({ id: 'sub_1' })
    const service = makeService()

    await service.stopRenewal(USER_ID)

    expect(fakeStripe.subscriptions.update).toHaveBeenCalledExactlyOnceWith('sub_1', {
      cancel_at_period_end: true,
    })
    expect(syncSubscription).toHaveBeenCalledExactlyOnceWith(fakeWebhookStripe, 'sub_1', DB_CLIENT)
  })

  test('ends a past-due subscription now', async () => {
    asMockedFunction(findLiveSupportSubscription).mockResolvedValue(
      liveSubscription({ stripeStatus: 'past_due' }),
    )
    fakeStripe.subscriptions.cancel.mockResolvedValue({
      id: 'sub_1',
      status: 'canceled',
      latest_invoice: { id: 'in_failed', status: 'open' },
    })
    const service = makeService()

    await service.stopRenewal(USER_ID)

    expect(fakeStripe.subscriptions.cancel).toHaveBeenCalledOnce()
    expect(fakeStripe.invoices.voidInvoice).toHaveBeenCalledExactlyOnceWith('in_failed')
  })

  test.each([
    ['no subscription', undefined],
    ['a subscription that already ends', liveSubscription({ cancelAtPeriodEnd: true })],
  ])('does nothing for a user with %s', async (_, subscription) => {
    asMockedFunction(findLiveSupportSubscription).mockResolvedValue(subscription)
    const service = makeService()

    await service.stopRenewal(USER_ID)

    expect(fakeStripe.subscriptions.update).not.toHaveBeenCalled()
    expect(fakeStripe.subscriptions.cancel).not.toHaveBeenCalled()
  })

  test('does nothing when Stripe is not configured', async () => {
    stripeClient.config = undefined
    const service = makeService()

    await service.stopRenewal(USER_ID)

    expect(findLiveSupportSubscription).not.toHaveBeenCalled()
  })

  test('fails when Stripe cannot be reached', async () => {
    asMockedFunction(findLiveSupportSubscription).mockResolvedValue(liveSubscription())
    fakeStripe.subscriptions.update.mockRejectedValue(
      new Stripe.errors.StripeConnectionError({ message: 'socket hang up' } as any),
    )
    const service = makeService()

    await expect(service.stopRenewal(USER_ID)).rejects.toThrow('socket hang up')
  })
})

describe('SupportService.cancelSubscriptionNow', () => {
  test('ends the subscription right away without a refund, then stores it', async () => {
    fakeStripe.subscriptions.cancel.mockResolvedValue({ id: 'sub_1', status: 'canceled' })
    const service = makeService()

    await service.cancelSubscriptionNow('sub_1')

    expect(fakeStripe.subscriptions.cancel).toHaveBeenCalledExactlyOnceWith('sub_1', {
      invoice_now: false,
      prorate: false,
    })
    expect(syncSubscription).toHaveBeenCalledExactlyOnceWith(fakeWebhookStripe, 'sub_1', DB_CLIENT)
    expect(fakeUserService.getSelfUserInfo).not.toHaveBeenCalled()
  })

  test("refreshes the user's cached info when their supporter status changed", async () => {
    fakeStripe.subscriptions.cancel.mockResolvedValue({ id: 'sub_1', status: 'canceled' })
    let committed = false
    asMockedFunction(transact).mockImplementation(async fn => {
      const result = await fn(DB_CLIENT as any)
      committed = true
      return result
    })
    asMockedFunction(syncSubscription).mockResolvedValue(USER_ID)
    let refreshedAfterCommit = false
    fakeUserService.getSelfUserInfo.mockImplementation(async () => {
      refreshedAfterCommit = committed
      return {}
    })

    await makeService().cancelSubscriptionNow('sub_1')

    expect(refreshedAfterCommit).toBe(true)
    expect(fakeUserService.getSelfUserInfo).toHaveBeenCalledExactlyOnceWith(
      USER_ID,
      CacheBehavior.ForceRefresh,
    )
  })

  test('stores the subscription and fails when Stripe refuses to cancel it', async () => {
    const error = new Stripe.errors.StripeInvalidRequestError({
      message: 'This subscription has already been canceled',
      type: 'invalid_request_error',
      statusCode: 400,
    } as any)
    fakeStripe.subscriptions.cancel.mockRejectedValue(error)
    const service = makeService()

    await expect(service.cancelSubscriptionNow('sub_1')).rejects.toBe(error)
    expect(syncSubscription).toHaveBeenCalledExactlyOnceWith(fakeWebhookStripe, 'sub_1', DB_CLIENT)
  })

  test('stores nothing when Stripe cannot be reached', async () => {
    fakeStripe.subscriptions.cancel.mockRejectedValue(
      new Stripe.errors.StripeConnectionError({ message: 'socket hang up' } as any),
    )
    const service = makeService()

    await expect(service.cancelSubscriptionNow('sub_1')).rejects.toThrow('socket hang up')
    expect(syncSubscription).not.toHaveBeenCalled()
  })
})

describe('SupportService.syncCustomerEmail', () => {
  beforeEach(() => {
    asMockedFunction(findSelfById).mockResolvedValue({
      id: USER_ID,
      email: 'new@example.org',
    } as any)
    fakeStripe.customers.update.mockResolvedValue({ id: 'cus_existing' })
  })

  test("gives the Stripe customer the user's email when it changes", async () => {
    makeService()
    const handler = userMessageHandlers.at(-1)!

    handler({ type: 'emailChanged', data: { userId: USER_ID, email: 'new@example.org' } })

    await vi.waitFor(() => {
      expect(fakeStripe.customers.update).toHaveBeenCalledExactlyOnceWith('cus_existing', {
        email: 'new@example.org',
      })
    })
    expect(findStripeCustomerId).toHaveBeenCalledWith(USER_ID)
  })

  test("ignores the user's other changes", async () => {
    makeService()
    const handler = userMessageHandlers.at(-1)!

    handler({ type: 'displayNameChanged', data: { userId: USER_ID, name: 'Someone' } })
    await new Promise(resolve => setTimeout(resolve, 1))

    expect(findStripeCustomerId).not.toHaveBeenCalled()
    expect(fakeStripe.customers.update).not.toHaveBeenCalled()
  })

  test('uses the email the user has now', async () => {
    asMockedFunction(findSelfById).mockResolvedValue({
      id: USER_ID,
      email: 'newest@example.org',
    } as any)

    await makeService().syncCustomerEmail(USER_ID)

    expect(fakeStripe.customers.update).toHaveBeenCalledExactlyOnceWith('cus_existing', {
      email: 'newest@example.org',
    })
  })

  test('logs a Stripe failure instead of failing', async () => {
    fakeStripe.customers.update.mockRejectedValue(
      new Stripe.errors.StripeConnectionError({ message: 'socket hang up' } as any),
    )

    await expect(makeService().syncCustomerEmail(USER_ID)).resolves.toBeUndefined()
    expect(log.error).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ userId: USER_ID, customerId: 'cus_existing' }),
      expect.any(String),
    )
  })

  test('does nothing for a user without a Stripe customer', async () => {
    asMockedFunction(findStripeCustomerId).mockResolvedValue(undefined)

    await makeService().syncCustomerEmail(USER_ID)

    expect(fakeStripe.customers.update).not.toHaveBeenCalled()
  })

  test('does nothing when Stripe is not configured', async () => {
    stripeClient.config = undefined

    await makeService().syncCustomerEmail(USER_ID)

    expect(findStripeCustomerId).not.toHaveBeenCalled()
    expect(fakeStripe.customers.update).not.toHaveBeenCalled()
  })
})

describe('SupportService.removeCustomerEmail', () => {
  test('removes the email in Stripe, then marks the customer', async () => {
    let updatedBeforeMark = false
    fakeStripe.customers.update.mockResolvedValue({ id: 'cus_1', email: null })
    asMockedFunction(markStripeCustomerEmailRemoved).mockImplementation(async () => {
      updatedBeforeMark = fakeStripe.customers.update.mock.calls.length === 1
    })

    await makeService().removeCustomerEmail('cus_1')

    expect(fakeStripe.customers.update).toHaveBeenCalledExactlyOnceWith('cus_1', { email: '' })
    expect(markStripeCustomerEmailRemoved).toHaveBeenCalledExactlyOnceWith('cus_1')
    expect(updatedBeforeMark).toBe(true)
  })

  test('fails and leaves the customer unmarked when Stripe fails', async () => {
    fakeStripe.customers.update.mockRejectedValue(
      new Stripe.errors.StripeConnectionError({ message: 'socket hang up' } as any),
    )

    await expect(makeService().removeCustomerEmail('cus_1')).rejects.toThrow('socket hang up')
    expect(markStripeCustomerEmailRemoved).not.toHaveBeenCalled()
  })

  test('marks a customer that no longer exists in Stripe', async () => {
    fakeStripe.customers.update.mockRejectedValue(
      new Stripe.errors.StripeInvalidRequestError({
        message: 'No such customer',
        type: 'invalid_request_error',
        statusCode: 404,
      } as any),
    )

    await makeService().removeCustomerEmail('cus_1')

    expect(markStripeCustomerEmailRemoved).toHaveBeenCalledExactlyOnceWith('cus_1')
  })
})

describe('checkout toward a funding goal', () => {
  const GOAL_ID = '11111111-2222-4333-8444-555555555555'

  function goal(overrides: Partial<FundingGoal> = {}): FundingGoal {
    return {
      id: GOAL_ID,
      kind: 'dated',
      title: 'New servers',
      description: '',
      startsAt: new Date(Date.now() - 60_000),
      endsAt: new Date(Date.now() + 60_000),
      createdAt: new Date(0),
      updatedAt: new Date(0),
      ...overrides,
    }
  }

  test('puts the goal in the session and payment metadata', async () => {
    asMockedFunction(findFundingGoal).mockResolvedValue(goal())

    const response = await checkout({ kind: 'oneTime', amountCents: 2500, fundingGoalId: GOAL_ID })

    expect(response.statusCode).toBe(200)
    expect(findFundingGoal).toHaveBeenCalledWith(GOAL_ID)
    const metadata = { sbUserId: '42', fundingGoalId: GOAL_ID }
    expect(fakeStripe.checkout.sessions.create).toHaveBeenCalledWith(
      expect.objectContaining({ metadata, payment_intent_data: { metadata } }),
    )
  })

  test('works for a goal with no end', async () => {
    asMockedFunction(findFundingGoal).mockResolvedValue(goal({ endsAt: undefined }))

    const response = await checkout({ kind: 'oneTime', amountCents: 2500, fundingGoalId: GOAL_ID })

    expect(response.statusCode).toBe(200)
  })

  test.each<[name: string, found: FundingGoal | undefined]>([
    ['has ended', goal({ endsAt: new Date(Date.now() - 1000) })],
    ['has not started', goal({ startsAt: new Date(Date.now() + 60_000), endsAt: undefined })],
    ['does not exist', undefined],
    ['is a monthly goal', goal({ kind: 'monthly', endsAt: undefined })],
  ])('refuses a goal that %s', async (_, found) => {
    asMockedFunction(findFundingGoal).mockResolvedValue(found)

    const response = await checkout({ kind: 'oneTime', amountCents: 2500, fundingGoalId: GOAL_ID })

    expect(response.statusCode).toBe(409)
    expect(JSON.parse(response.body)).toMatchObject({
      code: SupportErrorCode.FundingGoalNotAvailable,
    })
    expect(fakeStripe.checkout.sessions.create).not.toHaveBeenCalled()
  })

  test('refuses monthly support toward a goal', async () => {
    asMockedFunction(findFundingGoal).mockResolvedValue(goal())

    const response = await checkout({ kind: 'monthly', amountCents: 1500, fundingGoalId: GOAL_ID })

    expect(response.statusCode).toBe(409)
    expect(JSON.parse(response.body)).toMatchObject({
      code: SupportErrorCode.FundingGoalNotAvailable,
    })
    expect(fakeStripe.checkout.sessions.create).not.toHaveBeenCalled()
  })

  test('rejects a goal id that is not a UUID', async () => {
    const response = await checkout({ kind: 'oneTime', amountCents: 2500, fundingGoalId: 'abc' })

    expect(response.statusCode).toBe(400)
    expect(findFundingGoal).not.toHaveBeenCalled()
  })
})

describe('funding goals after a subscription change', () => {
  beforeEach(() => {
    asMockedFunction(findLiveSupportSubscription).mockResolvedValue(liveSubscription())
    fakeStripe.subscriptions.update.mockResolvedValue({ id: 'sub_1' })
  })

  test('publishes the goals after any change commits', async () => {
    let committed = false
    asMockedFunction(transact).mockImplementation(async fn => {
      const result = await fn(DB_CLIENT as any)
      committed = true
      return result
    })
    let publishedAfterCommit = false
    fakeFundingGoalService.publishVisibleGoals.mockImplementation(async () => {
      publishedAfterCommit = committed
    })

    expect((await post('/subscription/cancel')).statusCode).toBe(200)
    expect(fakeFundingGoalService.publishVisibleGoals).toHaveBeenCalledOnce()
    expect(publishedAfterCommit).toBe(true)
  })

  test('does not publish when storing the change fails', async () => {
    asMockedFunction(syncSubscription).mockRejectedValue(new Error('connection reset'))

    expect((await post('/subscription/cancel')).statusCode).toBe(200)
    expect(fakeFundingGoalService.publishVisibleGoals).not.toHaveBeenCalled()
  })

  test('publishes after ending a subscription right away', async () => {
    fakeStripe.subscriptions.cancel.mockResolvedValue({ id: 'sub_1', status: 'canceled' })

    await makeService().cancelSubscriptionNow('sub_1')

    expect(fakeFundingGoalService.publishVisibleGoals).toHaveBeenCalledOnce()
  })
})
