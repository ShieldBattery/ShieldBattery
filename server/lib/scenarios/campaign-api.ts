import { RouterContext } from '@koa/router'
import httpErrors from 'http-errors'
import Joi from 'joi'
import { toMapInfoJson } from '../../../common/maps'
import {
  CAMPAIGN_LIST_LIMIT,
  CAMPAIGN_REPORT_LIST_LIMIT,
  CampaignErrorCode,
  CampaignReportId,
  CampaignReportJson,
  CampaignResponse,
  CreateCampaignRequest,
  GetCampaignReportsQueryParams,
  GetCampaignReportsResponse,
  GetCampaignResponse,
  GetCampaignsQueryParams,
  GetCampaignsResponse,
  makeSbCampaignId,
  MAX_CAMPAIGN_DESCRIPTION_LENGTH,
  MAX_CAMPAIGN_NAME_LENGTH,
  MAX_CAMPAIGN_SCENARIOS,
  ReportCampaignRequest,
  SbCampaignId,
  SetCampaignDelistedRequest,
  SetCampaignOfficialRequest,
  SetCampaignReportStatusRequest,
  SetCampaignScenariosRequest,
  SetCampaignVisibilityRequest,
  toCampaignEntryJson,
  toCampaignInfoJson,
  toCampaignReportJson,
  UpdateCampaignRequest,
} from '../../../common/sandbox/campaign-api'
import {
  ALL_SCENARIO_REPORT_KINDS,
  ALL_SCENARIO_REPORT_STATUSES,
  ALL_SCENARIO_VISIBILITIES,
  makeSbScenarioId,
  MAX_SCENARIO_DELIST_NOTE_LENGTH,
  MAX_SCENARIO_REPORT_NOTE_LENGTH,
  ScenarioReportStatus,
  ScenarioVisibility,
  toScenarioInfoJson,
  toScenarioProgressJson,
} from '../../../common/sandbox/scenario-api'
import { makeErrorConverterMiddleware } from '../errors/coded-error'
import { asHttpError } from '../errors/error-with-payload'
import { httpApi } from '../http/http-api'
import {
  httpBefore,
  httpDelete,
  httpGet,
  httpPatch,
  httpPost,
  httpPut,
} from '../http/route-decorators'
import { checkAllPermissions } from '../permissions/check-permissions'
import ensureLoggedIn from '../session/ensure-logged-in'
import createThrottle from '../throttle/create-throttle'
import throttleMiddleware, { throttleByUser, throttleByUserOrIp } from '../throttle/middleware'
import { joiUserId } from '../users/user-validators'
import { validateRequest } from '../validation/joi-validator'
import { CampaignService, CampaignServiceError } from './campaign-service'
import { ScenarioViewer } from './scenario-service'

const readThrottle = createThrottle('campaignread', {
  rate: 60,
  burst: 200,
  window: 60000,
})
const changeThrottle = createThrottle('campaignchange', {
  rate: 30,
  burst: 100,
  window: 60000,
})
const playThrottle = createThrottle('campaignplay', {
  rate: 30,
  burst: 100,
  window: 60000,
})
const reportThrottle = createThrottle('campaignreport', {
  rate: 5,
  burst: 20,
  window: 60000,
})
const staffThrottle = createThrottle('campaignstaff', {
  rate: 60,
  burst: 200,
  window: 60000,
})

const convertCampaignServiceErrors = makeErrorConverterMiddleware(err => {
  if (!(err instanceof CampaignServiceError)) {
    throw err
  }

  switch (err.code) {
    case CampaignErrorCode.ScenarioNotAddable:
    case CampaignErrorCode.DuplicateScenario:
    case CampaignErrorCode.TooManyScenarios:
    case CampaignErrorCode.OwnCampaign:
      throw asHttpError(400, err)
    case CampaignErrorCode.NotAuthor:
    case CampaignErrorCode.PublishingRestricted:
    case CampaignErrorCode.DelistedByStaff:
    case CampaignErrorCode.ReportingRestricted:
      throw asHttpError(403, err)
    case CampaignErrorCode.NotFound:
    case CampaignErrorCode.ReportNotFound:
      throw asHttpError(404, err)
    case CampaignErrorCode.Empty:
      throw asHttpError(409, err)
    case CampaignErrorCode.Deleted:
      throw asHttpError(410, err)
    default:
      err.code satisfies never
      throw err
  }
})

