import { ReplayViewKind } from '../../../common/games/games'
import { SbUserId } from '../../../common/users/sb-user-id'
import db from '../db'
import { sql } from '../db/sql'

/**
 * Records one request to watch or download a game's replay. Every call inserts a row, including
 * repeats by the same user. A missing `userId` records a logged-out viewer.
 */
export async function recordReplayView({
  gameId,
  userId,
  kind,
}: {
  gameId: string
  userId: SbUserId | undefined
  kind: ReplayViewKind
}): Promise<void> {
  const { client, done } = await db()
  try {
    await client.query(sql`
      INSERT INTO game_replay_views (game_id, user_id, kind)
      VALUES (${gameId}, ${userId ?? null}, ${kind})
    `)
  } finally {
    done()
  }
}

/**
 * Counts the distinct logged-in users who have watched or downloaded a game's replay. Logged-out
 * views have no user to count.
 */
export async function countReplayViewers(gameId: string): Promise<number> {
  const { client, done } = await db()
  try {
    const result = await client.query<{ count: string }>(sql`
      SELECT COUNT(DISTINCT user_id) AS count
      FROM game_replay_views
      WHERE game_id = ${gameId} AND user_id IS NOT NULL
    `)
    return Number(result.rows[0]?.count ?? 0)
  } finally {
    done()
  }
}
