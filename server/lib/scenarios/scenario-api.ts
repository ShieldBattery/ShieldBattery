import { RouterContext } from '@koa/router'
import { readFile } from 'fs/promises'
import httpErrors from 'http-errors'
import Joi from 'joi'
import { toMapInfoJson } from '../../../common/maps'
import { ALL_ASSIGNED_RACE_CHARS } from '../../../common/races'
import {
  ALL_LEVEL_TIERS,
  MAX_HEADLINE_VALUE,
  MAX_SANDBOX_SCENARIO_NAME_LENGTH,
} from '../../../common/sandbox/scenario'
import {
  ALL_SCENARIO_REPORT_KINDS,
  ALL_SCENARIO_REPORT_STATUSES,
  ALL_SCENARIO_VISIBILITIES,
  GetScenarioReportsQueryParams,
  GetScenarioReportsResponse,
  GetScenarioResponse,
  GetScenariosQueryParams,
  GetScenariosResponse,
  makeSbScenarioId,
  MAX_SCENARIO_CONTENT_BYTES,
  MAX_SCENARIO_DELIST_NOTE_LENGTH,
  MAX_SCENARIO_DESCRIPTION_LENGTH,
  MAX_SCENARIO_REPORT_NOTE_LENGTH,
  PostScenarioAttemptRequest,
  PostScenarioAttemptResponse,
  ReportScenarioRequest,
  SbScenarioId,
  SCENARIO_LIST_LIMIT,
  SCENARIO_REPORT_LIST_LIMIT,
  ScenarioErrorCode,
  ScenarioReportId,
  ScenarioReportJson,
  ScenarioReportStatus,
  ScenarioResponse,
  ScenarioVisibility,
  SetScenarioDelistedRequest,
  SetScenarioOfficialRequest,
  SetScenarioReportStatusRequest,
  SetScenarioVisibilityRequest,
  toScenarioInfoJson,
  toScenarioProgressJson,
  toScenarioReportJson,
  toScenarioVersionInfoJson,
  UpdateScenarioRequest,
  UploadScenarioRequest,
  UploadScenarioResponse,
} from '../../../common/sandbox/scenario-api'
import { makeErrorConverterMiddleware } from '../errors/coded-error'
import { asHttpError } from '../errors/error-with-payload'
import { handleMultipartFiles } from '../files/handle-multipart-files'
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
import { joiTimestampMillis } from '../validation/joi-timestamp'
import { validateRequest } from '../validation/joi-validator'
import { ScenarioService, ScenarioServiceError, ScenarioViewer } from './scenario-service'

const readThrottle = createThrottle('scenarioread', {
  rate: 60,
  burst: 200,
  window: 60000,
})
const uploadThrottle = createThrottle('scenarioupload', {
  rate: 30,
  burst: 120,
  window: 60000,
})
const changeThrottle = createThrottle('scenariochange', {
  rate: 20,
  burst: 60,
  window: 60000,
})
const attemptThrottle = createThrottle('scenarioattempt', {
  rate: 60,
  burst: 200,
  window: 60000,
})
const reportThrottle = createThrottle('scenarioreport', {
  rate: 5,
  burst: 20,
  window: 60000,
})
const staffThrottle = createThrottle('scenariostaff', {
  rate: 60,
  burst: 200,
  window: 60000,
})

const convertScenarioServiceErrors = makeErrorConverterMiddleware(err => {
  if (!(err instanceof ScenarioServiceError)) {
    throw err
  }

  switch (err.code) {
    case ScenarioErrorCode.InvalidScenario:
    case ScenarioErrorCode.NewerFormat:
    case ScenarioErrorCode.MapNotFound:
    case ScenarioErrorCode.OwnScenario:
      throw asHttpError(400, err)
    case ScenarioErrorCode.NotAuthor:
    case ScenarioErrorCode.PublishingRestricted:
    case ScenarioErrorCode.DelistedByStaff:
    case ScenarioErrorCode.ReportingRestricted:
      throw asHttpError(403, err)
    case ScenarioErrorCode.NotFound:
    case ScenarioErrorCode.VersionNotFound:
    case ScenarioErrorCode.ReportNotFound:
      throw asHttpError(404, err)
    case ScenarioErrorCode.OutOfDate:
    case ScenarioErrorCode.NotPassed:
    case ScenarioErrorCode.ChallengeMismatch:
      throw asHttpError(409, err)
    case ScenarioErrorCode.Deleted:
      throw asHttpError(410, err)
    case ScenarioErrorCode.TooLarge:
      throw asHttpError(413, err)
    default:
      err.code satisfies never
      throw err
  }
})