/** The pattern of the ids of campaigns and scenarios. */
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function getCampaignId(ctx: RouterContext): SbCampaignId {
  const {
    params: { id },
  } = validateRequest(ctx, {
    params: Joi.object<{ id: string }>({
      id: Joi.string().pattern(UUID_PATTERN).required(),
    }),
  })
  // Postgres hands uuids back in lowercase, so ids are kept that way everywhere.
  return makeSbCampaignId(id.toLowerCase())
}

function getViewer(ctx: RouterContext): ScenarioViewer {
  return {
    userId: ctx.session?.user.id,
    isStaff: !!ctx.session?.permissions?.manageMaps,
  }
}

@httpApi('/campaigns')
export class CampaignApi {
  constructor(private campaignService: CampaignService) {}

  // The report routes come before `/:id`, which would otherwise take `/reports` as an id.
  @httpGet('/reports')
  @httpBefore(
    ensureLoggedIn,
    checkAllPermissions('manageMaps'),
    throttleMiddleware(staffThrottle, throttleByUser),
  )
  async listReports(ctx: RouterContext): Promise<GetCampaignReportsResponse> {
    const {
      query: { status, offset },
    } = validateRequest(ctx, {
      query: Joi.object<GetCampaignReportsQueryParams>({
        status: Joi.string()
          .valid(...ALL_SCENARIO_REPORT_STATUSES)
          .default(ScenarioReportStatus.Open),
        offset: Joi.number().integer().min(0),
      }),
    })

    const result = await this.campaignService.listReports(
      { status: status!, offset },
      ctx.session!.user.id,
    )
    return {
      reports: result.reports.map(toCampaignReportJson),
      campaigns: result.campaigns.map(toCampaignInfoJson),
      users: result.users,
      hasMore: result.reports.length >= CAMPAIGN_REPORT_LIST_LIMIT,
    }
  }

  @httpPost('/reports/:reportId')
  @httpBefore(
    ensureLoggedIn,
    checkAllPermissions('manageMaps'),
    throttleMiddleware(staffThrottle, throttleByUser),
    convertCampaignServiceErrors,
  )
  async setReportStatus(ctx: RouterContext): Promise<{ report: CampaignReportJson }> {
    const {
      params: { reportId },
      body: { status },
    } = validateRequest(ctx, {
      params: Joi.object<{ reportId: CampaignReportId }>({
        reportId: Joi.string().pattern(UUID_PATTERN).required(),
      }),
      body: Joi.object<SetCampaignReportStatusRequest>({
        status: Joi.string()
          .valid(...ALL_SCENARIO_REPORT_STATUSES)
          .required(),
      }),
    })

    const report = await this.campaignService.setReportStatus(
      reportId,
      status,
      ctx.session!.user.id,
    )
    return { report: toCampaignReportJson(report) }
  }

  @httpGet('/')
  @httpBefore(throttleMiddleware(readThrottle, throttleByUserOrIp))
  async list(ctx: RouterContext): Promise<GetCampaignsResponse> {
    const { query } = validateRequest(ctx, {
      query: Joi.object<GetCampaignsQueryParams>({
        mine: Joi.boolean(),
        played: Joi.boolean(),
        visibility: Joi.string().valid(...ALL_SCENARIO_VISIBILITIES),
        scenarioId: Joi.string().pattern(UUID_PATTERN),
        q: Joi.string().allow('').max(100),
        authorId: joiUserId(),
        offset: Joi.number().integer().min(0),
      }).oxor('mine', 'played'),
    })

    const viewer = getViewer(ctx)
    if ((query.mine || query.played) && !viewer.userId) {
      throw new httpErrors.Unauthorized()
    }
    if (query.visibility === ScenarioVisibility.Unlisted && !query.mine && !query.played) {
      throw new httpErrors.BadRequest('Unlisted campaigns are only listed for their author')
    }

    const result = await this.campaignService.list(
      {
        mine: query.mine,
        played: query.played,
        visibility: query.visibility,
        scenarioId: query.scenarioId ? makeSbScenarioId(query.scenarioId.toLowerCase()) : undefined,
        searchText: query.q?.trim() || undefined,
        authorId: query.authorId,
        offset: query.offset,
        limit: CAMPAIGN_LIST_LIMIT,
      },
      viewer,
    )
    return {
      campaigns: result.campaigns.map(toCampaignInfoJson),
      maps: result.maps.map(toMapInfoJson),
      users: result.users,
      hasMore: result.hasMore,
    }
  }

