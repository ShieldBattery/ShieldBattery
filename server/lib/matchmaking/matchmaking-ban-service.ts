import { container, singleton } from 'tsyringe'
import { ReadonlyDeep } from 'type-fest'
import { MatchmakingBanReason } from '../../../common/matchmaking'
import { NotificationType } from '../../../common/notifications'
import { RestrictionKind } from '../../../common/users/restrictions'
import { SbUserId } from '../../../common/users/sb-user-id'
import { DbClient } from '../db'
import { sql } from '../db/sql'
import transact from '../db/transaction'
import { JobScheduler } from '../jobs/job-scheduler'
import logger from '../logging/logger'
import NotificationService from '../notifications/notification-service'
import { Clock } from '../time/clock'
import { ClientIdentifierString, MIN_IDENTIFIER_MATCHES } from '../users/client-ids'
import { RestrictionService } from '../users/restriction-service'
import { convertStringIds } from '../users/user-identifier-manager'
import {
  addMatchmakingBan,
  checkActiveMatchmakingBan,
  checkActiveMatchmakingBans,
  checkUnclearedMatchmakingBan,
  GAME_PENALTY_ENFORCEMENT_LEASE_MINUTES,
  markClearedBans,
  MatchmakingBanRow,
} from './matchmaking-ban-models'

const MINUTES = 60 * 1000
const HOURS = 60 * MINUTES
const DAYS = 24 * HOURS

const GAME_PENALTY_LOCK_TIMEOUT =
  "SET LOCAL lock_timeout = '2s'; SET LOCAL statement_timeout = '5s'"

/**
 * The matchmaking consequence of a game-scoped penalty: a ban, or a warning for a first offense.
 * The names come from lobby violations, which also record a loss for the offender; an early leave's
 * penalty leaves the game's result as it was.
 */
export type GamePenalty = 'lossAndBan' | 'lossAndWarning'

export interface GamePenaltyResult {
  penalty: GamePenalty
  /** Whether this caller holds the lease to enforce the penalty against live matchmaking state. */
  needsEnforcement: boolean
  /**
   * When the user's matchmaking ban ends, for a ban the caller holds the enforcement lease for and
   * that is still in effect. Undefined for a warning, when there is no lease, or once the ban is over.
   */
  bannedUntil?: number
}

const BAN_LEVELS: ReadonlyDeep<Array<[banDuration: number, clearDuration: number]>> = [
  // First level is a warning
  [0, 4 * HOURS],
  [15 * MINUTES, 4 * HOURS],
  [30 * MINUTES, 4 * HOURS],
  [45 * MINUTES, 8 * HOURS],
  [1 * HOURS, 8 * HOURS],
  [2 * HOURS, 8 * HOURS],
  [2 * HOURS, 1 * DAYS + 12 * HOURS],
  [3 * HOURS, 1 * DAYS + 12 * HOURS],
  [4 * HOURS, 1 * DAYS + 12 * HOURS],
  [4 * HOURS, 2 * DAYS],
  [4 * HOURS, 3 * DAYS],
]

function getNextBanLevel(unclearedBan?: MatchmakingBanRow): {
  banLevel: number
  banDuration: number
  clearDuration: number
} {
  if (!unclearedBan) {
    const [banDuration, clearDuration] = BAN_LEVELS[0]
    return {
      banLevel: 0,
      banDuration,
      clearDuration,
    }
  } else {
    let currentBanLevel = Math.min(unclearedBan.banLevel, BAN_LEVELS.length - 1)
    const [, currentBanClearDuration] = BAN_LEVELS[currentBanLevel]
    if (Number(unclearedBan.clearsAt) - Date.now() <= currentBanClearDuration / 2) {
      // If the user has served half their clear time, we keep them at the current level
      currentBanLevel -= 1
    }
    const nextBanLevel = Math.max(Math.min(currentBanLevel + 1, BAN_LEVELS.length - 1), 0)
    const [banDuration, clearDuration] = BAN_LEVELS[nextBanLevel]
    return {
      banLevel: nextBanLevel,
      banDuration,
      clearDuration,
    }
  }
}

