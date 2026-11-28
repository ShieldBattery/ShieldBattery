import { describe, expect, test } from 'vitest'
import { GameType } from '../../../common/games/game-type'
import { Lobby } from '../../../common/lobbies'
import { LobbyBestOfJson, LobbyBestOfSides } from '../../../common/lobbies/lobby-best-of'
import { LobbySeriesGameJson } from '../../../common/lobbies/lobby-network'
import { makeSbLobbyId } from '../../../common/lobbies/sb-lobby-id'
import { createHuman, createObserver, createOpen, Slot } from '../../../common/lobbies/slot'
import { SbMapId } from '../../../common/maps'
import { makeSbUserId, SbUserId } from '../../../common/users/sb-user-id'
import {
  getBestOfCandidates,
  getBestOfLeadingSide,
  getBestOfSeriesGames,
  getBestOfStartBlocker,
  getDisplayedBestOf,
  getOneAgainstOneResult,
  getRecentGameLimit,
  groupSessionGames,
  SessionGamesEntry,
} from './best-of-display'

const ALICE = makeSbUserId(1)
const BOB = makeSbUserId(2)
const CAROL = makeSbUserId(3)
const DAVE = makeSbUserId(4)
const ERIN = makeSbUserId(5)

function seriesGame(gameId: string): LobbySeriesGameJson {
  return { gameId, mapId: 'map' as SbMapId, teams: [] }
}

function makeLobby(top: Slot[], bottom: Slot[], observers: Slot[] = []): Lobby {
  return {
    id: makeSbLobbyId('lobby'),
    name: 'Lobby',
    map: undefined,
    mapQueue: [],
    gameType: GameType.TopVsBottom,
    gameSubType: top.length,
    teams: [
      { name: 'Top', teamId: 1, isObserver: false, slots: top, hiddenSlots: [] },
      { name: 'Bottom', teamId: 2, isObserver: false, slots: bottom, hiddenSlots: [] },
      { name: 'Observers', teamId: 0, isObserver: true, slots: observers, hiddenSlots: [] },
    ],
    bench: [],
    host: top[0],
    useLegacyLimits: false,
    starcraftCompatibleReplays: true,
    lockedAlliances: false,
    visibility: 'listed',
    createdAt: 0,
  }
}

/** Who played the games of the best-of fixtures. */
const PLAYERS: LobbyBestOfSides = [[ALICE], [BOB]]

const RUNNING: LobbyBestOfJson = {
  id: '2',
  length: 3,
  sides: [[ALICE], [BOB]],
  games: [
    { gameId: 'g3', players: PLAYERS, status: 'won', winner: 0 },
    { gameId: 'g4', players: PLAYERS, status: 'notCounted' },
    { gameId: 'g5', players: PLAYERS, status: 'won', winner: 1 },
  ],
}

const ENDED: LobbyBestOfJson = {
  id: '1',
  title: 'Warm-up',
  length: 1,
  sides: [[ALICE], [BOB]],
  games: [{ gameId: 'g2', players: PLAYERS, status: 'won', winner: 0 }],
  outcome: { kind: 'won', winner: 0 },
}

/** Writes a list entry the way the tests compare them. */
function describeEntry(entry: SessionGamesEntry): string {
  switch (entry.kind) {
    case 'bestOf':
      return `bestOf ${entry.bestOf.id}`
    case 'game':
      return `${entry.game.gameId}:${entry.gameNumber}`
    default:
      return entry satisfies never
  }
}

