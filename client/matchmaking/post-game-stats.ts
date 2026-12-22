import { ReadonlyDeep } from 'type-fest'
import { ReportedPlayerStats } from '../../common/games/results'
import { NUM_PLACEMENT_MATCHES, PublicMatchmakingRatingChangeJson } from '../../common/matchmaking'
import { SbUserId } from '../../common/users/sb-user-id'
import { GameStatRow } from '../games/game-stats'
import { PostGameState } from './post-game-atoms'
import { getPostGameOutcome, getPostGameSides, PostGameOutcome } from './post-game-view'

/**
 * Works out whose numbers from the game the screen can show, and which numbers. A player's numbers
 * stored with the game's results win whenever they're present. Before they are, the user's own
 * numbers come from their game process's report, and so do the other players' once that report
 * says the game is over for everyone: while the user's team plays on, the report only has how far
 * the others had got when the user left.
 */
export function getPostGamePlayerNumbers(
  postGame: ReadonlyDeep<Pick<PostGameState, 'gameType' | 'selfId' | 'players' | 'localResult'>>,
  storedStats: ReadonlyMap<SbUserId, ReadonlyDeep<ReportedPlayerStats>> | undefined,
): Map<SbUserId, ReadonlyDeep<ReportedPlayerStats>> {
  const local = postGame.localResult?.results
  const othersFromLocal = !!local && getPostGameOutcome(postGame, undefined) !== 'inProgress'

  const numbers = new Map<SbUserId, ReadonlyDeep<ReportedPlayerStats>>()
  for (const { userId } of postGame.players) {
    const stored = storedStats?.get(userId)
    if (stored) {
      numbers.set(userId, stored)
    } else if (userId === postGame.selfId || othersFromLocal) {
      const reported = local?.[String(userId)]?.stats
      if (reported) {
        numbers.set(userId, reported)
      }
    }
  }
  return numbers
}

/**
 * Works out each player's MMR to show: their MMR after the game once their rating change is known,
 * otherwise their MMR going into it. A player in placement matches has none (`null`).
 */
export function getPostGamePlayerRatings(
  postGame: ReadonlyDeep<Pick<PostGameState, 'players'>>,
  mmrChanges: ReadonlyMap<SbUserId, ReadonlyDeep<PublicMatchmakingRatingChangeJson>> | undefined,
): Map<SbUserId, number | null> {
  const ratings = new Map<SbUserId, number | null>()
  for (const player of postGame.players) {
    const change = mmrChanges?.get(player.userId)
    if (change) {
      // `lifetimeGames` counts this game
      const isRated = change.rating > 0 && change.lifetimeGames >= NUM_PLACEMENT_MATCHES
      ratings.set(player.userId, isRated ? change.rating : null)
    } else {
      ratings.set(player.userId, player.rating ?? null)
    }
  }
  return ratings
}

/**
 * The numbers the screen shows:
 *
 * - `none`: there are none to show
 * - `own`: only the user's own, in a team game where no other player's numbers are known (such as
 *   while the user's team plays on without them)
 * - `compare`: the sides compared stat by stat
 */
export type PostGameStats =
  | { kind: 'none' }
  | { kind: 'own'; stats: ReadonlyDeep<ReportedPlayerStats> }
  | { kind: 'compare'; rows: ReadonlyArray<GameStatRow> }

const COMPARED_STATS = ['unitsProduced', 'unitsKilled', 'mineralsGathered', 'gasGathered'] as const

/**
 * Works out the numbers the screen shows for `outcome`. `storedStats` are the numbers stored with
 * the game's results, if it has them. `ratings` are each player's MMR (see
 * `getPostGamePlayerRatings`); without them the sides aren't compared on MMR. The MMR bar is split by
 * each side's chance to win going into the game, from the MMR the players had then, so it shows the
 * advantage the game was played under; if a side had no rated player going in, the chance comes
 * from the MMR shown instead.
 *
 * A team game is only compared once some other player's numbers are known: a side's figure made
 * from the user's numbers alone would pass for their team's total. A 1v1 is compared as soon as
 * any numbers are known, leaving the side without numbers empty until they arrive.
 */
export function getPostGameStats({
  postGame,
  outcome,
  storedStats,
  ratings,
}: {
  postGame: ReadonlyDeep<Pick<PostGameState, 'gameType' | 'selfId' | 'players' | 'localResult'>>
  outcome: PostGameOutcome
  storedStats: ReadonlyMap<SbUserId, ReadonlyDeep<ReportedPlayerStats>> | undefined
  ratings?: ReadonlyMap<SbUserId, number | null>
}): PostGameStats {
  const numbers = getPostGamePlayerNumbers(postGame, storedStats)
  if (!numbers.size) {
    return { kind: 'none' }
  }
  const sides = getPostGameSides(postGame)
  const isTeam = sides.some(side => side.length > 1)
  const players = sides.flat()

  const onlyOwnKnown = numbers.size === 1 && numbers.has(postGame.selfId)
  if (outcome === 'inProgress' || (isTeam && onlyOwnKnown)) {
    const own = numbers.get(postGame.selfId)
    return own ? { kind: 'own', stats: own } : { kind: 'none' }
  }

  const rows: GameStatRow[] = []
  for (const stat of [...COMPARED_STATS, 'apm'] as const) {
    const values = new Map<SbUserId, number | null>()
    for (const { userId } of players) {
      const playerNumbers = numbers.get(userId)
      if (playerNumbers) {
        values.set(userId, playerNumbers[stat])
      }
    }
    rows.push({ stat, average: isTeam && stat === 'apm', values })
  }

  if (ratings) {
    const values = new Map<SbUserId, number | null>()
    for (const { userId } of players) {
      values.set(userId, ratings.get(userId) ?? null)
    }
    const everySideRated = sides.every(side => side.some(p => values.get(p.userId) != null))
    if (everySideRated) {
      const ratingsBefore = new Map<SbUserId, number | null>()
      for (const { userId, rating } of players) {
        ratingsBefore.set(userId, rating ?? null)
      }
      const everySideRatedBefore = sides.every(side => side.some(p => p.rating !== undefined))
      rows.push({
        stat: 'mmr',
        average: isTeam,
        values,
        winChanceRatings: everySideRatedBefore ? ratingsBefore : values,
      })
    }
  }

  return { kind: 'compare', rows }
}
