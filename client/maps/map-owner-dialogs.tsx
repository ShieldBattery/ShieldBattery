import * as React from 'react'
import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { CombinedError, useClient, useMutation, useQuery } from 'urql'
import swallowNonBuiltins from '../../common/async/swallow-non-builtins'
import { filterColorCodes, SbMapId } from '../../common/maps'
import { SbUser } from '../../common/users/sb-user'
import { SbUserId } from '../../common/users/sb-user-id'
import { UserErrorCode } from '../../common/users/user-network'
import { useHasAnyPermission } from '../admin/admin-permissions'
import { useSelfUser } from '../auth/auth-utils'
import { CommonDialogProps } from '../dialogs/common-dialog-props'
import { graphql, useFragment } from '../gql'
import { MapOwnerAddFileLibraryQuery, MapOwnerKind } from '../gql/graphql'
import { dateTimeFormat, useFormat } from '../i18n/locale-formats'
import { LoadErrorRow } from '../lists/load-error-row'
import { OutlinedButton, TextButton } from '../material/button'
import { Dialog } from '../material/dialog'
import { EllipsizedText } from '../material/ellipsized-text'
import { TextField } from '../material/text-field'
import { push } from '../navigation/routing'
import { isFetchError } from '../network/fetch-errors'
import { LoadingDotsArea } from '../progress/dots'
import { useAppDispatch } from '../redux-hooks'
import { useSnackbarController } from '../snackbars/snackbar-overlay'
import {
  bodyLarge,
  bodyMedium,
  bodySmall,
  labelLarge,
  labelMedium,
  titleSmall,
} from '../styles/typography'
import { findUserByName } from '../users/action-creators'
import { ConnectedUsername } from '../users/connected-username'
import { UserSearchField } from '../users/user-search-field'
import { mapUploadErrorMessage } from './action-creators'
import { AddFileFacts, AddFileRole, addFileUnavailableText, planAddFile } from './map-add-file'
import { urlForMapFile } from './map-family-files'
import { MapFileImage } from './map-image'
import {
  claimErrorText,
  errorCode,
  MapOwner_FamilyOwnerFragment,
  MAX_CLAIM_NOTE_LENGTH,
  MAX_CREDIT_LENGTH,
  ownerErrorText,
  serverErrorText,
  textLength,
  useClaimMapOwner,
  useRemoveMapOwner,
} from './map-owner-actions'
import { publishErrorText, publishGenericErrorText } from './map-publish'
import {
  MAP_FILE_EXTENSIONS,
  uploadStatusText,
  useAddMapToLibrary,
  useUploadMapVersion,
} from './map-uploads'

/**
 * Requests results without suspending: the dialogs render their own loading states. Module-level
 * so the query sees the same context every render.
 */
const NO_SUSPENSE_CONTEXT = { suspense: false }

const StyledDialog = styled(Dialog)`
  max-width: 560px;
`

const AddFileDialog = styled(Dialog)`
  max-width: 640px;
`

const Layout = styled.div`
  display: flex;
  flex-direction: column;
  gap: 16px;
`

const BodyText = styled.div`
  ${bodyMedium};
  color: var(--theme-on-surface);
  overflow-wrap: anywhere;
`

const MutedText = styled.span`
  color: var(--theme-on-surface-variant);
`

const ErrorText = styled.div`
  ${bodyLarge};
  color: var(--theme-error);
`

const MutedBody = styled.div`
  ${bodyMedium};
  color: var(--theme-on-surface-variant);
`

export interface MapOwnerClaimDialogProps extends CommonDialogProps {
  familyId: string
  /** The name of the map's current owner, if it has one. */
  ownerName?: string
}

