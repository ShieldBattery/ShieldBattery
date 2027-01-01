import { TFunction } from 'i18next'
import * as React from 'react'
import { useEffect, useEffectEvent, useState } from 'react'
import { useTranslation } from 'react-i18next'
import styled from 'styled-components'
import swallowNonBuiltins from '../../common/async/swallow-non-builtins'
import { TypedIpcRenderer } from '../../common/ipc'
import { filterColorCodes } from '../../common/maps'
import { ReplayLibraryEntry, ReplayPlaylist } from '../../common/replays-library'
import { SbUserId } from '../../common/users/sb-user-id'
import { openDialog } from '../dialogs/action-creators'
import { DialogType } from '../dialogs/dialog-type'
import { getGameResultsUrl } from '../games/action-creators'
import {
  GameSidePanel,
  GameSidePanelActions,
  GameSidePanelChipsRow,
  GameSidePanelEmpty,
  GameSidePanelOverflow,
  GameSidePanelPrimaryAction,
  GameSidePanelRelativeTime,
  GameSidePanelSection,
  GameSidePanelTitle,
} from '../games/game-side-panel'
import { PlayerTeamsDisplay } from '../games/player-teams-display'
import { MaterialIcon } from '../icons/material/material-icon'
import Logo from '../logos/logo-no-bg.svg?react'
import { IconButton } from '../material/button'
import { Divider } from '../material/menu/divider'
import { DestructiveMenuItem, MenuItem } from '../material/menu/item'
import { MenuList } from '../material/menu/menu'
import { Tooltip } from '../material/tooltip'
import { push } from '../navigation/routing'
import { useAppDispatch, useAppSelector } from '../redux-hooks'
import { bodyMedium, labelMedium } from '../styles/typography'
import { getBatchUserInfo } from '../users/action-creators'
import { areUserEntriesEqual, useUserEntriesSelector } from '../users/user-entries'
import { useIsSbGameMissing, useSbGameMap } from './replay-hooks'
import {
  getGameRecordUserIds,
  getReplayDisplayTeams,
  playersToDisplayTeams,
  shouldShowTeamLabels,
} from './replay-library-helpers'
import { useWantedReplayResults } from './replay-results'

const ipcRenderer = new TypedIpcRenderer()

const SbSourceLogo = styled(Logo)`
  width: 16px;
  height: 16px;
`

const SourceBadgeSb = styled.div`
  ${labelMedium};

  display: flex;
  align-items: center;
  gap: 4px;

  padding: 2px 8px;

  border-radius: 6px;
  border: 1px solid var(--theme-outline);
  color: var(--theme-on-surface-variant);
`

const SourceBadgeBnet = styled.div`
  ${labelMedium};

  padding: 2px 8px;

  border-radius: 6px;
  border: 1px solid var(--theme-outline);
  color: var(--theme-on-surface-variant);
  text-transform: uppercase;
`

const ErrorNote = styled.div`
  ${bodyMedium};
  color: var(--theme-on-surface-variant);
`

const UnknownWinnerNote = styled.div`
  ${bodyMedium};
  color: var(--theme-on-surface-variant);
`

const BookmarkButton = styled(IconButton)<{ $bookmarked: boolean }>`
  color: ${props => (props.$bookmarked ? 'var(--theme-amber)' : 'var(--theme-on-surface-variant)')};
`

const SectionOverline = styled.div`
  ${labelMedium};
  color: var(--theme-on-surface-variant);
`

const PlaylistChipsRow = styled.div`
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
`

const PlaylistChip = styled.div`
  ${labelMedium};

  padding: 2px 8px;

  border-radius: 6px;
  border: 1px solid var(--theme-outline);
  color: var(--theme-on-surface-variant);
`