describe('client/lobbies/room/best-of-display', () => {
  describe('getDisplayedBestOf', () => {
    const series = ['g1', 'g2'].map(seriesGame)

    test('shows the running series whatever the lobby is doing', () => {
      expect(getDisplayedBestOf([ENDED, RUNNING], series, true)).toBe(RUNNING)
    })

    test('keeps an ended series up until the lobby moves on to a game outside it', () => {
      expect(getDisplayedBestOf([ENDED], series, false)).toBe(ENDED)
      expect(getDisplayedBestOf([ENDED], series, true)).toBeUndefined()
      expect(getDisplayedBestOf([ENDED], [...series, seriesGame('g3')], false)).toBeUndefined()
    })

    test('keeps a reopened series up once the lobby has played one of its games again', () => {
      const reopened: LobbyBestOfJson = {
        ...ENDED,
        games: [...ENDED.games, { gameId: 'g4', players: PLAYERS, status: 'won', winner: 0 }],
      }
      const games = ['g1', 'g2', 'g3', 'g4'].map(seriesGame)
      expect(getDisplayedBestOf([reopened], games, false)).toBe(reopened)
      expect(getDisplayedBestOf([reopened], games.slice(0, 3), false)).toBeUndefined()
    })

    test('shows nothing for a series that ended without a finished game', () => {
      const empty: LobbyBestOfJson = { ...ENDED, games: [], outcome: { kind: 'unfinished' } }
      expect(getDisplayedBestOf([empty], series, false)).toBeUndefined()
      expect(getDisplayedBestOf([], series, false)).toBeUndefined()
    })
  })

  test('getBestOfSeriesGames numbers only the finished games, sharing a replayed number', () => {
    const series = ['g3', 'g4'].map(seriesGame)
    expect(
      getBestOfSeriesGames(RUNNING, series).map(({ game, gameNumber }) => [
        game.gameId,
        gameNumber,
      ]),
    ).toEqual([
      ['g3', 1],
      ['g4', 2],
    ])
  })

  test('getBestOfLeadingSide names the side ahead, and nobody while level', () => {
    expect(getBestOfLeadingSide([2, 1])).toBe(0)
    expect(getBestOfLeadingSide([0, 3])).toBe(1)
    expect(getBestOfLeadingSide([0, 0])).toBeUndefined()
    expect(getBestOfLeadingSide([2, 2])).toBeUndefined()
  })

  describe('groupSessionGames', () => {
    test('lists each series once in place of its games, numbering the rest by their place', () => {
      const series = ['g1', 'g2', 'g3', 'g4', 'g5', 'g6'].map(seriesGame)
      const entries = groupSessionGames(series, [
        ENDED,
        { ...RUNNING, outcome: { kind: 'unfinished' } },
      ])

      expect(entries.map(describeEntry)).toEqual(['g1:1', 'bestOf 1', 'bestOf 2', 'g6:6'])
    })

    test('lists a series where its first game was played, with no entry for added results', () => {
      const withAdded: LobbyBestOfJson = {
        ...RUNNING,
        games: [
          { resultId: 'a', status: 'won', winner: 1 },
          { gameId: 'g3', players: PLAYERS, status: 'won', winner: 0 },
          { resultId: 'b', status: 'won', winner: 0 },
          { gameId: 'g4', players: PLAYERS, status: 'won', winner: 1 },
        ],
        outcome: { kind: 'won', winner: 1 },
      }
      const entries = groupSessionGames(['g1', 'g3', 'g4', 'g5'].map(seriesGame), [withAdded])

      expect(entries.map(describeEntry)).toEqual(['g1:1', 'bestOf 2', 'g5:4'])
    })

    test('lists a series once when it resumes after games outside it, with unique keys', () => {
      // The series ended after g3, the lobby played g4 outside it, then a correction reopened it
      // and g5 joined it.
      const reopened: LobbyBestOfJson = {
        ...RUNNING,
        games: [
          { gameId: 'g3', players: PLAYERS, status: 'won', winner: 0 },
          { resultId: 'a', status: 'won', winner: 1 },
          { gameId: 'g5', players: PLAYERS, status: 'won', winner: 0 },
        ],
      }
      const entries = groupSessionGames(['g3', 'g4', 'g5'].map(seriesGame), [reopened])

      expect(entries.map(describeEntry)).toEqual(['bestOf 2', 'g4:2'])
      const keys = entries.map(entry => entry.key)
      expect(new Set(keys).size).toBe(keys.length)
    })

    test('lists the running series at the end before it has a finished game', () => {
      const running: LobbyBestOfJson = {
        ...RUNNING,
        games: [{ resultId: 'a', status: 'won', winner: 0 }],
      }
      const entries = groupSessionGames(['g1'].map(seriesGame), [running])

      expect(entries.map(describeEntry)).toEqual(['g1:1', 'bestOf 2'])
    })

    describe('a series with no finished game of its own', () => {
      const empty = (id: string): LobbyBestOfJson => ({
        ...ENDED,
        id,
        games: [],
        outcome: { kind: 'unfinished' },
      })

      test('is listed when it is the only series', () => {
        const entries = groupSessionGames([], [empty('1')])
        expect(entries.map(describeEntry)).toEqual(['bestOf 1'])
      })

      test('is listed before the later series that has games', () => {
        const entries = groupSessionGames(['g1', 'g2', 'g3'].map(seriesGame), [
          empty('1'),
          empty('2'),
          { ...RUNNING, id: '3', games: [{ ...RUNNING.games[0], gameId: 'g2' }] },
        ])
        expect(entries.map(describeEntry)).toEqual([
          'g1:1',
          'bestOf 1',
          'bestOf 2',
          'bestOf 3',
          'g3:3',
        ])
        const keys = entries.map(entry => entry.key)
        expect(new Set(keys).size).toBe(keys.length)
      })

      test('is listed at the end after plain games with nothing following it', () => {
        const entries = groupSessionGames(['g1', 'g2'].map(seriesGame), [empty('1')])
        expect(entries.map(describeEntry)).toEqual(['g1:1', 'g2:2', 'bestOf 1'])
      })

      test('is listed when its only results were added by the host', () => {
        const addedOnly: LobbyBestOfJson = {
          ...RUNNING,
          games: [
            { resultId: 'a', status: 'won', winner: 0 },
            { resultId: 'b', status: 'won', winner: 0 },
          ],
          outcome: { kind: 'won', winner: 0 },
        }
        const entries = groupSessionGames(['g1', 'g2'].map(seriesGame), [
          addedOnly,
          { ...ENDED, id: '3', games: [{ ...ENDED.games[0], gameId: 'g2' }] },
        ])
        expect(entries.map(describeEntry)).toEqual(['g1:1', 'bestOf 2', 'bestOf 3'])
      })
    })
  })

  describe('getBestOfStartBlocker', () => {
    const lobby = makeLobby([createHuman(ALICE), createOpen()], [createHuman(BOB), createOpen()])
    const fresh: LobbyBestOfJson = { ...RUNNING, games: [] }

    test('is nothing without a running series, or with the sides seated against each other', () => {
      expect(getBestOfStartBlocker(lobby, [ENDED])).toBeUndefined()
      expect(getBestOfStartBlocker(lobby, [fresh])).toBeUndefined()
    })

    test('waits for a pending game before anything about the seats', () => {
      const pending: LobbyBestOfJson = {
        ...fresh,
        sides: [[CAROL], [BOB]],
        games: [{ gameId: 'g1', players: PLAYERS, status: 'pending' }],
      }
      expect(getBestOfStartBlocker(lobby, [pending])).toEqual({ kind: 'bestOfGamePending' })
    })

    test('names the first side with nobody seated, then the first extra player', () => {
      expect(getBestOfStartBlocker(lobby, [{ ...fresh, sides: [[CAROL, DAVE], [BOB]] }])).toEqual({
        kind: 'bestOfSideNotSeated',
        side: 0,
      })
      expect(
        getBestOfStartBlocker(lobby, [
          { ...fresh, sides: [[ALICE], [CAROL]], sideNames: [null, 'Ironclad'] },
        ]),
      ).toEqual({ kind: 'bestOfSideNotSeated', side: 1, sideName: 'Ironclad' })
      const crowded = makeLobby(
        [createHuman(ALICE), createHuman(ERIN)],
        [createHuman(BOB), createHuman(DAVE)],
      )
      expect(getBestOfStartBlocker(crowded, [fresh])).toEqual({
        kind: 'bestOfExtraPlayer',
        userId: ERIN,
      })
    })

    test('side members observing or on the bench do not hold the game up', () => {
      const withSpectators: Lobby = {
        ...makeLobby(
          [createHuman(ALICE), createOpen()],
          [createHuman(BOB), createOpen()],
          [createObserver(CAROL)],
        ),
        bench: [{ userId: DAVE, race: 'z', joinedAt: 0 }],
      }
      expect(
        getBestOfStartBlocker(withSpectators, [
          {
            ...fresh,
            sides: [
              [ALICE, CAROL],
              [DAVE, BOB],
            ],
            sideNames: ['Nexus', 'Ironclad'],
          },
        ]),
      ).toBeUndefined()
    })

    test('refuses sides that share a team', () => {
      const mixed = makeLobby(
        [createHuman(ALICE), createHuman(BOB)],
        [createHuman(CAROL), createOpen()],
      )
      expect(getBestOfStartBlocker(mixed, [{ ...fresh, sides: [[ALICE, CAROL], [BOB]] }])).toEqual({
        kind: 'bestOfMixedTeams',
      })
    })
  })

  test('getBestOfCandidates lists seated players, then observers, then the bench', () => {
    const lobby: Lobby = {
      ...makeLobby(
        [createHuman(ALICE), createOpen()],
        [createHuman(BOB), createHuman(CAROL)],
        [createObserver(DAVE)],
      ),
      bench: [{ userId: ERIN, race: 'r', joinedAt: 0 }],
    }

    expect(getBestOfCandidates(lobby, [[BOB], []])).toEqual([
      { userId: ALICE, seat: 'player' },
      { userId: CAROL, seat: 'player' },
      { userId: DAVE, seat: 'observer' },
      { userId: ERIN, seat: 'bench' },
    ])
  })
})

