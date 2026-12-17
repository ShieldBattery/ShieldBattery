import { singleton } from 'tsyringe'
import { ReadonlyDeep } from 'type-fest'
import { GameSource } from '../../../common/games/configuration'
import { getTeamsFromConfig } from '../../../common/games/matchups'
import { NotificationType } from '../../../common/notifications'
import { SbUserId } from '../../../common/users/sb-user-id'
import { GameLifecycleEvents } from '../games/game-lifecycle-events'
import { getGameRecord } from '../games/game-models'
import logger from '../logging/logger'
import { getDesyncEventsForGame } from '../models/game-desync-events'
import { getDepartureEvidenceForGame } from '../models/games-users'
import NotificationService from '../notifications/notification-service'
import { ClientIdentifierString } from '../users/client-ids'
import { findEarlyLeavers } from './early-leave'
import { MatchmakingBanService } from './matchmaking-ban-service'
import { MatchmakingService } from './matchmaking-service'

/**
 * Starts judging a game from inside a lifecycle event listener, logging any failure rather than
 * throwing it into the emitter.
 *
 * @param judge Starts the judgment, returning `undefined` if the game isn't to be judged
 */
function judgeInBackground(gameId: string, judge: () => Promise<void> | undefined): void {
  try {
    judge()?.catch(err => {
      logger.error({ err, gameId }, 'error penalizing early leavers of a matchmaking game')
    })
  } catch (err) {
    logger.error({ err, gameId }, 'error penalizing early leavers of a matchmaking game')
  }
}

/**
 * Penalizes players who abandon a matchmaking game shortly after it starts (see
 * `findEarlyLeavers`) with the same escalating matchmaking ban as players who cause a match to fail
 * to start. The game's own results are left as they were.
 *
 * A game is judged when a player's departure from it is recorded, once matchmaking knows it has
 * finished loading, so a leaver is penalized before they can get into another game. It is judged
 * again once its results are final, which catches a player whose leave couldn't be timed until the
 * game's length was known. Judging a game more than once penalizes a player at most once for it. A
 * game whose results are final is only judged if its outcome is undisputed and came from its
 * players' reports, but a penalty issued before then stands even if the game is later voided or
 * disputed.
 */
@singleton()
export class EarlyLeavePenaltyService {
  constructor(
    gameLifecycleEvents: GameLifecycleEvents,
    private matchmakingService: MatchmakingService,
    private banService: MatchmakingBanService,
    private notificationService: NotificationService,
  ) {
    // The identifiers are read before anything is awaited, because a departure can lead straight
    // to the game reconciling, which forgets them
    gameLifecycleEvents.on('userDeparted', ({ gameId }) => {
      judgeInBackground(gameId, () => {
        // Matchmaking only remembers a game once it has finished loading. A player who leaves
        // during the load is penalized for the failed load instead, so a game it doesn't remember
        // is left to be judged when it reconciles.
        const identifiers = this.matchmakingService.getStartedGameIdentifiers(gameId)
        return identifiers ? this.penalizeEarlyLeavers(gameId, identifiers) : undefined
      })
    })
    gameLifecycleEvents.on('gameReconciled', ({ gameId }) => {
      // Taken for every reconciled game, so the identifiers of one that won't be penalized are
      // forgotten too
      judgeInBackground(gameId, () =>
        this.penalizeEarlyLeavers(
          gameId,
          this.matchmakingService.takeStartedGameIdentifiers(gameId),
        ),
      )
    })
  }

  /**
   * Penalizes the early leavers of a game, whether or not its results have been reconciled yet.
   *
   * @param identifiers The client identifiers each player queued for the game with, if they're
   *   still known. A player without any is banned by account only.
   */
  async penalizeEarlyLeavers(
    gameId: string,
    identifiers?: ReadonlyMap<SbUserId, ReadonlyDeep<ClientIdentifierString[]>>,
  ): Promise<void> {
    const game = await getGameRecord(gameId)
    if (
      !game ||
      game.config.gameSource !== GameSource.Matchmaking ||
      // Only a lobby violation writes results for a cancelled game, and that game never started.
      // Its offender is penalized for the violation itself.
      game.canceledAt
    ) {
      return
    }
    if (game.results) {
      // Covers voided games too, which reconcile as disputed
      if (game.disputable || game.manuallyResolved) {
        return
      }
    } else if ((await getDesyncEventsForGame(gameId)).length) {
      // A desynced game may end up voided, and a penalty issued before then can't be taken back
      return
    }

    const teams = getTeamsFromConfig(game.config)
    if (!teams) {
      return
    }
    const humans = new Set(teams.flatMap(team => team.filter(p => !p.isComputer).map(p => p.id)))

    const evidence = await getDepartureEvidenceForGame(gameId)
    const leavers = findEarlyLeavers({
      players: evidence
        .filter(e => humans.has(e.userId))
        .map(e => ({
          userId: e.userId,
          departureKind: e.departureKind,
          departureTime: e.departureTime,
          departureLeaveSeq: e.departureLeaveSeq,
          relayReportFrame: e.relayReportFrame,
          report: e.reportedResults,
          result: e.result,
        })),
      reconciled: !!game.results,
      gameLengthMs: game.gameLength,
      gameStartTime: game.startTime,
    })

    // One at a time, since each penalty takes its own transaction
    for (const userId of leavers) {
      try {
        await this.penalize(gameId, userId, identifiers?.get(userId) ?? [])
      } catch (err) {
        logger.error({ err, gameId, userId }, 'error penalizing an early leaver')
      }
    }
  }

  private async penalize(
    gameId: string,
    userId: SbUserId,
    identifiers: ReadonlyDeep<ClientIdentifierString[]>,
  ): Promise<void> {
    const { penalty, needsEnforcement, bannedUntil } = await this.banService.applyGamePenalty(
      userId,
      identifiers,
      gameId,
      'leftEarly',
    )
    if (!needsEnforcement) {
      return
    }

    logger.info({ gameId, userId, penalty }, 'penalized a player for leaving a game early')
    await this.notificationService.addNotification({
      userId,
      data: { type: NotificationType.MatchmakingBan, bannedUntil, reason: 'leftEarly' },
    })
    if (penalty === 'lossAndBan') {
      await this.matchmakingService.enforceExclusion(userId)
    }
    await this.banService.acknowledgeGamePenaltyEnforced(gameId, userId)
  }
}
