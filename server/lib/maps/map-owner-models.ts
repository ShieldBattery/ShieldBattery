import { DbClient } from '../db'
import { sql } from '../db/sql'
import transact from '../db/transaction'

/**
 * Takes maps away from the deleted accounts that own them, and withdraws those accounts' ownership
 * claims waiting for staff. The maps stay as they are, for anyone who made them to claim. Each
 * removal is recorded in the map's history as the deleted account giving the map up.
 *
 * @returns how many owned maps and open claims were removed
 */
export async function removeMapOwnershipOfDeletedAccounts(withClient?: DbClient): Promise<number> {
  return await transact(async client => {
    // Every change to a map's owner has to hold this lock
    await client.query(sql`SELECT lock_map_families()`)

    const ownersResult = await client.query(sql`
      WITH owned AS (
        SELECT f.id, f.owner_id
        FROM map_families f
        INNER JOIN account_deletions ad ON ad.user_id = f.owner_id
        WHERE ad.finalized_at IS NOT NULL
      ), cleared AS (
        UPDATE map_families f
        SET owner_id = NULL, owner_kind = NULL, owner_set_by = NULL, owner_set_at = NULL,
          files_locked = false, updated_at = now()
        FROM owned
        WHERE f.id = owned.id
      )
      INSERT INTO map_family_history (kind, actor, family_id, details)
      SELECT 'remove_owner', owned.owner_id, owned.id,
        jsonb_build_object('owner', jsonb_build_object('before', owned.owner_id, 'after', NULL))
      FROM owned
    `)
    const claimsResult = await client.query(sql`
      DELETE FROM map_owner_claims c
      USING account_deletions ad
      WHERE ad.user_id = c.claimant AND ad.finalized_at IS NOT NULL AND c.status = 'open'
    `)

    return (ownersResult.rowCount ?? 0) + (claimsResult.rowCount ?? 0)
  }, withClient)
}