  @httpPost('/')
  @httpBefore(
    ensureLoggedIn,
    throttleMiddleware(changeThrottle, throttleByUser),
    convertCampaignServiceErrors,
  )
  async create(ctx: RouterContext): Promise<CampaignResponse> {
    const { body } = validateRequest(ctx, {
      body: Joi.object<CreateCampaignRequest>({
        name: Joi.string().trim().min(1).max(MAX_CAMPAIGN_NAME_LENGTH).required(),
        description: Joi.string().trim().allow('').max(MAX_CAMPAIGN_DESCRIPTION_LENGTH),
      }),
    })

    const campaign = await this.campaignService.create(ctx.session!.user.id, body)
    return { campaign: toCampaignInfoJson(campaign) }
  }

  @httpGet('/:id')
  @httpBefore(throttleMiddleware(readThrottle, throttleByUserOrIp), convertCampaignServiceErrors)
  async getCampaign(ctx: RouterContext): Promise<GetCampaignResponse> {
    const id = getCampaignId(ctx)
    const details = await this.campaignService.getDetails(id, getViewer(ctx))
    return {
      campaign: toCampaignInfoJson(details.campaign),
      entries: details.entries.map(toCampaignEntryJson),
      scenarios: details.scenarios.map(toScenarioInfoJson),
      progress: details.progress.map(toScenarioProgressJson),
      maps: details.maps.map(toMapInfoJson),
      users: details.users,
      copiedFrom: details.copiedFrom,
    }
  }

  @httpPatch('/:id')
  @httpBefore(
    ensureLoggedIn,
    throttleMiddleware(changeThrottle, throttleByUser),
    convertCampaignServiceErrors,
  )
  async update(ctx: RouterContext): Promise<CampaignResponse> {
    const id = getCampaignId(ctx)
    const { body } = validateRequest(ctx, {
      body: Joi.object<UpdateCampaignRequest>({
        name: Joi.string().trim().min(1).max(MAX_CAMPAIGN_NAME_LENGTH),
        description: Joi.string().trim().allow('').max(MAX_CAMPAIGN_DESCRIPTION_LENGTH),
      }).or('name', 'description'),
    })

    const campaign = await this.campaignService.update(id, ctx.session!.user.id, body)
    return { campaign: toCampaignInfoJson(campaign) }
  }

  @httpPut('/:id/scenarios')
  @httpBefore(
    ensureLoggedIn,
    throttleMiddleware(changeThrottle, throttleByUser),
    convertCampaignServiceErrors,
  )
  async setScenarios(ctx: RouterContext): Promise<CampaignResponse> {
    const id = getCampaignId(ctx)
    const {
      body: { scenarioIds },
    } = validateRequest(ctx, {
      body: Joi.object<SetCampaignScenariosRequest>({
        // A few past the limit, so the service can say what's wrong with a list that's too long
        scenarioIds: Joi.array()
          .items(Joi.string().pattern(UUID_PATTERN))
          .max(MAX_CAMPAIGN_SCENARIOS + 10)
          .required(),
      }),
    })

    const campaign = await this.campaignService.setScenarios(
      id,
      ctx.session!.user.id,
      scenarioIds.map(s => makeSbScenarioId(s.toLowerCase())),
    )
    return { campaign: toCampaignInfoJson(campaign) }
  }

  @httpDelete('/:id')
  @httpBefore(
    ensureLoggedIn,
    throttleMiddleware(changeThrottle, throttleByUser),
    convertCampaignServiceErrors,
  )
  async delete(ctx: RouterContext): Promise<void> {
    const id = getCampaignId(ctx)
    await this.campaignService.delete(id, ctx.session!.user.id)
    ctx.status = 204
  }

