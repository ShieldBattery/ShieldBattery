import { RouterContext } from '@koa/router'
import httpErrors from 'http-errors'
import Joi from 'joi'
import {
  ALL_PUNISHMENT_CONTEXT_KINDS,
  GetPunishmentContextResponse,
  PunishmentContextKind,
} from '../../../common/punishment-context'
import { httpApi, httpBeforeAll } from '../http/http-api'
import { httpGet } from '../http/route-decorators'
import { checkAllPermissions } from '../permissions/check-permissions'
import ensureLoggedIn from '../session/ensure-logged-in'
import { findUsersById } from '../users/user-model'
import { validateRequest } from '../validation/joi-validator'
import { getPunishmentContext } from './punishment-context'

@httpApi('/admin/punishments')
@httpBeforeAll(ensureLoggedIn, checkAllPermissions('banUsers'))
export class PunishmentContextApi {
  @httpGet('/:kind/:id/context')
  async getContext(ctx: RouterContext): Promise<GetPunishmentContextResponse> {
    const { params } = validateRequest(ctx, {
      params: Joi.object<{ kind: PunishmentContextKind; id: string }>({
        kind: Joi.string()
          .valid(...ALL_PUNISHMENT_CONTEXT_KINDS)
          .required(),
        id: Joi.string().uuid().required(),
      }),
    })

    const result = await getPunishmentContext({
      kind: params.kind,
      id: params.id,
      includeReportRows: !!ctx.session?.permissions?.manageGameReports,
    })
    if (!result) {
      throw new httpErrors.NotFound('Punishment not found')
    }

    return { context: result.context, users: await findUsersById(result.userIds) }
  }
}
