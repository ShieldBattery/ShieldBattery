import { RouterContext } from '@koa/router'
import Joi from 'joi'
import { assertUnreachable } from '../../../common/assert-unreachable'
import {
  AdminCreateFundingGoalRequest,
  AdminFundingGoalResponse,
  AdminGetFundingGoalsResponse,
  AdminUpdateFundingGoalRequest,
  ALL_FUNDING_GOAL_KINDS,
  FUNDING_GOAL_DESCRIPTION_MAX_LENGTH,
  FUNDING_GOAL_TARGET_MAX_CENTS,
  FUNDING_GOAL_TITLE_MAX_LENGTH,
  FundingGoalErrorCode,
  GetFundingGoalsResponse,
} from '../../../common/support/funding-goals'
import { makeErrorConverterMiddleware } from '../errors/coded-error'
import { asHttpError } from '../errors/error-with-payload'
import { httpApi, httpBeforeAll } from '../http/http-api'
import { httpBefore, httpDelete, httpGet, httpPost, httpPut } from '../http/route-decorators'
import { checkAllPermissions } from '../permissions/check-permissions'
import ensureLoggedIn from '../session/ensure-logged-in'
import createThrottle from '../throttle/create-throttle'
import throttleMiddleware, { throttleByIp, throttleByUser } from '../throttle/middleware'
import { validateRequest } from '../validation/joi-validator'
import { FundingGoalService, FundingGoalServiceError } from './funding-goal-service'

// The Support page loads the goals once per visit, logged in or not
const goalsThrottle = createThrottle('fundingGoals', {
  rate: 30,
  burst: 60,
  window: 60000,
})

const goalsSubscribeThrottle = createThrottle('fundingGoalsSubscribe', {
  rate: 30,
  burst: 60,
  window: 60000,
})

const convertFundingGoalErrors = makeErrorConverterMiddleware(err => {
  if (!(err instanceof FundingGoalServiceError)) {
    throw err
  }

  switch (err.code) {
    case FundingGoalErrorCode.NotFound:
      throw asHttpError(404, err)
    case FundingGoalErrorCode.Overlap:
    case FundingGoalErrorCode.Ended:
    case FundingGoalErrorCode.AlreadyStarted:
    case FundingGoalErrorCode.NotStarted:
    case FundingGoalErrorCode.HasPayments:
      throw asHttpError(409, err)
    case FundingGoalErrorCode.InvalidEndTime:
    case FundingGoalErrorCode.TargetRequired:
    case FundingGoalErrorCode.InvalidClient:
      throw asHttpError(400, err)
    default:
      assertUnreachable(err.code)
  }
})

const CLIENT_ID_QUERY = Joi.object<{ clientId: string }>({
  clientId: Joi.string().required(),
}).required()

const GOAL_ID_PARAMS = Joi.object<{ goalId: string }>({
  goalId: Joi.string().uuid().required(),
})

const titleSchema = Joi.string().trim().min(1).max(FUNDING_GOAL_TITLE_MAX_LENGTH).required()
const descriptionSchema = Joi.string()
  .trim()
  .allow('')
  .max(FUNDING_GOAL_DESCRIPTION_MAX_LENGTH)
  .default('')
const targetCentsSchema = Joi.number().integer().min(1).max(FUNDING_GOAL_TARGET_MAX_CENTS)
const timeSchema = Joi.number().integer().min(0)

export const createFundingGoalSchema = Joi.object<AdminCreateFundingGoalRequest>({
  kind: Joi.string()
    .valid(...ALL_FUNDING_GOAL_KINDS)
    .required(),
  title: titleSchema,
  description: descriptionSchema,
  targetCents: Joi.when('kind', {
    is: 'monthly',
    then: targetCentsSchema.required(),
    otherwise: targetCentsSchema,
  }),
  startsAt: timeSchema.required(),
  endsAt: timeSchema.greater(Joi.ref('startsAt')),
})

export const updateFundingGoalSchema = Joi.object<AdminUpdateFundingGoalRequest>({
  title: titleSchema,
  description: descriptionSchema,
  targetCents: targetCentsSchema,
  startsAt: timeSchema.required(),
  endsAt: timeSchema.greater(Joi.ref('startsAt')),
})

/** The funding goals the Support page shows, which anyone can see, logged in or not. */
@httpApi('/support')
@httpBeforeAll(convertFundingGoalErrors)
export class FundingGoalsApi {
  constructor(private fundingGoalService: FundingGoalService) {}

  @httpGet('/funding-goals')
  @httpBefore(throttleMiddleware(goalsThrottle, throttleByIp))
  async getGoals(): Promise<GetFundingGoalsResponse> {
    return await this.fundingGoalService.getVisibleGoals()
  }

  @httpPost('/funding-goals/subscribe')
  @httpBefore(ensureLoggedIn, throttleMiddleware(goalsSubscribeThrottle, throttleByUser))
  async subscribe(ctx: RouterContext): Promise<void> {
    const {
      query: { clientId },
    } = validateRequest(ctx, { query: CLIENT_ID_QUERY })
    this.fundingGoalService.subscribe(ctx.session!.user.id, clientId)
    ctx.status = 204
  }

  @httpPost('/funding-goals/unsubscribe')
  @httpBefore(ensureLoggedIn, throttleMiddleware(goalsSubscribeThrottle, throttleByUser))
  async unsubscribe(ctx: RouterContext): Promise<void> {
    const {
      query: { clientId },
    } = validateRequest(ctx, { query: CLIENT_ID_QUERY })
    this.fundingGoalService.unsubscribe(ctx.session!.user.id, clientId)
    ctx.status = 204
  }
}

@httpApi('/admin/funding-goals')
@httpBeforeAll(convertFundingGoalErrors, ensureLoggedIn, checkAllPermissions('manageSupport'))
export class AdminFundingGoalsApi {
  constructor(private fundingGoalService: FundingGoalService) {}

  @httpGet('/')
  async getGoals(): Promise<AdminGetFundingGoalsResponse> {
    return { goals: await this.fundingGoalService.getAllGoals() }
  }

  @httpPost('/')
  async createGoal(ctx: RouterContext): Promise<AdminFundingGoalResponse> {
    const { body } = validateRequest(ctx, { body: createFundingGoalSchema })
    return { goal: await this.fundingGoalService.createGoal(ctx.session!.user.id, body) }
  }

  @httpPut('/:goalId')
  async updateGoal(ctx: RouterContext): Promise<AdminFundingGoalResponse> {
    const { params, body } = validateRequest(ctx, {
      params: GOAL_ID_PARAMS,
      body: updateFundingGoalSchema,
    })
    return { goal: await this.fundingGoalService.updateGoal(params.goalId, body) }
  }

  @httpPost('/:goalId/end')
  async endGoal(ctx: RouterContext): Promise<AdminFundingGoalResponse> {
    const { params } = validateRequest(ctx, { params: GOAL_ID_PARAMS })
    return { goal: await this.fundingGoalService.endGoal(params.goalId) }
  }

  @httpDelete('/:goalId')
  async deleteGoal(ctx: RouterContext): Promise<void> {
    const { params } = validateRequest(ctx, { params: GOAL_ID_PARAMS })
    await this.fundingGoalService.deleteGoal(params.goalId)
    ctx.status = 204
  }
}
