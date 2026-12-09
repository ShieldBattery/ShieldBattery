import { RouterContext } from '@koa/router'
import Joi from 'joi'
import {
  RequestAccountDeletionRequest,
  RequestAccountDeletionResponse,
} from '../../../common/users/account-deletion'
import { httpApi, httpBeforeAll } from '../http/http-api'
import { httpBefore, httpPost } from '../http/route-decorators'
import ensureLoggedIn from '../session/ensure-logged-in'
import createThrottle from '../throttle/create-throttle'
import throttleMiddleware, { throttleByUser } from '../throttle/middleware'
import { validateRequest } from '../validation/joi-validator'
import { AccountDeletionService } from './account-deletion-service'
import { convertUserApiErrors } from './user-api-errors'

// Each attempt checks a password, so only a few are allowed
const accountDeletionThrottle = createThrottle('accountdeletion', {
  rate: 1,
  burst: 5,
  window: 10 * 60 * 1000,
})

@httpApi('/account-deletion')
@httpBeforeAll(convertUserApiErrors)
export class AccountDeletionApi {
  constructor(private accountDeletionService: AccountDeletionService) {}

  /**
   * Schedules the deletion of the current user's account, which logs them out everywhere. A wrong
   * password is answered with `UserErrorCode.InvalidCredentials` as a 403, not a 401: the user
   * stays logged in.
   */
  @httpPost('/')
  @httpBefore(ensureLoggedIn, throttleMiddleware(accountDeletionThrottle, throttleByUser))
  async requestDeletion(ctx: RouterContext): Promise<RequestAccountDeletionResponse> {
    const { body } = validateRequest(ctx, {
      body: Joi.object<RequestAccountDeletionRequest>({
        password: Joi.string().required(),
      }).required(),
    })

    const scheduledFor = await this.accountDeletionService.requestDeletion(
      ctx.session!.user.id,
      body.password,
    )
    // Every session was ended above, including this one. Dropping it from the request as well keeps
    // the session middleware from refreshing it (and re-adding it to the user's session index) once
    // this handler returns.
    await ctx.deleteSession()

    return { scheduledFor: Number(scheduledFor) }
  }
}
