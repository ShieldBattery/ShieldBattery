import { FormEvent, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { ReadonlyDeep } from 'type-fest'
import { SbUserId } from '../../../common/users/sb-user-id'
import { UserErrorCode } from '../../../common/users/user-network'
import { STAFF_NOTE_MAX_LENGTH, StaffNoteJson } from '../../../common/users/user-staff-notes'
import { useSelfUser } from '../../auth/auth-utils'
import { openDialog } from '../../dialogs/action-creators'
import { DialogType } from '../../dialogs/dialog-type'
import { useFormat } from '../../i18n/locale-formats'
import { MaterialIcon } from '../../icons/material/material-icon'
import { LoadErrorRow } from '../../lists/load-error-row'
import { FilledButton, IconButton, OutlinedButton } from '../../material/button'
import { TextField } from '../../material/text-field'
import { Tooltip } from '../../material/tooltip'
import { isFetchError } from '../../network/fetch-errors'
import { LoadingDotsArea } from '../../progress/dots'
import { useAppDispatch } from '../../redux-hooks'
import { bodyLarge, bodyMedium, TitleLarge } from '../../styles/typography'
import {
  adminAddStaffNote,
  adminDeleteStaffNote,
  adminEditStaffNote,
  adminGetStaffNotes,
} from '../action-creators'
import { ConnectedUsername } from '../connected-username'
import { banDateFormat } from './punishment-form-fields'

interface MutationCallbacks {
  onSuccess: () => void
  onError: (err: Error) => void
}

/** The staff notes about one user, and the actions that change them. */
export interface StaffNotesState {
  /** The notes, newest first. Undefined while loading or after the load failed. */
  notes?: ReadonlyDeep<StaffNoteJson[]>
  loadError?: Error
  retryLoad: () => void
  addNote: (text: string, callbacks: MutationCallbacks) => void
  editNote: (noteId: string, text: string, callbacks: MutationCallbacks) => void
  deleteNote: (noteId: string, callbacks: MutationCallbacks) => void
}

/**
 * Loads the staff notes about `userId` (when `enabled`) and keeps them current as notes are added,
 * edited and deleted through the returned actions. The state is meant to be held above the admin
 * sub-pages, so that the note count is known on any of them.
 */
export function useStaffNotes(userId: SbUserId, enabled: boolean): StaffNotesState {
  const dispatch = useAppDispatch()
  const [loaded, setLoaded] = useState<{
    userId: SbUserId
    notes?: ReadonlyDeep<StaffNoteJson[]>
    error?: Error
  }>()
  const [loadAttempt, setLoadAttempt] = useState(0)

  useEffect(() => {
    if (!enabled) {
      return undefined
    }

    const controller = new AbortController()
    dispatch(
      adminGetStaffNotes(userId, {
        signal: controller.signal,
        onStart: () => setLoaded({ userId }),
        onSuccess: response => setLoaded({ userId, notes: response.notes }),
        onError: error => setLoaded({ userId, error }),
      }),
    )

    return () => controller.abort()
  }, [dispatch, userId, enabled, loadAttempt])

  // Responses can arrive after the page has moved on to another user, so changes only apply to the
  // notes of the user they were made for
  const updateNotes = (
    fn: (notes: ReadonlyDeep<StaffNoteJson[]>) => ReadonlyDeep<StaffNoteJson[]>,
  ) => {
    setLoaded(state =>
      state?.userId === userId && state.notes ? { ...state, notes: fn(state.notes) } : state,
    )
  }

  const current = loaded?.userId === userId ? loaded : undefined

  return {
    notes: current?.notes,
    loadError: current?.error,
    retryLoad: () => setLoadAttempt(attempt => attempt + 1),
    addNote: (text, { onSuccess, onError }) => {
      dispatch(
        adminAddStaffNote(
          { userId, text },
          {
            onSuccess: ({ note }) => {
              updateNotes(notes => (notes.some(n => n.id === note.id) ? notes : [note, ...notes]))
              onSuccess()
            },
            onError,
          },
        ),
      )
    },
    editNote: (noteId, text, { onSuccess, onError }) => {
      dispatch(
        adminEditStaffNote(
          { userId, noteId, text },
          {
            onSuccess: ({ note }) => {
              updateNotes(notes => notes.map(n => (n.id === note.id ? note : n)))
              onSuccess()
            },
            onError,
          },
        ),
      )
    },
    deleteNote: (noteId, { onSuccess, onError }) => {
      dispatch(
        adminDeleteStaffNote(
          { userId, noteId },
          {
            onSuccess: () => {
              updateNotes(notes => notes.filter(n => n.id !== noteId))
              onSuccess()
            },
            onError,
          },
        ),
      )
    },
  }
}

function describeNoteError(err: Error, fallback: string): string {
  if (isFetchError(err)) {
    if (err.code === UserErrorCode.NotAuthor) {
      return 'Only the author of a note can change or delete it.'
    } else if (err.status === 404) {
      return 'This note no longer exists. Reload the page to see the current notes.'
    } else if (err.status === 400) {
      return `A note must have between 1 and ${STAFF_NOTE_MAX_LENGTH} characters.`
    }
  }

  return fallback
}

/** Whether `text` can be submitted as a note's text. */
function isSubmittable(text: string): boolean {
  const trimmed = text.trim()
  return trimmed.length > 0 && trimmed.length <= STAFF_NOTE_MAX_LENGTH
}

const Page = styled.div`
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 24px;
  border: 1px solid var(--theme-outline-variant);
  border-radius: 4px;
`

const Description = styled.div`
  ${bodyMedium};
  color: var(--theme-on-surface-variant);
`

const NoteForm = styled.form`
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 8px;

  & > :first-child {
    width: 100%;
  }
`

const FormButtons = styled.div`
  display: flex;
  gap: 8px;
`

const ErrorText = styled.div`
  ${bodyMedium};
  color: var(--theme-error);
`

const EmptyText = styled.div`
  ${bodyLarge};
  color: var(--theme-on-surface-variant);
`

const NoteList = styled.ul`
  margin: 0;
  padding: 0;
  list-style: none;
`

const NoteItem = styled.li`
  padding: 16px 0;
  display: flex;
  flex-direction: column;
  gap: 8px;

  & + & {
    border-top: 1px solid var(--theme-outline-variant);
  }
`

const NoteHeader = styled.div`
  min-height: 40px;
  display: flex;
  align-items: center;
  gap: 8px;
`

const NoteMeta = styled.div`
  ${bodyMedium};
  flex-grow: 1;
  min-width: 0;
  color: var(--theme-on-surface-variant);
`

const NoteActions = styled.div`
  flex-shrink: 0;
  display: flex;
  gap: 4px;
`

const NoteActionButton = styled(IconButton)`
  width: 40px;
  min-height: 40px;
`

const NoteText = styled.div`
  ${bodyLarge};
  color: var(--theme-on-surface);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  user-select: text;
`

export interface AdminNotesPageProps {
  state: StaffNotesState
}

export function AdminNotesPage({ state }: AdminNotesPageProps) {
  const { t } = useTranslation()
  const { notes, loadError, retryLoad } = state

  let content
  if (loadError) {
    content = <LoadErrorRow message="Couldn't load notes" onRetry={retryLoad} />
  } else if (!notes) {
    content = <LoadingDotsArea />
  } else {
    content = (
      <>
        <AddNoteForm onAdd={state.addNote} />
        {notes.length ? (
          <NoteList>
            {notes.map(note => (
              <StaffNoteItem key={note.id} note={note} state={state} />
            ))}
          </NoteList>
        ) : (
          <EmptyText>No notes yet.</EmptyText>
        )}
      </>
    )
  }

  return (
    <Page data-testid='staff-notes-section'>
      <div>
        <TitleLarge>{t('users.admin.notes.title', 'Notes')}</TitleLarge>
        <Description>Only staff can see these. The player is never shown them.</Description>
      </div>
      {content}
    </Page>
  )
}

function NoteTextField({
  label,
  value,
  disabled,
  onChange,
}: {
  label: string
  value: string
  disabled: boolean
  onChange: (value: string) => void
}) {
  return (
    <TextField
      value={value}
      onChange={event => onChange(event.target.value)}
      label={label}
      floatingLabel={true}
      allowErrors={false}
      multiline={true}
      rows={3}
      maxRows={12}
      maxLength={STAFF_NOTE_MAX_LENGTH}
      disabled={disabled}
      inputProps={{ tabIndex: 0 }}
    />
  )
}

function AddNoteForm({ onAdd }: { onAdd: StaffNotesState['addNote'] }) {
  const [text, setText] = useState('')
  const [adding, setAdding] = useState(false)
  const [error, setError] = useState<string>()

  const canSubmit = !adding && isSubmittable(text)
  const submit = (event?: FormEvent) => {
    event?.preventDefault()
    if (!canSubmit) {
      return
    }

    setAdding(true)
    setError(undefined)
    onAdd(text.trim(), {
      onSuccess: () => {
        setAdding(false)
        setText('')
      },
      onError: err => {
        setAdding(false)
        setError(describeNoteError(err, "Couldn't add the note. Try again."))
      },
    })
  }

  return (
    <NoteForm noValidate={true} onSubmit={submit}>
      <NoteTextField label='Add a note' value={text} disabled={adding} onChange={setText} />
      <FilledButton label='Add note' disabled={!canSubmit} onClick={() => submit()} />
      {error ? <ErrorText role='alert'>{error}</ErrorText> : null}
    </NoteForm>
  )
}

function StaffNoteItem({
  note,
  state,
}: {
  note: ReadonlyDeep<StaffNoteJson>
  state: StaffNotesState
}) {
  const dispatch = useAppDispatch()
  const selfUser = useSelfUser()
  const dateFormatter = useFormat(banDateFormat)
  const [editing, setEditing] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [deleteError, setDeleteError] = useState<string>()

  const isOwn = note.authorId !== undefined && note.authorId === selfUser?.id

  const onDeleteClick = () => {
    dispatch(
      openDialog({
        type: DialogType.StaffNoteDeleteConfirmation,
        initData: {
          onConfirm: () => {
            setDeleting(true)
            setDeleteError(undefined)
            state.deleteNote(note.id, {
              onSuccess: () => setDeleting(false),
              onError: err => {
                setDeleting(false)
                setDeleteError(describeNoteError(err, "Couldn't delete the note. Try again."))
              },
            })
          },
        },
      }),
    )
  }

  return (
    <NoteItem>
      <NoteHeader>
        <NoteMeta>
          {note.authorId !== undefined ? (
            <ConnectedUsername userId={note.authorId} />
          ) : (
            <span>Removed user</span>
          )}
          {` · ${dateFormatter.format(note.createdAt)}`}
          {note.editedAt !== undefined ? ` · edited ${dateFormatter.format(note.editedAt)}` : ''}
        </NoteMeta>
        {isOwn && !editing ? (
          <NoteActions>
            <Tooltip text='Edit' position='bottom'>
              <NoteActionButton
                icon={<MaterialIcon icon='edit' size={20} />}
                ariaLabel='Edit'
                disabled={deleting}
                onClick={() => setEditing(true)}
              />
            </Tooltip>
            <Tooltip text='Delete' position='bottom'>
              <NoteActionButton
                icon={<MaterialIcon icon='delete' size={20} />}
                ariaLabel='Delete'
                disabled={deleting}
                onClick={onDeleteClick}
              />
            </Tooltip>
          </NoteActions>
        ) : null}
      </NoteHeader>
      {editing ? (
        <EditNoteForm note={note} onEdit={state.editNote} onDone={() => setEditing(false)} />
      ) : (
        <NoteText>{note.text}</NoteText>
      )}
      {deleteError ? <ErrorText role='alert'>{deleteError}</ErrorText> : null}
    </NoteItem>
  )
}

function EditNoteForm({
  note,
  onEdit,
  onDone,
}: {
  note: ReadonlyDeep<StaffNoteJson>
  onEdit: StaffNotesState['editNote']
  onDone: () => void
}) {
  const [text, setText] = useState(note.text)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string>()

  const canSave = !saving && isSubmittable(text) && text.trim() !== note.text
  const submit = (event?: FormEvent) => {
    event?.preventDefault()
    if (!canSave) {
      return
    }

    setSaving(true)
    setError(undefined)
    onEdit(note.id, text.trim(), {
      onSuccess: () => {
        setSaving(false)
        onDone()
      },
      onError: err => {
        setSaving(false)
        setError(describeNoteError(err, "Couldn't save the note. Try again."))
      },
    })
  }

  return (
    <NoteForm noValidate={true} onSubmit={submit}>
      <NoteTextField label='Edit note' value={text} disabled={saving} onChange={setText} />
      <FormButtons>
        <FilledButton label='Save' disabled={!canSave} onClick={() => submit()} />
        <OutlinedButton label='Cancel' disabled={saving} onClick={onDone} />
      </FormButtons>
      {error ? <ErrorText role='alert'>{error}</ErrorText> : null}
    </NoteForm>
  )
}
