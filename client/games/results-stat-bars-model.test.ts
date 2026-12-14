import { describe, expect, test } from 'vitest'
import { GameConfigPlayer, GameSource } from '../../common/games/configuration'
import { GameType } from '../../common/games/game-type'
import { GamePlayerStats } from '../../common/games/results'
import { makeSbUserId, SbUserId } from '../../common/users/sb-user-id'
import { getRosterTeams } from './results-roster-model'
import { getResultsStatBars } from './results-stat-bars-model'

function human(id: number): GameConfigPlayer {
  return { id: makeSbUserId(id), race: 'p', isComputer: false }
}

function stats(base: number, apm: number | null = 100): GamePlayerStats {
  return {
    version: 1,
    time: 600_000,
    unitsProduced: base,
    unitsKilled: base * 2,
    unitsLost: base * 3,
    mineralsGathered: base * 4,
    gasGathered: base * 5,
    workerKills: 0,
    workerLosses: 0,
    apm,
  }
}

function build(
  teams: GameConfigPlayer[][],
  opts: {
    stats?: Array<[number, GamePlayerStats]>
    masked?: boolean
    results?: boolean
    canceled?: boolean
    selfId?: number
    gameType?: GameType
  } = {},
) {
  const game = {
    config: {
      gameSource: GameSource.Lobby,
      gameType: opts.gameType ?? GameType.TopVsBottom,
      teams,
    },
    results: opts.results === false ? null : [],
    canceledAt: opts.canceled ? 1 : undefined,
    disputable: false,
  } as any
  const allStats = new Map<SbUserId, GamePlayerStats>(
    (
      opts.stats ??
      teams.flat().map((p, i): [number, GamePlayerStats] => [p.id as number, stats(i + 1)])
    ).map(([id, s]) => [makeSbUserId(id), s]),
  )
  return getResultsStatBars({
    game,
    masked: !!opts.masked,
    rosterTeams: getRosterTeams(game, { getUser: id => ({ name: `p${id}` }) }),
    stats: allStats,
    selfId: opts.selfId !== undefined ? makeSbUserId(opts.selfId) : undefined,
  })
}

const id = makeSbUserId

