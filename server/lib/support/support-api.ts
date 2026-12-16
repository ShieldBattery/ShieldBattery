import { RouterContext } from '@koa/router'
import Joi from 'joi'
import { assertUnreachable } from '../../../common/assert-unreachable'
import {
  ALL_SUPPORT_KINDS,
  CreateSupportCheckoutSessionRequest,
  CreateSupportCheckoutSessionResponse,
  GetSupportStatusResponse,
  SUPPORT_AMOUNT_BOUNDS,
  SupportErrorCode,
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
})

const convertSupportErrors = makeErrorConverterMiddleware(err => {
  if (!(err instanceof SupportServiceError)) {
    throw err
  }

  switch (err.code) {
    case SupportErrorCode.NotConfigured:
      throw asHttpError(503, err)
    case SupportErrorCode.AlreadySubscribed:
      throw asHttpError(409, err)
    default:
      assertUnreachable(err.code)
  }
})

@httpApi('/support')
@httpBeforeAll(ensureLoggedIn, convertSupportErrors)
export class SupportApi {
  constructor(private supportService: SupportService) {}

  @httpGet('/status')
  @httpBefore(throttleMiddleware(statusThrottle, throttleByUser))
  async getStatus(ctx: RouterContext): Promise<GetSupportStatusResponse> {
    return await this.supportService.getStatus(ctx.session!.user.id)
  }

  @httpPost('/checkout-session')
  @httpBefore(throttleMiddleware(checkoutThrottle, throttleByUser))
  async createCheckoutSession(ctx: RouterContext): Promise<CreateSupportCheckoutSessionResponse> {
    const { body } = validateRequest(ctx, { body: createCheckoutSessionSchema })
    return await this.supportService.createCheckoutSession(
      ctx.session!.user.id,
      body.kind,
      body.amountCents,
    )
  }
}