/** The pattern of the ids the scenario format allows. */
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const SCENARIO_ID_PARAMS = Joi.object<{ id: string }>({
  id: Joi.string().pattern(UUID_PATTERN).required(),
})

function getScenarioId(ctx: RouterContext): SbScenarioId {
  const {
    params: { id },
  } = validateRequest(ctx, { params: SCENARIO_ID_PARAMS })
  // Postgres hands uuids back in lowercase, so ids are kept that way everywhere.
  return makeSbScenarioId(id.toLowerCase())
}

function getViewer(ctx: RouterContext): ScenarioViewer {
  return {
    userId: ctx.session?.user.id,
    isStaff: !!ctx.session?.permissions?.manageMaps,
  }
}

@httpApi('/scenarios')
export class ScenarioApi {
  constructor(private scenarioService: ScenarioService) {}

  // The report routes come before `/:id`, which would otherwise take `/reports` as an id.
  @httpGet('/reports')
  @httpBefore(
    ensureLoggedIn,
    checkAllPermissions('manageMaps'),
    throttleMiddleware(staffThrottle, throttleByUser),
  )
  async listReports(ctx: RouterContext): Promise<GetScenarioReportsResponse> {
    const {
      query: { status, offset },
    } = validateRequest(ctx, {
      query: Joi.object<GetScenarioReportsQueryParams>({
        status: Joi.string()
          .valid(...ALL_SCENARIO_REPORT_STATUSES)
          .default(ScenarioReportStatus.Open),
        offset: Joi.number().integer().min(0),
      }),
    })

    const result = await this.scenarioService.listReports(
      { status: status!, offset },
      ctx.session!.user.id,
    )
    return {
      reports: result.reports.map(toScenarioReportJson),
      scenarios: result.scenarios.map(toScenarioInfoJson),
      users: result.users,
      hasMore: result.reports.length >= SCENARIO_REPORT_LIST_LIMIT,
    }
  }

  @httpPost('/reports/:reportId')
  @httpBefore(
    ensureLoggedIn,
    checkAllPermissions('manageMaps'),
    throttleMiddleware(staffThrottle, throttleByUser),
    convertScenarioServiceErrors,
  )
  async setReportStatus(ctx: RouterContext): Promise<{ report: ScenarioReportJson }> {
    const {
      params: { reportId },
      body: { status },
    } = validateRequest(ctx, {
      params: Joi.object<{ reportId: ScenarioReportId }>({
        reportId: Joi.string().pattern(UUID_PATTERN).required(),
      }),
      body: Joi.object<SetScenarioReportStatusRequest>({
        status: Joi.string()
          .valid(...ALL_SCENARIO_REPORT_STATUSES)
          .required(),
      }),
    })

    const report = await this.scenarioService.setReportStatus(
      reportId,
      status,
      ctx.session!.user.id,
    )
    return { report: toScenarioReportJson(report) }
  }

  @httpGet('/')
  @httpBefore(throttleMiddleware(readThrottle, throttleByUserOrIp))
  async list(ctx: RouterContext): Promise<GetScenariosResponse> {
    const { query } = validateRequest(ctx, {
      query: Joi.object<GetScenariosQueryParams>({
        mine: Joi.boolean(),
        played: Joi.boolean(),
        mapId: Joi.string().max(64),
        visibility: Joi.string().valid(...ALL_SCENARIO_VISIBILITIES),
        q: Joi.string().allow('').max(100),
        race: Joi.string().valid(...ALL_ASSIGNED_RACE_CHARS),
        vsRace: Joi.string().valid(...ALL_ASSIGNED_RACE_CHARS),
        authorId: joiUserId(),
        offset: Joi.number().integer().min(0),
      }).oxor('mine', 'played'),
    })

    const viewer = getViewer(ctx)
    if ((query.mine || query.played) && !viewer.userId) {
      throw new httpErrors.Unauthorized()
    }
    if (query.visibility === ScenarioVisibility.Unlisted && !query.mine && !query.played) {
      throw new httpErrors.BadRequest('Unlisted scenarios are only listed for their author')
    }

    const result = await this.scenarioService.list(
      {
        mine: query.mine,
        played: query.played,
        mapId: query.mapId,
        visibility: query.visibility,
        searchText: query.q?.trim() || undefined,
        race: query.race,
        vsRace: query.vsRace,
        authorId: query.authorId,
        offset: query.offset,
        limit: SCENARIO_LIST_LIMIT,
      },
      viewer,
    )
    return {
      scenarios: result.scenarios.map(toScenarioInfoJson),
      progress: result.progress.map(toScenarioProgressJson),
      maps: result.maps.map(toMapInfoJson),
      users: result.users,
      hasMore: result.hasMore,
    }
  }