describe('getRecentGameLimit', () => {
  const plain = { hasScoreTile: false, hasNextGame: true, hasQueuedMaps: false }

  test('without a series, shows two games from 480 (620 with queued maps) and never none', () => {
    expect(getRecentGameLimit({ ...plain, stripWidth: 480 })).toBe(2)
    expect(getRecentGameLimit({ ...plain, stripWidth: 479 })).toBe(1)
    expect(getRecentGameLimit({ ...plain, stripWidth: 0 })).toBe(1)
    expect(getRecentGameLimit({ ...plain, hasQueuedMaps: true, stripWidth: 620 })).toBe(2)
    expect(getRecentGameLimit({ ...plain, hasQueuedMaps: true, stripWidth: 619 })).toBe(1)
  })

  test('with a series, the score tile takes room first and games can yield entirely', () => {
    const series = { ...plain, hasScoreTile: true }
    expect(getRecentGameLimit({ ...series, stripWidth: 616 })).toBe(2)
    expect(getRecentGameLimit({ ...series, stripWidth: 615 })).toBe(1)
    expect(getRecentGameLimit({ ...series, stripWidth: 496 })).toBe(1)
    expect(getRecentGameLimit({ ...series, stripWidth: 488 })).toBe(1)
    expect(getRecentGameLimit({ ...series, stripWidth: 487 })).toBe(0)
    expect(getRecentGameLimit({ ...series, hasQueuedMaps: true, stripWidth: 496 })).toBe(0)
    expect(getRecentGameLimit({ ...series, hasQueuedMaps: true, stripWidth: 628 })).toBe(1)
  })

  test('does not reserve room for elements that are not rendered', () => {
    const over = { hasScoreTile: true, hasNextGame: false, hasQueuedMaps: false }
    expect(getRecentGameLimit({ ...over, stripWidth: 512 })).toBe(2)
    expect(getRecentGameLimit({ ...over, stripWidth: 400 })).toBe(1)
    expect(getRecentGameLimit({ ...over, stripWidth: 383 })).toBe(0)
  })
})