@singleton()
export class MatchmakingBanService {
  constructor(
    private clock: Clock,
    private notificationService: NotificationService,
    private restrictionService: RestrictionService,
  ) {
    container.resolve(MatchmakingBanClearerJob) // Ensure the job is registered
  }

  /**
   * Returns which of `userIds` are currently kept out of matchmaking, whether by an automatic ban
   * or by a matchmaking restriction a moderator applied. Every decision about whether a user may
   * search for a match or be given one asks this (or `isExcluded`), so neither kind can be enforced
   * in one place and missed in another. The number of pool connections it takes doesn't grow with
   * the number of users.
   */
  async findExcludedUsers(userIds: ReadonlyArray<SbUserId>): Promise<Set<SbUserId>> {
    const [banned, restricted] = await Promise.all([
      checkActiveMatchmakingBans(userIds, new Date(this.clock.now()), MIN_IDENTIFIER_MATCHES),
      this.restrictionService.checkMultipleRestrictions(userIds, RestrictionKind.Matchmaking),
    ])
    return new Set([...banned, ...restricted])
  }

  /** Returns whether the user is currently kept out of matchmaking (see `findExcludedUsers`). */
  async isExcluded(userId: SbUserId): Promise<boolean> {
    return (await this.findExcludedUsers([userId])).has(userId)
  }

  /**
   * Returns when the user stops being kept out of matchmaking: the later end of their automatic ban
   * and their matchmaking restriction, or `undefined` if neither is active. `banReason` is given
   * only when the automatic ban is the one that keeps them out that long.
   */
  async getExclusionStatus(
    userId: SbUserId,
  ): Promise<{ excludedUntil?: number; banReason?: MatchmakingBanReason }> {
    const [ban, restrictionEndTime] = await Promise.all([
      checkActiveMatchmakingBan({
        userId,
        now: new Date(this.clock.now()),
        minSameIdentifiers: MIN_IDENTIFIER_MATCHES,
      }),
      this.restrictionService.getActiveRestrictionEndTime(userId, RestrictionKind.Matchmaking),
    ])

    const banExpiresAt = ban ? Number(ban.expiresAt) : undefined
    const endTimes = [banExpiresAt, restrictionEndTime].filter((t): t is number => t !== undefined)
    const excludedUntil = endTimes.length ? Math.max(...endTimes) : undefined
    return {
      excludedUntil,
      banReason: ban && banExpiresAt === excludedUntil ? ban.reason : undefined,
    }
  }

  /**
   * Bans a user for causing a match to fail to start, automatically escalating the ban level as
   * necessary, and notifies them of the ban (or warning) they received and why. The notification is
   * stored, so a user who left by closing their app sees it the next time they connect.
   */
  async banUser(
    userId: SbUserId,
    identifiers: ReadonlyDeep<ClientIdentifierString[]>,
    reason: MatchmakingBanReason,
  ): Promise<void> {
    const { bannedUntil } = await this.escalateBan(userId, identifiers, undefined, reason)
    await this.notificationService.addNotification({
      userId,
      data: { type: NotificationType.MatchmakingBan, bannedUntil, reason },
    })
  }