/** Sends staff a user's claim to be the maker of a map, with a note saying how to tell. */
export function MapOwnerClaimDialog({
  familyId,
  ownerName,
  onCancel,
  close,
}: MapOwnerClaimDialogProps) {
  const { t } = useTranslation()
  const snackbarController = useSnackbarController()
  const [claim, sending] = useClaimMapOwner()
  const [note, setNote] = useState('')
  const [errorMessage, setErrorMessage] = useState<string>()

  const tooLong = textLength(note) > MAX_CLAIM_NOTE_LENGTH
  const onSend = () => {
    setErrorMessage(undefined)
    claim(familyId, note.trim())
      .then(granted => {
        close()
        snackbarController.showSnackbar(
          granted
            ? t('maps.owner.claimGranted', "You're now this map's maker")
            : t('maps.owner.claimSent', 'Claim sent to staff'),
        )
      })
      .catch((err: unknown) => {
        setErrorMessage(err instanceof CombinedError ? claimErrorText(err, t) : ownerErrorText(t))
      })
  }

  const buttons = [
    <TextButton
      key='cancel'
      label={t('common.actions.cancel', 'Cancel')}
      disabled={sending}
      onClick={onCancel}
    />,
    <TextButton
      key='send'
      label={t('maps.owner.sendClaim', 'Send claim')}
      disabled={sending || !note.trim() || tooLong}
      onClick={onSend}
    />,
  ]

  return (
    <StyledDialog
      title={t('maps.owner.claimTitle', 'I made this map')}
      buttons={buttons}
      onCancel={onCancel}
      showCloseButton={true}>
      <Layout>
        {errorMessage ? <ErrorText>{errorMessage}</ErrorText> : null}
        {ownerName ? (
          <MutedBody>
            {t('maps.owner.listedAsMaker', "{{name}} is currently credited as this map's maker.", {
              name: ownerName,
            })}
          </MutedBody>
        ) : null}
        <TextField
          label={t('maps.owner.claimNote', "How can staff tell it's yours?")}
          multiline={true}
          rows={3}
          maxRows={8}
          value={note}
          disabled={sending}
          errorText={
            tooLong
              ? t('maps.report.noteTooLong', {
                  defaultValue: 'Use at most {{max}} characters.',
                  max: MAX_CLAIM_NOTE_LENGTH,
                })
              : undefined
          }
          onChange={e => setNote(e.target.value)}
        />
      </Layout>
    </StyledDialog>
  )
}

export interface MapOwnerRelinquishDialogProps extends CommonDialogProps {
  /** Gives up the ownership once the user confirms. */
  onConfirm: () => void
}

/** Confirms giving up a map that staff confirmed the user made. */
export function MapOwnerRelinquishDialog({
  onConfirm,
  onCancel,
  close,
}: MapOwnerRelinquishDialogProps) {
  const { t } = useTranslation()
  const buttons = [
    <TextButton key='cancel' label={t('common.actions.cancel', 'Cancel')} onClick={onCancel} />,
    <TextButton
      key='confirm'
      label={t('maps.owner.relinquishConfirm', 'Remove')}
      onClick={() => {
        close()
        onConfirm()
      }}
    />,
  ]

  return (
    <StyledDialog
      title={t('maps.owner.relinquishTitle', 'Remove your credit?')}
      buttons={buttons}
      onCancel={onCancel}>
      <BodyText>
        {t(
          'maps.owner.relinquishVerified',
          "Staff verified you as this map's maker. If you remove your credit, you'll lose maker controls and need staff to verify you again.",
        )}
      </BodyText>
    </StyledDialog>
  )
}

// Only staff change a map's owner or credit, so what follows up to the next dialog isn't translated.

const MapOwnerEditFamilyQuery = graphql(/* GraphQL */ `
  query MapOwnerEditFamily($id: UUID!) {
    mapFamily(id: $id) {
      id
      family {
        id
        name
        ...MapOwner_FamilyOwnerFragment
      }
    }
  }
`)

const SetOwnerMutation = graphql(/* GraphQL */ `
  mutation MapFamilySetOwner($familyId: UUID!, $userId: SbUserId!) {
    mapFamilySetOwner(familyId: $familyId, userId: $userId) {
      id
      ...MapOwner_FamilyOwnerFragment
    }
  }
`)

const SetCreditMutation = graphql(/* GraphQL */ `
  mutation MapFamilySetCredit($familyId: UUID!, $credit: String) {
    mapFamilySetCredit(familyId: $familyId, credit: $credit) {
      id
      ...MapOwner_FamilyOwnerFragment
    }
  }
`)

