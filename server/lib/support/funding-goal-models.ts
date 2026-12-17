import { FundingGoalKind } from '../../../common/support/funding-goals'
import { SbUserId } from '../../../common/users/sb-user-id'
import db, { DbClient } from '../db'
import { EXCLUSION_VIOLATION } from '../db/pg-error-codes'
import { sql } from '../db/sql'
import { Dbify } from '../db/types'

export interface FundingGoal {
  id: string
  kind: FundingGoalKind
  title: string
  description: string
  targetCents?: number
  startsAt: Date
  endsAt?: Date
  createdBy?: SbUserId
  createdAt: Date
  updatedAt: Date
}

type DbFundingGoal = Dbify<FundingGoal>

function convertFromDb(row: DbFundingGoal): FundingGoal {
  return {
    id: row.id,
    kind: row.kind,
    title: row.title,
    description: row.description,
    targetCents: row.target_cents ?? undefined,
    startsAt: row.starts_at,
    endsAt: row.ends_at ?? undefined,
    createdBy: row.created_by ?? undefined,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

/** The constraints that keep two goals of the same kind from running at the same time. */
const NO_OVERLAP_CONSTRAINTS: ReadonlySet<string> = new Set([
  'funding_goals_dated_no_overlap',
  'funding_goals_monthly_no_overlap',
])

/**
 * Whether `err` is the database refusing a write because the goal's time would overlap another
 * goal of the same kind.
 */
export function isFundingGoalOverlapError(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) {
    return false
  }
  const { code, constraint } = err as { code?: unknown; constraint?: unknown }
  return (
    code === EXCLUSION_VIOLATION &&
    typeof constraint === 'string' &&
    NO_OVERLAP_CONSTRAINTS.has(constraint)
  )
}

/** Matches the text form of a UUID, so ids from outside can be checked before querying with them. */
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * Returns a goal, if it exists. An id that isn't a UUID finds nothing. With `forUpdate`, the goal's
 * row is locked until the transaction `withClient` belongs to ends.
 */
export async function findFundingGoal(
  id: string,
  withClient?: DbClient,
  { forUpdate = false }: { forUpdate?: boolean } = {},
): Promise<FundingGoal | undefined> {
  if (!UUID_PATTERN.test(id)) {
    return undefined
  }

  const { client, done } = await db(withClient)
  try {
    const result = await client.query<DbFundingGoal>(sql`
      SELECT *
      FROM funding_goals
      WHERE id = ${id}
      ${forUpdate ? sql`FOR UPDATE` : sql``}
    `)
    return result.rows.length ? convertFromDb(result.rows[0]) : undefined
  } finally {
    done()
  }
}

/** Returns every goal, newest start first. */
export async function findAllFundingGoals(withClient?: DbClient): Promise<FundingGoal[]> {
  const { client, done } = await db(withClient)
  try {
    const result = await client.query<DbFundingGoal>(sql`
      SELECT *
      FROM funding_goals
      ORDER BY starts_at DESC, created_at DESC
    `)
    return result.rows.map(convertFromDb)
  } finally {
    done()
  }
}

/** Returns the goals that haven't ended, or that ended after `endedAfter`. */
export async function findFundingGoalsEndingAfter(
  endedAfter: Date,
  withClient?: DbClient,
): Promise<FundingGoal[]> {
  const { client, done } = await db(withClient)
  try {
    const result = await client.query<DbFundingGoal>(sql`
      SELECT *
      FROM funding_goals
      WHERE ends_at IS NULL OR ends_at > ${endedAfter}
    `)
    return result.rows.map(convertFromDb)
  } finally {
    done()
  }
}

export interface NewFundingGoal {
  kind: FundingGoalKind
  title: string
  description: string
  targetCents?: number
  startsAt: Date
  endsAt?: Date
  createdBy: SbUserId
}

/**
 * Stores a new goal. Throws an error that `isFundingGoalOverlapError` recognizes if its time
 * overlaps another goal of the same kind.
 */
export async function insertFundingGoal(
  goal: NewFundingGoal,
  withClient?: DbClient,
): Promise<FundingGoal> {
  const { client, done } = await db(withClient)
  try {
    const result = await client.query<DbFundingGoal>(sql`
      INSERT INTO funding_goals (
        kind, title, description, target_cents, starts_at, ends_at, created_by
      ) VALUES (
        ${goal.kind}, ${goal.title}, ${goal.description}, ${goal.targetCents ?? null},
        ${goal.startsAt}, ${goal.endsAt ?? null}, ${goal.createdBy}
      )
      RETURNING *
    `)
    return convertFromDb(result.rows[0])
  } finally {
    done()
  }
}

export interface FundingGoalChanges {
  title: string
  description: string
  targetCents?: number
  startsAt: Date
  endsAt?: Date
}

/**
 * Replaces a goal's details. Throws an error that `isFundingGoalOverlapError` recognizes if its
 * time would overlap another goal of the same kind. Returns `undefined` if the goal doesn't exist.
 */
export async function updateFundingGoal(
  id: string,
  changes: FundingGoalChanges,
  withClient?: DbClient,
): Promise<FundingGoal | undefined> {
  const { client, done } = await db(withClient)
  try {
    const result = await client.query<DbFundingGoal>(sql`
      UPDATE funding_goals
      SET
        title = ${changes.title},
        description = ${changes.description},
        target_cents = ${changes.targetCents ?? null},
        starts_at = ${changes.startsAt},
        ends_at = ${changes.endsAt ?? null},
        updated_at = now()
      WHERE id = ${id}
      RETURNING *
    `)
    return result.rows.length ? convertFromDb(result.rows[0]) : undefined
  } finally {
    done()
  }
}

/** Deletes a goal. Returns whether it existed. */
export async function deleteFundingGoal(id: string, withClient?: DbClient): Promise<boolean> {
  const { client, done } = await db(withClient)
  try {
    const result = await client.query(sql`
      DELETE FROM funding_goals
      WHERE id = ${id}
    `)
    return (result.rowCount ?? 0) > 0
  } finally {
    done()
  }
}
