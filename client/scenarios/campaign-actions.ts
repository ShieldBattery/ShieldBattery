import {
  CampaignReportId,
  CampaignResponse,
  CreateCampaignRequest,
  GetCampaignReportsQueryParams,
  GetCampaignReportsResponse,
  GetCampaignResponse,
  GetCampaignsQueryParams,
  GetCampaignsResponse,
  ReportCampaignRequest,
  SbCampaignId,
  SetCampaignDelistedRequest,
  SetCampaignOfficialRequest,
  SetCampaignReportStatusRequest,
  SetCampaignScenariosRequest,
  SetCampaignVisibilityRequest,
  UpdateCampaignRequest,
} from '../../common/sandbox/campaign-api'
import { SbScenarioId, ScenarioReportStatus } from '../../common/sandbox/scenario-api'
import { apiUrl } from '../../common/urls'
import { ThunkAction } from '../dispatch-registry'
import { abortableThunk, RequestHandlingSpec } from '../network/abortable-thunk'
import { encodeBodyAsParams, fetchJson } from '../network/fetch'

/** The query string of a campaign list request, without the `?`. */
export function campaignListSearch(params: GetCampaignsQueryParams): string {
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== '' && value !== false) {
      search.set(key, String(value))
    }
  }
  return search.toString()
}

/** Lists campaigns (see {@link GetCampaignsQueryParams}), loading their preview maps and authors. */
export function getCampaigns(
  params: GetCampaignsQueryParams,
  spec: RequestHandlingSpec<GetCampaignsResponse>,
): ThunkAction {
  return abortableThunk(spec, async dispatch => {
    const search = campaignListSearch(params)
    const result = await fetchJson<GetCampaignsResponse>(
      apiUrl`campaigns` + (search ? `?${search}` : ''),
      { signal: spec.signal },
    )
    dispatch({ type: '@users/loadUsers', payload: result.users })
    dispatch({ type: '@maps/loadMapInfos', payload: result.maps })
    return result
  })
}

/** Gets a campaign with its scenarios and the viewer's progress at them. */
export function getCampaignPage(
  id: SbCampaignId,
  spec: RequestHandlingSpec<GetCampaignResponse>,
): ThunkAction {
  return abortableThunk(spec, async dispatch => {
    const result = await fetchJson<GetCampaignResponse>(apiUrl`campaigns/${id}`, {
      signal: spec.signal,
    })
    dispatch({ type: '@users/loadUsers', payload: result.users })
    dispatch({ type: '@maps/loadMapInfos', payload: result.maps })
    return result
  })
}

/** Makes an unlisted campaign with no scenarios for the viewer. */
export function createCampaign(
  request: CreateCampaignRequest,
  spec: RequestHandlingSpec<CampaignResponse>,
): ThunkAction {
  return abortableThunk(spec, async () => {
    return await fetchJson<CampaignResponse>(apiUrl`campaigns`, {
      method: 'POST',
      body: encodeBodyAsParams<CreateCampaignRequest>(request),
      signal: spec.signal,
    })
  })
}

export function updateCampaign(
  id: SbCampaignId,
  change: UpdateCampaignRequest,
  spec: RequestHandlingSpec<CampaignResponse>,
): ThunkAction {
  return abortableThunk(spec, async () => {
    return await fetchJson<CampaignResponse>(apiUrl`campaigns/${id}`, {
      method: 'PATCH',
      body: encodeBodyAsParams<UpdateCampaignRequest>(change),
      signal: spec.signal,
    })
  })
}

/** Sets every scenario of one of the viewer's campaigns, in order. */
export function setCampaignScenarios(
  id: SbCampaignId,
  scenarioIds: ReadonlyArray<SbScenarioId>,
  spec: RequestHandlingSpec<CampaignResponse>,
): ThunkAction {
  return abortableThunk(spec, async () => {
    const body: SetCampaignScenariosRequest = { scenarioIds: [...scenarioIds] }
    return await fetchJson<CampaignResponse>(apiUrl`campaigns/${id}/scenarios`, {
      method: 'PUT',
      body: JSON.stringify(body),
      signal: spec.signal,
    })
  })
}

