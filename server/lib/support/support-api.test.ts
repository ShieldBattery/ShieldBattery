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
import { errorPayloadMiddleware } from '../errors/error-payload-middleware'
import { applyApiRoutes } from '../http/http-api'
import { findSelfById } from '../users/user-model'
import { StripeClient, StripeSupportConfig } from './stripe-client'
import { createCheckoutSessionSchema, SupportApi } from './support-api'
import {
  findLiveSupportSubscription,
  findStripeCustomerId,
  findSupportPayments,
  saveStripeCustomerId,
} from './support-models'
import { DEFAULT_SUPPORT_PRODUCT_ID, SupportService } from './support-service'

vi.mock('../throttle/create-throttle', () => ({
  default: () => ({ rateLimitWithWait: async () => ({ limited: false, waitMs: 0 }) }),
}))
vi.mock('../users/user-model', () => ({ findSelfById: vi.fn() }))
vi.mock('./support-models', () => ({
  findLiveSupportSubscription: vi.fn(),
  findStripeCustomerId: vi.fn(),
  findSupportPayments: vi.fn(),
  saveStripeCustomerId: vi.fn(),
}))

const USER_ID = makeSbUserId(42)

const fakeStripe = {
  checkout: { sessions: { create: vi.fn() } },
  customers: { create: vi.fn() },
  subscriptions: { list: vi.fn() },
  products: { retrieve: vi.fn(), create: vi.fn() },
}

const stripeClient: { config: StripeSupportConfig | undefined } = { config: undefined }

function configure(productId?: string) {
  stripeClient.config = {
    stripe: fakeStripe as unknown as Stripe,
    webhookStripe: {} as Stripe,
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
  applyApiRoutes(router, new SupportApi(new SupportService(stripeClient as StripeClient)))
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
  asMockedFunction(findLiveSupportSubscription).mockResolvedValue(undefined)
  asMockedFunction(findStripeCustomerId).mockResolvedValue('cus_existing')
  asMockedFunction(findSupportPayments).mockResolvedValue([])
  fakeStripe.subscriptions.list.mockResolvedValue({ data: [] })
  fakeStripe.checkout.sessions.create.mockResolvedValue({
    id: 'cs_1',
    client_secret: 'cs_1_secret',
  })
})

afterEach(() => {
  vi.unstubAllEnvs()
})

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
      allowed_payment_method_types: ['card', 'link'],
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
    asMockedFunction(findLiveSupportSubscription).mockResolvedValue({
      stripeSubscriptionId: 'sub_1',
      userId: USER_ID,
      stripeStatus: 'active',
      amountCents: 1500,
      currency: 'usd',
      cancelAtPeriodEnd: false,
      createdAt: new Date(),
    })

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
    asMockedFunction(findLiveSupportSubscription).mockResolvedValue({
      stripeSubscriptionId: 'sub_1',
      userId: USER_ID,
      stripeStatus: 'active',
      amountCents: 1500,
      currency: 'usd',
      currentPeriodEnd: new Date(5_000_000),
      cancelAtPeriodEnd: true,
      createdAt: new Date(1_000_000),
    })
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
        status: 'active',
        currentPeriodEnd: 5_000_000,
        cancelAtPeriodEnd: true,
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
      ],
    })
  })

  test('says payments are disabled when Stripe is not configured', async () => {
    stripeClient.config = undefined

    const response = await getStatus()

    expect(response.statusCode).toBe(200)
    expect(JSON.parse(response.body)).toEqual({ enabled: false, payments: [] })
  })
})
