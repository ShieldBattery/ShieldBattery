import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { getErrorStack } from '../../common/errors'
import { GameReplayInfo } from '../../common/games/games'
import { TypedIpcRenderer } from '../../common/ipc'
import { ReplayPlaylist } from '../../common/replays-library'
import { openDialog } from '../dialogs/action-creators'
import { CommonDialogProps } from '../dialogs/common-dialog-props'
import { DialogType } from '../dialogs/dialog-type'
import { MaterialIcon } from '../icons/material/material-icon'
import logger from '../logging/logger'
import { FilledButton, OutlinedButton } from '../material/button'
import { CheckBox } from '../material/check-box'
import { Dialog, DialogButtonRow } from '../material/dialog'
import { Tooltip } from '../material/tooltip'
import { LoadingDotsArea } from '../progress/dots'
import { useAppDispatch } from '../redux-hooks'
import {
  SaveReplayDestination,
  SaveReplayResult,
  saveReplayToLibrary,
} from '../replays/action-creators'
import { useSnackbarController } from '../snackbars/snackbar-overlay'
import { bodyLarge, singleLine } from '../styles/typography'
import { recordReplayView } from './action-creators'
import {
  diffSaveReplayPlacement,
  hasSaveReplayChanges,
  invertSaveReplayDiff,
  SaveReplayDiff,
  SaveReplayPlacement,
  startingSaveReplayPlacement,
} from './save-replay-diff'
import { getSaveReplayMessage, getUndoneMessage, showSaveReplaySnackbar } from './save-replay-menu'

const ipcRenderer = new TypedIpcRenderer()

const StyledDialog = styled(Dialog)`
  max-width: 480px;
`

const Rows = styled.div`
  display: flex;
  flex-direction: column;
`

const RowDivider = styled.div`
  height: 1px;
  margin: 8px 0;
  background-color: var(--theme-outline-variant);
`

/** A destination's icon and name with its box at the far end; the whole row toggles the box. */
const DestinationRow = styled.div<{ $disabled?: boolean }>`
  ${bodyLarge};

  min-height: 48px;

  display: flex;
  align-items: center;
  gap: 16px;

  cursor: ${props => (props.$disabled ? 'default' : 'pointer')};
`

const DestinationNameTooltip = styled(Tooltip)`
  flex: 1 1 0;
  min-width: 0;
`

const DestinationName = styled.span`
  ${singleLine};

  display: block;
  min-width: 0;
`

const DestinationIcon = styled(MaterialIcon)`
  flex-shrink: 0;
  color: var(--theme-on-surface-variant);
`

/** The box alone: the row around it is what people click. */
const DestinationBox = styled(CheckBox)`
  align-self: center;
  flex-shrink: 0;

  padding: 0;
`

const NewPlaylistButton = styled.button`
  ${bodyLarge};

  width: 100%;
  height: 48px;
  padding: 0;

  display: flex;
  align-items: center;
  gap: 16px;

  background: none;
  border: none;
  border-radius: 4px;
  color: var(--theme-on-surface);
  cursor: pointer;
  text-align: left;

  &:hover {
    background-color: rgb(from var(--theme-on-surface) r g b / 0.08);
  }
`

const ErrorText = styled.div`
  ${bodyLarge};
  color: var(--theme-error);
`

interface LoadedPlacement {
  replayId: number | undefined
  initial: SaveReplayPlacement
  playlists: ReplayPlaylist[]
}

/** Looks up where the game's replay currently is in the local replay library. */
async function loadPlacement(gameId: string): Promise<LoadedPlacement> {
  const [replayId, playlists] = await Promise.all([
    ipcRenderer.invoke('replayLibraryFindByGameId', gameId),
    ipcRenderer.invoke('replayLibraryListPlaylists'),
  ])
  if (replayId === undefined) {
    return {
      replayId,
      initial: { inLibrary: false, bookmarked: false, playlistIds: new Set() },
      playlists: playlists ?? [],
    }
  }

  const [playlistsForReplay, bookmarkedReplays] = await Promise.all([
    ipcRenderer.invoke('replayLibraryGetPlaylistsForReplay', replayId),
    ipcRenderer.invoke('replayLibraryQuery', { bookmarked: true }),
  ])
  return {
    replayId,
    initial: {
      inLibrary: true,
      bookmarked: bookmarkedReplays?.entries.some(e => e.id === replayId) ?? false,
      playlistIds: new Set((playlistsForReplay ?? []).map(p => p.id)),
    },
    playlists: playlists ?? [],
  }
}

function saveToDestination(
  dispatch: ReturnType<typeof useAppDispatch>,
  replayInfo: GameReplayInfo,
  destination: SaveReplayDestination,
): Promise<SaveReplayResult> {
  return new Promise((resolve, reject) => {
    dispatch(saveReplayToLibrary(replayInfo, destination, { onSuccess: resolve, onError: reject }))
  })
}

