import { ReadonlyDeep } from 'type-fest'
import { getErrorStack } from '../../common/errors'
import {
  GameReplayInfo,
  GetGameResponse,
  GetGamesQueryParams,
  GetGamesResponse,
  RecordReplayViewRequest,
  ReplayViewKind,
  ReviewRequestResponse,
} from '../../common/games/games'
import { formatReplayTimestamp, REPLAY_TIMESTAMP_PARAM } from '../../common/games/replay-timestamp'
import { ResultsSubPage } from '../../common/games/results-sub-page'
import { TypedIpcRenderer } from '../../common/ipc'
import { apiUrl, urlPath } from '../../common/urls'
import { SbUserId } from '../../common/users/sb-user-id'
import { ThunkAction } from '../dispatch-registry'
import logger from '../logging/logger'
import { push } from '../navigation/routing'
import { abortableThunk, RequestHandlingSpec } from '../network/abortable-thunk'
import { clientId } from '../network/client-id'
import { encodeBodyAsParams, fetchJson } from '../network/fetch'
import { RequestCoalescer } from '../network/request-coalescer'
import { ensureReplayCached, startReplay } from '../replays/action-creators'
import {
  buildChatTranscript,
  ChatTranscriptReplay,
  ChatTranscriptSource,
  LoadedChatTranscript,
} from './chat-transcript'
import { buildGameListSearchParams } from './game-filter-url'
import { toRouteGameId } from './route-game-id'

export function getGameResultsUrl(gameId: string, asPostGame?: boolean, tab?: ResultsSubPage) {
  const routeId = toRouteGameId(gameId)
  return urlPath`/games/${routeId}/${tab ?? ''}` + (asPostGame ? '?post-game' : '')
}

/**
 * Returns the URL of a game's results page that offers to watch its replay starting at
 * `timestampSeconds` of game time.
 */
export function getGameReplayTimestampUrl(gameId: string, timestampSeconds: number) {
  const params = new URLSearchParams({
    [REPLAY_TIMESTAMP_PARAM]: formatReplayTimestamp(timestampSeconds),
  })
  return urlPath`/games/${toRouteGameId(gameId)}?${params}`
}

/**
 * Returns the link that opens a game's results page in the desktop app registered for `scheme`,
 * offering to watch its replay from `timestampSeconds` of game time if given.
 */
export function getGameDeepLink(scheme: string, gameId: string, timestampSeconds?: number) {
  const path =
    timestampSeconds !== undefined
      ? getGameReplayTimestampUrl(gameId, timestampSeconds)
      : getGameResultsUrl(gameId)
  return `${scheme}:/${path}`
}

/**
 * Navigates to a game's result page (and optionally, a specific tab within that).
 *
 * @param gameId The ID of the game to navigate to
 * @param asPostGame If this is being shown as a post-game screen (and should have things like
 *     a requeue button, animations for score, etc.)
 * @param tab The tab within the results page to navigate to
 * @param transitionFn A function that will perform the transition to the new page
 */
export function navigateToGameResults(
  gameId: string,
  asPostGame?: boolean,
  tab?: ResultsSubPage,
  transitionFn = push,
) {
  transitionFn(getGameResultsUrl(gameId, asPostGame, tab))
}

const ipcRenderer = new TypedIpcRenderer()

const viewGameRequestCoalescer = new RequestCoalescer<string>()

export function viewGame(gameId: string, spec: RequestHandlingSpec): ThunkAction {
  return abortableThunk(spec, async dispatch => {
    await viewGameRequestCoalescer.makeRequest(gameId, spec.signal, async (signal: AbortSignal) => {
      dispatch({
        type: '@games/getGameRecord',
        payload: await fetchJson<GetGameResponse>(apiUrl`games/${gameId}`, {
          signal,
        }),
      })
    })
  })
}

/**
 * Asks an admin to review the disputed results of a game the current user played, then reloads the
 * game so its page reflects the request.
 */
export function requestGameReview(gameId: string, spec: RequestHandlingSpec): ThunkAction {
  return abortableThunk(spec, async dispatch => {
    await fetchJson<ReviewRequestResponse>(apiUrl`games/${gameId}/review-request`, {
      method: 'POST',
      signal: spec.signal,
    })
    dispatch({
      type: '@games/getGameRecord',
      payload: await fetchJson<GetGameResponse>(apiUrl`games/${gameId}`, { signal: spec.signal }),
    })
  })
}

/**
 * Marks a game's pending review request as reviewed without resolving the game (an admin action),
 * then reloads the game so its page reflects the dismissal.
 */
export function dismissGameReviewRequest(gameId: string, spec: RequestHandlingSpec): ThunkAction {
  return abortableThunk(spec, async dispatch => {
    await fetchJson<ReviewRequestResponse>(apiUrl`games/${gameId}/review-request/dismiss`, {
      method: 'POST',
      signal: spec.signal,
    })
    dispatch({
      type: '@games/getGameRecord',
      payload: await fetchJson<GetGameResponse>(apiUrl`games/${gameId}`, { signal: spec.signal }),
    })
  })
}