  @httpPut('/:id')
  @httpBefore(
    ensureLoggedIn,
    throttleMiddleware(uploadThrottle, throttleByUser),
    handleMultipartFiles(MAX_SCENARIO_CONTENT_BYTES),
    convertScenarioServiceErrors,
  )
  async upload(ctx: RouterContext): Promise<UploadScenarioResponse> {
    const id = getScenarioId(ctx)
    const {
      body: { fromGameId },
    } = validateRequest(ctx, {
      body: Joi.object<UploadScenarioRequest>({
        fromGameId: Joi.string().pattern(UUID_PATTERN),
      }),
    })

    const file = ctx.request.files?.scenario
    if (!file || Array.isArray(file)) {
      throw new httpErrors.BadRequest('exactly one scenario file must be uploaded')
    }
    const text = await readFile(file.filepath, 'utf8')

    const result = await this.scenarioService.upload({
      id,
      userId: ctx.session!.user.id,
      text,
      fromGameId: fromGameId?.toLowerCase(),
    })
    return {
      scenario: toScenarioInfoJson(result.scenario),
      created: result.created,
      newVersion: result.newVersion,
    }
  }

  @httpGet('/:id')
  @httpBefore(throttleMiddleware(readThrottle, throttleByUserOrIp), convertScenarioServiceErrors)
  async getScenario(ctx: RouterContext): Promise<GetScenarioResponse> {
    const id = getScenarioId(ctx)
    const details = await this.scenarioService.getDetails(id, getViewer(ctx))
    return {
      scenario: toScenarioInfoJson(details.scenario),
      versions: details.versions?.map(toScenarioVersionInfoJson),
      progress: details.progress.map(toScenarioProgressJson),
      map: details.map ? toMapInfoJson(details.map) : undefined,
      creditedPlayers: details.creditedPlayers,
      copiedFrom: details.copiedFrom,
      users: details.users,
    }
  }

  /**
   * Responds with a `GetScenarioContentResponse`. The stored JSON is placed in the response as it
   * is rather than parsed and written again, since a scenario can be large.
   */
  @httpGet('/:id/content')
  @httpBefore(throttleMiddleware(readThrottle, throttleByUserOrIp), convertScenarioServiceErrors)
  async getContent(ctx: RouterContext): Promise<string> {
    const id = getScenarioId(ctx)
    const {
      query: { version },
    } = validateRequest(ctx, {
      query: Joi.object<{ version?: number }>({
        version: Joi.number().integer().min(1),
      }),
    })

    const content = await this.scenarioService.getContent(id, getViewer(ctx), version)
    ctx.type = 'application/json'
    return (
      `{"version":${content.version},"challengeHash":${JSON.stringify(content.challengeHash)},` +
      `"scenario":${content.json}}`
    )
  }

  @httpPost('/:id/visibility')
  @httpBefore(
    ensureLoggedIn,
    throttleMiddleware(changeThrottle, throttleByUser),
    convertScenarioServiceErrors,
  )
  async setVisibility(ctx: RouterContext): Promise<ScenarioResponse> {
    const id = getScenarioId(ctx)
    const {
      body: { visibility },
    } = validateRequest(ctx, {
      body: Joi.object<SetScenarioVisibilityRequest>({
        visibility: Joi.string()
          .valid(ScenarioVisibility.Unlisted, ScenarioVisibility.Public)
          .required(),
      }),
    })

    const scenario = await this.scenarioService.setVisibility(id, ctx.session!.user.id, visibility)
    return { scenario: toScenarioInfoJson(scenario) }
  }

  @httpPost('/:id/copy')
  @httpBefore(
    ensureLoggedIn,
    throttleMiddleware(changeThrottle, throttleByUser),
    convertScenarioServiceErrors,
  )
  async copy(ctx: RouterContext): Promise<ScenarioResponse> {
    const id = getScenarioId(ctx)
    const scenario = await this.scenarioService.copy(id, {
      userId: ctx.session!.user.id,
      isStaff: !!ctx.session!.permissions?.manageMaps,
    })
    return { scenario: toScenarioInfoJson(scenario) }
  }

  @httpPatch('/:id')
  @httpBefore(
    ensureLoggedIn,
    throttleMiddleware(changeThrottle, throttleByUser),
    convertScenarioServiceErrors,
  )
  async update(ctx: RouterContext): Promise<ScenarioResponse> {
    const id = getScenarioId(ctx)
    const { body } = validateRequest(ctx, {
      body: Joi.object<UpdateScenarioRequest>({
        name: Joi.string().trim().min(1).max(MAX_SANDBOX_SCENARIO_NAME_LENGTH),
        description: Joi.string().trim().allow('').max(MAX_SCENARIO_DESCRIPTION_LENGTH),
      }).or('name', 'description'),
    })

    const scenario = await this.scenarioService.update(id, ctx.session!.user.id, body)
    return { scenario: toScenarioInfoJson(scenario) }
  }

