import { enableMapSet, Immutable } from 'immer'
import { describe, expect, test } from 'vitest'
import { GetGamesResponse } from '../../common/games/games'
import { MatchmakingType, PublicMatchmakingRatingChangeJson } from '../../common/matchmaking'
import { makeSbUserId } from '../../common/users/sb-user-id'
import { ReduxAction } from '../action-types'
import reducerImport, { GameState } from './game-reducer'

enableMapSet()

const reducer: (
  state: Immutable<GameState> | undefined,
  action: ReduxAction,
) => Immutable<GameState> = reducerImport

function makeChange(gameId: string, userId: number): PublicMatchmakingRatingChangeJson {
  return {
    userId: makeSbUserId(userId),
    matchmakingType: MatchmakingType.Match1v1,
    gameId,
  } as PublicMatchmakingRatingChangeJson
}

function getGames(mmrChanges: PublicMatchmakingRatingChangeJson[]) {
  return reducer(undefined, {
    type: '@games/getGames',
    payload: {
      games: [{ id: 'g1' }, { id: 'g2' }, { id: 'custom' }],
      maps: [],
      users: [],
      hasMoreGames: false,
      replays: [],
      mmrChanges,
    } as unknown as GetGamesResponse,
  })
}

describe('client/games/game-reducer', () => {
  test('groups list rating changes by game and player', () => {
    const state = getGames([makeChange('g1', 1), makeChange('g1', 2), makeChange('g2', 3)])

    expect(Array.from(state.mmrChangesById.get('g1')!.keys())).toEqual([
      makeSbUserId(1),
      makeSbUserId(2),
    ])
    expect(Array.from(state.mmrChangesById.get('g2')!.keys())).toEqual([makeSbUserId(3)])
  })

  test('leaves games without changes without an entry', () => {
    const state = getGames([makeChange('g1', 1)])

    expect(state.byId.has('custom')).toBe(true)
    expect(state.mmrChangesById.has('custom')).toBe(false)
    expect(state.mmrChangesById.has('g2')).toBe(false)
  })
})