const setAtFormat = dateTimeFormat({ year: 'numeric', month: 'short', day: 'numeric' })

const Section = styled.div`
  display: flex;
  flex-direction: column;
  gap: 8px;
`

const SectionTitle = styled.div`
  ${labelLarge};
  color: var(--theme-on-surface);
`

const SectionLine = styled.div`
  min-height: 40px;

  display: flex;
  flex-wrap: wrap;
  align-items: center;
  column-gap: 4px;

  ${bodyMedium};
  color: var(--theme-on-surface-variant);
  overflow-wrap: anywhere;
`

const SectionValue = styled.span`
  color: var(--theme-on-surface);
`

/** Pushes the button after it to the end of its line. */
const LineSpacer = styled.div`
  flex-grow: 1;
`

const FieldRow = styled.div`
  display: flex;
  align-items: flex-start;
  gap: 8px;

  & > :first-child {
    flex-grow: 1;
  }
`

/** Lines a button up with the dense text field next to it. */
const FieldButton = styled(OutlinedButton)`
  flex-shrink: 0;
  margin-top: 2px;
`

export interface MapOwnerEditDialogProps extends CommonDialogProps {
  familyId: string
}

/**
 * Changes who made a map as staff: its owner, set by username or removed, and the maker's name it's
 * credited to. Each change applies on its own, and the dialog shows the map as it is afterwards.
 */
