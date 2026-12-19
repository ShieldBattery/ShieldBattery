import { describe, expect, test } from 'vitest'
import { MatchmakingType, SeasonId } from '../../../common/matchmaking'
import { makeSbUserId } from '../../../common/users/sb-user-id'
import { Redis } from '../redis/redis'
import { getRankChangesForGame, getRankings, getRankingsForUser, rankByPoints } from './rankings'

const SEASON = 1 as SeasonId

/** Holds sorted sets in memory and answers the commands `rankings.ts` reads them with. */
class FakeRedisClient {
  readonly sets = new Map<string, Map<string, number>>()

  set(type: MatchmakingType, points: Record<number, number>) {
    this.sets.set(
      `rankings:${type}:${SEASON}`,
      new Map(Object.entries(points).map(([userId, score]) => [userId, score])),
    )
  }

  async zRangeWithScores(key: string, start: number, stop: number, options: { REV: boolean }) {
    if (start !== 0 || stop !== -1 || !options.REV) {
      throw new Error('only full reversed ranges are supported')
    }
    // Sorted sets order equal scores by member, and REV reverses that too. Members are unique, so
    // two entries never compare equal.
    return Array.from(this.sets.get(key) ?? [], ([value, score]) => ({ value, score })).sort(
      (a, b) => b.score - a.score || (a.value < b.value ? 1 : -1),
    )
  }

  async zScore(key: string, member: string) {
    return this.sets.get(key)?.get(member) ?? null
  }

  async zmScore(key: string, members: string[]) {
    return members.map(m => this.sets.get(key)?.get(m) ?? null)
  }

  async zCount(key: string, min: string, max: string) {
    if (!min.startsWith('(') || max !== '+inf') {
      throw new Error('only exclusive minimums up to +inf are supported')
    }
    const exclusiveMin = Number(min.slice(1))
    return Array.from(this.sets.get(key)?.values() ?? []).filter(s => s > exclusiveMin).length
  }
}

function makeRedis() {
  const client = new FakeRedisClient()
  return { client, redis: { client } as unknown as Redis }
}

describe('server/lib/ladder/rankings/rankByPoints', () => {
  test('ranks untied entries by position', () => {
    expect(
      rankByPoints([
        { value: '5', score: 300 },
        { value: '2', score: 200 },
        { value: '9', score: 100 },
      ]),
    ).toEqual([
      { userId: makeSbUserId(5), rank: 1 },
      { userId: makeSbUserId(2), rank: 2 },
      { userId: makeSbUserId(9), rank: 3 },
    ])
  })

  test('gives tied entries the rank of the first of them and skips after', () => {
    expect(
      rankByPoints([
        { value: '1', score: 300 },
        { value: '2', score: 200 },
        { value: '3', score: 200 },
        { value: '4', score: 200 },
        { value: '5', score: 100 },
        { value: '6', score: 0 },
        { value: '7', score: 0 },
      ]).map(r => r.rank),
    ).toEqual([1, 2, 2, 2, 5, 6, 6])
  })

  test('handles an empty list', () => {
    expect(rankByPoints([])).toEqual([])
  })
})

describe('server/lib/ladder/rankings/getRankings', () => {
  test('returns users from most to least points with shared ranks for ties', async () => {
    const { client, redis } = makeRedis()
    client.set(MatchmakingType.Match1v1, { 1: 50, 2: 80, 3: 50, 4: 10, 5: 50 })

    expect(await getRankings(redis, MatchmakingType.Match1v1, SEASON)).toEqual([
      { userId: makeSbUserId(2), rank: 1 },
      { userId: makeSbUserId(5), rank: 2 },
      { userId: makeSbUserId(3), rank: 2 },
      { userId: makeSbUserId(1), rank: 2 },
      { userId: makeSbUserId(4), rank: 5 },
    ])
  })
})

