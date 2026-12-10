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
  /** Game IDs the current user could ask an admin to review, as of their last fetch. */
  reviewRequestableIds: Set<string>
}

const DEFAULT_STATE: ReadonlyDeep<GameState> = {
  byId: new Map(),
  mmrChangesById: new Map(),
  debugInfoById: new Map(),
  replayInfoById: new Map(),
  reviewRequestableIds: new Set(),
}

/**
 * Stores the rating changes a games-list response carried, grouped by game. A game gets an entry
 * only if the payload has at least one change for it: a defined entry means "fully loaded" to
 * consumers, so a game that merely wasn't covered must stay absent.
 */
function applyListMmrChanges(
  state: Draft<GameState>,
  mmrChanges: ReadonlyArray<PublicMatchmakingRatingChangeJson>,
) {
  const byGame = new Map<string, Map<SbUserId, PublicMatchmakingRatingChangeJson>>()
  for (const change of mmrChanges) {
    let forGame = byGame.get(change.gameId)
    if (!forGame) {
      forGame = new Map()
      byGame.set(change.gameId, forGame)
    }
    forGame.set(change.userId, change)
  }
  for (const [gameId, forGame] of byGame) {
    state.mmrChangesById.set(gameId, forGame)
  }
}

export default immerKeyedReducer(DEFAULT_STATE, {
  ['@users/getUserProfile'](state, { payload: { matchHistory } }) {
    applyListMmrChanges(state, matchHistory.mmrChanges)
    for (const game of matchHistory.games) {
      state.byId.set(game.id, game)
    }
    for (const replay of matchHistory.replays) {
      state.replayInfoById.set(replay.gameId, replay)
    }
  },

  ['@users/getMatchHistory'](state, { payload: { games, replays, mmrChanges } }) {
    applyListMmrChanges(state, mmrChanges)
    for (const game of games) {
      state.byId.set(game.id, game)
    }
    for (const replay of replays) {
      state.replayInfoById.set(replay.gameId, replay)
    }
  },

  ['@games/getGames'](state, { payload: { games, replays, mmrChanges } }) {
    applyListMmrChanges(state, mmrChanges)
    for (const game of games) {
      state.byId.set(game.id, game)
    }
    for (const replay of replays) {
      state.replayInfoById.set(replay.gameId, replay)
    }
  },

  ['@leagues/getLeagueGames'](state, { payload: { games, replays, mmrChanges } }) {
    applyListMmrChanges(state, mmrChanges)
    for (const game of games) {
      state.byId.set(game.id, game)
    }
    for (const replay of replays) {
      state.replayInfoById.set(replay.gameId, replay)
    }
  },

  ['@games/getGameRecord'](
    state,
    { payload: { game, mmrChanges, replay, debugInfo, canRequestReview } },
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
    if (debugInfo) {
      state.debugInfoById.set(game.id, debugInfo)
    }
  },

  ['@games/gameUpdate'](state, { payload: { game, mmrChanges } }) {
    state.byId.set(game.id, game)
    state.mmrChangesById.set(game.id, new Map(mmrChanges.map(m => [m.userId, m])))
  },
})