export function MapOwnerEditDialog({ familyId, onCancel }: MapOwnerEditDialogProps) {
  const dispatch = useAppDispatch()
  const setAtDate = useFormat(setAtFormat)
  const [{ data, error }, refetch] = useQuery({
    query: MapOwnerEditFamilyQuery,
    variables: { id: familyId },
    requestPolicy: 'network-only',
    context: NO_SUSPENSE_CONTEXT,
  })
  const family = data?.mapFamily?.family
  const owner = useFragment(MapOwner_FamilyOwnerFragment, family)
  const [{ fetching: settingOwner }, setOwner] = useMutation(SetOwnerMutation)
  const [{ fetching: settingCredit }, setCredit] = useMutation(SetCreditMutation)
  const [removeOwner, removingOwner] = useRemoveMapOwner()
  const [lookingUp, setLookingUp] = useState(false)
  const [username, setUsername] = useState('')
  // The suggestion the username was filled from, so setting the maker can skip looking it up.
  const [pickedUser, setPickedUser] = useState<SbUser>()
  // The credit field starts out as the map's credit once that loads
  const [creditInput, setCreditInput] = useState<string>()
  const [errorMessage, setErrorMessage] = useState<string>()

  const pending = settingOwner || settingCredit || removingOwner || lookingUp
  const buttons = [<TextButton key='close' label='Close' onClick={onCancel} />]

  if (!family || !owner) {
    return (
      <StyledDialog title='Maker' buttons={buttons} onCancel={onCancel} showCloseButton={true}>
        {error || data ? (
          <LoadErrorRow
            message="Couldn't load this map"
            onRetry={() => refetch({ requestPolicy: 'network-only' })}
          />
        ) : (
          <LoadingDotsArea />
        )}
      </StyledDialog>
    )
  }

  const credit = creditInput ?? owner.credit ?? ''
  const creditTooLong = textLength(credit.trim()) > MAX_CREDIT_LENGTH

  const applyOwner = (userId: SbUserId) => {
    setOwner({ familyId: family.id, userId })
      .then(result => {
        if (result.error) {
          setErrorMessage(`Couldn't set the maker: ${serverErrorText(result.error)}`)
        } else {
          setUsername('')
          setPickedUser(undefined)
        }
      })
      .catch(swallowNonBuiltins)
  }

  const onSetOwner = () => {
    const name = username.trim()
    if (!name) {
      return
    }
    setErrorMessage(undefined)
    if (pickedUser && pickedUser.name === name) {
      applyOwner(pickedUser.id)
      return
    }
    setLookingUp(true)
    dispatch(
      findUserByName(name, {
        onSuccess: user => {
          setLookingUp(false)
          applyOwner(user.id)
        },
        onError: err => {
          setLookingUp(false)
          setErrorMessage(
            isFetchError(err) && err.code === UserErrorCode.NotFound
              ? `No user is named ${name}`
              : `Couldn't look up ${name}: ${err.message}`,
          )
        },
      }),
    )
  }

  const onRemoveOwner = () => {
    setErrorMessage(undefined)
    removeOwner(family.id).catch((err: Error) =>
      setErrorMessage(`Couldn't remove the maker: ${err.message}`),
    )
  }

  const onSaveCredit = () => {
    setErrorMessage(undefined)
    const text = credit.trim()
    setCredit({ familyId: family.id, credit: text || undefined })
      .then(result => {
        if (result.error) {
          setErrorMessage(`Couldn't save the credit: ${serverErrorText(result.error)}`)
        } else {
          setCreditInput(undefined)
        }
      })
      .catch(swallowNonBuiltins)
  }

  return (
    <StyledDialog
      title={`Maker of ${filterColorCodes(family.name)}`}
      buttons={buttons}
      onCancel={onCancel}
      showCloseButton={true}>
      <Layout>
        {errorMessage ? <ErrorText>{errorMessage}</ErrorText> : null}
        <Section>
          <SectionTitle>Maker</SectionTitle>
          <SectionLine>
            {owner.owner ? (
              <>
                <ConnectedUsername userId={owner.owner.id} />
                <span>
                  {owner.ownerKind === MapOwnerKind.Staff ? '· Verified' : '· Claimed'}
                  {owner.ownerSetAt ? ` ${setAtDate.format(new Date(owner.ownerSetAt))}` : ''}
                </span>
                <LineSpacer />
                <TextButton label='Remove maker' disabled={pending} onClick={onRemoveOwner} />
              </>
            ) : (
              <MutedText>No maker</MutedText>
            )}
          </SectionLine>
          <FieldRow>
            <UserSearchField
              label='Username'
              dense={true}
              allowErrors={false}
              value={username}
              disabled={pending}
              onChange={value => {
                setUsername(value)
                setPickedUser(undefined)
              }}
              onPick={user => {
                setUsername(user.name)
                setPickedUser(user)
              }}
              onSubmitTyped={onSetOwner}
            />
            <FieldButton
              label='Set maker'
              disabled={pending || !username.trim()}
              onClick={onSetOwner}
            />
          </FieldRow>
        </Section>
        <Section>
          <SectionTitle>Credit</SectionTitle>
          <SectionLine>
            {owner.credit ? (
              <SectionValue>{owner.credit}</SectionValue>
            ) : (
              <MutedText>No credit</MutedText>
            )}
          </SectionLine>
          <FieldRow>
            <TextField
              label="Maker's name, for a maker with no account"
              dense={true}
              value={credit}
              disabled={pending}
              errorText={
                creditTooLong ? `Keep it under ${MAX_CREDIT_LENGTH} characters.` : undefined
              }
              onChange={e => setCreditInput(e.target.value)}
              onEnterKeyDown={onSaveCredit}
            />
            <FieldButton
              label='Save credit'
              disabled={pending || creditTooLong || credit.trim() === (owner.credit ?? '')}
              onClick={onSaveCredit}
            />
          </FieldRow>
        </Section>
      </Layout>
    </StyledDialog>
  )
}

/**
 * Every file in the viewer's library, newest first. A file's map is selected with what deciding how the file can
 * join another map needs (see {@link planAddFile}).
 */
const AddFileLibraryQuery = graphql(/* GraphQL */ `
  query MapOwnerAddFileLibrary($after: String, $first: Int) {
    currentUser {
      id
      mapLibrary(everyFile: true, sort: NEWEST, after: $after, first: $first) {
        pageInfo {
          hasNextPage
          endCursor
        }
        edges {
          cursor
          node {
            id
            name
            listed
            playerCount
            publishedAt
            publisher {
              id
            }
            family {
              id
              name
              listed
              credit
              current {
                id
              }
              owner {
                id
              }
              files {
                id
              }
              viewerVersionIds
            }
            file {
              id
              width
              height
              ...MapFileImage_FileFragment
            }
          }
        }
      }
    }
  }
`)

