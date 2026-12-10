import { ReadonlyDeep } from 'type-fest'
import { GetMatchmakingSeasonsResponse, MatchmakingSeasonJson } from '../../common/matchmaking'
import { apiUrl } from '../../common/urls'
import { dispatch as globalDispatch } from '../dispatch-registry'
import { fetchJson } from '../network/fetch'

/**
 * The fetch of every matchmaking season, shared by every surface that needs one. A success stays
 * cached for the session, so a game that falls in no season can't make each surface showing it
 * refetch the list; a failure is evicted so a later caller retries.
 */
let seasonsFetch: Promise<void> | undefined

/**
 * Loads every matchmaking season into the Redux store, for placing a ranked game's players into the
 * divisions they were in when it was played. Resolves once the fetch settles, whether or not it
 * succeeded.
 */
export function loadMatchmakingSeasons(): Promise<void> {
  if (!seasonsFetch) {
    seasonsFetch = fetchJson<GetMatchmakingSeasonsResponse>(apiUrl`matchmaking/seasons`).then(
      payload => {
        globalDispatch({ type: '@matchmaking/getMatchmakingSeasons', payload })
      },
      () => {
        seasonsFetch = undefined
      },
    )
  }
  return seasonsFetch
}

/** Returns the season that was running at `time`, if it's among `seasons`. */
export function findSeasonAt(
  seasons: Iterable<ReadonlyDeep<MatchmakingSeasonJson>>,
  time: number,
): ReadonlyDeep<MatchmakingSeasonJson> | undefined {
  for (const season of seasons) {
    if (season.startDate <= time && (season.endDate === undefined || time < season.endDate)) {
      return season
    }
  }
  return undefined
}

export function resetMatchmakingSeasonsFetchForTesting() {
  seasonsFetch = undefined
}
