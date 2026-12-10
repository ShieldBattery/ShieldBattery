import { useEffect } from 'react'
import { ReadonlyDeep } from 'type-fest'
import swallowNonBuiltins from '../../common/async/swallow-non-builtins'
import { GameSource } from '../../common/games/configuration'
import { GameRecordJson } from '../../common/games/games'
import {
  getDivisionBeforeRatingChange,
  getDivisionContext,
  MatchmakingDivision,
  MatchmakingSeasonJson,
  PublicMatchmakingRatingChangeJson,
} from '../../common/matchmaking'
import { SbUserId } from '../../common/users/sb-user-id'
import { findSeasonAt, loadMatchmakingSeasons } from '../matchmaking/matchmaking-seasons'
import { useAppSelector } from '../redux-hooks'

/**
 * Returns the division each player of a matchmaking game was in going into it, given the game's
 * rating changes and the season it was played in.
 */
export function getPreGameDivisions(
  game: ReadonlyDeep<Pick<GameRecordJson, 'startTime'>>,
  mmrChanges: Iterable<ReadonlyDeep<PublicMatchmakingRatingChangeJson>>,
  season: ReadonlyDeep<MatchmakingSeasonJson>,
): Map<SbUserId, MatchmakingDivision> {
  const context = getDivisionContext(new Date(game.startTime), season)
  return new Map(
    Array.from(
      mmrChanges,
      change => [change.userId, getDivisionBeforeRatingChange(change, context)] as const,
    ),
  )
}

/**
 * Returns the division each player of a game was in going into it, read from the Redux store.
 * Undefined for a game that isn't a matchmaking game, whose rating changes the store doesn't hold,
 * or while the season it was played in hasn't loaded. This never blocks rendering: a missing season
 * is loaded in the background and the divisions appear once it arrives.
 */
export function usePreGameDivisions(
  game: ReadonlyDeep<GameRecordJson> | undefined,
): ReadonlyMap<SbUserId, MatchmakingDivision> | undefined {
  const isRanked = game?.config.gameSource === GameSource.Matchmaking
  const mmrChanges = useAppSelector(s => (game ? s.games.mmrChangesById.get(game.id) : undefined))
  const season = useAppSelector(s =>
    game && isRanked ? findSeasonAt(s.matchmakingSeasons.byId.values(), game.startTime) : undefined,
  )
  const needsSeasons = isRanked && mmrChanges !== undefined && season === undefined

  useEffect(() => {
    if (needsSeasons) {
      loadMatchmakingSeasons().catch(swallowNonBuiltins)
    }
  }, [needsSeasons])

  if (!game || !isRanked || !mmrChanges || !season) {
    return undefined
  }
  return getPreGameDivisions(game, mmrChanges.values(), season)
}