/** A file the viewer just uploaded, selected as {@link AddFileLibraryQuery} selects its files. */
const AddFileUploadedQuery = graphql(/* GraphQL */ `
  query MapOwnerAddFileUploaded($id: SbMapId!) {
    map(id: $id) {
      id
      name
      listed
      playerCount
      publishedAt
      publisher {
        id
      }
      family {
        id
        name
        listed
        credit
        current {
          id
        }
        owner {
          id
        }
        files {
          id
        }
        viewerVersionIds
      }
      file {
        id
        width
        height
        ...MapFileImage_FileFragment
      }
    }
  }
`)

/** Which of the map's versions are in the viewer's own maps. */
const AddFileTargetQuery = graphql(/* GraphQL */ `
  query MapOwnerAddFileTarget($id: UUID!) {
    mapFamily(id: $id) {
      family {
        id
        files {
          id
          inLibrary
        }
      }
    }
  }
`)

const AddFileLinkMutation = graphql(/* GraphQL */ `
  mutation MapOwnerAddFileLink($fileId: SbMapId!, $familyId: UUID!) {
    mapFileLink(fileId: $fileId, familyId: $familyId) {
      id
      file {
        id
        family {
          id
          name
        }
      }
      family {
        id
        name
        current {
          id
        }
      }
      previousFamily {
        id
      }
    }
  }
`)

/** How many files of the viewer's library each page of the dialog looks through. */
const LIBRARY_PAGE_SIZE = 100

const publishedFormat = dateTimeFormat({ year: 'numeric', month: 'short', day: 'numeric' })

const UploadRow = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 16px;
`

const HiddenFileInput = styled.input`
  display: none;
`

const FileGroup = styled.div`
  display: flex;
  flex-direction: column;
  gap: 2px;
`

const GroupLabel = styled.div`
  ${labelMedium};
  color: var(--theme-on-surface-variant);
`

const FileRow = styled.div`
  min-height: 48px;
  padding-block: 4px;

  display: flex;
  align-items: center;
  gap: 12px;
`

const FileThumbnail = styled.div`
  width: 40px;
  height: 40px;
  flex-shrink: 0;
  overflow: hidden;

  border-radius: 4px;
  background-color: var(--theme-container-low);
`

const FileName = styled(EllipsizedText)`
  ${titleSmall};
  flex: 1 1 auto;
  min-width: 0;
`

const FileMeta = styled.div`
  ${bodySmall};
  flex-shrink: 0;

  color: var(--theme-on-surface-variant);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
`

const LoadMoreRow = styled.div`
  display: flex;
  justify-content: center;
