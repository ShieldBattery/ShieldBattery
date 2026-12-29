import { LadderHide } from '../../../common/ladder/ladder'
import { MatchmakingType, SeasonId } from '../../../common/matchmaking'
import { SbUserId } from '../../../common/users/sb-user-id'
import db, { DbClient } from '../db'
import { sql } from '../db/sql'
import { Dbify } from '../db/types'

type DbLadderHide = Dbify<LadderHide>

function toLadderHide(row: DbLadderHide): LadderHide {
  return {
    userId: row.user_id,
    seasonId: row.season_id,
    matchmakingType: row.matchmaking_type,
    hiddenBy: row.hidden_by ?? undefined,
    hiddenAt: row.hidden_at,
    reason: row.reason ?? undefined,
  }
}

/** Returns every ladder `userId` is hidden from, newest season first. */
export async function getLadderHidesForUser(
  userId: SbUserId,
  withClient?: DbClient,
): Promise<LadderHide[]> {
  const { client, done } = await db(withClient)
  try {
    const result = await client.query<DbLadderHide>(sql`
      SELECT h.*
      FROM ladder_hides h
      INNER JOIN matchmaking_seasons s ON s.id = h.season_id
      WHERE h.user_id = ${userId}
      ORDER BY s.start_date DESC, h.matchmaking_type
    `)
    return result.rows.map(r => toLadderHide(r))
  } finally {
    done()
  }
}

/** Returns the users hidden from a season's ladders, by matchmaking type. */
export async function getHiddenLadderUsers(
  seasonId: SeasonId,
  withClient?: DbClient,
): Promise<Map<MatchmakingType, Set<SbUserId>>> {
  const { client, done } = await db(withClient)
  try {
    const result = await client.query<Pick<DbLadderHide, 'matchmaking_type' | 'user_id'>>(sql`
      SELECT matchmaking_type, user_id
      FROM ladder_hides
      WHERE season_id = ${seasonId}
    `)

    const hidden = new Map<MatchmakingType, Set<SbUserId>>()
    for (const row of result.rows) {
      const users = hidden.get(row.matchmaking_type)
      if (users) {
        users.add(row.user_id)
      } else {
        hidden.set(row.matchmaking_type, new Set([row.user_id]))
      }
    }
    return hidden
  } finally {
    done()
  }
}

/**
 * Hides a user from the ladders of the given matchmaking types in a season. Returns the hides that
 * were added, which leaves out any ladder the user was already hidden from.
 */
export async function addLadderHides(
  {
    userId,
    seasonId,
    matchmakingTypes,
    hiddenBy,
    reason,
  }: {
    userId: SbUserId
    seasonId: SeasonId
    matchmakingTypes: ReadonlyArray<MatchmakingType>
    hiddenBy: SbUserId
    reason?: string
  },
  withClient?: DbClient,
): Promise<LadderHide[]> {
  const { client, done } = await db(withClient)
  try {
    const result = await client.query<DbLadderHide>(sql`
      INSERT INTO ladder_hides (season_id, matchmaking_type, user_id, hidden_by, reason)
      SELECT ${seasonId}::int4, type, ${userId}::int4, ${hiddenBy}::int4, ${reason ?? null}::text
      FROM unnest(${matchmakingTypes}::matchmaking_type[]) AS type
      ON CONFLICT (season_id, matchmaking_type, user_id) DO NOTHING
      RETURNING *
    `)
    return result.rows.map(r => toLadderHide(r))
  } finally {
    done()
  }
}

/**
 * Puts a user back on a ladder they were hidden from. Returns whether they were hidden from it.
 */
export async function deleteLadderHide(
  {
    userId,
    seasonId,
    matchmakingType,
  }: { userId: SbUserId; seasonId: SeasonId; matchmakingType: MatchmakingType },
  withClient?: DbClient,
): Promise<boolean> {
  const { client, done } = await db(withClient)
  try {
    const result = await client.query(sql`
      DELETE FROM ladder_hides
      WHERE season_id = ${seasonId}
        AND matchmaking_type = ${matchmakingType}
        AND user_id = ${userId}
    `)
    return !!result.rowCount
  } finally {
    done()
  }
}