/**
 * Builds the "more actions" menu items shared between the inspector's overflow menu and the
 * library's row context menu: add/remove-from-playlist, an optional reorder pair, view-game-page,
 * show-in-explorer, and move-to-recycle-bin. Watch/Bookmark aren't included here since each caller
 * surfaces those differently (dedicated buttons in the inspector, leading menu items in the
 * context menu).
 *
 * Returns a flat array of keyed `MenuItem` elements (rather than a component rendering a
 * fragment) so that spreading it directly into a `<MenuList>`'s children keeps every item a
 * direct child: `MenuList` only clones `dense`/focus state onto, and lets arrow-key navigation
 * reach, its direct `MenuItem` children.
 */
export function getReplayActionMenuItems({
  entry,
  inPlaylistView,
  closeMenu,
  onOpenAddToPlaylist,
  onRemoveFromPlaylist,
  onReveal,
  onMoveToRecycleBin,
  reorder,
  sbGameMissing,
  t,
}: {
  entry: ReplayLibraryEntry
  inPlaylistView: boolean
  closeMenu: () => void
  onOpenAddToPlaylist: (event: React.MouseEvent | KeyboardEvent) => void
  onRemoveFromPlaylist: () => void
  onReveal: (entry: ReplayLibraryEntry) => void
  onMoveToRecycleBin: (entry: ReplayLibraryEntry) => void
  /** Present only when Move up/Move down should be offered (the inspector, in manual order). */
  reorder?: {
    canMoveUp: boolean
    canMoveDown: boolean
    onMoveUp: () => void
    onMoveDown: () => void
  }
  /**
   * True when the server has no record of the replay's game (see `useIsSbGameMissing`), so there's
   * no game page to open.
   */
  sbGameMissing: boolean
  t: TFunction
}): React.ReactNode[] {
  const items: React.ReactNode[] = [
    <MenuItem
      key='add-to-playlist'
      icon={<MaterialIcon icon='playlist_add' />}
      text={t('replays.library.addToPlaylist', 'Add to playlist…')}
      onClick={event => {
        closeMenu()
        onOpenAddToPlaylist(event)
      }}
    />,
  ]

  if (inPlaylistView) {
    items.push(
      <MenuItem
        key='remove-from-playlist'
        icon={<MaterialIcon icon='playlist_remove' />}
        text={t('replays.library.removeFromPlaylist', 'Remove from playlist')}
        onClick={() => {
          closeMenu()
          onRemoveFromPlaylist()
        }}
      />,
    )
  }

  if (reorder) {
    items.push(
      <MenuItem
        key='move-up'
        icon={<MaterialIcon icon='arrow_upward' />}
        text={t('replays.library.moveUp', 'Move up')}
        disabled={!reorder.canMoveUp}
        onClick={() => {
          closeMenu()
          reorder.onMoveUp()
        }}
      />,
      <MenuItem
        key='move-down'
        icon={<MaterialIcon icon='arrow_downward' />}
        text={t('replays.library.moveDown', 'Move down')}
        disabled={!reorder.canMoveDown}
        onClick={() => {
          closeMenu()
          reorder.onMoveDown()
        }}
      />,
    )
  }

  if (entry.sbGameId && !entry.parseError && !sbGameMissing) {
    items.push(
      <MenuItem
        key='view-game-page'
        icon={<MaterialIcon icon='open_in_new' />}
        text={t('replays.library.viewGamePage', 'View game page')}
        onClick={() => {
          closeMenu()
          push(getGameResultsUrl(entry.sbGameId!))
        }}
      />,
    )
  }

  items.push(
    <MenuItem
      key='show-in-explorer'
      icon={<MaterialIcon icon='folder_open' />}
      text={t('replays.library.showInExplorer', 'Show in Explorer')}
      onClick={() => {
        closeMenu()
        onReveal(entry)
      }}
    />,
  )

  items.push(
    <Divider key='move-to-recycle-bin-divider' $dense={true} />,
    <DestructiveMenuItem
      key='move-to-recycle-bin'
      icon={<MaterialIcon icon='delete' />}
      text={t('replays.library.moveToRecycleBin', 'Move to Recycle Bin')}
      onClick={() => {
        closeMenu()
        onMoveToRecycleBin(entry)
      }}
    />,
  )

  return items
}