`

/** A file of the viewer's library, as the dialog lists it. */
export type AddFileData = NonNullable<
  MapOwnerAddFileLibraryQuery['currentUser']
>['mapLibrary']['edges'][number]['node']

function addFileFacts(file: AddFileData): AddFileFacts {
  return {
    listed: file.listed,
    publisherId: file.publisher?.id,
    isOwnVersion: file.family.viewerVersionIds.includes(file.id),
    family: {
      id: file.family.id,
      name: file.family.name,
      fileCount: file.family.files.length,
      listed: file.family.listed,
      ownerId: file.family.owner?.id,
      credited: !!file.family.credit,
    },
  }
}

/** What the add file dialog is doing. */
export type AddFileBusy =
  /** Uploading a file the viewer picked, with the fraction of it sent so far once that's known. */
  | { kind: 'uploading'; progress?: number }
  /** Adding a file to the map: one of the listed files, or (without `fileId`) the uploaded one. */
  | { kind: 'adding'; fileId?: SbMapId }

/** The viewer's library as the dialog has loaded it so far. */
export interface AddFileListing {
  files: ReadonlyArray<AddFileData>
  status: 'loading' | 'failed' | 'loaded'
  /** Set while there are older files to look through. */
  onLoadMore?: () => void
  onRetry: () => void
}

export interface MapOwnerAddFileDialogProps extends CommonDialogProps {
  familyId: string
  mapName: string
  /** Whether the viewer is the map's maker. */
  isMaker: boolean
}

/**
 * Adds a file to a map the viewer can add files to (see {@link AddFileRole}): one they upload, or
 * one from their library. An unlisted file stays that way: publishing it is up to its page, which
 * is shown once it's added.
 */
export function MapOwnerAddFileDialog({
  familyId,
  mapName,
  isMaker,
  onCancel,
  close,
}: MapOwnerAddFileDialogProps) {
  const { t } = useTranslation()
  const selfUser = useSelfUser()
  const canManageMaps = useHasAnyPermission('manageMaps')
  const client = useClient()
  const snackbarController = useSnackbarController()
  const uploadVersion = useUploadMapVersion()
  const addToLibrary = useAddMapToLibrary()
  const [, link] = useMutation(AddFileLinkMutation)
  const [pageCursors, setPageCursors] = useState<Array<string | null>>([null])
  const [busy, setBusy] = useState<AddFileBusy>()
  const [errorMessage, setErrorMessage] = useState<string>()

  let role: AddFileRole = 'uploader'
  if (canManageMaps) {
    role = 'staff'
  } else if (isMaker) {
    role = 'maker'
  }

  const fail = (message: string) => {
    setBusy(undefined)
    setErrorMessage(message)
  }

  const finishAdded = (family: Parameters<typeof urlForMapFile>[0], fileId: SbMapId) => {
    close()
    push(urlForMapFile(family, fileId))
    snackbarController.showSnackbar(
      t('maps.publish.linked', 'Added to {{mapName}}', { mapName: filterColorCodes(mapName) }),
    )
  }

  /** Adds `file` to the map if {@link planAddFile} says it can join. */
  const addFile = async (file: AddFileData): Promise<void> => {
    if (!selfUser) {
      return
    }
    const plan = planAddFile(addFileFacts(file), familyId, selfUser.id, role)
    switch (plan.kind) {
      case 'alreadyHere':
        finishAdded(file.family, file.id)
        return
      case 'unavailable':
        fail(addFileUnavailableText(plan, t))
        return
      case 'move': {
        const result = await link({ fileId: file.id, familyId })
        if (result.error || !result.data) {
          fail(publishErrorText(result.error ? errorCode(result.error) : undefined, t))
          return
        }
        finishAdded(result.data.mapFileLink.family, file.id)
        return
      }
      default:
        plan satisfies never
    }
  }

  const onAdd = (file: AddFileData) => {
    setErrorMessage(undefined)
    setBusy({ kind: 'adding', fileId: file.id })
    addFile(file).catch(() => fail(publishGenericErrorText(t)))
  }

  /** Uploads `picked`, into the viewer's own maps only if the map it's for is there already. */
  const uploadPicked = async (picked: File): Promise<SbMapId> => {
    const { data, error } = await client
      .query(AddFileTargetQuery, { id: familyId }, { requestPolicy: 'network-only' })
      .toPromise()
    if (error) {
      throw error
    }
    return uploadVersion(picked, {
      addToLibrary: !!data?.mapFamily?.family.files.some(f => f.inLibrary),
      onProgress: progress => setBusy({ kind: 'uploading', progress }),
    })
  }

  const onUpload = (picked: File) => {
    setErrorMessage(undefined)
    setBusy({ kind: 'uploading' })
    uploadPicked(picked)
      .then(
        async mapId => {
          setBusy({ kind: 'adding' })
          try {
            const { data } = await client
              .query(AddFileUploadedQuery, { id: mapId }, { requestPolicy: 'network-only' })
              .toPromise()
            if (data?.map) {
              const { listed, family } = data.map
              // A maker can only add someone else's unpublished file by having it in their own maps
              if (role === 'maker' && !listed && !family.viewerVersionIds.includes(mapId)) {
                await addToLibrary(mapId)
              }
              await addFile(data.map)
            } else {
              fail(publishGenericErrorText(t))
            }
          } catch {
            fail(publishGenericErrorText(t))
          }
        },
        (err: unknown) => fail(mapUploadErrorMessage(err)),
      )
      .catch(swallowNonBuiltins)
  }

  return (
    <MapOwnerAddFileFrame mapName={mapName} busy={busy} onCancel={onCancel}>
      {selfUser ? (
        <LibraryPages
          cursors={pageCursors}
          index={0}
          before={[]}
          onLoadMore={endCursor =>
            setPageCursors(prev => (prev.includes(endCursor) ? prev : [...prev, endCursor]))
          }>
          {listing => (
            <MapOwnerAddFileBody
              familyId={familyId}
              viewerId={selfUser.id}
              role={role}
              listing={listing}
              busy={busy}
              errorMessage={errorMessage}
              onUpload={onUpload}
              onAdd={onAdd}
            />
          )}
        </LibraryPages>
      ) : null}
    </MapOwnerAddFileFrame>
  )
}

/**
 * The pages of the viewer's library that the dialog has asked for, from `index` on, each loaded
 * after the ones before it (whose files come in `before`). The last page renders the listing.
 */
function LibraryPages({
  cursors,
  index,
  before,
  onLoadMore,
  children,
}: {
  cursors: ReadonlyArray<string | null>
  index: number
  before: ReadonlyArray<AddFileData>
  onLoadMore: (endCursor: string) => void
  children: (listing: AddFileListing) => React.ReactNode
}) {
  const [{ data, error }, refetch] = useQuery({
    query: AddFileLibraryQuery,
    variables: { after: cursors[index] ?? undefined, first: LIBRARY_PAGE_SIZE },
    requestPolicy: 'cache-and-network',
    context: NO_SUSPENSE_CONTEXT,
  })
  const onRetry = () => refetch({ requestPolicy: 'network-only' })
  const connection = data?.currentUser?.mapLibrary
  if (!connection) {
    return children({ files: before, status: error ? 'failed' : 'loading', onRetry })
  }

  const files = [...before, ...connection.edges.map(e => e.node)]
  if (index < cursors.length - 1) {
    return (
      <LibraryPages cursors={cursors} index={index + 1} before={files} onLoadMore={onLoadMore}>
        {children}
      </LibraryPages>
    )
  }
  const { hasNextPage, endCursor } = connection.pageInfo
  return children({
    files,
    status: 'loaded',
    onLoadMore: hasNextPage && endCursor ? () => onLoadMore(endCursor) : undefined,
    onRetry,
  })
}

/** The add file dialog's frame: its title and its Close button. */
export function MapOwnerAddFileFrame({
  mapName,
  busy,
  onCancel,
  children,
}: {
  mapName: string
  busy?: AddFileBusy
  onCancel: () => void
  children: React.ReactNode
}) {
  const { t } = useTranslation()
  return (
    <AddFileDialog
      title={t('maps.owner.addFileTitle', 'Add a version to {{mapName}}', {
        mapName: filterColorCodes(mapName),
      })}
      buttons={[
        <TextButton
          key='close'
          label={t('common.actions.close', 'Close')}
          disabled={!!busy}
          onClick={onCancel}
        />,
      ]}
      onCancel={onCancel}
      showCloseButton={true}>
      {children}
    </AddFileDialog>
  )
}

export interface MapOwnerAddFileBodyProps {
  familyId: string
  viewerId: SbUserId
  role: AddFileRole
  listing: AddFileListing
  busy?: AddFileBusy
  errorMessage?: string
  /** Uploads a map file the viewer picked and adds it to the map. */
  onUpload: (file: File) => void
  onAdd: (file: AddFileData) => void
}

/**
 * What the add file dialog shows: a button uploading a new file, and the viewer's files that can
 * join the map, the listed ones apart from the unlisted ones.
 */
export function MapOwnerAddFileBody({
  familyId,
  viewerId,
  role,
  listing,
  busy,
  errorMessage,
  onUpload,
  onAdd,
}: MapOwnerAddFileBodyProps) {
  const { t } = useTranslation()
  const fileInputRef = useRef<HTMLInputElement>(null)

  const published: AddFileData[] = []
  const unpublished: AddFileData[] = []
  for (const file of listing.files) {
    const plan = planAddFile(addFileFacts(file), familyId, viewerId, role)
    if (plan.kind === 'move') {
      ;(file.listed ? published : unpublished).push(file)
    }
  }
  const showGroupLabels = published.length > 0 && unpublished.length > 0

  let uploadLabel = t('maps.owner.uploadFile', 'Upload file')
  if (busy?.kind === 'uploading') {
    uploadLabel = uploadStatusText(busy.progress, t)
  } else if (busy?.kind === 'adding' && !busy.fileId) {
    uploadLabel = t('maps.owner.adding', 'Adding…')
  }

  const rowsOf = (files: AddFileData[]) =>
    files.map(file => (
      <AddFileRow
        key={file.id}
        file={file}
        label={
          busy?.kind === 'adding' && busy.fileId === file.id
            ? t('maps.owner.adding', 'Adding…')
            : t('maps.owner.addFile', 'Add')
        }
        disabled={!!busy}
        onAdd={onAdd}
      />
    ))

  return (
    <Layout>
      {errorMessage ? <ErrorText>{errorMessage}</ErrorText> : null}
      <UploadRow>
        <OutlinedButton
          label={uploadLabel}
          iconStart='upload'
          disabled={!!busy}
          onClick={() => fileInputRef.current?.click()}
        />
        <HiddenFileInput
          ref={fileInputRef}
          type='file'
          accept={MAP_FILE_EXTENSIONS.map(e => `.${e}`).join(',')}
          onChange={event => {
            const picked = event.target.files?.[0]
            event.target.value = ''
            if (picked) {
              onUpload(picked)
            }
          }}
        />
      </UploadRow>
      {published.length ? (
        <FileGroup>
          {showGroupLabels ? (
            <GroupLabel>{t('maps.owner.publishedGroup', 'Published')}</GroupLabel>
          ) : null}
          {rowsOf(published)}
        </FileGroup>
      ) : null}
      {unpublished.length ? (
        <FileGroup>
          {showGroupLabels ? (
            <GroupLabel>{t('maps.owner.unpublishedGroup', 'Unlisted')}</GroupLabel>
          ) : null}
          {rowsOf(unpublished)}
        </FileGroup>
      ) : null}
      {listing.status === 'failed' ? (
        <LoadErrorRow
          message={t('maps.owner.filesLoadError', "Couldn't load your maps")}
          onRetry={listing.onRetry}
        />
      ) : null}
      {listing.status === 'loading' ? <LoadingDotsArea /> : null}
      {listing.onLoadMore ? (
        <LoadMoreRow>
          <TextButton
            label={t('maps.owner.lookFurther', 'Show older maps')}
            disabled={!!busy}
            onClick={listing.onLoadMore}
          />
        </LoadMoreRow>
      ) : null}
    </Layout>
  )
}

/** One of the viewer's files: its image, name, size, players and publish date, and a button. */
function AddFileRow({
  file,
  label,
  disabled,
  onAdd,
}: {
  file: AddFileData
  label: string
  disabled: boolean
  onAdd: (file: AddFileData) => void
}) {
  const { t } = useTranslation()
  const publishedDate = useFormat(publishedFormat)
  const fileName = filterColorCodes(file.name)
  const meta = [
    `${file.file.width}×${file.file.height}`,
    t('maps.catalog.players', {
      defaultValue: '{{count}} players',
      defaultValue_one: '{{count}} player',
      count: file.playerCount,
    }),
  ]
  if (file.publishedAt) {
    meta.push(publishedDate.format(new Date(file.publishedAt)))
  }
  return (
    <FileRow>
      <FileThumbnail>
        <MapFileImage file={file.file} name={fileName} size={64} forceAspectRatio={1} />
      </FileThumbnail>
      <FileName text={fileName} />
      <FileMeta>{meta.join(' · ')}</FileMeta>
      <TextButton label={label} disabled={disabled} onClick={() => onAdd(file)} />
    </FileRow>
  )
}
