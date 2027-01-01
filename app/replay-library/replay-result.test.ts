import type { PlayerResult, ReplayOutcome } from '@shieldbattery/broodling-replay'
import { describe, expect, test } from 'vitest'
import { replayGameTypeToNumber } from '../../common/replays'
import { getResultFromLeaves, getResultFromOutcome, ReplayGame } from './replay-result'

type Player = ReplayGame['players'][number]

/** A player whose network id is its slot plus 10, so that a mixup of the two shows. */
function player(slot: number, overrides: Partial<Player> = {}): Player {
  return {
    slot,
    networkId: slot + 10,
    team: 1,
    isComputer: false,
    productionCommands: 0,
    ...overrides,
  }
}

function game(overrides: Partial<ReplayGame> = {}): ReplayGame {
  return {
    gameType: replayGameTypeToNumber.melee,
    players: [player(0), player(1)],
    leaves: [],
    ...overrides,
  }
}

const TEAM_GAME: Partial<ReplayGame> = {
  gameType: replayGameTypeToNumber.topVsBottom,
  players: [
    player(0, { team: 1 }),
    player(1, { team: 1 }),
    player(2, { team: 2 }),
    player(3, { team: 2 }),
  ],
}

function outcome(results: Record<number, PlayerResult>, exact = true): ReplayOutcome {
  return {
    frames: 10000,
    exact,
    players: Object.entries(results).map(([slot, result]) => ({ slot: Number(slot), result })),
  }
}

const SLOT_0_WON = [
  { slot: 0, result: 'win' },
  { slot: 1, result: 'loss' },
]
const SLOT_1_WON = [
  { slot: 0, result: 'loss' },
  { slot: 1, result: 'win' },
]
const TOP_WON = [
  { slot: 0, result: 'win' },
  { slot: 1, result: 'win' },
  { slot: 2, result: 'loss' },
  { slot: 3, result: 'loss' },
]

describe('app/replay-library/replay-result/getResultFromLeaves', () => {
  test('the player who leaves loses', () => {
    expect(getResultFromLeaves(game({ leaves: [{ networkId: 11, aliveIds: [10, 11] }] }))).toEqual(
      SLOT_0_WON,
    )
  })

  test('a leave while the other player had stopped ordering units settles nothing', () => {
    expect(getResultFromLeaves(game({ leaves: [{ networkId: 11, aliveIds: [] }] }))).toBe(undefined)
  })

  test('a game nobody is recorded leaving has to be played', () => {
    expect(getResultFromLeaves(game())).toBe(undefined)
  })

  test('a team loses once all of it has left', () => {
    const first = { networkId: 12, aliveIds: [10, 11, 13] }
    expect(getResultFromLeaves(game({ ...TEAM_GAME, leaves: [first] }))).toBe(undefined)
    expect(
      getResultFromLeaves(
        game({
          ...TEAM_GAME,
          leaves: [
            first,
            { networkId: 10, aliveIds: [11, 13] },
            { networkId: 13, aliveIds: [11] },
            { networkId: 11, aliveIds: [] },
          ],
        }),
      ),
    ).toEqual(TOP_WON)
  })

  test('leaving a game against a computer is not a loss', () => {
    expect(
      getResultFromLeaves(
        game({
          players: [player(0), player(1, { isComputer: true })],
          leaves: [{ networkId: 10, aliveIds: [10] }],
        }),
      ),
    ).toBe(undefined)
  })

  test('on a custom map, only a duel between players who built things has a winner', () => {
    const players = [
      player(0, { productionCommands: 300 }),
      player(1, { productionCommands: 200 }),
      player(2, { productionCommands: 5 }),
    ]
    const ums = { gameType: replayGameTypeToNumber.useMapSettings }
    expect(
      getResultFromLeaves(
        game({
          ...ums,
          players,
          leaves: [
            { networkId: 12, aliveIds: [10, 11] },
            { networkId: 11, aliveIds: [10] },
          ],
        }),
      ),
    ).toEqual(SLOT_0_WON)
    expect(
      getResultFromLeaves(
        game({ ...ums, players: [...players, player(3, { productionCommands: 100 })] }),
      ),
    ).toEqual([])
  })

  test('a game with nobody to win against has no result', () => {
    expect(getResultFromLeaves(game({ players: [player(0)] }))).toEqual([])
  })
})

describe('app/replay-library/replay-result/getResultFromOutcome', () => {
  test('uses the victor the game declared, even if it was the recorder', () => {
    const played = outcome({ 0: 'victorious', 1: 'defeated' })
    expect(getResultFromOutcome(game({ recorderId: 10 }), played)).toEqual(SLOT_0_WON)
  })

  test('the recorder of a game that just ends lost it', () => {
    const played = outcome({ 0: 'undecided', 1: 'undecided' })
    expect(getResultFromOutcome(game({ recorderId: 10 }), played)).toEqual(SLOT_1_WON)
  })

  test('without knowing the recorder, a game that just ends has no winner', () => {
    expect(getResultFromOutcome(game(), outcome({ 0: 'undecided', 1: 'undecided' }))).toEqual([])
  })

  test('a team loses with its recorder only if its others were out', () => {
    const teamGame = game({ ...TEAM_GAME, recorderId: 12 })
    expect(
      getResultFromOutcome(
        teamGame,
        outcome({ 0: 'undecided', 1: 'defeated', 2: 'undecided', 3: 'defeated' }),
      ),
    ).toEqual(TOP_WON)
    expect(
      getResultFromOutcome(
        teamGame,
        outcome({ 0: 'undecided', 1: 'undecided', 2: 'undecided', 3: 'undecided' }),
      ),
    ).toEqual([])
  })

  test('one surviving player wins for the whole team', () => {
    expect(
      getResultFromOutcome(
        game(TEAM_GAME),
        outcome({ 0: 'victorious', 1: 'defeated', 2: 'defeated', 3: 'defeated' }),
      ),
    ).toEqual(TOP_WON)
  })

  test('a victor is not trusted once the engine was no longer exact', () => {
    expect(
      getResultFromOutcome(game(), outcome({ 0: 'victorious', 1: 'defeated' }, false)),
    ).toEqual([])
  })

  test('quitting a game against a computer leaves it without a winner', () => {
    expect(
      getResultFromOutcome(
        game({ players: [player(0), player(1, { isComputer: true })], recorderId: 10 }),
        outcome({ 0: 'undecided', 1: 'undecided' }),
      ),
    ).toEqual([])
  })

  test('players of a free-for-all can win together, and its recorder quitting decides nothing', () => {
    const ffa = game({ players: [player(0), player(1), player(2)], recorderId: 12 })
    expect(
      getResultFromOutcome(ffa, outcome({ 0: 'victorious', 1: 'victorious', 2: 'defeated' })),
    ).toEqual([
      { slot: 0, result: 'win' },
      { slot: 1, result: 'win' },
      { slot: 2, result: 'loss' },
    ])
    expect(
      getResultFromOutcome(ffa, outcome({ 0: 'undecided', 1: 'defeated', 2: 'undecided' })),
    ).toEqual([])
  })

  test('a draw is a draw for everyone', () => {
    expect(getResultFromOutcome(game(), outcome({ 0: 'draw', 1: 'draw' }))).toEqual([
      { slot: 0, result: 'draw' },
      { slot: 1, result: 'draw' },
    ])
  })
})