/** Applies the bookmark and playlist changes in `diff` to a replay that is in the library. */
async function applyPlacementChange(diff: SaveReplayDiff, replayId: number) {
  if (diff.addBookmark) {
    await ipcRenderer.invoke('replayLibrarySetBookmarked', [replayId], true)
  }
  if (diff.removeBookmark) {
    await ipcRenderer.invoke('replayLibrarySetBookmarked', [replayId], false)
  }
  for (const playlistId of diff.addPlaylistIds) {
    await ipcRenderer.invoke('replayLibraryAddToPlaylist', playlistId, [replayId])
  }
  for (const playlistId of diff.removePlaylistIds) {
    await ipcRenderer.invoke('replayLibraryRemoveFromPlaylist', playlistId, [replayId])
  }
}

function DestinationItem({
  icon,
  name,
  checked,
  disabled,
  onToggle,
}: {
  icon: string
  name: string
  checked: boolean
  disabled: boolean
  onToggle: (checked: boolean) => void
}) {
  return (
    <DestinationRow
      $disabled={disabled}
      onClick={event => {
        // A click on the box itself reaches `onChange`; this handles the rest of the row.
        if (!disabled && !(event.target instanceof HTMLInputElement)) {
          onToggle(!checked)
        }
      }}>
      <DestinationIcon icon={icon} />
      <DestinationNameTooltip text={name} position='top'>
        <DestinationName>{name}</DestinationName>
      </DestinationNameTooltip>
      <DestinationBox
        checked={checked}
        disabled={disabled}
        onChange={event => onToggle(event.target.checked)}
        inputProps={{ 'aria-label': name }}
      />
    </DestinationRow>
  )
}

export interface SaveReplayDialogProps extends CommonDialogProps {
  replayInfo: GameReplayInfo
}

/**
 * Lets the viewer pick every place in their local replay library a game's replay should be, and
 * applies the difference from where it is now: it saves the replay where it was missing and
 * removes it from the bookmarks and playlists that were unchecked.
 */