  @httpDelete('/:id')
  @httpBefore(
    ensureLoggedIn,
    throttleMiddleware(changeThrottle, throttleByUser),
    convertScenarioServiceErrors,
  )
  async delete(ctx: RouterContext): Promise<void> {
    const id = getScenarioId(ctx)
    await this.scenarioService.delete(id, ctx.session!.user.id)
    ctx.status = 204
  }

  @httpPost('/:id/attempts')
  @httpBefore(
    ensureLoggedIn,
    throttleMiddleware(attemptThrottle, throttleByUser),
    convertScenarioServiceErrors,
  )
  async recordAttempt(ctx: RouterContext): Promise<PostScenarioAttemptResponse> {
    const id = getScenarioId(ctx)
    const { body } = validateRequest(ctx, {
      body: Joi.object<PostScenarioAttemptRequest>({
        version: Joi.number().integer().min(1).required(),
        challengeHash: Joi.string()
          .pattern(/^[0-9a-f]{16}$/)
          .required(),
        passed: Joi.boolean().required(),
        headlineValue: Joi.number().integer().min(0).max(MAX_HEADLINE_VALUE),
        tier: Joi.string().valid(...ALL_LEVEL_TIERS),
        mmr: Joi.number().integer().min(0).max(100_000),
        playedAt: joiTimestampMillis().required(),
      }),
    })

    const result = await this.scenarioService.recordAttempt(id, ctx.session!.user.id, {
      version: body.version,
      challengeHash: body.challengeHash,
      passed: body.passed,
      level:
        body.headlineValue !== undefined && body.tier !== undefined && body.mmr !== undefined
          ? { value: body.headlineValue, tier: body.tier, mmr: body.mmr }
          : undefined,
      playedAt: new Date(body.playedAt),
    })
    return {
      progress: toScenarioProgressJson(result.progress),
      scenario: toScenarioInfoJson(result.scenario),
    }
  }

  @httpPost('/:id/official')
  @httpBefore(
    ensureLoggedIn,
    checkAllPermissions('manageMaps'),
    throttleMiddleware(staffThrottle, throttleByUser),
    convertScenarioServiceErrors,
  )
  async setOfficial(ctx: RouterContext): Promise<ScenarioResponse> {
    const id = getScenarioId(ctx)
    const {
      body: { official },
    } = validateRequest(ctx, {
      body: Joi.object<SetScenarioOfficialRequest>({
        official: Joi.boolean().required(),
      }),
    })

    const scenario = await this.scenarioService.setOfficial(id, ctx.session!.user.id, official)
    return { scenario: toScenarioInfoJson(scenario) }
  }

  @httpPost('/:id/delist')
  @httpBefore(
    ensureLoggedIn,
    checkAllPermissions('manageMaps'),
    throttleMiddleware(staffThrottle, throttleByUser),
    convertScenarioServiceErrors,
  )
  async setDelisted(ctx: RouterContext): Promise<ScenarioResponse> {
    const id = getScenarioId(ctx)
    const {
      body: { delisted, note },
    } = validateRequest(ctx, {
      body: Joi.object<SetScenarioDelistedRequest>({
        delisted: Joi.boolean().required(),
        note: Joi.string().trim().allow('').max(MAX_SCENARIO_DELIST_NOTE_LENGTH),
      }),
    })

    const scenario = await this.scenarioService.setDelisted(
      id,
      ctx.session!.user.id,
      delisted,
      note || undefined,
    )
    return { scenario: toScenarioInfoJson(scenario) }
  }

  @httpPost('/:id/reports')
  @httpBefore(
    ensureLoggedIn,
    throttleMiddleware(reportThrottle, throttleByUser),
    convertScenarioServiceErrors,
  )
  async report(ctx: RouterContext): Promise<void> {
    const id = getScenarioId(ctx)
    const {
      body: { kind, note },
    } = validateRequest(ctx, {
      body: Joi.object<ReportScenarioRequest>({
        kind: Joi.string()
          .valid(...ALL_SCENARIO_REPORT_KINDS)
          .required(),
        note: Joi.string().trim().allow('').max(MAX_SCENARIO_REPORT_NOTE_LENGTH),
      }),
    })

    await this.scenarioService.report(id, ctx.session!.user.id, { kind, note: note || undefined })
    ctx.status = 204
  }
}
