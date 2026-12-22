import { RouterContext } from '@koa/router'
import Joi from 'joi'
import { assertUnreachable } from '../../../common/assert-unreachable'
import {
  ALL_SUPPORT_KINDS,
  CreateSupportCardSetupResponse,
  CreateSupportCheckoutSessionRequest,
  CreateSupportCheckoutSessionResponse,
  GetSupportStatusResponse,
  SaveSupportCardRequest,
  SaveSupportCardResponse,
  SUPPORT_AMOUNT_BOUNDS,
  SupportErrorCode,
  UpdateSupportAmountRequest,
} from '../../../common/support/support'
import { makeErrorConverterMiddleware } from '../errors/coded-error'
import { asHttpError } from '../errors/error-with-payload'
import { httpApi, httpBeforeAll } from '../http/http-api'
import { httpBefore, httpGet, httpPost } from '../http/route-decorators'
import ensureLoggedIn from '../session/ensure-logged-in'
import createThrottle from '../throttle/create-throttle'
import throttleMiddleware, { throttleByUser } from '../throttle/middleware'
import { validateRequest } from '../validation/joi-validator'
import { SupportService, SupportServiceError } from './support-service'

const statusThrottle = createThrottle('supportStatus', {
  rate: 30,
  burst: 60,
  window: 60000,
})

// Each checkout attempt creates a Stripe Checkout Session, and a user may go back and change the
// amount or kind a few times before paying.
const checkoutThrottle = createThrottle('supportCheckout', {
  rate: 10,
  burst: 20,
  window: 60000,
})

// Every session lets a card be tried against Stripe, so this keeps an account from being scripted
// into trying cards in bulk, while 50 a day is far more than a person changing their mind needs.
const checkoutDailyThrottle = createThrottle('supportCheckoutDaily', {
  rate: 50,
  burst: 50,
  window: 24 * 60 * 60 * 1000,
})

// Each change to a subscription calls Stripe, and changing the card takes two requests
const manageThrottle = createThrottle('supportManage', {
  rate: 10,
  burst: 20,
  window: 60000,
})

function joiAmountCents(kind: keyof typeof SUPPORT_AMOUNT_BOUNDS) {
  const { minCents, maxCents } = SUPPORT_AMOUNT_BOUNDS[kind]
  return Joi.number().integer().min(minCents).max(maxCents).required()
}

export const createCheckoutSessionSchema = Joi.object<CreateSupportCheckoutSessionRequest>({
  kind: Joi.string()
    .valid(...ALL_SUPPORT_KINDS)
    .required(),
  amountCents: Joi.when('kind', {
    is: 'monthly',
    then: joiAmountCents('monthly'),
    otherwise: joiAmountCents('oneTime'),
  }),
  fundingGoalId: Joi.string().uuid(),
})

export const updateAmountSchema = Joi.object<UpdateSupportAmountRequest>({
  amountCents: joiAmountCents('monthly'),
})

export const saveCardSchema = Joi.object<SaveSupportCardRequest>({
  setupIntentId: Joi.string()
    .pattern(/^seti_\w+$/)
    .max(255)
    .required(),
})

const convertSupportErrors = makeErrorConverterMiddleware(err => {
  if (!(err instanceof SupportServiceError)) {
    throw err
  }

  switch (err.code) {
    case SupportErrorCode.NotConfigured:
      throw asHttpError(503, err)
    case SupportErrorCode.AlreadySubscribed:
    case SupportErrorCode.NoSubscription:
    case SupportErrorCode.FundingGoalNotAvailable:
      throw asHttpError(409, err)
    case SupportErrorCode.InvalidCardSetup:
      throw asHttpError(400, err)
    default:
      assertUnreachable(err.code)
  }
})

// Login is required per route rather than for the whole class: class middleware runs for every
// route mounted under `/support`, including the public ones of `FundingGoalsApi`.
@httpApi('/support')
@httpBeforeAll(convertSupportErrors)
export class SupportApi {
  constructor(private supportService: SupportService) {}

  @httpGet('/status')
  @httpBefore(ensureLoggedIn, throttleMiddleware(statusThrottle, throttleByUser))
  async getStatus(ctx: RouterContext): Promise<GetSupportStatusResponse> {
    return await this.supportService.getStatus(ctx.session!.user.id)
  }

  @httpPost('/checkout-session')
  @httpBefore(
    ensureLoggedIn,
    throttleMiddleware(checkoutThrottle, throttleByUser),
    throttleMiddleware(checkoutDailyThrottle, throttleByUser),
  )
  async createCheckoutSession(ctx: RouterContext): Promise<CreateSupportCheckoutSessionResponse> {
    const { body } = validateRequest(ctx, { body: createCheckoutSessionSchema })
    return await this.supportService.createCheckoutSession(
      ctx.session!.user.id,
      body.kind,
      body.amountCents,
      body.fundingGoalId,
    )
  }

  @httpPost('/subscription/amount')
  @httpBefore(ensureLoggedIn, throttleMiddleware(manageThrottle, throttleByUser))
  async updateAmount(ctx: RouterContext): Promise<GetSupportStatusResponse> {
    const { body } = validateRequest(ctx, { body: updateAmountSchema })
    return await this.supportService.updateAmount(ctx.session!.user.id, body.amountCents)
  }

  @httpPost('/subscription/cancel')
  @httpBefore(ensureLoggedIn, throttleMiddleware(manageThrottle, throttleByUser))
  async cancel(ctx: RouterContext): Promise<GetSupportStatusResponse> {
    return await this.supportService.setCancelAtPeriodEnd(ctx.session!.user.id, true)
  }

  @httpPost('/subscription/resume')
  @httpBefore(ensureLoggedIn, throttleMiddleware(manageThrottle, throttleByUser))
  async resume(ctx: RouterContext): Promise<GetSupportStatusResponse> {
    return await this.supportService.setCancelAtPeriodEnd(ctx.session!.user.id, false)
  }

  @httpPost('/subscription/card-setup')
  @httpBefore(ensureLoggedIn, throttleMiddleware(manageThrottle, throttleByUser))
  async createCardSetup(ctx: RouterContext): Promise<CreateSupportCardSetupResponse> {
    return await this.supportService.createCardSetup(ctx.session!.user.id)
  }

  @httpPost('/subscription/card')
  @httpBefore(ensureLoggedIn, throttleMiddleware(manageThrottle, throttleByUser))
  async saveCard(ctx: RouterContext): Promise<SaveSupportCardResponse> {
    const { body } = validateRequest(ctx, { body: saveCardSchema })
    return await this.supportService.saveCard(ctx.session!.user.id, body.setupIntentId)
  }
}