  /**
   * Bans a user for something they did in a particular game, escalating at most once per game
   * however many times it's retried, and leases live-match enforcement of the ban to one caller
   * (see `GAME_PENALTY_ENFORCEMENT_LEASE_MINUTES`). The ban escalates from the same history as the
   * ones `banUser` issues, so offenses of either kind count toward the next. The returned penalty is
   * for the caller to announce; no notification is sent from here.
   *
   * @param reason Why the ban was issued, recorded on it when given
   */
  async applyGamePenalty(
    userId: SbUserId,
    identifiers: ReadonlyDeep<ClientIdentifierString[]>,
    gameId: string,
    reason?: MatchmakingBanReason,
  ): Promise<GamePenaltyResult> {
    return await transact(async client => {
      await client.query(GAME_PENALTY_LOCK_TIMEOUT)
      // Serializes escalation per user, so two games' penalties can't both read the same prior ban
      await client.query(sql`SELECT id FROM users WHERE id = ${userId} FOR UPDATE`)

      const existing = await client.query<{ penalty: GamePenalty }>(sql`
        SELECT penalty
        FROM matchmaking_game_bans
        WHERE game_id = ${gameId} AND user_id = ${userId}
        FOR UPDATE
      `)

      let penalty: GamePenalty
      let bannedUntil: number | undefined
      let escalated = false
      if (existing.rowCount) {
        penalty = existing.rows[0].penalty
      } else {
        ;({ penalty, bannedUntil } = await this.escalateBan(userId, identifiers, client, reason))
        escalated = true
        await client.query(sql`
          INSERT INTO matchmaking_game_bans (game_id, user_id, penalty)
          VALUES (${gameId}, ${userId}, ${penalty})
        `)
      }

      const claimed = await client.query(sql`
        UPDATE matchmaking_game_bans
        SET enforcement_claimed_at = NOW()
        WHERE game_id = ${gameId}
          AND user_id = ${userId}
          AND enforced_at IS NULL
          AND (
            enforcement_claimed_at IS NULL
            OR enforcement_claimed_at <
              NOW() - make_interval(mins => ${GAME_PENALTY_ENFORCEMENT_LEASE_MINUTES})
          )
        RETURNING game_id
      `)
      const needsEnforcement = !!claimed.rowCount
      if (!needsEnforcement) {
        return { penalty, needsEnforcement }
      }
      if (!escalated && penalty === 'lossAndBan') {
        // An earlier attempt escalated and then lost its lease, so the ban it issued is looked up
        const activeBan = await checkActiveMatchmakingBan(
          {
            userId,
            now: new Date(this.clock.now()),
            minSameIdentifiers: MIN_IDENTIFIER_MATCHES,
          },
          client,
        )
        bannedUntil = activeBan ? Number(activeBan.expiresAt) : undefined
      }
      return { penalty, needsEnforcement, bannedUntil }
    })
  }

  /** Records that a game penalty's live-match enforcement finished, releasing its lease for good. */
  async acknowledgeGamePenaltyEnforced(gameId: string, userId: SbUserId): Promise<void> {
    await transact(async client => {
      await client.query(GAME_PENALTY_LOCK_TIMEOUT)
      await client.query(sql`
        UPDATE matchmaking_game_bans
        SET enforced_at = NOW()
        WHERE game_id = ${gameId} AND user_id = ${userId} AND enforced_at IS NULL
      `)
    })
  }

  private async escalateBan(
    userId: SbUserId,
    identifiers: ReadonlyDeep<ClientIdentifierString[]>,
    client?: DbClient,
    reason?: MatchmakingBanReason,
  ): Promise<{ penalty: GamePenalty; bannedUntil: number | undefined }> {
    const now = this.clock.now()
    const unclearedBan = await checkUnclearedMatchmakingBan(
      {
        userId,
        now: new Date(now),
        minSameIdentifiers: MIN_IDENTIFIER_MATCHES,
      },
      client,
    )

    const { banLevel, banDuration, clearDuration } = getNextBanLevel(unclearedBan)
    const convertedIds = convertStringIds(identifiers)

    await addMatchmakingBan(
      {
        userId,
        identifiers: convertedIds,
        banLevel,
        banDurationMillis: banDuration,
        clearDurationMillis: clearDuration,
        reason,
        now: new Date(now),
      },
      client,
    )
    return banDuration > 0
      ? { penalty: 'lossAndBan', bannedUntil: now + banDuration }
      : { penalty: 'lossAndWarning', bannedUntil: undefined }
  }
}

@singleton()
class MatchmakingBanClearerJob {
  constructor(private jobScheduler: JobScheduler) {
    const runEvery = 3 * 60 * 60 * 1000 /* 3 hours */
    this.jobScheduler.scheduleImmediateJob(
      'lib/matchmaking#matchmakingBanClearer',
      runEvery,
      async () => {
        const count = await markClearedBans()
        if (count) {
          logger.info(`Marked ${count} matchmaking bans as cleared`)
        }
      },
    )
  }
}
