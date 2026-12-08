import { urlPath } from '../../common/urls'
import { SbUserId } from '../../common/users/sb-user-id'
import { GameReportReason, GameReportResolution } from '../gql/graphql'
import { parseUserIdParam } from '../users/user-filter-chip'

/** The search params the admin game report list reads its filters from. */
export const REPORTED_USER_PARAM = 'reportedUserId'
export const REPORTER_PARAM = 'reporterId'
export const REASON_PARAM = 'reason'
export const RESOLUTION_PARAM = 'resolution'
export const RESOLVED_PARAM = 'resolved'

export interface GameReportListFilters {
  reportedUserId: SbUserId | undefined
  reporterId: SbUserId | undefined
  reason: GameReportReason | undefined
  resolution: GameReportResolution | undefined
  /** Whether resolved reports are listed along with pending ones. */
  includeResolved: boolean
}

function parseEnum<T extends string>(values: Record<string, T>, value: string | null) {
  return Object.values(values).find(v => v === value)
}

/**
 * Parses the search string into list filters. Values that aren't valid (ids that aren't positive
 * integers, unknown reasons or resolutions) are treated as absent. Only resolved reports have a
 * resolution, so a resolution filter implies `includeResolved` whatever `resolved` says.
 */
export function filtersFromQuery(query: string): GameReportListFilters {
  const params = new URLSearchParams(query)
  const resolution = parseEnum(GameReportResolution, params.get(RESOLUTION_PARAM))
  return {
    reportedUserId: parseUserIdParam(params.get(REPORTED_USER_PARAM)),
    reporterId: parseUserIdParam(params.get(REPORTER_PARAM)),
    reason: parseEnum(GameReportReason, params.get(REASON_PARAM)),
    resolution,
    includeResolved: params.get(RESOLVED_PARAM) === 'true' || !!resolution,
  }
}

/** The admin game report list's URL, narrowed by `filters`. Filters that are left out are unset. */
export function gameReportListUrl(filters: Partial<GameReportListFilters>): string {
  const params = new URLSearchParams()
  if (filters.reportedUserId !== undefined) {
    params.set(REPORTED_USER_PARAM, String(filters.reportedUserId))
  }
  if (filters.reporterId !== undefined) {
    params.set(REPORTER_PARAM, String(filters.reporterId))
  }
  if (filters.reason) {
    params.set(REASON_PARAM, filters.reason)
  }
  if (filters.resolution) {
    params.set(RESOLUTION_PARAM, filters.resolution)
  }
  if (filters.includeResolved) {
    params.set(RESOLVED_PARAM, 'true')
  }

  const path = urlPath`/admin/game-reports`
  const search = params.toString()
  return search ? `${path}?${search}` : path
}
