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
   * A map of game ID -> the number of distinct users who have watched or downloaded its replay, as
   * of the last time the game's record was fetched.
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

export default immerKeyedReducer(DEFAULT_STATE, {
  ['@users/getUserProfile'](state, { payload: { matchHistory } }) {
    for (const game of matchHistory.games) {
      state.byId.set(game.id, game)
    }
    for (const replay of matchHistory.replays) {
      state.replayInfoById.set(replay.gameId, replay)
    }
  },

  ['@users/getMatchHistory'](state, { payload: { games, replays } }) {
    for (const game of games) {
      state.byId.set(game.id, game)
    }
    for (const replay of replays) {
      state.replayInfoById.set(replay.gameId, replay)
    }
  },

  ['@games/getGames'](state, { payload: { games, replays } }) {
    for (const game of games) {
      state.byId.set(game.id, game)
    }
    for (const replay of replays) {
      state.replayInfoById.set(replay.gameId, replay)
    }
  },

  ['@leagues/getLeagueGames'](state, { payload: { games, replays } }) {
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
    state.byId.set(game.id, game)
    if (canRequestReview) {
      state.reviewRequestableIds.add(game.id)
    } else {
      state.reviewRequestableIds.delete(game.id)
    }
    state.mmrChangesById.set(game.id, new Map(mmrChanges.map(m => [m.userId, m])))
    if (replay) {
      state.replayInfoById.set(replay.gameId, replay)
    }
    if (replayViewerCount !== undefined) {
      state.replayViewerCountById.set(game.id, replayViewerCount)
    }
    if (debugInfo) {
      state.debugInfoById.set(game.id, debugInfo)
    }
  },

  ['@games/gameUpdate'](state, { payload: { game, mmrChanges } }) {
    state.byId.set(game.id, game)
    state.mmrChangesById.set(game.id, new Map(mmrChanges.map(m => [m.userId, m])))
  },
})
