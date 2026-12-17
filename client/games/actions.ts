import { GameRecordUpdate, GetGameResponse, GetGamesResponse } from '../../common/games/games'

export type GamesActions = GetGameRecord | GetGames | GameUpdate

export interface GetGameRecord {
  type: '@games/getGameRecord'
  payload: GetGameResponse
}

export interface GetGames {
  type: '@games/getGames'
  payload: GetGamesResponse
}

export interface GameUpdate {
  type: '@games/gameUpdate'
  payload: GameRecordUpdate
}
