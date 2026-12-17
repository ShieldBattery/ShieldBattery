import { createStore } from 'jotai'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { GameType } from '../../common/games/game-type'
import { GameClientResult } from '../../common/games/results'
import { SlotType } from '../../common/lobbies/slot'
import {
  makeSeasonId,
  MatchmakingDivision,
  MatchmakingSeasonJson,
  MatchmakingType,
} from '../../common/matchmaking'
import { makeSbUserId } from '../../common/users/sb-user-id'
import {
  localGameResultAtom,
  participatingGameAtom,
  ParticipatingGameInfo,
} from '../games/game-atoms'
import {
  closePostGameScreen,
  discardPostGameScreenForGame,
  markPostGameRevealPlayed,
  markPostGameStatsRevealPlayed,
  maybeOpenPostGameScreen,
  postGameAtom,
  postGameHistoryState,
  setPostGameViewerStanding,
  updatePostGameLocalResult,
} from './post-game-atoms'

const SELF = makeSbUserId(1)
const OPPONENT = makeSbUserId(2)
const SEASON = {
  id: makeSeasonId(1),
  name: 'Season',
  startDate: 0,
  resetMmr: false,
  divisionTableVersion: 2,
} satisfies MatchmakingSeasonJson

const GAME: ParticipatingGameInfo = {
  gameId: 'game-1',
  gameType: GameType.OneVsOne,
  mapName: 'Fighting Spirit',
  mapImageUrl: 'https://example.org/map.jpg',
  matchmakingType: MatchmakingType.Match1v1,
  slots: [
    { userId: SELF, race: 'p', type: SlotType.Human, teamId: 0 },
    { userId: OPPONENT, race: 'z', type: SlotType.Human, teamId: 0 },
    { userId: makeSbUserId(3), type: SlotType.Observer },
  ],
  userNames: new Map([
    [SELF, 'self'],
    [OPPONENT, 'opponent'],
  ]),
  ranks: [
    { userId: SELF, division: MatchmakingDivision.Gold2, rating: 1560 },
    { userId: OPPONENT, division: MatchmakingDivision.Gold3 },
  ],
  playingSince: 1000,
  preGameStanding: { points: 4400, lifetimeGames: 30, season: SEASON },
}

const FINISHED = { id: 'game-1', state: 'finished', isReplay: false } as const

let store: ReturnType<typeof createStore>

