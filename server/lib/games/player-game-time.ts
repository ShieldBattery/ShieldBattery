import { MS_PER_GAME_FRAME } from '../../../common/games/replay-timestamp'

/** What's known about how long one player was in a game. */
export interface PlayerGameTimeEvidence {
  /** The relay's game frame when it recorded the player's own result report, if it did. */
  relayReportFrame: number | null
  /** When the player's departure from the game was recorded, in wall-clock time. */
  departureTime: Date | null
  /** When the game's record was created, which precedes loading. */
  gameStartTime: Date
  /** The game's length in milliseconds, which comes from client reports, if known. */
  gameLengthMs: number | null | undefined
  /** A wall-clock time by which the player's part in the game was certainly over. */
  endedBy?: Date
}

/**
 * Returns how much game time a player spent in a game, in milliseconds. The relay's frame for the
 * player's result report is exact, since the relay observed it and a client can't inflate it.
 * Without one, every other piece of evidence is only an upper bound: the game's reported length,
 * and the wall-clock time from the game's start to the player's recorded departure or to `endedBy`
 * (both of which include loading). The smallest of the bounds that are known is used.
 *
 * @returns the time, which is never negative, or `undefined` if there's no frame and no bound
 */
export function getPlayerGameTimeMs({
  relayReportFrame,
  departureTime,
  gameStartTime,
  gameLengthMs,
  endedBy,
}: PlayerGameTimeEvidence): number | undefined {
  if (relayReportFrame !== null) {
    return Math.max(0, relayReportFrame * MS_PER_GAME_FRAME)
  }

  const bounds: number[] = []
  if (gameLengthMs !== null && gameLengthMs !== undefined) {
    bounds.push(gameLengthMs)
  }
  if (departureTime) {
    bounds.push(Number(departureTime) - Number(gameStartTime))
  }
  if (endedBy) {
    bounds.push(Number(endedBy) - Number(gameStartTime))
  }
  return bounds.length ? Math.max(0, Math.min(...bounds)) : undefined
}