export function SaveReplayDialog({ replayInfo, onCancel, close }: SaveReplayDialogProps) {
  const { t } = useTranslation()
  const dispatch = useAppDispatch()
  const snackbarController = useSnackbarController()
  const [loaded, setLoaded] = useState<LoadedPlacement>()
  const [loadFailed, setLoadFailed] = useState(false)
  const [playlists, setPlaylists] = useState<ReplayPlaylist[]>([])
  const [next, setNext] = useState<SaveReplayPlacement>()
  const [saving, setSaving] = useState(false)

  const applyLoaded = (result: LoadedPlacement) => {
    setLoaded(result)
    setPlaylists(result.playlists)
    setNext(startingSaveReplayPlacement(result.initial))
  }

  useEffect(() => {
    let canceled = false
    loadPlacement(replayInfo.gameId)
      .then(result => {
        if (!canceled) {
          applyLoaded(result)
        }
      })
      .catch(err => {
        logger.error(`Error loading the replay's library placement: ${getErrorStack(err)}`)
        if (!canceled) {
          setLoadFailed(true)
        }
      })

    return () => {
      canceled = true
    }
  }, [replayInfo.gameId])

  const diff = loaded && next ? diffSaveReplayPlacement(loaded.initial, next) : undefined
  const canSave = !!diff && hasSaveReplayChanges(diff) && !saving

  const getDestinations = (applied: SaveReplayDiff): SaveReplayDestination[] => {
    const destinations: SaveReplayDestination[] = []
    if (applied.addBookmark) {
      destinations.push({ kind: 'bookmarks' })
    }
    for (const playlistId of applied.addPlaylistIds) {
      const playlist = playlists.find(p => p.id === playlistId)
      if (playlist) {
        destinations.push({ kind: 'playlist', playlistId, playlistName: playlist.name })
      }
    }
    return destinations
  }

  const applyDiff = async (applied: SaveReplayDiff, replayId: number | undefined) => {
    const destinations = getDestinations(applied)

    if (replayId !== undefined) {
      // The file is already in the library, so every change is a flag on the existing replay.
      if (destinations.length > 0) {
        recordReplayView(replayInfo.gameId, 'download')
      }
      await applyPlacementChange(applied, replayId)

      const single =
        destinations.length === 1 &&
        applied.removePlaylistIds.length === 0 &&
        !applied.removeBookmark
      showSaveReplaySnackbar(snackbarController, t, {
        message: single
          ? getSaveReplayMessage(destinations[0], true, true, t)
          : t('gameDetails.saveReplayUpdated', 'Replay updated'),
        undo: () => applyPlacementChange(invertSaveReplayDiff(applied), replayId),
        undoneMessage: single
          ? getUndoneMessage(destinations[0], true, t)
          : t('gameDetails.saveReplayUndoneChanges', 'Changes undone'),
      })
      return
    }

    if (destinations.length === 0) {
      destinations.push({ kind: 'library' })
    }
    recordReplayView(replayInfo.gameId, 'download')
    // Saving one at a time: the first save puts the file in the library, and the rest file the
    // replay that is then there.
    const results: SaveReplayResult[] = []
    for (const destination of destinations) {
      results.push(await saveToDestination(dispatch, replayInfo, destination))
    }

    if (results.length === 1) {
      const [result] = results
      showSaveReplaySnackbar(snackbarController, t, {
        message: getSaveReplayMessage(result.destination, result.alreadySaved, result.organized, t),
        undo: result.undo,
        undoneMessage: getUndoneMessage(result.destination, result.alreadySaved, t),
      })
      return
    }

    // Reversed, so a file saved by the first result is only deleted after the flags on it are gone.
    const undos = results.flatMap(r => (r.undo ? [r.undo] : [])).reverse()
    showSaveReplaySnackbar(snackbarController, t, {
      message: t('gameDetails.saveReplaySuccess', 'Replay saved to your library'),
      undo:
        undos.length > 0
          ? async () => {
              for (const undo of undos) {
                await undo()
              }
            }
          : undefined,
      undoneMessage: t('gameDetails.saveReplayUndoneLibrary', 'Replay removed from your library'),
    })
  }

  const onSave = () => {
    if (!loaded || !diff || !canSave) {
      return
    }

    setSaving(true)
    applyDiff(diff, loaded.replayId)
      .then(close)
      .catch(err => {
        logger.error(`Error saving replay: ${getErrorStack(err)}`)
        snackbarController.showSnackbar(
          t('gameDetails.saveReplayError', 'There was a problem saving the replay'),
        )
        // Some of the changes may have landed before the failure, so show where the replay is now.
        loadPlacement(replayInfo.gameId)
          .then(applyLoaded)
          .catch(loadErr => {
            logger.error(`Error reloading the replay's placement: ${getErrorStack(loadErr)}`)
            setLoadFailed(true)
          })
          .finally(() => setSaving(false))
      })
  }

  const buttons = [
    <DialogButtonRow key='buttons'>
      <OutlinedButton
        label={t('common.actions.cancel', 'Cancel')}
        onClick={onCancel}
        disabled={saving}
      />
      <FilledButton label={t('common.actions.save', 'Save')} onClick={onSave} disabled={!canSave} />
    </DialogButtonRow>,
  ]

  let content: React.ReactNode
  if (loadFailed) {
    content = (
      <ErrorText>
        {t('gameDetails.saveReplayLoadError', "Couldn't read your replay library")}
      </ErrorText>
    )
  } else if (!loaded || !next) {
    content = <LoadingDotsArea />
  } else {
    // Anything saved into a destination is saved into the library, so the Library box can't be
    // cleared while another destination is checked or the replay is already there.
    const inLibraryAnyway = next.bookmarked || next.playlistIds.size > 0
    const toggleDestination = (update: (placement: SaveReplayPlacement) => SaveReplayPlacement) =>
      setNext(current => (current ? update(current) : current))

    const libraryChecked = next.inLibrary || inLibraryAnyway
    const libraryLocked = saving || loaded.initial.inLibrary || inLibraryAnyway

    content = (
      <Rows>
        <DestinationItem
          icon='movie'
          name={t('gameDetails.saveReplayMenuLibrary', 'Library')}
          checked={libraryChecked}
          disabled={libraryLocked}
          onToggle={checked => toggleDestination(p => ({ ...p, inLibrary: checked }))}
        />
        <DestinationItem
          icon='bookmark'
          name={t('gameDetails.saveReplayMenuBookmarks', 'Bookmarks')}
          checked={next.bookmarked}
          disabled={saving}
          onToggle={checked => toggleDestination(p => ({ ...p, bookmarked: checked }))}
        />
        <RowDivider />
        {playlists.map(playlist => (
          <DestinationItem
            key={playlist.id}
            icon='queue_music'
            name={playlist.name}
            checked={next.playlistIds.has(playlist.id)}
            disabled={saving}
            onToggle={checked =>
              toggleDestination(p => {
                const playlistIds = new Set(p.playlistIds)
                if (checked) {
                  playlistIds.add(playlist.id)
                } else {
                  playlistIds.delete(playlist.id)
                }
                return { ...p, playlistIds }
              })
            }
          />
        ))}
        <NewPlaylistButton
          type='button'
          disabled={saving}
          onClick={() =>
            dispatch(
              openDialog({
                type: DialogType.CreatePlaylist,
                initData: {
                  onCreated: (id, name) => {
                    setPlaylists(current => [...current, { id, name, count: 0 }])
                    toggleDestination(p => ({ ...p, playlistIds: new Set(p.playlistIds).add(id) }))
                  },
                },
              }),
            )
          }>
          <DestinationIcon icon='add' />
          {t('replays.library.newPlaylistMenu', 'New playlist…')}
        </NewPlaylistButton>
      </Rows>
    )
  }

  return (
    <StyledDialog
      title={t('gameDetails.saveReplayDialogTitle', 'Save replay')}
      buttons={buttons}
      onCancel={onCancel}>
      {content}
    </StyledDialog>
  )
}