beforeEach(() => {
  store = createStore()
  history.replaceState(null, '', '/')
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('client/matchmaking/post-game-atoms/maybeOpenPostGameScreen', () => {
  test('opens when a matchmaking game that reached playing exits', () => {
    store.set(participatingGameAtom, GAME)

    expect(maybeOpenPostGameScreen(store, FINISHED, SELF)).toBe(true)

    expect(history.state).toBe(postGameHistoryState('game-1'))
    expect(store.get(postGameAtom)).toEqual({
      gameId: 'game-1',
      gameType: GameType.OneVsOne,
      matchmakingType: MatchmakingType.Match1v1,
      mapName: 'Fighting Spirit',
      mapImageUrl: 'https://example.org/map.jpg',
      selfId: SELF,
      players: [
        {
          userId: SELF,
          name: 'self',
          race: 'p',
          teamId: 0,
          division: MatchmakingDivision.Gold2,
          rating: 1560,
        },
        {
          userId: OPPONENT,
          name: 'opponent',
          race: 'z',
          teamId: 0,
          division: MatchmakingDivision.Unrated,
          rating: undefined,
        },
      ],
      preGameStanding: GAME.preGameStanding,
      exitedNormally: true,
      localResult: undefined,
      revealPlayed: false,
      statsRevealPlayed: false,
    })
  })

  test('shows a player in placements as unrated and a player without a rank with no division', () => {
    store.set(participatingGameAtom, {
      ...GAME,
      ranks: [
        { userId: SELF, division: MatchmakingDivision.Bronze1, rating: 1100 },
        { userId: OPPONENT, division: MatchmakingDivision.Bronze1 },
      ],
    })
    maybeOpenPostGameScreen(store, FINISHED, SELF)
    expect(store.get(postGameAtom)?.players.map(p => p.division)).toEqual([
      MatchmakingDivision.Bronze1,
      MatchmakingDivision.Unrated,
    ])

    const other = createStore()
    other.set(participatingGameAtom, { ...GAME, ranks: [] })
    maybeOpenPostGameScreen(other, FINISHED, SELF)
    expect(other.get(postGameAtom)?.players.map(p => p.division)).toEqual([undefined, undefined])
  })

  test('opens when the game process went away without a result', () => {
    store.set(participatingGameAtom, GAME)
    expect(maybeOpenPostGameScreen(store, { ...FINISHED, state: 'unknown' }, SELF)).toBe(true)
    expect(store.get(postGameAtom)?.exitedNormally).toBe(false)
  })

  test('takes the local result that arrived before the exit', () => {
    store.set(participatingGameAtom, GAME)
    const localResult = {
      gameId: 'game-1',
      timeMs: 5000,
      playerColors: {},
      results: {
        [SELF]: {
          result: GameClientResult.Victory,
          race: 'p' as const,
          apm: 10,
          stats: {
            unitsProduced: 1,
            unitsKilled: 2,
            unitsLost: 3,
            mineralsGathered: 4,
            gasGathered: 5,
            workerKills: 6,
            workerLosses: 7,
            apm: 10,
          },
        },
      },
    }
    store.set(localGameResultAtom, localResult)

    maybeOpenPostGameScreen(store, FINISHED, SELF)

    expect(store.get(postGameAtom)?.localResult).toBe(localResult)
  })

  test.each([
    ['a replay', GAME, { ...FINISHED, isReplay: true }],
    ['a game that failed to launch', GAME, { ...FINISHED, state: 'error' as const }],
    ['a game still playing', GAME, { ...FINISHED, state: 'playing' as const }],
    ['a game that never reached playing', { ...GAME, playingSince: undefined }, FINISHED],
    ['a lobby game', { ...GAME, matchmakingType: undefined }, FINISHED],
    ['another game', { ...GAME, gameId: 'game-2' }, FINISHED],
  ])('does not open for %s', (_, game, status) => {
    store.set(participatingGameAtom, game)
    const pushState = vi.spyOn(history, 'pushState')

    expect(maybeOpenPostGameScreen(store, status, SELF)).toBe(false)

    expect(store.get(postGameAtom)).toBeUndefined()
    expect(pushState).not.toHaveBeenCalled()
  })

  test('opens only once per game', () => {
    store.set(participatingGameAtom, GAME)
    maybeOpenPostGameScreen(store, FINISHED, SELF)
    markPostGameRevealPlayed(store, 'game-1')
    markPostGameStatsRevealPlayed(store, 'game-1')
    const pushState = vi.spyOn(history, 'pushState')

    expect(maybeOpenPostGameScreen(store, { ...FINISHED, state: 'unknown' }, SELF)).toBe(false)

    expect(pushState).not.toHaveBeenCalled()
    expect(store.get(postGameAtom)?.revealPlayed).toBe(true)
    expect(store.get(postGameAtom)?.statsRevealPlayed).toBe(true)
  })

  test("replaces an earlier game's screen entry rather than adding one after it", () => {
    store.set(participatingGameAtom, GAME)
    maybeOpenPostGameScreen(store, FINISHED, SELF)
    const length = history.length
    discardPostGameScreenForGame(store, 'game-2')
    store.set(participatingGameAtom, { ...GAME, gameId: 'game-2' })

    expect(maybeOpenPostGameScreen(store, { ...FINISHED, id: 'game-2' }, SELF)).toBe(true)

    expect(history.state).toBe(postGameHistoryState('game-2'))
    expect(history.length).toBe(length)
  })

  test('adds an entry over a page that is not a screen', () => {
    store.set(participatingGameAtom, GAME)
    const length = history.length

    maybeOpenPostGameScreen(store, FINISHED, SELF)

    expect(history.state).toBe(postGameHistoryState('game-1'))
    expect(history.length).toBe(length + 1)
  })
})

describe('client/matchmaking/post-game-atoms/lifecycle', () => {
  function open() {
    store.set(participatingGameAtom, GAME)
    maybeOpenPostGameScreen(store, FINISHED, SELF)
  }

  test('is discarded when the next game starts playing', () => {
    open()
    discardPostGameScreenForGame(store, 'game-2')
    expect(store.get(postGameAtom)).toBeUndefined()
  })

  test("stays while its own game's status comes in", () => {
    open()
    discardPostGameScreenForGame(store, 'game-1')
    expect(store.get(postGameAtom)?.gameId).toBe('game-1')
  })

  test('picks up a local result that arrives after it opened', () => {
    open()
    const localResult = { gameId: 'game-1', timeMs: 5000, playerColors: {}, results: {} }
    store.set(localGameResultAtom, localResult)
    updatePostGameLocalResult(store, 'game-1')
    expect(store.get(postGameAtom)?.localResult).toBe(localResult)

    store.set(localGameResultAtom, { ...localResult, gameId: 'game-2' })
    updatePostGameLocalResult(store, 'game-2')
    expect(store.get(postGameAtom)?.localResult).toBe(localResult)
  })

  test("records the user's league changes only for its own game", () => {
    open()
    const viewerStanding = { leagueChanges: [], leagues: [], season: SEASON }
    setPostGameViewerStanding(store, 'game-2', viewerStanding)
    expect(store.get(postGameAtom)?.viewerStanding).toBeUndefined()

    setPostGameViewerStanding(store, 'game-1', viewerStanding)
    expect(store.get(postGameAtom)?.viewerStanding).toBe(viewerStanding)
  })

  test('records the stat bars filling only for its own game, apart from the standing', () => {
    open()
    markPostGameStatsRevealPlayed(store, 'game-2')
    expect(store.get(postGameAtom)?.statsRevealPlayed).toBe(false)

    markPostGameStatsRevealPlayed(store, 'game-1')
    expect(store.get(postGameAtom)?.statsRevealPlayed).toBe(true)
    expect(store.get(postGameAtom)?.revealPlayed).toBe(false)
  })

  test('closing moves back past its history entry, and only from it', () => {
    open()
    const back = vi.spyOn(history, 'back').mockImplementation(() => {})

    closePostGameScreen('game-2')
    expect(back).not.toHaveBeenCalled()

    closePostGameScreen('game-1')
    expect(back).toHaveBeenCalledTimes(1)
    // Closing leaves the screen's state, so moving forward shows it again
    expect(store.get(postGameAtom)?.gameId).toBe('game-1')
  })
})
