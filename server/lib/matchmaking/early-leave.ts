import { DepartureKind } from '../../../common/games/netcode-v2'
import { MS_PER_GAME_FRAME } from '../../../common/games/replay-timestamp'
import {
  GameClientResult,
  isRawStoredGameResults,
  ReconciledResult,
  StoredGameResults,
  StoredRawGameResults,
} from '../../../common/games/results'
import { SbUserId } from '../../../common/users/sb-user-id'

/**
 * How much game time a matchmaking game has to have run before a player can abandon it without a
 * matchmaking penalty. The first player to abandon it sooner is penalized.
 */
export const EARLY_LEAVE_THRESHOLD_MS = 75_000

export interface EarlyLeavePlayer {
  userId: SbUserId
  departureKind: DepartureKind | null
  /** When the player's departure was recorded, in wall-clock time. */
  departureTime: Date | null
  /**
   * The relay's sequence number for the player's departure, which numbers the leaves it decides in
   * a game in the order it decides them. Null for a departure recorded without one.
   */
  departureLeaveSeq: number | null
  /** The relay's game frame when it recorded the player's own result report, if it did. */
  relayReportFrame: number | null
  /** The player's own stored result report, if they sent one. */
  report: StoredGameResults | null
  /** The player's reconciled result for the game, which it doesn't have until it reconciles. */
  result: ReconciledResult | null
}

/** Whether a player's own report shows the game finished for them: they won or were eliminated. */
function reportedFinished(userId: SbUserId, report: StoredRawGameResults): boolean {
  const own = report.players.find(p => p.userId === userId)
  return (
    own?.victoryState === GameClientResult.Victory || own?.victoryState === GameClientResult.Defeat
  )
}

/**
 * Whether a player abandoned the game: they departed from it before it was finished for them. A
 * departure alone doesn't show that, since players leave a game they've won or lost too.
 *
 * @param reconciled Whether the game's results are final. Before then nobody has a result yet, so
 *   only a reconciled game requires the player to have won or lost it.
 */
function isAbandoner(player: EarlyLeavePlayer, reconciled: boolean): boolean {
  if (!player.departureKind) {
    return false
  }
  if (reconciled && player.result !== 'win' && player.result !== 'loss') {
    return false
  }
  if (!player.report) {
    // A player whose client dropped from the game never got to report anything
    return true
  }
  // A digested (legacy) report doesn't show the player's own state as they left, so it never counts
  // as abandoning
  return isRawStoredGameResults(player.report) && !reportedFinished(player.userId, player.report)
}

/**
 * The game time at which a player left, in milliseconds. The relay's frame for their report is
 * exact. Without one, the time is bounded from above by both the game's length and the wall-clock
 * time from the game's start to the departure (which includes loading), so the smaller is used.
 */
function getLeaveTime(
  player: EarlyLeavePlayer,
  gameLengthMs: number | null,
  gameStartTime: Date,
): number {
  if (player.relayReportFrame !== null) {
    return player.relayReportFrame * MS_PER_GAME_FRAME
  }

  const bounds: number[] = []
  if (gameLengthMs !== null) {
    bounds.push(gameLengthMs)
  }
  if (player.departureTime) {
    bounds.push(Number(player.departureTime) - Number(gameStartTime))
  }
  return bounds.length ? Math.min(...bounds) : Infinity
}

/**
 * Whether the departures' records put `other`'s before `player`'s. When both carry the relay's
 * sequence number, that order is used, and two departures sharing a number can't be ordered, so
 * each counts as preceding the other. Otherwise they're ordered by the wall-clock time each was
 * recorded at, which a departure's webhook being delivered late can skew.
 */
function departureRecordedBefore(other: EarlyLeavePlayer, player: EarlyLeavePlayer): boolean {
  if (other.departureLeaveSeq !== null && player.departureLeaveSeq !== null) {
    return other.departureLeaveSeq <= player.departureLeaveSeq
  }
  return (
    !!other.departureTime &&
    !!player.departureTime &&
    Number(other.departureTime) < Number(player.departureTime)
  )
}

/**
 * Whether `other`'s departure from the game came before `player`'s, by either the departures'
 * records (see `departureRecordedBefore`) or, when the relay recorded a report frame for both,
 * those frames. Either one showing `other` first is enough, so two orderings that contradict each
 * other each count as preceding the other.
 */
function departedBefore(other: EarlyLeavePlayer, player: EarlyLeavePlayer): boolean {
  if (!other.departureKind) {
    return false
  }
  if (departureRecordedBefore(other, player)) {
    return true
  }
  return (
    other.relayReportFrame !== null &&
    player.relayReportFrame !== null &&
    other.relayReportFrame < player.relayReportFrame
  )
}

/**
 * Finds the players in a matchmaking game who should be penalized for leaving it early. A player is
 * penalized for abandoning the game before `EARLY_LEAVE_THRESHOLD_MS` of game time, but only if
 * nobody else had left the game before them. Once a player has left, the game is no longer the one
 * the rest of its players queued for, so leaving it afterwards isn't penalized. That makes the first
 * player to leave the only one who can be penalized, unless several left at the same moment. When
 * the evidence can't tell which of two players left first, neither is penalized.
 *
 * @param players The evidence for each of the game's human players
 * @param reconciled Whether the game's results are final
 * @param gameLengthMs The game's reconciled length, if known
 * @param gameStartTime When the game's record was created, which precedes loading
 * @returns the users to penalize
 */
export function findEarlyLeavers({
  players,
  reconciled,
  gameLengthMs,
  gameStartTime,
}: {
  players: ReadonlyArray<EarlyLeavePlayer>
  reconciled: boolean
  gameLengthMs: number | null
  gameStartTime: Date
}): SbUserId[] {
  return players
    .filter(
      p =>
        isAbandoner(p, reconciled) &&
        getLeaveTime(p, gameLengthMs, gameStartTime) < EARLY_LEAVE_THRESHOLD_MS &&
        !players.some(other => other.userId !== p.userId && departedBefore(other, p)),
    )
    .map(p => p.userId)
}
