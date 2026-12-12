import { ReadonlyDeep } from 'type-fest'
import { GameRecordJson } from '../../common/games/games'
import { canUserAccessReplay } from '../../common/games/replay-access'
import { SbUserId } from '../../common/users/sb-user-id'

/**
 * How long after a game ends its replay may still be on its way. The game starts uploading the
 * replay only after it has reported the result, and a failed upload is retried for several minutes
 * after the game exits.
 */
export const REPLAY_UPLOAD_GRACE_MS = 10 * 60 * 1000

/**
 * Whether a game's replay is known to never have been uploaded, rather than possibly still on its
 * way or just not available to the viewer.
 *
 * That takes a game that has results and a known end time, a fetch of its record (`lastFetchedAt`,
 * in epoch milliseconds) made at least {@link REPLAY_UPLOAD_GRACE_MS} after that end, and a replay
 * the viewer would have been sent if there was one. A game without an end time (still in progress,
 * or exempt from results) never qualifies.
 */
export function isReplayKnownMissing({
  game,
  hasReplay,
  lastFetchedAt,
  viewerId,
}: {
  game: ReadonlyDeep<GameRecordJson>
  hasReplay: boolean
  lastFetchedAt: number | undefined
  viewerId: SbUserId | undefined
}): boolean {
  if (hasReplay || !game.results || game.canceledAt || game.gameLength == null) {
    return false
  }
  if (lastFetchedAt === undefined) {
    return false
  }

  const endTime = game.startTime + game.gameLength
  return lastFetchedAt >= endTime + REPLAY_UPLOAD_GRACE_MS && canUserAccessReplay(game, viewerId)
}
