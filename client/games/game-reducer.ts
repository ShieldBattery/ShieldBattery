import { Draft } from 'immer'
import { ReadonlyDeep } from 'type-fest'
import { GameDebugInfoJson, GameRecordJson, GameReplayInfo } from '../../common/games/games'
import { PublicMatchmakingRatingChangeJson } from '../../common/matchmaking'
import { SbUserId } from '../../common/users/sb-user-id'
import { immerKeyedReducer } from '../reducers/keyed-reducer'

export interface GameState {
  /** A map of game ID -> game information. */
  byId: Map<string, GameRecordJson>
  mmrChangesById: Map<string, Map<SbUserId, PublicMatchmakingRatingChangeJson>>
  debugInfoById: Map<string, GameDebugInfoJson>
  /** A map of game ID -> replay info (if available and user has access). */
  replayInfoById: Map<string, GameReplayInfo>
  /**
   * A map of game ID -> how many distinct logged-in users have watched or downloaded the game's
   * replay, as of the last time the game was fetched. Only present for games with a replay.
   */
  replayViewerCountById: Map<string, number>
  /** Game IDs the current user could ask an admin to review, as of their last fetch. */
  reviewRequestableIds: Set<string>
}

const DEFAULT_STATE: ReadonlyDeep<GameState> = {
  byId: new Map(),
  mmrChangesById: new Map(),
  debugInfoById: new Map(),
  replayInfoById: new Map(),
  replayViewerCountById: new Map(),
  reviewRequestableIds: new Set(),
}

/**
 * Stores `game`'s record unless that would go backwards: responses can arrive out of order, so a
 * record without results never replaces one with them.
 */
function setGame(state: Draft<GameState>, game: GameRecordJson) {
  if (!game.results && state.byId.get(game.id)?.results) {
    return
  }
  state.byId.set(game.id, game)
}

/**
 * Stores the rating changes of `gameId`, keeping any the update doesn't include: an update sent
 * before the game's results carries none, and a later one never takes a change away.
 */
function setMmrChanges(
  state: Draft<GameState>,
  gameId: string,
  mmrChanges: ReadonlyArray<PublicMatchmakingRatingChangeJson>,
) {
  const changes = state.mmrChangesById.get(gameId) ?? new Map()
  for (const change of mmrChanges) {
    changes.set(change.userId, change)
  }
  state.mmrChangesById.set(gameId, changes)
}

export default immerKeyedReducer(DEFAULT_STATE, {
  ['@users/getUserProfile'](state, { payload: { matchHistory } }) {
    for (const game of matchHistory.games) {
      setGame(state, game)
    }
    for (const replay of matchHistory.replays) {
      state.replayInfoById.set(replay.gameId, replay)
    }
  },

  ['@users/getMatchHistory'](state, { payload: { games, replays } }) {
    for (const game of games) {
      setGame(state, game)
    }
    for (const replay of replays) {
      state.replayInfoById.set(replay.gameId, replay)
    }
  },

  ['@games/getGames'](state, { payload: { games, replays } }) {
    for (const game of games) {
      setGame(state, game)
    }
    for (const replay of replays) {
      state.replayInfoById.set(replay.gameId, replay)
    }
  },

  ['@leagues/getLeagueGames'](state, { payload: { games, replays } }) {
    for (const game of games) {
      setGame(state, game)
    }
    for (const replay of replays) {
      state.replayInfoById.set(replay.gameId, replay)
    }
  },

  ['@maps/getMapGames'](state, { payload: { games, replays } }) {
    for (const game of games) {
      state.byId.set(game.id, game)
    }
    for (const replay of replays) {
      state.replayInfoById.set(replay.gameId, replay)
    }
  },

  ['@games/getGameRecord'](
    state,
    { payload: { game, mmrChanges, replay, replayViewerCount, debugInfo, canRequestReview } },
  ) {
    setGame(state, game)
    if (canRequestReview) {
      state.reviewRequestableIds.add(game.id)
    } else {
      state.reviewRequestableIds.delete(game.id)
    }
    setMmrChanges(state, game.id, mmrChanges)
    if (replay) {
      state.replayInfoById.set(replay.gameId, replay)
    }
    if (replayViewerCount !== undefined) {
      state.replayViewerCountById.set(game.id, replayViewerCount)
    } else {
      state.replayViewerCountById.delete(game.id)
    }
    if (debugInfo) {
      state.debugInfoById.set(game.id, debugInfo)
    }
  },

  ['@games/gameUpdate'](state, { payload: { game, mmrChanges } }) {
    setGame(state, game)
    setMmrChanges(state, game.id, mmrChanges)
  },

  ['@matchmaking/resultsReceived'](state, { payload: { game, mmrChange } }) {
    setGame(state, game)
    // The event carries only the current user's change; the other players' are kept
    setMmrChanges(state, game.id, [mmrChange])
  },
})