/**
 * Builds the playlist-picker menu items shared between the inspector's and the library's "Add to
 * playlist" submenu: one item per existing playlist, plus a trailing "New playlist…" item that
 * opens the create-playlist dialog.
 *
 * Returns a flat array of keyed `MenuItem` elements (rather than a component rendering a
 * fragment) so that spreading it directly into a `<MenuList>`'s children keeps every item a
 * direct child: `MenuList` only clones `dense`/focus state onto, and lets arrow-key navigation
 * reach, its direct `MenuItem` children.
 */
export function getAddToPlaylistMenuItems({
  playlists,
  closeMenu,
  onAddToPlaylist,
  t,
  dispatch,
}: {
  playlists: ReadonlyArray<ReplayPlaylist>
  closeMenu: () => void
  onAddToPlaylist: (playlistId: number, playlistName: string) => void
  t: TFunction
  dispatch: ReturnType<typeof useAppDispatch>
}): React.ReactNode[] {
  return [
    ...playlists.map(p => (
      <MenuItem
        key={p.id}
        icon={<MaterialIcon icon='queue_music' />}
        text={p.name}
        onClick={() => {
          closeMenu()
          onAddToPlaylist(p.id, p.name)
        }}
      />
    )),
    <MenuItem
      key='new-playlist'
      icon={<MaterialIcon icon='add' />}
      text={t('replays.library.newPlaylistMenu', 'New playlist…')}
      onClick={() => {
        closeMenu()
        dispatch(
          openDialog({
            type: DialogType.CreatePlaylist,
            initData: {
              onCreated: (id, name) => onAddToPlaylist(id, name),
            },
          }),
        )
      }}
    />,
  ]
}

export interface ReplayInspectorProps {
  entry: ReplayLibraryEntry | undefined
  /** When true, hides who won. */
  spoilerFree: boolean
  /** True when the list is day-grouped, so the panel's top should align with the first row. */
  alignWithFirstRow: boolean
  playlists: ReadonlyArray<ReplayPlaylist>
  /** Bumped whenever the replay index changes, so this entry's playlist membership stays fresh. */
  changeToken: number
  /** True when the library is currently scoped to a single playlist. */
  inPlaylistView: boolean
  /** True when the playlist view is showing its manual order, enabling Move up/Move down. */
  canReorder: boolean
  canMoveUp: boolean
  canMoveDown: boolean
  onWatch: (entry: ReplayLibraryEntry) => void
  onReveal: (entry: ReplayLibraryEntry) => void
  onToggleBookmark: (entry: ReplayLibraryEntry) => void
  onAddToPlaylist: (playlistId: number, playlistName: string, entry: ReplayLibraryEntry) => void
  onRemoveFromPlaylist: () => void
  onMoveToRecycleBin: (entry: ReplayLibraryEntry) => void
  onMoveUp: () => void
  onMoveDown: () => void
}

