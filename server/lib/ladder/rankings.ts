import { LadderRankChange } from '../../../common/games/games'
import { ALL_MATCHMAKING_TYPES, MatchmakingType, SeasonId } from '../../../common/matchmaking'
import { makeSbUserId, SbUserId } from '../../../common/users/sb-user-id'
import logger from '../logging/logger'
import {
  getAllSeasonMatchmakingRatings,
  MatchmakingRating,
  MatchmakingRatingChange,
} from '../matchmaking/models'
import { Redis } from '../redis/redis'

/** Locks for updating the rankings in redis, only acquired when doing a full update. */
const rankingsUpdateLocks = new Map<MatchmakingType, Promise<void>>()
for (const type of ALL_MATCHMAKING_TYPES) {
  rankingsUpdateLocks.set(type, Promise.resolve())
}

function rankingsKey(type: MatchmakingType, season: SeasonId) {
  return `rankings:${type}:${season}`
}

/** Updates all the rankings for the given updated `MatchmakingRating`s. */
export async function updateRankings(redis: Redis, changes: ReadonlyArray<MatchmakingRating>) {
  if (!changes.length) {
    return
  }

  const pipeline = redis.client.multi()
  const locks = new Set<Promise<void>>()

  for (const change of changes) {
    const key = rankingsKey(change.matchmakingType, change.seasonId)
    pipeline.zAdd(key, { score: change.points, value: String(change.userId) })
    locks.add(rankingsUpdateLocks.get(change.matchmakingType)!)
  }

  await Promise.all(locks)

  await pipeline.execAsPipeline()
}

/**
 * Returns if a season needs a full rankings update for a matchmaking type because it doesn't yet
 * exist in Redis. This should mostly only return true if upgrading from an older version of the
 * server that kept rankings in a database view.
 */
export async function seasonNeedsFullRankingsUpdate(
  redis: Redis,
  type: MatchmakingType,
  season: SeasonId,
): Promise<boolean> {
  const key = rankingsKey(type, season)
  const exists = await redis.client.exists(key)
  return !exists
}

export async function doFullRankingsUpdate(
  redis: Redis,
  type: MatchmakingType,
  season: SeasonId,
): Promise<void> {
  const lock = rankingsUpdateLocks.get(type)!
  rankingsUpdateLocks.set(
    type,
    Promise.resolve()
      .then(async () => {
        await lock
        const ratings = await getAllSeasonMatchmakingRatings(type, season)
        const pipeline = redis.client.multi()

        const key = rankingsKey(type, season)
        for (const rating of ratings) {
          pipeline.zAdd(key, { score: rating.points, value: String(rating.userId) })
        }

        await pipeline.execAsPipeline()
      })
      .catch(err => {
        logger.error({ err }, `error doing full rankings update for ${type}:${season}`)
      }),
  )

  await rankingsUpdateLocks.get(type)!
}

export interface RankedUser {
  userId: SbUserId
  rank: number
}

/**
 * Assigns ranks to `entries`, which must be ordered from most to least points. Entries with equal
 * points share the rank of the first of them, so ranks skip after a tie (1, 2, 2, 4).
 */
export function rankByPoints(
  entries: ReadonlyArray<{ value: string; score: number }>,
): RankedUser[] {
  const result: RankedUser[] = []
  let lastRank = 0
  let lastScore = NaN
  for (let i = 0; i < entries.length; i++) {
    const { value, score } = entries[i]
    if (score !== lastScore) {
      lastRank = i + 1
      lastScore = score
    }
    result.push({ userId: makeSbUserId(Number(value)), rank: lastRank })
  }
  return result
}

/**
 * Returns every user in a matchmaking ranking list with their rank, ordered from most to least
 * points. Users with equal points share a rank (see `rankByPoints`).
 */
export async function getRankings(
  redis: Redis,
  matchmakingType: MatchmakingType,
  seasonId: SeasonId,
): Promise<RankedUser[]> {
  const key = rankingsKey(matchmakingType, seasonId)
  const entries = await redis.client.zRangeWithScores(key, 0, -1, { REV: true })
  return rankByPoints(entries)
}