describe('client/games/results-stat-bars-model', () => {
  test('a two-team game is two-sided, in config order, with team names and averaged APM', () => {
    const result = build([[human(1), human(2)], [human(3)]])!
    expect(result.layout).toBe('twoSided')
    if (result.layout !== 'twoSided') {
      return
    }
    expect(result.hasTeams).toBe(true)
    expect(result.sides.map(s => s.players.map(p => p.id))).toEqual([[id(1), id(2)], [id(3)]])
    expect(result.sides.map(s => s.teamIndex)).toEqual([0, 1])
    expect(result.rows.map(r => [r.stat, r.average])).toEqual([
      ['unitsProduced', false],
      ['unitsKilled', false],
      ['mineralsGathered', false],
      ['gasGathered', false],
      ['apm', true],
    ])
    expect(result.rows[0].values.get(id(2))).toBe(2)
  })

  test('empty teams keep the config index of the teams around them', () => {
    const result = build([[human(1), human(2)], [], [human(3), human(4)]])!
    expect(result.layout === 'twoSided' && result.sides.map(s => s.teamIndex)).toEqual([0, 2])
  })

  test('null APMs stay null in the rows', () => {
    const result = build([[human(1), human(2)], [human(3)]], {
      stats: [
        [1, stats(1, 200)],
        [2, stats(2, null)],
        [3, stats(3)],
      ],
    })!
    expect(result.rows[4].values.get(id(2))).toBeNull()
  })

  test('a 1v1 from two teams uses plain APM and has no teams', () => {
    const result = build([[human(1)], [human(2)]])!
    expect(result.layout).toBe('twoSided')
    expect(result.layout === 'twoSided' && result.hasTeams).toBe(false)
    expect(result.rows.at(-1)).toMatchObject({ stat: 'apm', average: false })
  })

  test('a 1v1 config with one team of two is two sides', () => {
    const result = build([[human(1), human(2)]])!
    expect(result.layout === 'twoSided' && result.sides.map(s => s.players.length)).toEqual([1, 1])
    expect(result.layout === 'twoSided' && result.sides.map(s => s.teamIndex)).toEqual([
      undefined,
      undefined,
    ])
  })

  describe('side order', () => {
    const sideIds = (result: ReturnType<typeof build>) =>
      result?.layout === 'twoSided' ? result.sides.map(s => s.players.map(p => p.id)) : undefined

    test('a 1v1 puts the viewer first when they are second in a single team', () => {
      const result = build([[human(1), human(2)]], { gameType: GameType.OneVsOne, selfId: 2 })
      expect(sideIds(result)).toEqual([[id(2)], [id(1)]])
    })

    test('a 1v1 puts the viewer first when they are second of two teams', () => {
      const result = build([[human(1)], [human(2)]], { gameType: GameType.OneVsOne, selfId: 2 })
      expect(sideIds(result)).toEqual([[id(2)], [id(1)]])
    })

    test('a 1v1 stays in config order for the first player, a non-participant or no viewer', () => {
      const teams = [[human(1)], [human(2)]]
      for (const selfId of [1, 9, undefined]) {
        expect(sideIds(build(teams, { gameType: GameType.OneVsOne, selfId }))).toEqual([
          [id(1)],
          [id(2)],
        ])
      }
    })

    test('a two-player melee stays in config order', () => {
      const result = build([[human(1), human(2)]], { gameType: GameType.Melee, selfId: 2 })
      expect(sideIds(result)).toEqual([[id(1)], [id(2)]])
    })

    test('a team game stays in config order', () => {
      const result = build(
        [
          [human(1), human(2)],
          [human(3), human(4)],
        ],
        { selfId: 3 },
      )
      expect(sideIds(result)).toEqual([
        [id(1), id(2)],
        [id(3), id(4)],
      ])
      expect(result?.layout === 'twoSided' && result.sides.map(s => s.teamIndex)).toEqual([0, 1])
    })
  })

  test('a 3-player melee is per player, with unitsLost and no averages', () => {
    const result = build([[human(1), human(2), human(3)]], { selfId: 2 })!
    expect(result.layout).toBe('perPlayer')
    if (result.layout !== 'perPlayer') {
      return
    }
    expect(result.players.map(p => p.id)).toEqual([id(1), id(2), id(3)])
    expect(result.viewer).toBe(id(2))
    expect(result.rows.map(r => r.stat)).toEqual([
      'unitsProduced',
      'unitsKilled',
      'unitsLost',
      'mineralsGathered',
      'gasGathered',
      'apm',
    ])
    expect(result.rows.every(r => !r.average)).toBe(true)
  })

  test('three teams are per player', () => {
    expect(build([[human(1)], [human(2)], [human(3)]])?.layout).toBe('perPlayer')
  })

  test('the viewer is undefined for a non-participant', () => {
    const result = build([[human(1), human(2), human(3)]], { selfId: 9 })!
    expect(result.layout === 'perPlayer' && result.viewer).toBeUndefined()
  })

  test('there are no bars when masked, without results, or canceled', () => {
    const teams = [[human(1)], [human(2)]]
    expect(build(teams, { masked: true })).toBeUndefined()
    expect(build(teams, { results: false })).toBeUndefined()
    expect(build(teams, { canceled: true })).toBeUndefined()
  })

  test('there are no bars when any player lacks numbers', () => {
    expect(
      build([[human(1), human(2)], [human(3)]], {
        stats: [
          [1, stats(1)],
          [3, stats(3)],
        ],
      }),
    ).toBeUndefined()
  })

  test('there are no bars when a computer is in the game', () => {
    const computer: GameConfigPlayer = { race: 'z', isComputer: true } as any
    expect(build([[human(1), computer], [human(2)]])).toBeUndefined()
  })
})