export function getGames(
  params: GetGamesQueryParams,
  spec: RequestHandlingSpec<GetGamesResponse>,
): ThunkAction {
  return abortableThunk(spec, async dispatch => {
    const queryParams = buildGameListSearchParams(params)

    const result = await fetchJson<GetGamesResponse>(apiUrl`games/list?${queryParams}`, {
      signal: spec.signal,
    })

    dispatch({
      type: '@games/getGames',
      payload: result,
    })

    return result
  })
}

export function subscribeToGame(gameId: string): ThunkAction {
  return () => {
    fetchJson(apiUrl`games/${gameId}/subscribe?clientId=${clientId}`, { method: 'post' }).catch(
      err => {
        // TODO(tec27): Handle this error in some way? Doesn't actually seem that important for the
        // user to know about
        logger.error(`Error subscribing to game ${gameId}: ${(err as any)?.stack ?? err}`)
      },
    )
  }
}

/**
 * Tells the server that the user watched or downloaded a game's replay, which it can't see itself
 * since replay files are fetched straight from the CDN. Fire-and-forget: it never delays the
 * action it reports on, and a failure to record it is only logged.
 */
export function recordReplayView(gameId: string, kind: ReplayViewKind): void {
  fetchJson(apiUrl`games/${gameId}/replay/views`, {
    method: 'POST',
    body: encodeBodyAsParams<RecordReplayViewRequest>({ kind }),
  }).catch(err => {
    logger.error(`Error recording ${kind} of replay for game ${gameId}: ${getErrorStack(err)}`)
  })
}

export function unsubscribeFromGame(gameId: string): ThunkAction {
  return () => {
    fetchJson(apiUrl`games/${gameId}/unsubscribe?clientId=${clientId}`, { method: 'post' }).catch(
      err => {
        // TODO(tec27): Handle this error in some way? Doesn't actually seem that important for the
        // user to know about
        logger.error(`Error unsubscribing from game ${gameId}: ${(err as any)?.stack ?? err}`)
      },
    )
  }
}

/**
 * Starts watching a game's replay, downloading it into the local replay cache first if it isn't
 * there. A download refetches the game for the replay's URL rather than using `replayInfo`'s:
 * download URLs are signed to expire, so one fetched earlier in a long session may no longer work.
 */
export function watchGameReplay(
  replayInfo: Pick<GameReplayInfo, 'id' | 'hash'>,
  gameId: string,
  spec: RequestHandlingSpec,
): ThunkAction {
  return abortableThunk(spec, async dispatch => {
    recordReplayView(gameId, 'watch')

    let path: string | null | undefined = await ipcRenderer.invoke(
      'replayStoreGetPath',
      replayInfo.id,
      replayInfo.hash,
    )
    if (!path) {
      const response = await fetchJson<GetGameResponse>(apiUrl`games/${gameId}`, {
        signal: spec.signal,
      })
      dispatch({ type: '@games/getGameRecord', payload: response })
      if (!response.replay) {
        throw new Error(`Game ${gameId} no longer has a replay available`)
      }
      path = await ensureReplayCached(response.replay, spec.signal)
    }

    if (path) {
      dispatch(startReplay({ path, name: `Replay ${gameId}` }))
    }
  })
}

/**
 * Builds a game's chat transcript by downloading (into the local replay cache) and merging the
 * chat of its players' replays, as chosen by `selectChatTranscriptReplays`. Replays that can't be
 * downloaded or parsed are skipped and listed in the result, and it only fails if none can be read.
 */
export function loadGameChatTranscript(
  sides: ReadonlyArray<ReadonlyArray<SbUserId>>,
  replays: ReadonlyArray<ReadonlyDeep<ChatTranscriptReplay>>,
  spec: RequestHandlingSpec<LoadedChatTranscript>,
): ThunkAction {
  return abortableThunk(spec, async () => {
    const results = await Promise.all(
      replays.map(async (replay): Promise<ChatTranscriptSource | undefined> => {
        try {
          const path = await ensureReplayCached(replay, spec.signal)
          const chat = path ? await ipcRenderer.invoke('replayParseChat', path) : undefined
          if (!chat) {
            throw new Error('No chat was returned')
          }
          return { userId: replay.uploadedByUserId, chat }
        } catch (err) {
          spec.signal?.throwIfAborted()
          logger.error(`Couldn't read the chat from replay ${replay.id}: ${getErrorStack(err)}`)
          return undefined
        }
      }),
    )

    const sources = results.filter(source => source !== undefined)
    if (replays.length > 0 && sources.length === 0) {
      throw new Error("None of the game's replays could be read")
    }
    return {
      transcript: buildChatTranscript(sources, sides),
      readReplays: replays.filter((_, i) => results[i] !== undefined),
      unreadableReplays: replays.filter((_, i) => results[i] === undefined),
    }
  })
}
