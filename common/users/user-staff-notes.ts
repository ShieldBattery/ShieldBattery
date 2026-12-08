import { Jsonify } from '../json'
import { SbUser } from './sb-user'
import { SbUserId } from './sb-user-id'

/** The most characters a staff note's text may have, after trimming. */
export const STAFF_NOTE_MAX_LENGTH = 2000

/**
 * A note staff left on a user's admin page for other staff. Notes are only ever returned by the
 * admin endpoints for them, and are never shown to the user they are about.
 */
export interface StaffNote {
  id: string
  /** The user the note is about. */
  userId: SbUserId
  /** The staff member who wrote the note. Absent once their account has been deleted. */
  authorId?: SbUserId
  text: string
  createdAt: Date
  /** When the author last changed the text, if they ever did. */
  editedAt?: Date
}

export type StaffNoteJson = Jsonify<StaffNote>

export function toStaffNoteJson(note: StaffNote): StaffNoteJson {
  return {
    id: note.id,
    userId: note.userId,
    authorId: note.authorId,
    text: note.text,
    createdAt: Number(note.createdAt),
    editedAt: note.editedAt !== undefined ? Number(note.editedAt) : undefined,
  }
}

export interface AdminGetStaffNotesResponse {
  /** Every note about the user, newest first. */
  notes: StaffNoteJson[]
  /** The notes' authors. */
  users: SbUser[]
}

/** The body for both adding a note and changing a note's text. */
export interface AdminStaffNoteTextRequest {
  text: string
}

export interface AdminStaffNoteResponse {
  note: StaffNoteJson
  users: SbUser[]
}
