/* eslint-disable eslint-core/camelcase -- the rows these tests return use database column names */
import { describe, expect, test, vi } from 'vitest'
import { makeSbUserId } from '../../../common/users/sb-user-id'
import { DbClient } from '../db'
import {
  addStaffNote,
  deleteStaffNote,
  retrieveStaffNotes,
  updateStaffNote,
} from './user-staff-note-models'

const TARGET = makeSbUserId(7)
const AUTHOR = makeSbUserId(1)
const NOTE_ID = '0b7e8a3c-4a3e-4f43-9f43-5d9a4b0b2f10'
const CREATED = new Date('2026-12-01T10:00:00.000Z')
const EDITED = new Date('2026-12-02T10:00:00.000Z')

function storedRow(overrides: Record<string, unknown> = {}) {
  return {
    id: NOTE_ID,
    user_id: TARGET,
    author_id: AUTHOR,
    text: 'Warned twice in chat',
    created_at: CREATED,
    edited_at: null,
    ...overrides,
  }
}

function mockClient(result: { rows?: unknown[]; rowCount?: number }) {
  const query = vi.fn().mockResolvedValue({ rows: [], rowCount: 0, ...result })
  return { query, client: { query } as unknown as DbClient }
}

/** Returns the query's text with whitespace collapsed, and the values for its placeholders. */
function lastQuery(query: ReturnType<typeof vi.fn>) {
  const { text, values } = query.mock.calls.at(-1)![0] as { text: string; values: unknown[] }
  const normalized = text.replace(/\s+/g, ' ').trim()
  const valueOf = (placeholder: string) => values[Number(placeholder.slice(1)) - 1]
  return { text: normalized, values, valueOf }
}

describe('users/user-staff-note-models/addStaffNote', () => {
  test('inserts the note for the user and author', async () => {
    const { query, client } = mockClient({ rows: [storedRow()] })

    const note = await addStaffNote(
      { userId: TARGET, authorId: AUTHOR, text: 'Warned twice in chat' },
      client,
    )

    const { text, valueOf } = lastQuery(query)
    const match =
      /INSERT INTO user_staff_notes \(user_id, author_id, text\) VALUES \((\$\d+), (\$\d+), (\$\d+)\)/.exec(
        text,
      )
    expect(match).not.toBeNull()
    expect(match!.slice(1).map(valueOf)).toEqual([TARGET, AUTHOR, 'Warned twice in chat'])
    expect(note).toEqual({
      id: NOTE_ID,
      userId: TARGET,
      authorId: AUTHOR,
      text: 'Warned twice in chat',
      createdAt: CREATED,
      editedAt: undefined,
    })
  })
})

describe('users/user-staff-note-models/retrieveStaffNotes', () => {
  test("lists the user's notes newest first", async () => {
    const { query, client } = mockClient({
      rows: [
        storedRow({ id: 'newer', created_at: EDITED }),
        storedRow({ id: 'older', author_id: null, edited_at: EDITED }),
      ],
    })

    const notes = await retrieveStaffNotes(TARGET, client)

    const { text, valueOf } = lastQuery(query)
    const match = /WHERE user_id = (\$\d+) ORDER BY created_at DESC/.exec(text)
    expect(match).not.toBeNull()
    expect(valueOf(match![1])).toBe(TARGET)
    expect(notes.map(n => n.id)).toEqual(['newer', 'older'])
    // A deleted author's note has no author, and an edited note keeps when it was edited
    expect(notes[1]).toMatchObject({ authorId: undefined, editedAt: EDITED })
  })
})

describe('users/user-staff-note-models/updateStaffNote', () => {
  test("sets the text and edit time, only on the author's note about the user", async () => {
    const { query, client } = mockClient({
      rows: [storedRow({ text: 'Suspected alt', edited_at: EDITED })],
    })

    const note = await updateStaffNote(
      { noteId: NOTE_ID, userId: TARGET, authorId: AUTHOR, text: 'Suspected alt' },
      client,
    )

    const { text, valueOf } = lastQuery(query)
    const match =
      /UPDATE user_staff_notes SET text = (\$\d+), edited_at = now\(\) WHERE id = (\$\d+) AND user_id = (\$\d+) AND author_id = (\$\d+)/.exec(
        text,
      )
    expect(match).not.toBeNull()
    expect(match!.slice(1).map(valueOf)).toEqual(['Suspected alt', NOTE_ID, TARGET, AUTHOR])
    expect(note).toMatchObject({ text: 'Suspected alt', editedAt: EDITED })
  })

  test("returns nothing when no note matched (someone else's, or gone)", async () => {
    const { client } = mockClient({ rows: [] })

    expect(
      await updateStaffNote(
        { noteId: NOTE_ID, userId: TARGET, authorId: makeSbUserId(2), text: 'Hijacked' },
        client,
      ),
    ).toBeUndefined()
  })
})

describe('users/user-staff-note-models/deleteStaffNote', () => {
  test("deletes only the author's note about the user", async () => {
    const { query, client } = mockClient({ rowCount: 1 })

    const deleted = await deleteStaffNote(
      { noteId: NOTE_ID, userId: TARGET, authorId: AUTHOR },
      client,
    )

    const { text, valueOf } = lastQuery(query)
    const match =
      /DELETE FROM user_staff_notes WHERE id = (\$\d+) AND user_id = (\$\d+) AND author_id = (\$\d+)/.exec(
        text,
      )
    expect(match).not.toBeNull()
    expect(match!.slice(1).map(valueOf)).toEqual([NOTE_ID, TARGET, AUTHOR])
    expect(deleted).toBe(true)
  })

  test('reports when no note matched', async () => {
    const { client } = mockClient({ rowCount: 0 })

    expect(
      await deleteStaffNote({ noteId: NOTE_ID, userId: TARGET, authorId: AUTHOR }, client),
    ).toBe(false)
  })
})