/**
 * Returns the ranks of a given `SbUserId` for a particular season. Only seasons where the user has
 * a rank will be returned. Ranks match those from `getRankings`, so users with equal points share
 * a rank.
 */
export async function getRankingsForUser(
  redis: Redis,
  userId: SbUserId,
  seasonId: SeasonId,
): Promise<Map<MatchmakingType, number>> {
  // Commands issued in the same tick are written to Redis as a single pipeline
  const scores = await Promise.all(
    ALL_MATCHMAKING_TYPES.map(type =>
      redis.client.zScore(rankingsKey(type, seasonId), String(userId)),
    ),
  )
  const ranks = await Promise.all(
    ALL_MATCHMAKING_TYPES.map(async (type, i) => {
      const score = scores[i]
      if (score === null) {
        return null
      }
      // The rank is one more than the number of users with strictly more points
      const higher = await redis.client.zCount(rankingsKey(type, seasonId), `(${score}`, '+inf')
      return higher + 1
    }),
  )

  const result = new Map<MatchmakingType, number>()
  ALL_MATCHMAKING_TYPES.forEach((type, i) => {
    const rank = ranks[i]
    if (rank !== null) {
      result.set(type, rank)
    }
  })

  return result
}

/**
 * Returns the ranks of `userIds` just before and just after a game, given every player's rating
 * change from it (`changes`). Ranks match those from `getRankings`, so users with equal points
 * share a rank.
 *
 * The rank after the game counts every other user at their current points, so it only describes a
 * user whose latest game this was. The rank before counts the game's players at their points going
 * into it and everyone else at their current points. Users without points in the rankings (e.g.
 * while they are being rebuilt) are left out of the result rather than ranked against an empty
 * list.
 */
export async function getRankChangesForGame(
  redis: Redis,
  matchmakingType: MatchmakingType,
  seasonId: SeasonId,
  changes: ReadonlyArray<Pick<MatchmakingRatingChange, 'userId' | 'points' | 'pointsChange'>>,
  userIds: ReadonlyArray<SbUserId>,
): Promise<Map<SbUserId, LadderRankChange>> {
  const ranked = changes.filter(c => userIds.includes(c.userId))
  if (!ranked.length) {
    return new Map()
  }

  const key = rankingsKey(matchmakingType, seasonId)
  // Commands issued in the same tick are written to Redis as a single pipeline
  const [scores, counts] = await Promise.all([
    redis.client.zmScore(
      key,
      changes.map(c => String(c.userId)),
    ),
    Promise.all(
      ranked.map(c =>
        Promise.all([
          redis.client.zCount(key, `(${c.points - c.pointsChange}`, '+inf'),
          redis.client.zCount(key, `(${c.points}`, '+inf'),
        ]),
      ),
    ),
  ])

  const result = new Map<SbUserId, LadderRankChange>()
  ranked.forEach((change, i) => {
    const ownScore = scores[changes.indexOf(change)]
    if (ownScore === null) {
      return
    }

    const pointsBefore = change.points - change.pointsChange
    let [higherBefore, higherAfter] = counts[i]
    changes.forEach((other, j) => {
      const score = scores[j]
      if (score === null) {
        return
      }
      // Each of the game's players was counted at whatever points the rankings hold for them, which
      // may not include this game yet. They go into the rank before the game at their points before
      // it and into the rank after at their points after it, and the user themself into neither.
      if (score > pointsBefore) {
        higherBefore -= 1
      }
      if (score > change.points) {
        higherAfter -= 1
      }
      if (other !== change) {
        if (other.points - other.pointsChange > pointsBefore) {
          higherBefore += 1
        }
        if (other.points > change.points) {
          higherAfter += 1
        }
      }
    })

    result.set(change.userId, { before: higherBefore + 1, after: higherAfter + 1 })
  })

  return result
}
