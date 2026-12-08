import { SbUserId } from '../../../common/users/sb-user-id'
import { StaffNote } from '../../../common/users/user-staff-notes'
import db, { DbClient } from '../db'
import { sql } from '../db/sql'
import { Dbify } from '../db/types'

type DbStaffNote = Dbify<StaffNote>

function toStaffNote(row: DbStaffNote): StaffNote {
  return {
    id: row.id,
    userId: row.user_id,
    authorId: row.author_id ?? undefined,
    text: row.text,
    createdAt: row.created_at,
    editedAt: row.edited_at ?? undefined,
  }
}

/** Returns every note about `userId`, newest first. */
export async function retrieveStaffNotes(
  userId: SbUserId,
  withClient?: DbClient,
): Promise<StaffNote[]> {
  const { client, done } = await db(withClient)
  try {
    const result = await client.query<DbStaffNote>(sql`
      SELECT id, user_id, author_id, text, created_at, edited_at
      FROM user_staff_notes
      WHERE user_id = ${userId}
      ORDER BY created_at DESC, id DESC
    `)
    return result.rows.map(r => toStaffNote(r))
  } finally {
    done()
  }
}

export async function findStaffNote(
  noteId: string,
  withClient?: DbClient,
): Promise<StaffNote | undefined> {
  const { client, done } = await db(withClient)
  try {
    const result = await client.query<DbStaffNote>(sql`
      SELECT id, user_id, author_id, text, created_at, edited_at
      FROM user_staff_notes
      WHERE id = ${noteId}
    `)
    return result.rows.length ? toStaffNote(result.rows[0]) : undefined
  } finally {
    done()
  }
}

export async function addStaffNote(
  { userId, authorId, text }: { userId: SbUserId; authorId: SbUserId; text: string },
  withClient?: DbClient,
): Promise<StaffNote> {
  const { client, done } = await db(withClient)
  try {
    const result = await client.query<DbStaffNote>(sql`
      INSERT INTO user_staff_notes (user_id, author_id, text)
      VALUES (${userId}, ${authorId}, ${text})
      RETURNING id, user_id, author_id, text, created_at, edited_at
    `)
    return toStaffNote(result.rows[0])
  } finally {
    done()
  }
}

/**
 * Replaces the text of a note and marks it edited. Only changes the note if it is about `userId`
 * and was written by `authorId`, returning `undefined` otherwise.
 */
export async function updateStaffNote(
  {
    noteId,
    userId,
    authorId,
    text,
  }: { noteId: string; userId: SbUserId; authorId: SbUserId; text: string },
  withClient?: DbClient,
): Promise<StaffNote | undefined> {
  const { client, done } = await db(withClient)
  try {
    const result = await client.query<DbStaffNote>(sql`
      UPDATE user_staff_notes
      SET text = ${text}, edited_at = now()
      WHERE id = ${noteId} AND user_id = ${userId} AND author_id = ${authorId}
      RETURNING id, user_id, author_id, text, created_at, edited_at
    `)
    return result.rows.length ? toStaffNote(result.rows[0]) : undefined
  } finally {
    done()
  }
}

/**
 * Permanently deletes a note. Only deletes the note if it is about `userId` and was written by
 * `authorId`, returning whether it was deleted.
 */
export async function deleteStaffNote(
  { noteId, userId, authorId }: { noteId: string; userId: SbUserId; authorId: SbUserId },
  withClient?: DbClient,
): Promise<boolean> {
  const { client, done } = await db(withClient)
  try {
    const result = await client.query(sql`
      DELETE FROM user_staff_notes
      WHERE id = ${noteId} AND user_id = ${userId} AND author_id = ${authorId}
    `)
    return (result.rowCount ?? 0) > 0
  } finally {
    done()
  }
}
