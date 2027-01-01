import type { ReplayOutcome } from '@shieldbattery/broodling-replay'
import type { CommandKind } from '@shieldbattery/broodrep'
import { init, parseReplay } from '@shieldbattery/broodrep'
import { replayGameTypeToNumber } from '../../common/replays'
import { ReplayPlayerResult } from '../../common/replays-library'

init()

// Works out who won a replay's game. The file doesn't say, so it's read from who left: a player who
// leaves loses. That misses two things. A player can lose by being eliminated, which only playing
// the game shows; and a replay never holds its own recorder's departure, so a game its recorder quit
// simply ends with everyone still in it.

const GAME_TYPE_USE_MAP_SETTINGS = replayGameTypeToNumber.useMapSettings
/** Game types whose header teams are the sides that won or lost together. */
const TEAM_GAME_TYPES: ReadonlySet<number> = new Set([
  replayGameTypeToNumber.topVsBottom,
  replayGameTypeToNumber.teamMelee,
  replayGameTypeToNumber.teamFreeForAll,
  replayGameTypeToNumber.teamCaptureTheFlag,
])

/** Commands that make a unit or building, which an observer never has anything to issue with. */
const PRODUCTION_KINDS: CommandKind[] = ['build', 'train', 'unitMorph', 'buildingMorph']
/**
 * How many of `PRODUCTION_KINDS` mark someone in a Use Map Settings game as playing it. Observer
 * maps make observers ordinary players of the game, who can still give a handful of these.
 */
const MIN_PRODUCTION_COMMANDS = 20

/** Commands a player can only give to units of their own, so never after being eliminated. */
const UNIT_ORDER_KINDS: CommandKind[] = [
  ...PRODUCTION_KINDS,
  'rightClick',
  'targetedOrder',
  'stop',
  'holdPosition',
  'burrow',
  'unburrow',
  'siege',
  'unsiege',
  'returnCargo',
  'unloadAll',
  'stim',
  'tech',
  'upgrade',
]
/**
 * How close to an opponent's departure a player must have ordered a unit to count as alive at the
 * time. An order from after it is proof, and one from just before it nearly so: the winner of an
 * elimination needs a moment to leave.
 */
const ALIVE_WINDOW_BEFORE_FRAMES = 24
const ALIVE_WINDOW_AFTER_FRAMES = 120

interface GamePlayer {
  slot: number
  networkId: number
  team: number
  isComputer: boolean
  productionCommands: number
}

interface GameLeave {
  networkId: number
  /** The network ids of the players who were ordering units around the time of this leave. */
  aliveIds: ReadonlyArray<number>
}

/** What a replay file itself holds about how its game ended. */
export interface ReplayGame {
  gameType: number
  /** The game's players, without its dedicated observers. */
  players: ReadonlyArray<GamePlayer>
  /** The recorded departures, in order. */
  leaves: ReadonlyArray<GameLeave>
  /** The network id of whoever recorded the replay, when the file gives it away. */
  recorderId?: number
}

/** The sides of a game, each winning or losing as one. */
interface GameSides {
  sides: ReadonlyArray<ReadonlyArray<GamePlayer>>
  /** Whether players listed as separate sides may have been allied, and so have won together. */
  mayBeAllied: boolean
}

/** Reads what `getResultFromLeaves` and `getResultFromOutcome` need. Throws for an unreadable file. */
export function readReplayGame(data: Uint8Array): ReplayGame {
  const replay = parseReplay(data)
  try {
    const productionCounts = new Map<number, number>()
    const gameType = replayGameTypeToNumber[replay.header.gameType]
    if (gameType === GAME_TYPE_USE_MAP_SETTINGS) {
      for (const { playerId } of replay.queryCommands({ includeKinds: PRODUCTION_KINDS }) ?? []) {
        productionCounts.set(playerId, (productionCounts.get(playerId) ?? 0) + 1)
      }
    }

    let recorderId: number | undefined
    const leaves: GameLeave[] = []
    for (const { frame, playerId, command } of replay.queryCommands({
      includeKinds: ['chat', 'leaveGame'],
    }) ?? []) {
      if (command.type === 'chat') {
        // Chat is filed under whoever saved the replay (its sender is in the command itself).
        recorderId ??= playerId
      } else {
        const orders =
          replay.queryCommands({
            includeKinds: UNIT_ORDER_KINDS,
            startFrame: Math.max(0, frame - ALIVE_WINDOW_BEFORE_FRAMES),
            endFrame: frame + ALIVE_WINDOW_AFTER_FRAMES,
          }) ?? []
        leaves.push({ networkId: playerId, aliveIds: [...new Set(orders.map(o => o.playerId))] })
      }
    }

    return {
      gameType,
      players: replay.players().map(p => ({
        slot: p.slotId,
        networkId: p.networkId,
        team: p.team,
        isComputer: p.playerType === 'computer',
        productionCommands: productionCounts.get(p.networkId) ?? 0,
      })),
      leaves,
      recorderId,
    }
  } finally {
    replay.free()
  }
}

