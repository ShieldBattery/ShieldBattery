import { ALL_MATCHMAKING_TYPES, MatchmakingType, SeasonId } from '../../../common/matchmaking'
import { makeSbUserId, SbUserId } from '../../../common/users/sb-user-id'
import logger from '../logging/logger'
import { getAllSeasonMatchmakingRatings, MatchmakingRating } from '../matchmaking/models'
import { Redis } from '../redis/redis'
import { getHiddenLadderUsers } from './ladder-hide-models'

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
 * points. Users with equal points share a rank (see `rankByPoints`). Users that staff have hidden
 * from this ladder are left out, and don't count towards anyone else's rank.
 */
export async function getRankings(
  redis: Redis,
  matchmakingType: MatchmakingType,
  seasonId: SeasonId,
): Promise<RankedUser[]> {
  const key = rankingsKey(matchmakingType, seasonId)
  const [entries, hiddenUsers] = await Promise.all([
    redis.client.zRangeWithScores(key, 0, -1, { REV: true }),
    getHiddenLadderUsers(seasonId),
  ])
  const hidden = hiddenUsers.get(matchmakingType)
  return rankByPoints(
    hidden ? entries.filter(e => !hidden.has(makeSbUserId(Number(e.value)))) : entries,
  )
}

/**
 * Returns the ranks of a given `SbUserId` for a particular season. Only seasons where the user has
 * a rank will be returned, which excludes any ladder that staff have hidden them from. Ranks match
 * those from `getRankings`, so users with equal points share a rank, and hidden users don't count
 * towards it.
 */
export async function getRankingsForUser(
  redis: Redis,
  userId: SbUserId,
  seasonId: SeasonId,
): Promise<Map<MatchmakingType, number>> {
  const hiddenUsers = await getHiddenLadderUsers(seasonId)
  // Commands issued in the same tick are written to Redis as a single pipeline
  const scores = await Promise.all(
    ALL_MATCHMAKING_TYPES.map(type =>
      redis.client.zScore(rankingsKey(type, seasonId), String(userId)),
    ),
  )
  const ranks = await Promise.all(
    ALL_MATCHMAKING_TYPES.map(async (type, i) => {
      const score = scores[i]
      const hidden = hiddenUsers.get(type)
      if (score === null || hidden?.has(userId)) {
        return null
      }
      const key = rankingsKey(type, seasonId)
      const [higher, hiddenScores] = await Promise.all([
        redis.client.zCount(key, `(${score}`, '+inf'),
        hidden
          ? redis.client.zmScore(
              key,
              Array.from(hidden, id => String(id)),
            )
          : [],
      ])
      const hiddenHigher = hiddenScores.filter(s => s !== null && s > score).length
      // The rank is one more than the number of visible users with strictly more points
      return higher - hiddenHigher + 1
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