describe('getOneAgainstOneResult', () => {
  /** A finished game with the given rosters (one array of user ids per team) and winners. */
  function played(
    teams: Array<Array<SbUserId | 'computer'>>,
    winners: SbUserId[],
  ): LobbySeriesGameJson {
    return {
      gameId: 'g',
      mapId: 'map' as SbMapId,
      teams: teams.map((players, index) => ({
        teamId: index + 1,
        players: players.map(player =>
          player === 'computer'
            ? { type: 'computer' as const, race: 'z' as const }
            : { type: 'human' as const, userId: player, race: 'z' as const },
        ),
      })),
      result: {
        durationMs: 60000,
        outcomes: [ALICE, BOB, CAROL, DAVE]
          .filter(userId => teams.some(team => team.includes(userId)))
          .map(userId => ({
            userId,
            result: winners.includes(userId) ? ('win' as const) : ('loss' as const),
          })),
      },
    }
  }

  test('names the winner and loser of a one against one game of a series by the series', () => {
    const game = played([[ALICE], [BOB]], [ALICE])
    expect(
      getOneAgainstOneResult(game, {
        gameId: 'g',
        players: [[ALICE], [BOB]],
        status: 'won',
        winner: 0,
      }),
    ).toEqual({ winner: ALICE, loser: BOB })
    expect(
      getOneAgainstOneResult(game, {
        gameId: 'g',
        players: [[ALICE], [BOB]],
        status: 'won',
        winner: 1,
      }),
    ).toEqual({ winner: BOB, loser: ALICE })
  })

  test('goes by the series when the host set a win against the results', () => {
    const game = played([[ALICE], [BOB]], [ALICE])
    expect(
      getOneAgainstOneResult(game, {
        gameId: 'g',
        players: [[ALICE], [BOB]],
        status: 'won',
        winner: 1,
        setByHost: true,
      }),
    ).toEqual({ winner: BOB, loser: ALICE })
  })

  test('is not one against one for a team game of a series', () => {
    const game = played(
      [
        [ALICE, CAROL],
        [BOB, DAVE],
      ],
      [ALICE, CAROL],
    )
    expect(
      getOneAgainstOneResult(game, {
        gameId: 'g',
        players: [
          [ALICE, CAROL],
          [BOB, DAVE],
        ],
        status: 'won',
        winner: 0,
      }),
    ).toBeUndefined()
  })

  test('is not one against one when a side seated more or fewer than one player', () => {
    const game = played([[ALICE], [BOB]], [ALICE])
    expect(
      getOneAgainstOneResult(game, {
        gameId: 'g',
        players: [[ALICE], []],
        status: 'won',
        winner: 0,
      }),
    ).toBeUndefined()
  })

  test('names nobody for a game of a series that did not count or is waiting', () => {
    const game = played([[ALICE], [BOB]], [ALICE])
    expect(
      getOneAgainstOneResult(game, {
        gameId: 'g',
        players: [[ALICE], [BOB]],
        status: 'notCounted',
      }),
    ).toBeUndefined()
    expect(
      getOneAgainstOneResult(game, { gameId: 'g', players: [[ALICE], [BOB]], status: 'noWinner' }),
    ).toBeUndefined()
    expect(
      getOneAgainstOneResult(game, { gameId: 'g', players: [[ALICE], [BOB]], status: 'pending' }),
    ).toBeUndefined()
  })

  test('names the winner of a plain one against one game by its results', () => {
    expect(getOneAgainstOneResult(played([[ALICE], [BOB]], [BOB]))).toEqual({
      winner: BOB,
      loser: ALICE,
    })
    // Everyone on one side, as in melee.
    expect(getOneAgainstOneResult(played([[ALICE, BOB]], [ALICE]))).toEqual({
      winner: ALICE,
      loser: BOB,
    })
  })

  test('is not one against one for a plain game with a computer', () => {
    expect(getOneAgainstOneResult(played([[ALICE], ['computer']], [ALICE]))).toBeUndefined()
  })

  test('names nobody for a plain game without a winner or results', () => {
    expect(getOneAgainstOneResult(played([[ALICE], [BOB]], []))).toBeUndefined()
    expect(
      getOneAgainstOneResult({ ...played([[ALICE], [BOB]], [ALICE]), result: undefined }),
    ).toBeUndefined()
  })
})
