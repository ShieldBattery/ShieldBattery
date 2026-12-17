import { describe, expect, test } from 'vitest'
import { GameSource } from '../../common/games/configuration'
import { GameType } from '../../common/games/game-type'
import { GameRecordJson, GetGameResponse } from '../../common/games/games'
import { GamePlayerStats } from '../../common/games/results'
import { makeSbMapId } from '../../common/maps'
import { MatchmakingType, PublicMatchmakingRatingChangeJson } from '../../common/matchmaking'
import { makeSbUserId, SbUserId } from '../../common/users/sb-user-id'
import { ReduxAction } from '../action-types'
import gameReducer from './game-reducer'

const SELF = makeSbUserId(1)

const WITHOUT_RESULTS: GameRecordJson = {
  id: 'game',
  startTime: 1000,
  mapId: makeSbMapId('map'),
  config: {
    gameSource: GameSource.Matchmaking,
    gameSourceExtra: { type: MatchmakingType.Match1v1 },
    gameType: GameType.OneVsOne,
    gameSubType: 0,
    teams: [],
  },
  disputable: false,
  disputeRequested: false,
  disputeReviewed: false,
  gameLength: null,
  results: null,
  selectedMatchup: null,
  assignedMatchup: null,
  canceledAt: null,
  manuallyResolved: false,
}

const WITH_RESULTS: GameRecordJson = {
  ...WITHOUT_RESULTS,
  gameLength: 60_000,
  results: [[SELF, { result: 'win', race: 'p', apm: 100 }]],
}

const CHANGE: PublicMatchmakingRatingChangeJson = {
  userId: SELF,
  matchmakingType: MatchmakingType.Match1v1,
  gameId: 'game',
  changeDate: 2000,
  outcome: 'win',
  rating: 1500,
  ratingChange: 14,
  points: 1024,
  pointsChange: 24,
  bonusUsed: 0,
  bonusUsedChange: 0,
  lifetimeGames: 20,
}

const STATS: GamePlayerStats = {
  version: 1,
  time: 60_000,
  unitsProduced: 42,
  unitsKilled: 12,
  unitsLost: 9,
  mineralsGathered: 5000,
  gasGathered: 1200,
  workerKills: 3,
  workerLosses: 1,
  apm: 150,
}

function getGameRecord(
  game: GameRecordJson,
  mmrChanges: PublicMatchmakingRatingChangeJson[],
  playerStats?: Array<[SbUserId, GamePlayerStats]>,
): ReduxAction {
  const payload: GetGameResponse = {
    game,
    map: undefined,
    users: [],
    mmrChanges,
    playerStats,
    canRequestReview: false,
  }
  return { type: '@games/getGameRecord', payload }
}

function gameUpdate(
  game: GameRecordJson,
  mmrChanges: PublicMatchmakingRatingChangeJson[],
  playerStats?: Array<[SbUserId, GamePlayerStats]>,
): ReduxAction {
  return { type: '@games/gameUpdate', payload: { type: 'update', game, mmrChanges, playerStats } }
}

function reduce(...actions: ReduxAction[]) {
  let state: ReturnType<typeof gameReducer> | undefined
  for (const action of actions) {
    state = gameReducer(state, action)
  }
  return state!
}

describe('client/games/game-reducer', () => {
  test.each([
    ['a game record response', getGameRecord],
    ['a game update', gameUpdate],
  ])('%s without results after one with them keeps the results', (_, makeAction) => {
    const state = reduce(makeAction(WITH_RESULTS, [CHANGE]), makeAction(WITHOUT_RESULTS, []))
    expect(state.byId.get('game')).toEqual(WITH_RESULTS)
    expect(state.mmrChangesById.get('game')).toEqual(new Map([[SELF, CHANGE]]))
  })

  test.each([
    ['a game record response', getGameRecord],
    ['a game update', gameUpdate],
  ])('%s with results after one without them takes the results', (_, makeAction) => {
    const state = reduce(makeAction(WITHOUT_RESULTS, []), makeAction(WITH_RESULTS, [CHANGE]))
    expect(state.byId.get('game')).toEqual(WITH_RESULTS)
    expect(state.mmrChangesById.get('game')).toEqual(new Map([[SELF, CHANGE]]))
  })

  test('an older response after the update keeps what the update brought', () => {
    const state = reduce(gameUpdate(WITH_RESULTS, [CHANGE]), getGameRecord(WITHOUT_RESULTS, []))
    expect(state.byId.get('game')).toEqual(WITH_RESULTS)
    expect(state.mmrChangesById.get('game')).toEqual(new Map([[SELF, CHANGE]]))
  })

  test('a newer record with results replaces an older one with results', () => {
    const resolved: GameRecordJson = {
      ...WITH_RESULTS,
      manuallyResolved: true,
      results: [[SELF, { result: 'loss', race: 'p', apm: 100 }]],
    }
    const resolvedChange = { ...CHANGE, outcome: 'loss' as const, pointsChange: -20 }
    const state = reduce(
      getGameRecord(WITH_RESULTS, [CHANGE]),
      gameUpdate(resolved, [resolvedChange]),
    )
    expect(state.byId.get('game')).toEqual(resolved)
    expect(state.mmrChangesById.get('game')).toEqual(new Map([[SELF, resolvedChange]]))
  })

  test.each([
    ['a game record response', getGameRecord],
    ['a game update', gameUpdate],
  ])("%s stores the players' numbers", (_, makeAction) => {
    const state = reduce(makeAction(WITH_RESULTS, [CHANGE], [[SELF, STATS]]))
    expect(state.playerStatsById.get('game')).toEqual(new Map([[SELF, STATS]]))
  })

  test.each([
    ['a game record response', getGameRecord],
    ['a game update', gameUpdate],
  ])('%s without numbers keeps the stored ones', (_, makeAction) => {
    const state = reduce(
      gameUpdate(WITH_RESULTS, [CHANGE], [[SELF, STATS]]),
      makeAction(WITHOUT_RESULTS, []),
      makeAction(WITH_RESULTS, [CHANGE], []),
    )
    expect(state.playerStatsById.get('game')).toEqual(new Map([[SELF, STATS]]))
  })

  test('numbers for more players add to the stored ones', () => {
    const other = makeSbUserId(2)
    const otherStats = { ...STATS, unitsProduced: 7 }
    const state = reduce(
      getGameRecord(WITH_RESULTS, [CHANGE], [[SELF, STATS]]),
      gameUpdate(WITH_RESULTS, [CHANGE], [[other, otherStats]]),
    )
    expect(state.playerStatsById.get('game')).toEqual(
      new Map([
        [SELF, STATS],
        [other, otherStats],
      ]),
    )
  })

  test('a game without numbers stores none', () => {
    const state = reduce(getGameRecord(WITH_RESULTS, [CHANGE]))
    expect(state.playerStatsById.has('game')).toBe(false)
  })
})
