import { useEffect, useEffectEvent, useState } from 'react'
import { getErrorStack } from '../../common/errors'
import {
  GetScenariosQueryParams,
  GetScenariosResponse,
  ScenarioInfoJson,
  ScenarioProgressJson,
} from '../../common/sandbox/scenario-api'
import logger from '../logging/logger'
import { useAppDispatch } from '../redux-hooks'
import { onScenarioSyncChanged } from '../sandbox/scenario-sync-handler'
import { getScenarios, scenarioListSearch } from './action-creators'

/** A list of scenarios from the server, loaded a page at a time. */
export interface ScenarioList {
  /** The scenarios loaded so far, `undefined` until the first page has loaded. */
  scenarios?: ScenarioInfoJson[]
  /** The viewer's progress at the loaded scenarios. */
  progress: ScenarioProgressJson[]
  hasMore: boolean
  loading: boolean
  /** Whether the last page asked for failed to load. */
  failed: boolean
  /** Loads the next page, or tries the failed one again. */
  loadMore: () => void
}

interface ListState {
  key: string
  scenarios?: ScenarioInfoJson[]
  progress: ScenarioProgressJson[]
  hasMore: boolean
  failed: boolean
  /** The offset of the page asked for and not loaded yet, if any. */
  pending?: number
  /** Counts the times a page was asked for, so asking for the same offset again loads it again. */
  request: number
}

function initialState(key: string): ListState {
  return { key, progress: [], hasMore: false, failed: false, pending: 0, request: 0 }
}

/** `old` with the page at `offset` in it: the first page replaces what was there. */
function withPage(old: ListState, offset: number, page: GetScenariosResponse): ListState {
  const before = offset ? (old.scenarios ?? []) : []
  return {
    ...old,
    scenarios: [...before, ...page.scenarios.filter(s => !before.some(b => b.id === s.id))],
    progress: [...(offset ? old.progress : []), ...page.progress],
    hasMore: page.hasMore,
    failed: false,
    pending: undefined,
  }
}

/**
 * The scenarios matching `params`, loaded a page at a time. Lists of the viewer's own (or played)
 * scenarios load again each time the app's sync changes them on the server. Nothing is loaded
 * while `pause` is set.
 */
export function useScenarioList(params: GetScenariosQueryParams, pause = false): ScenarioList {
  const dispatch = useAppDispatch()
  const key = scenarioListSearch(params)
  const [state, setState] = useState<ListState>(() => initialState(key))
  // Params that changed start the list over
  const current = state.key === key ? state : initialState(key)
  if (current !== state) {
    setState(current)
  }
  const watchesSync = !!params.mine || !!params.played

  useEffect(() => {
    if (!watchesSync) {
      return undefined
    }
    return onScenarioSyncChanged(() =>
      setState(old => ({ ...old, failed: false, pending: 0, request: old.request + 1 })),
    )
  }, [watchesSync])

  const fetchPage = useEffectEvent((offset: number, signal: AbortSignal) => {
    dispatch(
      getScenarios(
        { ...params, offset: offset || undefined },
        {
          signal,
          onSuccess: page => setState(old => (old.key !== key ? old : withPage(old, offset, page))),
          onError: err => {
            logger.error(`Error loading scenarios [${key}]: ${getErrorStack(err)}`)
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
    scenarios: current.scenarios,
    progress: current.progress,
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
              pending: old.failed && !old.scenarios ? 0 : (old.scenarios?.length ?? 0),
              request: old.request + 1,
            },
      ),
  }
}