/** The game's sides, or `undefined` if it can't be told who was playing against whom. */
function getSides({ gameType, players }: ReplayGame): GameSides | undefined {
  let competitors = players
  if (gameType === GAME_TYPE_USE_MAP_SETTINGS) {
    // A custom map's own rules decide who wins, so only a plain duel is taken to work like a normal
    // game.
    competitors = players.filter(
      p => !p.isComputer && p.productionCommands >= MIN_PRODUCTION_COMMANDS,
    )
    if (competitors.length !== 2 || players.some(p => p.isComputer)) {
      return undefined
    }
  }
  if (competitors.length < 2) {
    return undefined
  }

  if (TEAM_GAME_TYPES.has(gameType)) {
    const teams = new Map<number, GamePlayer[]>()
    for (const player of competitors) {
      teams.set(player.team, [...(teams.get(player.team) ?? []), player])
    }
    if (teams.size >= 2) {
      return { sides: [...teams.values()], mayBeAllied: false }
    }
  }
  return { sides: competitors.map(p => [p]), mayBeAllied: competitors.length > 2 }
}

function toResults(
  sides: GameSides['sides'],
  hasWon: (side: ReadonlyArray<GamePlayer>) => boolean,
): ReplayPlayerResult[] {
  return sides.flatMap(side => {
    const result = hasWon(side) ? 'win' : 'loss'
    return side.map(({ slot }) => ({ slot, result }) as const)
  })
}

/**
 * The players' results as far as the recorded departures settle them: empty if nothing could tell
 * who won, or `undefined` if playing the game might.
 */
export function getResultFromLeaves(game: ReplayGame): ReplayPlayerResult[] | undefined {
  const gameSides = getSides(game)
  if (!gameSides) {
    return []
  }
  const { sides, mayBeAllied } = gameSides
  // A computer doesn't leave, and someone who leaves a game against one may have been winning it.
  if (mayBeAllied || sides.flat().some(p => p.isComputer)) {
    return undefined
  }

  const gone = new Set<number>()
  for (const { networkId, aliveIds } of game.leaves) {
    gone.add(networkId)
    const remaining = sides.filter(side => side.some(p => !gone.has(p.networkId)))
    if (remaining.length === 1) {
      // The winner of a game that ended by elimination leaves it too, and in the loser's replay
      // theirs is the departure on record. So whoever is left must have been alive at the time.
      return remaining[0].some(p => aliveIds.includes(p.networkId))
        ? toResults(sides, side => side === remaining[0])
        : undefined
    }
  }
  return undefined
}

/**
 * The players' results given how playing the replay to its end left them. Empty if it doesn't show
 * who won.
 */
export function getResultFromOutcome(
  game: ReplayGame,
  outcome: ReplayOutcome,
): ReplayPlayerResult[] {
  const gameSides = getSides(game)
  if (!gameSides) {
    return []
  }
  const { sides, mayBeAllied } = gameSides
  const competitors = sides.flat()
  const outcomeBySlot = new Map(outcome.players.map(p => [p.slot, p.result]))

  if (outcome.exact) {
    const winners = sides.filter(side => side.some(p => outcomeBySlot.get(p.slot) === 'victorious'))
    if (winners.length > 0) {
      return winners.length === 1 || (mayBeAllied && winners.length < sides.length)
        ? toResults(sides, side => winners.includes(side))
        : []
    }
    if (competitors.every(p => outcomeBySlot.get(p.slot) === 'draw')) {
      return competitors.map(({ slot }) => ({ slot, result: 'draw' }))
    }
  }

  // Nobody had won by the end of the recording, so it ends where its recorder left the game.
  const recorder = competitors.find(p => p.networkId === game.recorderId)
  if (!recorder || mayBeAllied || competitors.some(p => p.isComputer)) {
    return []
  }
  const gone = new Set(game.leaves.map(l => l.networkId))
  const isOut = (player: GamePlayer) => {
    const result = outcomeBySlot.get(player.slot)
    return (
      player === recorder ||
      gone.has(player.networkId) ||
      (outcome.exact && (result === 'defeated' || result === 'dropped'))
    )
  }
  const remaining = sides.filter(side => side.some(p => !isOut(p)))
  return remaining.length === 1 ? toResults(sides, side => side === remaining[0]) : []
}