describe('server/lib/ladder/rankings/getRankingsForUser', () => {
  test('matches the rank from the full list, including for tied users', async () => {
    const { client, redis } = makeRedis()
    client.set(MatchmakingType.Match1v1, { 1: 50, 2: 80, 3: 50, 4: 10, 5: 50 })
    client.set(MatchmakingType.Match2v2, { 1: 0, 6: 20 })

    const full = await getRankings(redis, MatchmakingType.Match1v1, SEASON)
    for (const { userId, rank } of full) {
      const ranks = await getRankingsForUser(redis, userId, SEASON)
      expect(ranks.get(MatchmakingType.Match1v1)).toBe(rank)
    }

    const user1 = await getRankingsForUser(redis, makeSbUserId(1), SEASON)
    expect(user1).toEqual(
      new Map([
        [MatchmakingType.Match1v1, 2],
        [MatchmakingType.Match2v2, 2],
      ]),
    )
  })

  test('omits matchmaking types the user has no rank in', async () => {
    const { client, redis } = makeRedis()
    client.set(MatchmakingType.Match1v1, { 1: 50 })

    expect(await getRankingsForUser(redis, makeSbUserId(7), SEASON)).toEqual(new Map())
  })
})

describe('server/lib/ladder/rankings/getRankChangesForGame', () => {
  const VIEWER = makeSbUserId(1)
  const OPPONENT = makeSbUserId(4)
  const CHANGES = [
    { userId: VIEWER, points: 1100, pointsChange: 50 },
    { userId: OPPONENT, points: 990, pointsChange: -10 },
  ]

  test("ranks the game's players at their points before it, and everyone at their points now", async () => {
    const { client, redis } = makeRedis()
    client.set(MatchmakingType.Match1v1, { 1: 1100, 2: 1200, 3: 1050, 4: 990, 5: 1080 })

    const ranks = await getRankChangesForGame(redis, MatchmakingType.Match1v1, SEASON, CHANGES, [
      VIEWER,
      OPPONENT,
    ])

    // Before: 2 (1200) and 5 (1080) were ahead of the viewer's 1050, while 3 tied with it
    expect(ranks.get(VIEWER)).toEqual({ before: 3, after: 2 })
    // Before: the viewer (1050), 2, 3 and 5 were all ahead of the opponent's 1000
    expect(ranks.get(OPPONENT)).toEqual({ before: 5, after: 5 })

    const full = await getRankings(redis, MatchmakingType.Match1v1, SEASON)
    expect(full.find(r => r.userId === VIEWER)?.rank).toBe(2)
    expect(full.find(r => r.userId === OPPONENT)?.rank).toBe(5)
  })

  test("gives the same ranks while the rankings still hold the players' old points", async () => {
    const { client, redis } = makeRedis()
    client.set(MatchmakingType.Match1v1, { 1: 1050, 2: 1200, 3: 1050, 4: 1000, 5: 1080 })

    const ranks = await getRankChangesForGame(redis, MatchmakingType.Match1v1, SEASON, CHANGES, [
      VIEWER,
    ])

    expect(ranks).toEqual(new Map([[VIEWER, { before: 3, after: 2 }]]))
  })

  test("ranks the game's players at their points after it while the rankings lag behind", async () => {
    const { client, redis } = makeRedis()
    const changes = [
      { userId: VIEWER, points: 1100, pointsChange: 50 },
      { userId: OPPONENT, points: 1070, pointsChange: -50 },
    ]
    // The opponent passed the viewer in the rankings only through points this game took away
    client.set(MatchmakingType.Match1v1, { 1: 1050, 2: 1200, 4: 1120, 5: 1080 })

    const ranks = await getRankChangesForGame(redis, MatchmakingType.Match1v1, SEASON, changes, [
      VIEWER,
      OPPONENT,
    ])

    expect(ranks.get(VIEWER)).toEqual({ before: 4, after: 2 })
    expect(ranks.get(OPPONENT)).toEqual({ before: 2, after: 4 })
  })

  test('shares a rank between users with equal points', async () => {
    const { client, redis } = makeRedis()
    client.set(MatchmakingType.Match1v1, { 1: 1100, 2: 1100, 3: 1200, 4: 990 })

    const ranks = await getRankChangesForGame(redis, MatchmakingType.Match1v1, SEASON, CHANGES, [
      VIEWER,
    ])

    expect(ranks.get(VIEWER)).toEqual({ before: 3, after: 2 })
  })

  test('leaves out users who have no points in the rankings', async () => {
    const { client, redis } = makeRedis()
    client.set(MatchmakingType.Match1v1, { 2: 1200, 4: 990 })

    expect(
      await getRankChangesForGame(redis, MatchmakingType.Match1v1, SEASON, CHANGES, [VIEWER]),
    ).toEqual(new Map())
    expect(
      await getRankChangesForGame(redis, MatchmakingType.Match2v2, SEASON, CHANGES, [OPPONENT]),
    ).toEqual(new Map())
  })
})
