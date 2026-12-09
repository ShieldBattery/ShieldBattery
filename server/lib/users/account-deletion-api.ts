import { RouterContext } from '@koa/router'
import httpErrors from 'http-errors'
import Joi from 'joi'
import { Context, Next } from 'koa'
import {
  AccountDeletionJson,
  AdminGetAccountDeletionResponse,
  RequestAccountDeletionRequest,
  RequestAccountDeletionResponse,
} from '../../../common/users/account-deletion'
import { SbUserId } from '../../../common/users/sb-user-id'
import { UserErrorCode } from '../../../common/users/user-network'
import { httpApi, httpBeforeAll } from '../http/http-api'
import { httpBefore, httpGet, httpPost } from '../http/route-decorators'
import { checkAllPermissions, checkAnyPermission } from '../permissions/check-permissions'
import ensureLoggedIn from '../session/ensure-logged-in'
import createThrottle from '../throttle/create-throttle'
import throttleMiddleware, { throttleByUser } from '../throttle/middleware'
import { validateRequest } from '../validation/joi-validator'
import { AccountDeletion, getAccountDeletion, isAccountDeleted } from './account-deletion-models'
import { AccountDeletionService } from './account-deletion-service'
import { DeletedAccountCleanup } from './deleted-account-cleanup'
import { convertUserApiErrors, UserApiError } from './user-api-errors'
import { joiUserId } from './user-validators'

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

// Read once at load. When set, `finalize-now` is available.
const ALLOW_IMMEDIATE_ACCOUNT_DELETION = process.env.SB_ALLOW_IMMEDIATE_ACCOUNT_DELETION === 'true'

/** Answers 404 unless immediate deletion is enabled for this deployment. */
async function requireImmediateDeletionEnabled(ctx: Context, next: Next) {
  if (!ALLOW_IMMEDIATE_ACCOUNT_DELETION) {
    throw new httpErrors.NotFound()
  }

  await next()
}

function toAccountDeletionJson(deletion: AccountDeletion): AccountDeletionJson {
  return {
    requestedAt: Number(deletion.requestedAt),
    scheduledFor: Number(deletion.scheduledFor),
    finalizedAt: deletion.finalizedAt ? Number(deletion.finalizedAt) : undefined,
    recordsPurgedAt: deletion.recordsPurgedAt ? Number(deletion.recordsPurgedAt) : undefined,
  }
}

@httpApi('/admin/account-deletions')
@httpBeforeAll(convertUserApiErrors, ensureLoggedIn)
export class AdminAccountDeletionApi {
  constructor(
    private accountDeletionService: AccountDeletionService,
    private deletedAccountCleanup: DeletedAccountCleanup,
  ) {}

  /** Retrieves whether an account is scheduled for deletion or already deleted. */
  @httpGet('/:userId')
  @httpBefore(checkAnyPermission('banUsers', 'manageGameReports', 'editPermissions'))
  async getAccountDeletion(ctx: RouterContext): Promise<AdminGetAccountDeletionResponse> {
    const { params } = validateRequest(ctx, {
      params: Joi.object<{ userId: SbUserId }>({
        userId: joiUserId().required(),
      }).required(),
    })

    const deletion = await getAccountDeletion(params.userId)
    return { deletion: deletion ? toAccountDeletionJson(deletion) : undefined }
  }

  /**
   * Deletes an account right away, skipping the grace period its owner was promised, and then
   * removes it from channels, friends lists and whisper lists. This only exists on deployments
   * started with `SB_ALLOW_IMMEDIATE_ACCOUNT_DELETION=true`, which are meant for testing account
   * deletion end to end; everywhere else it answers 404 before doing anything else. Answers 404
   * as well if the account is not deleted afterwards (it has no pending deletion).
   */
  @httpPost('/:userId/finalize-now')
  @httpBefore(requireImmediateDeletionEnabled, checkAllPermissions('banUsers'))
  async finalizeNow(ctx: RouterContext): Promise<void> {
    const { params } = validateRequest(ctx, {
      params: Joi.object<{ userId: SbUserId }>({
        userId: joiUserId().required(),
      }).required(),
    })

    await this.accountDeletionService.finalizeImmediately(params.userId)
    await this.deletedAccountCleanup.sweep()

    if (!(await isAccountDeleted(params.userId))) {
      throw new UserApiError(UserErrorCode.NotFound, 'account has no pending deletion')
    }

    ctx.status = 204
  }
}
