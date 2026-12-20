import { TypedIpcRenderer } from '../../common/ipc'
import {
  GetScenarioContentResponse,
  GetScenarioReportsQueryParams,
  GetScenarioReportsResponse,
  GetScenarioResponse,
  GetScenariosQueryParams,
  GetScenariosResponse,
  ReportScenarioRequest,
  SbScenarioId,
  ScenarioReportId,
  ScenarioReportStatus,
  ScenarioResponse,
  SetScenarioDelistedRequest,
  SetScenarioOfficialRequest,
  SetScenarioReportStatusRequest,
  SetScenarioVisibilityRequest,
  UpdateScenarioRequest,
} from '../../common/sandbox/scenario-api'
import { apiUrl } from '../../common/urls'
import { ThunkAction } from '../dispatch-registry'
import { abortableThunk, RequestHandlingSpec } from '../network/abortable-thunk'
import { encodeBodyAsParams, fetchJson } from '../network/fetch'

const ipcRenderer = new TypedIpcRenderer()

/** The query string of a scenario list request, without the `?`. */
export function scenarioListSearch(params: GetScenariosQueryParams): string {
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== '' && value !== false) {
      search.set(key, String(value))
    }
  }
  return search.toString()
}

/** Lists scenarios (see {@link GetScenariosQueryParams}), loading their maps and authors. */
export function getScenarios(
  params: GetScenariosQueryParams,
  spec: RequestHandlingSpec<GetScenariosResponse>,
): ThunkAction {
  return abortableThunk(spec, async dispatch => {
    const search = scenarioListSearch(params)
    const result = await fetchJson<GetScenariosResponse>(
      apiUrl`scenarios` + (search ? `?${search}` : ''),
      { signal: spec.signal },
    )
    dispatch({ type: '@users/loadUsers', payload: result.users })
    dispatch({ type: '@maps/loadMapInfos', payload: result.maps })
    return result
  })
}

/** What a scenario's page shows: the server's view of it, and the content of the version played. */
export interface ScenarioPageData {
  meta: GetScenarioResponse
  content: GetScenarioContentResponse
}

/** Gets a scenario and the content of the version the viewer plays. */
export function getScenarioPage(
  id: SbScenarioId,
  spec: RequestHandlingSpec<ScenarioPageData>,
): ThunkAction {
  return abortableThunk(spec, async dispatch => {
    const [meta, content] = await Promise.all([
      fetchJson<GetScenarioResponse>(apiUrl`scenarios/${id}`, { signal: spec.signal }),
      fetchJson<GetScenarioContentResponse>(apiUrl`scenarios/${id}/content`, {
        signal: spec.signal,
      }),
    ])
    dispatch({ type: '@users/loadUsers', payload: meta.users })
    if (meta.map) {
      dispatch({ type: '@maps/loadMapInfos', payload: [meta.map] })
    }
    return { meta, content }
  })
}

export function updateScenario(
  id: SbScenarioId,
  change: UpdateScenarioRequest,
  spec: RequestHandlingSpec<ScenarioResponse>,
): ThunkAction {
  return abortableThunk(spec, async () => {
    return await fetchJson<ScenarioResponse>(apiUrl`scenarios/${id}`, {
      method: 'PATCH',
      body: encodeBodyAsParams<UpdateScenarioRequest>(change),
      signal: spec.signal,
    })
  })
}

/**
 * Deletes a scenario of the viewer's from their account, and its copy from this computer's
 * scenarios folder when in the app.
 */
export function deleteScenario(id: SbScenarioId, spec: RequestHandlingSpec<void>): ThunkAction {
  return abortableThunk(spec, async () => {
    await fetchJson<void>(apiUrl`scenarios/${id}`, { method: 'DELETE', signal: spec.signal })
    await ipcRenderer.invoke('sandboxScenarioDelete', id)
  })
}

export function setScenarioVisibility(
  id: SbScenarioId,
  visibility: SetScenarioVisibilityRequest['visibility'],
  spec: RequestHandlingSpec<ScenarioResponse>,
): ThunkAction {
  return abortableThunk(spec, async () => {
    return await fetchJson<ScenarioResponse>(apiUrl`scenarios/${id}/visibility`, {
      method: 'POST',
      body: encodeBodyAsParams<SetScenarioVisibilityRequest>({ visibility }),
      signal: spec.signal,
    })
  })
}

/** Makes an unlisted copy of a scenario for the viewer, naming the scenario it came from. */
export function copyScenario(
  id: SbScenarioId,
  spec: RequestHandlingSpec<ScenarioResponse>,
): ThunkAction {
  return abortableThunk(spec, async () => {
    return await fetchJson<ScenarioResponse>(apiUrl`scenarios/${id}/copy`, {
      method: 'POST',
      signal: spec.signal,
    })
  })
}

export function reportScenario(
  id: SbScenarioId,
  request: ReportScenarioRequest,
  spec: RequestHandlingSpec<void>,
): ThunkAction {
  return abortableThunk(spec, async () => {
    await fetchJson<void>(apiUrl`scenarios/${id}/reports`, {
      method: 'POST',
      body: encodeBodyAsParams<ReportScenarioRequest>(request),
      signal: spec.signal,
    })
  })
}

export function setScenarioOfficial(
  id: SbScenarioId,
  official: boolean,
  spec: RequestHandlingSpec<ScenarioResponse>,
): ThunkAction {
  return abortableThunk(spec, async () => {
    return await fetchJson<ScenarioResponse>(apiUrl`scenarios/${id}/official`, {
      method: 'POST',
      body: encodeBodyAsParams<SetScenarioOfficialRequest>({ official }),
      signal: spec.signal,
    })
  })
}

export function setScenarioDelisted(
  id: SbScenarioId,
  request: SetScenarioDelistedRequest,
  spec: RequestHandlingSpec<ScenarioResponse>,
): ThunkAction {
  return abortableThunk(spec, async () => {
    return await fetchJson<ScenarioResponse>(apiUrl`scenarios/${id}/delist`, {
      method: 'POST',
      body: encodeBodyAsParams<SetScenarioDelistedRequest>(request),
      signal: spec.signal,
    })
  })
}

/** Lists players' reports about scenarios for staff, loading the users they name. */
export function getScenarioReports(
  params: GetScenarioReportsQueryParams,
  spec: RequestHandlingSpec<GetScenarioReportsResponse>,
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
    const result = await fetchJson<GetScenarioReportsResponse>(
      apiUrl`scenarios/reports` + (query ? `?${query}` : ''),
      { signal: spec.signal },
    )
    dispatch({ type: '@users/loadUsers', payload: result.users })
    return result
  })
}

export function setScenarioReportStatus(
  reportId: ScenarioReportId,
  status: ScenarioReportStatus,
  spec: RequestHandlingSpec<void>,
): ThunkAction {
  return abortableThunk(spec, async () => {
    await fetchJson<void>(apiUrl`scenarios/reports/${reportId}`, {
      method: 'POST',
      body: encodeBodyAsParams<SetScenarioReportStatusRequest>({ status }),
      signal: spec.signal,
    })
  })
}