export function ReplayInspector({
  entry,
  spoilerFree,
  alignWithFirstRow,
  playlists,
  changeToken,
  inPlaylistView,
  canReorder,
  canMoveUp,
  canMoveDown,
  onWatch,
  onReveal,
  onToggleBookmark,
  onAddToPlaylist,
  onRemoveFromPlaylist,
  onMoveToRecycleBin,
  onMoveUp,
  onMoveDown,
}: ReplayInspectorProps) {
  const { t } = useTranslation()
  const dispatch = useAppDispatch()
  const computerLabel = t('game.playerName.computer', 'Computer')
  const { map, status: mapStatus } = useSbGameMap(entry?.sbGameId)
  const sbGameMissing = useIsSbGameMissing(entry?.sbGameId)
  useWantedReplayResults(entry, !spoilerFree)
  const game = useAppSelector(s => (entry?.sbGameId ? s.games.byId.get(entry.sbGameId) : undefined))

  const entryId = entry?.id
  // Tagged with the entry id it was fetched for, so a stale response (or a fetch that hasn't
  // resolved yet after switching entries) never shows another entry's membership.
  const [entryPlaylists, setEntryPlaylists] = useState<{
    forId: number
    list: ReadonlyArray<{ id: number; name: string }>
  }>()

  useEffect(() => {
    if (entryId === undefined) {
      return () => {}
    }

    let canceled = false
    ipcRenderer
      .invoke('replayLibraryGetPlaylistsForReplay', entryId)
      ?.then(result => {
        if (!canceled && result) {
          setEntryPlaylists({ forId: entryId, list: result })
        }
      })
      .catch(swallowNonBuiltins)

    return () => {
      canceled = true
    }
  }, [entryId, changeToken])

  // A replay's user ids are only trusted once this server's record of its game confirms them, so a
  // replay from another server shows its in-replay names rather than whoever holds those ids here.
  const gameUserIds = getGameRecordUserIds(game)
  const playerUserIds =
    entry && !entry.parseError
      ? entry.players
          .map(p => p.sbUserId)
          .filter((id): id is SbUserId => id !== undefined && gameUserIds.has(id))
      : undefined
  const playerUserEntries = useAppSelector(
    useUserEntriesSelector(playerUserIds),
    areUserEntriesEqual,
  )

  const dispatchPlayerUserInfo = useEffectEvent(() => {
    for (const userId of playerUserIds ?? []) {
      dispatch(getBatchUserInfo(userId))
    }
  })

  useEffect(() => {
    dispatchPlayerUserInfo()
  }, [entryId, game])

  if (!entry) {
    return (
      <GameSidePanelEmpty alignWithFirstRow={alignWithFirstRow}>
        {t('replays.library.inspector.empty', 'Select a replay to see its details')}
      </GameSidePanelEmpty>
    )
  }

  const layout = entry.parseError ? undefined : getReplayDisplayTeams(entry.players)
  // Only confirmed ids the store has resolved render as connected usernames; the rest keep the raw
  // in-replay name (see `playersToDisplayTeams`).
  const linkedUserIds = new Set(
    playerUserEntries.filter(([, name]) => name !== undefined).map(([id]) => id),
  )
  const teamLabels =
    layout && shouldShowTeamLabels(layout)
      ? layout.teams.map((_, i) =>
          t('game.teamName.number', { defaultValue: 'Team {{teamNumber}}', teamNumber: i + 1 }),
        )
      : undefined

  const chips = (
    <GameSidePanelChipsRow>
      {entry.sbGameId ? (
        <Tooltip text={t('replays.library.sourceTooltipSb', 'Played on ShieldBattery')}>
          <SourceBadgeSb>
            <SbSourceLogo />
            {t('replays.library.sourceTagSb', 'SB')}
          </SourceBadgeSb>
        </Tooltip>
      ) : (
        <Tooltip text={t('replays.library.sourceTooltipBnet', 'Played on Battle.net')}>
          <SourceBadgeBnet>{t('replays.library.sourceTagBnet', 'B.NET')}</SourceBadgeBnet>
        </Tooltip>
      )}
    </GameSidePanelChipsRow>
  )

  // An unreadable replay's source and timestamp are unknown (only path/fileName/fileSize are
  // meaningful then), so it gets no meta row at all.
  const headerMeta = entry.parseError ? undefined : (
    <>
      {chips}
      <GameSidePanelRelativeTime timestampMs={entry.gameTime} />
    </>
  )

  const bookmarked = entry.bookmarkedAt !== undefined
  const playlistsForEntry =
    entryPlaylists && entryPlaylists.forId === entry.id ? entryPlaylists.list : []

  const actions = (
    <GameSidePanelActions>
      <GameSidePanelPrimaryAction
        label={t('replays.library.watchReplay', 'Watch replay')}
        iconStart='play_arrow'
        onClick={() => onWatch(entry)}
      />
      {/* Bookmarking keeps a button of its own rather than folding into the menu: it's a toggle
          whose amber fill is its label, and the library's rows carry the identical control. */}
      <BookmarkButton
        $bookmarked={bookmarked}
        icon={<MaterialIcon icon='bookmark' filled={bookmarked} />}
        title={
          bookmarked
            ? t('replays.library.removeBookmark', 'Remove bookmark')
            : t('replays.library.bookmark', 'Bookmark')
        }
        onClick={() => onToggleBookmark(entry)}
      />
      <GameSidePanelOverflow
        renderItems={({ closeMenu, openSubmenu }) =>
          getReplayActionMenuItems({
            entry,
            inPlaylistView,
            closeMenu,
            onOpenAddToPlaylist: openSubmenu,
            onRemoveFromPlaylist,
            onReveal,
            onMoveToRecycleBin,
            reorder:
              inPlaylistView && canReorder
                ? { canMoveUp, canMoveDown, onMoveUp, onMoveDown }
                : undefined,
            sbGameMissing,
            t,
          })
        }
        renderSubmenu={({ closeSubmenu }) => (
          <MenuList dense={true}>
            {getAddToPlaylistMenuItems({
              playlists,
              closeMenu: closeSubmenu,
              onAddToPlaylist: (playlistId, playlistName) =>
                onAddToPlaylist(playlistId, playlistName, entry),
              t,
              dispatch,
            })}
          </MenuList>
        )}
      />
    </GameSidePanelActions>
  )

  return (
    <GameSidePanel
      map={map}
      isMapLoading={mapStatus === 'loading'}
      headerMeta={headerMeta}
      alignWithFirstRow={alignWithFirstRow}>
      {entry.parseError ? (
        <>
          {/*
            No source badge: an unreadable replay's source is genuinely unknown (we couldn't read
            the embedded SB section), so the SB/B.NET distinction can't be made here.
          */}
          <GameSidePanelTitle>{entry.fileName}</GameSidePanelTitle>
          <ErrorNote>
            {t('replays.library.inspector.parseError', 'This replay could not be read.')}
          </ErrorNote>
        </>
      ) : (
        <>
          {/*
            The map thumbnail renders its own name label, so a title here would duplicate it once
            loaded. Show the name as text only when there's genuinely no thumbnail coming (no
            linked map) — not while it's still loading, which would otherwise shift the header's
            height when the title is dropped on load.
          */}
          {mapStatus === 'unavailable' ? (
            <GameSidePanelTitle>{filterColorCodes(entry.mapName)}</GameSidePanelTitle>
          ) : null}
          <GameSidePanelSection>
            <PlayerTeamsDisplay
              teams={playersToDisplayTeams(layout!, computerLabel, {
                linkedUserIds,
                playerResults: spoilerFree ? undefined : entry.playerResults,
              })}
              teamLabels={teamLabels}
            />
            {!spoilerFree && entry.playerResults?.length === 0 && entry.players.length > 1 ? (
              <UnknownWinnerNote>
                {t('replays.library.inspector.unknownWinner', 'Winner unknown')}
              </UnknownWinnerNote>
            ) : null}
          </GameSidePanelSection>
        </>
      )}

      {playlistsForEntry.length > 0 ? (
        <GameSidePanelSection>
          <SectionOverline>
            {t('replays.library.inspector.inPlaylists', 'In playlists')}
          </SectionOverline>
          <PlaylistChipsRow>
            {playlistsForEntry.map(p => (
              <PlaylistChip key={p.id}>{p.name}</PlaylistChip>
            ))}
          </PlaylistChipsRow>
        </GameSidePanelSection>
      ) : null}

      {actions}
    </GameSidePanel>
  )
}