  @httpPost('/:id/visibility')
  @httpBefore(
    ensureLoggedIn,
    throttleMiddleware(changeThrottle, throttleByUser),
    convertCampaignServiceErrors,
  )
  async setVisibility(ctx: RouterContext): Promise<CampaignResponse> {
    const id = getCampaignId(ctx)
    const {
      body: { visibility },
    } = validateRequest(ctx, {
      body: Joi.object<SetCampaignVisibilityRequest>({
        visibility: Joi.string()
          .valid(ScenarioVisibility.Unlisted, ScenarioVisibility.Public)
          .required(),
      }),
    })

    const campaign = await this.campaignService.setVisibility(id, ctx.session!.user.id, visibility)
    return { campaign: toCampaignInfoJson(campaign) }
  }

  @httpPost('/:id/copy')
  @httpBefore(
    ensureLoggedIn,
    throttleMiddleware(changeThrottle, throttleByUser),
    convertCampaignServiceErrors,
  )
  async copy(ctx: RouterContext): Promise<CampaignResponse> {
    const id = getCampaignId(ctx)
    const campaign = await this.campaignService.copy(id, ctx.session!.user.id)
    return { campaign: toCampaignInfoJson(campaign) }
  }

  @httpPost('/:id/played')
  @httpBefore(
    ensureLoggedIn,
    throttleMiddleware(playThrottle, throttleByUser),
    convertCampaignServiceErrors,
  )
  async recordPlay(ctx: RouterContext): Promise<void> {
    const id = getCampaignId(ctx)
    await this.campaignService.recordPlay(id, ctx.session!.user.id)
    ctx.status = 204
  }

  @httpPost('/:id/official')
  @httpBefore(
    ensureLoggedIn,
    checkAllPermissions('manageMaps'),
    throttleMiddleware(staffThrottle, throttleByUser),
    convertCampaignServiceErrors,
  )
  async setOfficial(ctx: RouterContext): Promise<CampaignResponse> {
    const id = getCampaignId(ctx)
    const {
      body: { official },
    } = validateRequest(ctx, {
      body: Joi.object<SetCampaignOfficialRequest>({
        official: Joi.boolean().required(),
      }),
    })

    const campaign = await this.campaignService.setOfficial(id, ctx.session!.user.id, official)
    return { campaign: toCampaignInfoJson(campaign) }
  }

  @httpPost('/:id/delist')
  @httpBefore(
    ensureLoggedIn,
    checkAllPermissions('manageMaps'),
    throttleMiddleware(staffThrottle, throttleByUser),
    convertCampaignServiceErrors,
  )
  async setDelisted(ctx: RouterContext): Promise<CampaignResponse> {
    const id = getCampaignId(ctx)
    const {
      body: { delisted, note },
    } = validateRequest(ctx, {
      body: Joi.object<SetCampaignDelistedRequest>({
        delisted: Joi.boolean().required(),
        note: Joi.string().trim().allow('').max(MAX_SCENARIO_DELIST_NOTE_LENGTH),
      }),
    })

    const campaign = await this.campaignService.setDelisted(
      id,
      ctx.session!.user.id,
      delisted,
      note || undefined,
    )
    return { campaign: toCampaignInfoJson(campaign) }
  }

  @httpPost('/:id/reports')
  @httpBefore(
    ensureLoggedIn,
    throttleMiddleware(reportThrottle, throttleByUser),
    convertCampaignServiceErrors,
  )
  async report(ctx: RouterContext): Promise<void> {
    const id = getCampaignId(ctx)
    const {
      body: { kind, note },
    } = validateRequest(ctx, {
      body: Joi.object<ReportCampaignRequest>({
        kind: Joi.string()
          .valid(...ALL_SCENARIO_REPORT_KINDS)
          .required(),
        note: Joi.string().trim().allow('').max(MAX_SCENARIO_REPORT_NOTE_LENGTH),
      }),
    })

    await this.campaignService.report(id, ctx.session!.user.id, { kind, note: note || undefined })
    ctx.status = 204
  }
}
