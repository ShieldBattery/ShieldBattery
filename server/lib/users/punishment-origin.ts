import { SbUserId } from '../../../common/users/sb-user-id'
import { DbClient } from '../db'
import { lockGameExists } from '../games/game-models'
import { lockGameReportInvolvingUser } from '../games/game-reports-models'

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function asUuid(value: unknown): string | undefined {
  return typeof value === 'string' && UUID_REGEX.test(value) ? value.toLowerCase() : undefined
}

export interface PunishmentOrigin {
  gameId?: string
  gameReportId?: string
}

/**
 * Works out which game and game report to record on a punishment of `targetId`. The references only
 * give a moderator context, so anything that can't be verified is dropped rather than rejected:
 * malformed ids, reports that don't exist or don't involve the target, and unknown games.
 *
 * A usable report supplies the game itself, taking precedence over `gameId`. Otherwise `gameId` is
 * kept if the game exists. The rows that are kept are locked until the transaction ends, so this
 * must run in the same transaction that stores the result.
 */
export async function resolvePunishmentOrigin(
  {
    targetId,
    gameId,
    gameReportId,
  }: { targetId: SbUserId; gameId?: unknown; gameReportId?: unknown },
  client: DbClient,
): Promise<PunishmentOrigin> {
  const reportUuid = asUuid(gameReportId)
  if (reportUuid) {
    const report = await lockGameReportInvolvingUser(
      { gameReportId: reportUuid, userId: targetId },
      client,
    )
    if (report) {
      return { gameId: report.gameId, gameReportId: reportUuid }
    }
  }

  const gameUuid = asUuid(gameId)
  if (gameUuid && (await lockGameExists(gameUuid, client))) {
    return { gameId: gameUuid }
  }

  return {}
}
