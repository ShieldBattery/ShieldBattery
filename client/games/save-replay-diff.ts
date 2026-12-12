/** Where a game's replay is in the local replay library. */
export interface SaveReplayPlacement {
  /** Whether the replay's file is in the library. */
  inLibrary: boolean
  bookmarked: boolean
  /** The ids of the playlists the replay is in. */
  playlistIds: ReadonlySet<number>
}

/**
 * The placement the save dialog starts out with for a replay at `initial`: where the replay is now,
 * with the library checked for a replay that isn't in it yet, since that is what opening the dialog
 * asks for.
 */
export function startingSaveReplayPlacement(initial: SaveReplayPlacement): SaveReplayPlacement {
  return initial.inLibrary ? initial : { ...initial, inLibrary: true }
}

/** What saving has to do to take a replay from one placement to another. */
export interface SaveReplayDiff {
  /** The file has to be downloaded into the library. */
  saveToLibrary: boolean
  addBookmark: boolean
  removeBookmark: boolean
  /** Ascending by id. */
  addPlaylistIds: number[]
  /** Ascending by id. */
  removePlaylistIds: number[]
}

function sortedDifference(from: ReadonlySet<number>, minus: ReadonlySet<number>): number[] {
  return Array.from(from)
    .filter(id => !minus.has(id))
    .sort((a, b) => a - b)
}

/**
 * Works out the changes that take a replay from the `initial` placement to the `next` one. A
 * replay that isn't in the library yet is saved when it ends up anywhere, and a replay can't be
 * removed from the library from here, so `next.inLibrary` only matters for a replay that isn't in
 * it yet.
 */
export function diffSaveReplayPlacement(
  initial: SaveReplayPlacement,
  next: SaveReplayPlacement,
): SaveReplayDiff {
  const endsInLibrary = next.inLibrary || next.bookmarked || next.playlistIds.size > 0
  return {
    saveToLibrary: !initial.inLibrary && endsInLibrary,
    addBookmark: !initial.bookmarked && next.bookmarked,
    removeBookmark: initial.bookmarked && !next.bookmarked,
    addPlaylistIds: sortedDifference(next.playlistIds, initial.playlistIds),
    removePlaylistIds: sortedDifference(initial.playlistIds, next.playlistIds),
  }
}

/** Whether saving would change anything. */
export function hasSaveReplayChanges(diff: SaveReplayDiff): boolean {
  return (
    diff.saveToLibrary ||
    diff.addBookmark ||
    diff.removeBookmark ||
    diff.addPlaylistIds.length > 0 ||
    diff.removePlaylistIds.length > 0
  )
}

/**
 * The changes that take a replay back to where it was before `diff` was applied. Putting a
 * replay into the library is not reversible with bookmark and playlist changes, so
 * `saveToLibrary` is always false in the result; a replay that was saved by `diff` is taken out
 * of the library by deleting its file instead.
 */
export function invertSaveReplayDiff(diff: SaveReplayDiff): SaveReplayDiff {
  return {
    saveToLibrary: false,
    addBookmark: diff.removeBookmark,
    removeBookmark: diff.addBookmark,
    addPlaylistIds: [...diff.removePlaylistIds],
    removePlaylistIds: [...diff.addPlaylistIds],
  }
}
