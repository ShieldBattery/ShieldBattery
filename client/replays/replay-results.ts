import { useEffect, useEffectEvent } from 'react'
import { getErrorStack } from '../../common/errors'
import { GetBatchGameResultsResponse, MAX_BATCH_GAME_RESULTS } from '../../common/games/games'
import { TypedIpcRenderer } from '../../common/ipc'
import { ReplayGameResults, ReplayLibraryEntry, ReplayResults } from '../../common/replays-library'
import { apiUrl, urlPath } from '../../common/urls'
import logger from '../logging/logger'
import { fetchJson } from '../network/fetch'

const ipcRenderer = new TypedIpcRenderer()

/** How long wanted replays are collected for, so a screenful of rows makes for one request. */
const COLLECT_MS = 100
/**
 * How long after it started a ShieldBattery game without results is given up on getting any, so that
 * its replay gets looked at instead. Until then its players may still be reporting them.
 */
const RESULTS_OVERDUE_MS = 24 * 60 * 60 * 1000
/** How long until the server is asked again about a game it had no results for yet. */
const ASK_AGAIN_MS = 5 * 60 * 1000

/** The entries whose results are wanted, by replay id, in the order they came to be. */
let wanted = new Map<number, ReplayLibraryEntry>()
let collectTimer: ReturnType<typeof setTimeout> | undefined
/** When the server was last asked about a game. */
const askedAt = new Map<string, number>()

/**
 * Turns the server's answer about the games of some replays into what the replay index should be
 * told. Games that may yet get results are left out.
 *
 * @param gameTimes when each of the requested games started (as unix ms), by game id
 */
export function toReplayGameResults(
  gameTimes: ReadonlyMap<string, number>,
  response: GetBatchGameResultsResponse,
  now: number,
): ReplayGameResults[] {
  const gamesById = new Map(response.games.map(g => [g.id, g]))
  return Array.from(gameTimes).flatMap(([gameId, gameTime]): ReplayGameResults[] => {
    const game = gamesById.get(gameId)
    if (!game) {
      return [{ gameId }]
    }
    const results = (game.results ?? []).flatMap(([userId, { result }]) =>
      result === 'unknown' ? [] : [{ userId, result }],
    )
    if (results.length > 0) {
      return [{ gameId, results }]
    }
    return now - gameTime > RESULTS_OVERDUE_MS ? [{ gameId }] : []
  })
}

async function requestGameResults(gameTimes: ReadonlyMap<string, number>): Promise<void> {
  const params = Array.from(gameTimes.keys(), id => urlPath`g=${id}`).join('&')
  try {
    const response = await fetchJson<GetBatchGameResultsResponse>(
      apiUrl`games/batch-results` + '?' + params,
    )
    const games = toReplayGameResults(gameTimes, response, Date.now())
    if (games.length > 0) {
      await ipcRenderer.invoke('replayLibrarySetGameResults', games)
    }
  } catch (err) {
    logger.warning(`Error requesting results of replays' games: ${getErrorStack(err)}`)
    for (const gameId of gameTimes.keys()) {
      askedAt.delete(gameId)
    }
  }
}

function requestWanted() {
  collectTimer = undefined
  const entries = Array.from(wanted.values())
  wanted = new Map()

  // ShieldBattery games come along too: once the server turns out not to have one's results, it's
  // worked out from the file like any other.
  ipcRenderer
    .invoke(
      'replayLibraryPrioritizeResults',
      entries.map(e => e.id),
    )
    ?.catch(err => {
      logger.warning(`Error requesting replay results: ${getErrorStack(err)}`)
    })

  const now = Date.now()
  const toAsk = entries.filter(
    e => e.sbGameId && now - (askedAt.get(e.sbGameId) ?? -Infinity) > ASK_AGAIN_MS,
  )
  const gameTimes = Array.from(new Map(toAsk.map(e => [e.sbGameId!, e.gameTime])))
  for (let i = 0; i < gameTimes.length; i += MAX_BATCH_GAME_RESULTS) {
    const batch = new Map(gameTimes.slice(i, i + MAX_BATCH_GAME_RESULTS))
    for (const gameId of batch.keys()) {
      askedAt.set(gameId, now)
    }
    requestGameResults(batch).catch(() => {})
  }
}

/**
 * Asks for the results of a replay that's on screen, if the index doesn't have them yet. They
 * arrive as `replayLibraryResults`.
 */
export function useWantedReplayResults(entry: ReplayLibraryEntry | undefined, enabled: boolean) {
  const isWanted = enabled && !!entry && !entry.parseError && !entry.playerResults
  const want = useEffectEvent(() => {
    wanted.set(entry!.id, entry!)
    collectTimer ??= setTimeout(requestWanted, COLLECT_MS)
  })
  const entryId = entry?.id
  useEffect(() => {
    if (isWanted) {
      want()
    }
  }, [isWanted, entryId])
}

/** Fills in newly arrived results, keeping `entries` itself if none are for any of them. */
export function applyReplayResults(
  entries: ReadonlyArray<ReplayLibraryEntry>,
  results: ReadonlyArray<ReplayResults>,
): ReadonlyArray<ReplayLibraryEntry> {
  const resultsById = new Map(results.map(r => [r.replayId, r.playerResults]))
  if (!entries.some(e => resultsById.has(e.id))) {
    return entries
  }
  return entries.map(entry => {
    const playerResults = resultsById.get(entry.id)
    return playerResults ? { ...entry, playerResults } : entry
  })
}
