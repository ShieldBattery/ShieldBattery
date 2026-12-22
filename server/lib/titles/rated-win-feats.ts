import { isSoloType } from '../../../common/matchmaking'
import { QUICK_WIN_MAX_MS, UPSET_RATING_GAP } from '../../../common/progress'
import { SbUserId } from '../../../common/users/sb-user-id'
import { DbClient } from '../db'
import { findEarlyLeavers } from '../matchmaking/early-leave'
import {
  countModesWonInSeason,
  findUsersWithoutOtherWinOnMap,
  getLatestRatedGames,
  RatedGameSummary,
} from '../matchmaking/models'
import { findUsersReturnedFromBreak, getDepartureEvidenceForGame } from '../models/games-users'
import { GameResultsForProgress, ProgressObservations } from './game-progress'

/**
 * Whether the latest of a player's rated games in a solo mode was won against the opponent they
 * lost the one before it to.
 *
 * @param games the player's last two games in the mode, the latest first
 */
export function isRematchWin(games: ReadonlyArray<Readonly<RatedGameSummary>>): boolean {
  const [latest, previous] = games
  return (
    latest?.outcome === 'win' &&
    previous?.outcome === 'loss' &&
    previous.otherUserIds.some(id => latest.otherUserIds.includes(id))
  )
}

/**
 * Whether a player won their last three rated games with Random selected, being assigned each race
 * once.
 *
 * @param games the player's last three rated games, in any order
 */
export function isRandomHatTrick(games: ReadonlyArray<Readonly<RatedGameSummary>>): boolean {
  return (
    games.length === 3 &&
    games.every(g => g.outcome === 'win' && g.selectedRace === 'r') &&
    (['p', 't', 'z'] as const).every(race => games.some(g => g.assignedRace === race))
  )
}

/** Whether a player on the losing side of a matchmaking game abandoned it right after it started. */
async function wasAbandonedByLoser(
  client: DbClient,
  results: Readonly<GameResultsForProgress>,
): Promise<boolean> {
  const evidence = await getDepartureEvidenceForGame(results.gameId, client)
  const leavers = findEarlyLeavers({
    players: evidence.map(e => ({
      userId: e.userId,
      departureKind: e.departureKind,
      departureTime: e.departureTime,
      departureLeaveSeq: e.departureLeaveSeq,
      relayReportFrame: e.relayReportFrame,
      report: e.reportedResults,
      result: e.result,
    })),
    reconciled: true,
    gameLengthMs: results.gameLengthMs || null,
    gameStartTime: results.gameStartTime,
  })
  return evidence.some(e => e.result === 'loss' && leavers.includes(e.userId))
}

/**
 * Returns the progress that a game's rated wins give its players for how the game relates to who
 * they played, how their opponents left, and their other games. Must be called in the transaction
 * that applies the game's results, after everything else about them has been written.
 *
 * @param playedMsByUser how long each player is credited with being in the game (see
 *   `getCreditedPlayTimes`)
 */
export async function getRatedWinRelationFeats(
  client: DbClient,
  results: Readonly<GameResultsForProgress>,
  playedMsByUser: ReadonlyMap<SbUserId, number>,
): Promise<ProgressObservations> {
  const progress = new ProgressObservations()
  const winners = results.players.flatMap(({ userId, rated }) =>
    rated?.outcome === 'win' ? [{ userId, rated }] : [],
  )
  if (!winners.length) {
    return progress
  }
  const winnerIds = winners.map(w => w.userId)

  // A time of 0 means it isn't known, not that the game was over instantly.
  const quickWinnerIds = winnerIds.filter(id => {
    const playedMs = playedMsByUser.get(id) ?? 0
    return playedMs > 0 && playedMs < QUICK_WIN_MAX_MS
  })
  if (quickWinnerIds.length && !(await wasAbandonedByLoser(client, results))) {
    for (const userId of quickWinnerIds) {
      progress.add(userId, { rankedQuickWins: 1 })
    }
  }

  for (const userId of await findUsersWithoutOtherWinOnMap(client, winnerIds, results.gameId)) {
    progress.add(userId, { rankedMapsWon: 1 })
  }

  for (const userId of await findUsersReturnedFromBreak(client, winnerIds, results.gameStartTime)) {
    progress.add(userId, { rankedComeback: 1 })
  }

  // The number of modes a player has won in can only change with their first win in one of them.
  const newModeWinnerIds = winners.filter(w => w.rated.firstWinOfSeason).map(w => w.userId)
  if (newModeWinnerIds.length) {
    const modes = await countModesWonInSeason(client, newModeWinnerIds, results.season.id)
    for (const [userId, count] of modes) {
      progress.add(userId, { rankedModesInSeason: count })
    }
  }

  for (const { userId, rated } of winners) {
    if (rated.opponentRatingGap !== undefined && rated.opponentRatingGap >= UPSET_RATING_GAP) {
      progress.add(userId, { rankedUpsetWins: 1 })
    }

    if (
      isSoloType(rated.matchmakingType) &&
      isRematchWin(
        await getLatestRatedGames(client, {
          userId,
          startedBy: results.gameStartTime,
          matchmakingType: rated.matchmakingType,
          limit: 2,
        }),
      )
    ) {
      progress.add(userId, { rankedRematchWins: 1 })
    }

    if (
      rated.selectedRace === 'r' &&
      isRandomHatTrick(
        await getLatestRatedGames(client, { userId, startedBy: results.gameStartTime, limit: 3 }),
      )
    ) {
      progress.add(userId, { rankedRandomHatTrick: 1 })
    }
  }

  return progress
}