export function deleteCampaign(id: SbCampaignId, spec: RequestHandlingSpec<void>): ThunkAction {
  return abortableThunk(spec, async () => {
    await fetchJson<void>(apiUrl`campaigns/${id}`, { method: 'DELETE', signal: spec.signal })
  })
}

export function setCampaignVisibility(
  id: SbCampaignId,
  visibility: SetCampaignVisibilityRequest['visibility'],
  spec: RequestHandlingSpec<CampaignResponse>,
): ThunkAction {
  return abortableThunk(spec, async () => {
    return await fetchJson<CampaignResponse>(apiUrl`campaigns/${id}/visibility`, {
      method: 'POST',
      body: encodeBodyAsParams<SetCampaignVisibilityRequest>({ visibility }),
      signal: spec.signal,
    })
  })
}

/** Makes an unlisted copy of a campaign for the viewer, naming the campaign it came from. */
export function copyCampaign(
  id: SbCampaignId,
  spec: RequestHandlingSpec<CampaignResponse>,
): ThunkAction {
  return abortableThunk(spec, async () => {
    return await fetchJson<CampaignResponse>(apiUrl`campaigns/${id}/copy`, {
      method: 'POST',
      signal: spec.signal,
    })
  })
}

/**
 * Records that the viewer played a scenario from a campaign's page, so the Scenarios tab offers to
 * carry on with the campaign.
 */
export function recordCampaignPlay(id: SbCampaignId, spec: RequestHandlingSpec<void>): ThunkAction {
  return abortableThunk(spec, async () => {
    await fetchJson<void>(apiUrl`campaigns/${id}/played`, {
      method: 'POST',
      signal: spec.signal,
    })
  })
}

export function reportCampaign(
  id: SbCampaignId,
  request: ReportCampaignRequest,
  spec: RequestHandlingSpec<void>,
): ThunkAction {
  return abortableThunk(spec, async () => {
    await fetchJson<void>(apiUrl`campaigns/${id}/reports`, {
      method: 'POST',
      body: encodeBodyAsParams<ReportCampaignRequest>(request),
      signal: spec.signal,
    })
  })
}

export function setCampaignOfficial(
  id: SbCampaignId,
  official: boolean,
  spec: RequestHandlingSpec<CampaignResponse>,
): ThunkAction {
  return abortableThunk(spec, async () => {
    return await fetchJson<CampaignResponse>(apiUrl`campaigns/${id}/official`, {
      method: 'POST',
      body: encodeBodyAsParams<SetCampaignOfficialRequest>({ official }),
      signal: spec.signal,
    })
  })
}

export function setCampaignDelisted(
  id: SbCampaignId,
  request: SetCampaignDelistedRequest,
  spec: RequestHandlingSpec<CampaignResponse>,
): ThunkAction {
  return abortableThunk(spec, async () => {
    return await fetchJson<CampaignResponse>(apiUrl`campaigns/${id}/delist`, {
      method: 'POST',
      body: encodeBodyAsParams<SetCampaignDelistedRequest>(request),
      signal: spec.signal,
    })
  })
}

/** Lists players' reports about campaigns for staff, loading the users they name. */
export function getCampaignReports(
  params: GetCampaignReportsQueryParams,
  spec: RequestHandlingSpec<GetCampaignReportsResponse>,
): ThunkAction {
  return abortableThunk(spec, async dispatch => {
    const search = new URLSearchParams()
    if (params.status) {
      search.set('status', params.status)
    }
    if (params.offset) {
      search.set('offset', String(params.offset))
    }
    const query = search.toString()
    const result = await fetchJson<GetCampaignReportsResponse>(
      apiUrl`campaigns/reports` + (query ? `?${query}` : ''),
      { signal: spec.signal },
    )
    dispatch({ type: '@users/loadUsers', payload: result.users })
    return result
  })
}

export function setCampaignReportStatus(
  reportId: CampaignReportId,
  status: ScenarioReportStatus,
  spec: RequestHandlingSpec<void>,
): ThunkAction {
  return abortableThunk(spec, async () => {
    await fetchJson<void>(apiUrl`campaigns/reports/${reportId}`, {
      method: 'POST',
      body: encodeBodyAsParams<SetCampaignReportStatusRequest>({ status }),
      signal: spec.signal,
    })
  })
}
