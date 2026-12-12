import type { TFunction } from 'i18next'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { getErrorStack } from '../../common/errors'
import { GameReplayInfo } from '../../common/games/games'
import { TypedIpcRenderer } from '../../common/ipc'
import { ReplayPlaylist } from '../../common/replays-library'
import { openDialog } from '../dialogs/action-creators'
import { DialogType } from '../dialogs/dialog-type'
import { MaterialIcon } from '../icons/material/material-icon'
import logger from '../logging/logger'
import { Divider } from '../material/menu/divider'
import { MenuItem } from '../material/menu/item'
import { MenuList } from '../material/menu/menu'
import { useAppDispatch } from '../redux-hooks'
import { SaveReplayDestination, saveReplayToLibrary } from '../replays/action-creators'
import { DURATION_LONG } from '../snackbars/snackbar-durations'
import { useSnackbarController } from '../snackbars/snackbar-overlay'
import { recordReplayView } from './action-creators'

const ipcRenderer = new TypedIpcRenderer()

/**
 * Shows a snackbar describing a replay save, with an Undo action when there is something to
 * reverse. The action dismisses the snackbar the moment it is clicked, so it can't be pressed again
 * while (or after) the undo runs; a follow-up snackbar then reports what the undo did.
 */
export function showSaveReplaySnackbar(
  snackbarController: ReturnType<typeof useSnackbarController>,
  t: TFunction,
  {
    message,
    undo,
    undoneMessage,
  }: { message: string; undo?: () => Promise<void>; undoneMessage: string },
) {
  if (!undo) {
    snackbarController.showSnackbar(message, DURATION_LONG)
    return
  }

  const dismissSnackbar = new AbortController()
  let undone = false
  const onUndo = () => {
    if (undone) {
      return
    }
    undone = true
    dismissSnackbar.abort()

    undo()
      .then(() => {
        snackbarController.showSnackbar(undoneMessage)
      })
      .catch(err => {
        logger.error(`Error undoing replay save: ${getErrorStack(err)}`)
        snackbarController.showSnackbar(
          t('gameDetails.saveReplayUndoError', 'There was a problem undoing that'),
        )
      })
  }

  snackbarController.showSnackbar(message, DURATION_LONG, {
    signal: dismissSnackbar.signal,
    action: { label: t('common.actions.undo', 'Undo'), onClick: onUndo },
  })
}

/**
 * Runs `saveReplayToLibrary` for `replayInfo` against a chosen destination and shows a snackbar
 * naming where the replay landed, offering Undo when the save/organize can be sensibly reversed.
 * Shared by the "Save replay" destination menus (the games list context menu and the side panel) so
 * the destination-to-message mapping lives in one place.
 */
export function useSaveReplayWithDestination(
  replayInfo: GameReplayInfo | undefined,
): (destination: SaveReplayDestination) => void {
  const dispatch = useAppDispatch()
  const { t } = useTranslation()
  const snackbarController = useSnackbarController()

  return (destination: SaveReplayDestination) => {
    if (!replayInfo) {
      return
    }

    recordReplayView(replayInfo.gameId, 'download')
    dispatch(
      saveReplayToLibrary(replayInfo, destination, {
        onSuccess: result => {
          showSaveReplaySnackbar(snackbarController, t, {
            message: getSaveReplayMessage(destination, result.alreadySaved, result.organized, t),
            undo: result.undo,
            undoneMessage: getUndoneMessage(destination, result.alreadySaved, t),
          })
        },
        onError: err => {
          logger.error(`Error saving replay: ${getErrorStack(err)}`)
          snackbarController.showSnackbar(
            t('gameDetails.saveReplayError', 'There was a problem saving the replay'),
          )
        },
      }),
    )
  }
}

/**
 * The confirmation shown after a successful Undo. A fresh save's undo deletes the file, so it
 * reads as removal from the library regardless of the picked destination; a flag-only undo (the
 * replay was already in the library) names just the bookmark/playlist that was removed.
 */
