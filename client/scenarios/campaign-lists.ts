import { useEffect, useEffectEvent, useState } from 'react'
import { getErrorStack } from '../../common/errors'
import {
  CampaignInfoJson,
  GetCampaignsQueryParams,
  GetCampaignsResponse,
} from '../../common/sandbox/campaign-api'
import logger from '../logging/logger'
import { useAppDispatch } from '../redux-hooks'
import { onScenarioSyncChanged } from '../sandbox/scenario-sync-handler'
import { campaignListSearch, getCampaigns } from './campaign-actions'

/** A list of campaigns from the server, loaded a page at a time. */
export interface CampaignList {
  /** The campaigns loaded so far, `undefined` until the first page has loaded. */
  campaigns?: CampaignInfoJson[]
  hasMore: boolean
  loading: boolean
  /** Whether the last page asked for failed to load. */
  failed: boolean
  /** Loads the next page, or tries the failed one again. */
  loadMore: () => void
}

interface ListState {
  key: string
  campaigns?: CampaignInfoJson[]
  hasMore: boolean
  failed: boolean
  /** The offset of the page asked for and not loaded yet, if any. */
  pending?: number
  /** Counts the times a page was asked for, so asking for the same offset again loads it again. */
  request: number
}

function initialState(key: string): ListState {
  return { key, hasMore: false, failed: false, pending: 0, request: 0 }
}

function withPage(old: ListState, offset: number, page: GetCampaignsResponse): ListState {
  const before = offset ? (old.campaigns ?? []) : []
  return {
    ...old,
    campaigns: [...before, ...page.campaigns.filter(c => !before.some(b => b.id === c.id))],
    hasMore: page.hasMore,
    failed: false,
    pending: undefined,
  }
}

/**
 * The campaigns matching `params`, loaded a page at a time. Lists carrying the viewer's progress
 * load again when the app's sync sends their attempts to the server. Nothing is loaded while
 * `pause` is set.
 */
export function useCampaignList(params: GetCampaignsQueryParams, pause = false): CampaignList {
  const dispatch = useAppDispatch()
  const key = campaignListSearch(params)
  const [state, setState] = useState<ListState>(() => initialState(key))
  // Params that changed start the list over
  const current = state.key === key ? state : initialState(key)
  if (current !== state) {
    setState(current)
  }

  useEffect(() => {
    return onScenarioSyncChanged(() =>
      setState(old => ({ ...old, failed: false, pending: 0, request: old.request + 1 })),
    )
  }, [])

  const fetchPage = useEffectEvent((offset: number, signal: AbortSignal) => {
    dispatch(
      getCampaigns(
        { ...params, offset: offset || undefined },
        {
          signal,
          onSuccess: page => setState(old => (old.key !== key ? old : withPage(old, offset, page))),
          onError: err => {
            logger.error(`Error loading campaigns [${key}]: ${getErrorStack(err)}`)
            setState(old => (old.key !== key ? old : { ...old, failed: true, pending: undefined }))
          },
        },
      ),
    )
  })

  const { pending, request } = current
  useEffect(() => {
    if (pause || pending === undefined) {
      return undefined
    }
    const controller = new AbortController()
    fetchPage(pending, controller.signal)
    return () => controller.abort()
  }, [key, pending, request, pause])

  return {
    campaigns: current.campaigns,
    hasMore: current.hasMore,
    loading: current.pending !== undefined && !pause,
    failed: current.failed,
    loadMore: () =>
      setState(old =>
        old.pending !== undefined
          ? old
          : {
              ...old,
              failed: false,
              pending: old.failed && !old.campaigns ? 0 : (old.campaigns?.length ?? 0),
              request: old.request + 1,
            },
      ),
  }
}
