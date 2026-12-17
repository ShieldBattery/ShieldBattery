import { describe, expect, test } from 'vitest'
import { GameSource } from '../../common/games/configuration'
import { GameType } from '../../common/games/game-type'
import { GameRecordJson } from '../../common/games/games'
import { makeSbMapId } from '../../common/maps'
import { MatchmakingType } from '../../common/matchmaking'
import { makeSbUserId } from '../../common/users/sb-user-id'
import { isReplayKnownMissing, REPLAY_UPLOAD_GRACE_MS } from './replay-absence'

const SELF = makeSbUserId(1)
const OTHER = makeSbUserId(2)

const START_TIME = Date.UTC(2026, 0, 1)
const GAME_LENGTH = 15 * 60 * 1000
const END_TIME = START_TIME + GAME_LENGTH

function matchmakingGame(overrides: Partial<GameRecordJson> = {}): GameRecordJson {
  return {
    id: 'game-1',
    startTime: START_TIME,
    mapId: makeSbMapId('map-1'),
    config: {
      gameType: GameType.OneVsOne,
      gameSubType: 0,
      gameSource: GameSource.Matchmaking,
      gameSourceExtra: { type: MatchmakingType.Match1v1 },
      teams: [
        [{ id: SELF, race: 'z', isComputer: false }],
        [{ id: OTHER, race: 't', isComputer: false }],
      ],
    },
    disputable: false,
    disputeRequested: false,
    disputeReviewed: false,
    gameLength: GAME_LENGTH,
    results: [
      [SELF, { result: 'win', race: 'z', apm: 0 }],
      [OTHER, { result: 'loss', race: 't', apm: 0 }],
    ],
    selectedMatchup: null,
    assignedMatchup: null,
    manuallyResolved: false,
    ...overrides,
  }
}

function inProgress(game: GameRecordJson): GameRecordJson {
  return { ...game, results: null, gameLength: null }
}

const LATE_FETCH = END_TIME + REPLAY_UPLOAD_GRACE_MS

describe('client/games/replay-absence/isReplayKnownMissing', () => {
  test('a game in progress has no known end, so its replay is not known missing', () => {
    expect(
      isReplayKnownMissing({
        game: inProgress(matchmakingGame()),
        hasReplay: false,
        lastFetchedAt: LATE_FETCH,
        viewerId: SELF,
      }),
    ).toBe(false)
  })

  test('a results-exempt game never gets an end time, so its replay is not known missing', () => {
    const game = inProgress(matchmakingGame())
    game.config = { ...game.config, resultsExempt: true }
    expect(
      isReplayKnownMissing({
        game,
        hasReplay: false,
        lastFetchedAt: LATE_FETCH + 24 * 60 * 60 * 1000,
        viewerId: SELF,
      }),
    ).toBe(false)
  })

  test('a fetch soon after the game ended may have beaten the upload', () => {
    expect(
      isReplayKnownMissing({
        game: matchmakingGame(),
        hasReplay: false,
        lastFetchedAt: END_TIME + 30 * 1000,
        viewerId: SELF,
      }),
    ).toBe(false)
    expect(
      isReplayKnownMissing({
        game: matchmakingGame(),
        hasReplay: false,
        lastFetchedAt: LATE_FETCH - 1,
        viewerId: SELF,
      }),
    ).toBe(false)
  })

  test('a fetch once the grace period is over settles that there is no replay', () => {
    expect(
      isReplayKnownMissing({
        game: matchmakingGame(),
        hasReplay: false,
        lastFetchedAt: LATE_FETCH,
        viewerId: SELF,
      }),
    ).toBe(true)
  })

  test('without a fetch nothing is known', () => {
    expect(
      isReplayKnownMissing({
        game: matchmakingGame(),
        hasReplay: false,
        lastFetchedAt: undefined,
        viewerId: SELF,
      }),
    ).toBe(false)
  })

  test('a game with a replay is not missing one', () => {
    expect(
      isReplayKnownMissing({
        game: matchmakingGame(),
        hasReplay: true,
        lastFetchedAt: LATE_FETCH,
        viewerId: SELF,
      }),
    ).toBe(false)
  })

  test('a canceled game is not missing a replay', () => {
    expect(
      isReplayKnownMissing({
        game: matchmakingGame({ canceledAt: END_TIME }),
        hasReplay: false,
        lastFetchedAt: LATE_FETCH,
        viewerId: SELF,
      }),
    ).toBe(false)
  })

  test('a replay the viewer could not have been sent is not known missing', () => {
    const game = matchmakingGame()
    const lobbyGame: GameRecordJson = {
      ...game,
      config: {
        gameType: GameType.Melee,
        gameSubType: 0,
        gameSource: GameSource.Lobby,
        gameSourceExtra: { visibility: 'unlisted' },
        teams: game.config.teams,
      },
    }
    expect(
      isReplayKnownMissing({
        game: lobbyGame,
        hasReplay: false,
        lastFetchedAt: LATE_FETCH,
        viewerId: makeSbUserId(999),
      }),
    ).toBe(false)
    expect(
      isReplayKnownMissing({
        game: lobbyGame,
        hasReplay: false,
        lastFetchedAt: LATE_FETCH,
        viewerId: SELF,
      }),
    ).toBe(true)
  })
})