export function getUndoneMessage(
  destination: SaveReplayDestination,
  alreadySaved: boolean,
  t: TFunction,
): string {
  if (!alreadySaved) {
    return t('gameDetails.saveReplayUndoneLibrary', 'Replay removed from your library')
  }
  if (destination.kind === 'bookmarks') {
    return t('gameDetails.saveReplayUndoneBookmarks', 'Removed from your bookmarks')
  }
  if (destination.kind === 'playlist') {
    return t('gameDetails.saveReplayUndonePlaylist', {
      defaultValue: 'Removed from {{name}}',
      name: destination.playlistName,
    })
  }
  return t('gameDetails.saveReplayUndoneLibrary', 'Replay removed from your library')
}

export function getSaveReplayMessage(
  destination: SaveReplayDestination,
  alreadySaved: boolean,
  organized: boolean,
  t: TFunction,
): string {
  if (destination.kind === 'library') {
    return alreadySaved
      ? t('gameDetails.saveReplayAlreadySaved', "This game's replay is already in your library")
      : t('gameDetails.saveReplaySuccess', 'Replay saved to your library')
  }

  // The file is always saved (or already was) regardless of whether the destination's flag could
  // be applied, so an organize failure still gets the plain library-save message rather than
  // claiming a bookmark/playlist placement that didn't happen.
  if (!organized) {
    return t('gameDetails.saveReplaySuccess', 'Replay saved to your library')
  }

  if (destination.kind === 'bookmarks') {
    return alreadySaved
      ? t('gameDetails.saveReplayAddedToBookmarks', 'Added to your bookmarks')
      : t('gameDetails.saveReplaySavedToBookmarks', 'Saved to your bookmarks')
  }

  return alreadySaved
    ? t('gameDetails.saveReplayAddedToPlaylist', {
        defaultValue: 'Added to {{name}}',
        name: destination.playlistName,
      })
    : t('gameDetails.saveReplaySavedToPlaylist', {
        defaultValue: 'Saved to {{name}}',
        name: destination.playlistName,
      })
}

/**
 * The "Save replay" destination menu: plain library save, bookmark it, file it into an existing
 * playlist, or create a new one. Electron-only (like every caller that renders it), since saving
 * into the local replay library is a desktop-app concept.
 */
export function SaveReplayMenuContent({
  replayInfo,
  onDismiss,
}: {
  replayInfo: GameReplayInfo
  onDismiss: () => void
}) {
  const { t } = useTranslation()
  const dispatch = useAppDispatch()
  const saveWithDestination = useSaveReplayWithDestination(replayInfo)
  const [playlists, setPlaylists] = useState<ReplayPlaylist[]>([])

  useEffect(() => {
    let canceled = false
    ipcRenderer
      .invoke('replayLibraryListPlaylists')
      ?.then(result => {
        if (!canceled) {
          setPlaylists(result)
        }
      })
      .catch(err => {
        logger.error(`Error listing playlists: ${getErrorStack(err)}`)
      })

    return () => {
      canceled = true
    }
  }, [])

  const runSave = (destination: SaveReplayDestination) => {
    onDismiss()
    saveWithDestination(destination)
  }

  return (
    <MenuList dense={true}>
      <MenuItem
        icon={<MaterialIcon icon='movie' />}
        text={t('gameDetails.saveReplayMenuLibrary', 'Library')}
        onClick={() => runSave({ kind: 'library' })}
      />
      <MenuItem
        icon={<MaterialIcon icon='bookmark' />}
        text={t('gameDetails.saveReplayMenuBookmarks', 'Bookmarks')}
        onClick={() => runSave({ kind: 'bookmarks' })}
      />
      <Divider $dense={true} />
      {playlists.map(p => (
        <MenuItem
          key={p.id}
          icon={<MaterialIcon icon='queue_music' />}
          text={p.name}
          onClick={() => runSave({ kind: 'playlist', playlistId: p.id, playlistName: p.name })}
        />
      ))}
      <MenuItem
        icon={<MaterialIcon icon='add' />}
        text={t('replays.library.newPlaylistMenu', 'New playlist…')}
        onClick={() => {
          onDismiss()
          dispatch(
            openDialog({
              type: DialogType.CreatePlaylist,
              initData: {
                onCreated: (id, name) =>
                  saveWithDestination({ kind: 'playlist', playlistId: id, playlistName: name }),
              },
            }),
          )
        }}
      />
    </MenuList>
  )
}
