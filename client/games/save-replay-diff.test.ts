import { describe, expect, test } from 'vitest'
import {
  diffSaveReplayPlacement,
  hasSaveReplayChanges,
  invertSaveReplayDiff,
  SaveReplayPlacement,
  startingSaveReplayPlacement,
} from './save-replay-diff'

function placement(
  inLibrary: boolean,
  bookmarked = false,
  playlistIds: number[] = [],
): SaveReplayPlacement {
  return { inLibrary, bookmarked, playlistIds: new Set(playlistIds) }
}

describe('client/games/save-replay-diff/diffSaveReplayPlacement', () => {
  test('changes nothing when nothing was touched', () => {
    const diff = diffSaveReplayPlacement(
      placement(true, true, [1, 2]),
      placement(true, true, [1, 2]),
    )
    expect(hasSaveReplayChanges(diff)).toBe(false)
  })

  test('saves a replay that is not in the library when Library is checked', () => {
    const diff = diffSaveReplayPlacement(placement(false), placement(true))
    expect(diff).toEqual({
      saveToLibrary: true,
      addBookmark: false,
      removeBookmark: false,
      addPlaylistIds: [],
      removePlaylistIds: [],
    })
  })

  test('saves a replay that is not in the library when only another destination is checked', () => {
    const diff = diffSaveReplayPlacement(placement(false), placement(false, true, [3]))
    expect(diff.saveToLibrary).toBe(true)
    expect(diff.addBookmark).toBe(true)
    expect(diff.addPlaylistIds).toEqual([3])
  })

  test('does not save a replay that is not in the library when nothing is checked', () => {
    const diff = diffSaveReplayPlacement(placement(false), placement(false))
    expect(hasSaveReplayChanges(diff)).toBe(false)
  })

  test('does not save a replay that is already in the library again', () => {
    const diff = diffSaveReplayPlacement(placement(true), placement(true, true))
    expect(diff.saveToLibrary).toBe(false)
    expect(diff.addBookmark).toBe(true)
  })

  test('adds only the newly checked playlists, in id order', () => {
    const diff = diffSaveReplayPlacement(
      placement(true, false, [2]),
      placement(true, false, [9, 2, 4]),
    )
    expect(diff.addPlaylistIds).toEqual([4, 9])
    expect(diff.removePlaylistIds).toEqual([])
  })

  test('removes the unchecked playlists and bookmark', () => {
    const diff = diffSaveReplayPlacement(
      placement(true, true, [1, 2, 5]),
      placement(true, false, [2]),
    )
    expect(diff.removeBookmark).toBe(true)
    expect(diff.removePlaylistIds).toEqual([1, 5])
    expect(diff.addPlaylistIds).toEqual([])
    expect(diff.saveToLibrary).toBe(false)
  })

  test('adds and removes in the same save', () => {
    const diff = diffSaveReplayPlacement(placement(true, true, [1]), placement(true, false, [2]))
    expect(diff.removeBookmark).toBe(true)
    expect(diff.removePlaylistIds).toEqual([1])
    expect(diff.addPlaylistIds).toEqual([2])
    expect(hasSaveReplayChanges(diff)).toBe(true)
  })

  test('never removes the replay from the library', () => {
    const diff = diffSaveReplayPlacement(placement(true), placement(false))
    expect(hasSaveReplayChanges(diff)).toBe(false)
  })
})

describe('client/games/save-replay-diff/invertSaveReplayDiff', () => {
  test('swaps what was added with what was removed', () => {
    const diff = diffSaveReplayPlacement(
      placement(true, true, [1, 2]),
      placement(true, false, [2, 7]),
    )
    expect(invertSaveReplayDiff(diff)).toEqual({
      saveToLibrary: false,
      addBookmark: true,
      removeBookmark: false,
      addPlaylistIds: [1],
      removePlaylistIds: [7],
    })
  })

  test('never asks to put the replay into the library', () => {
    const diff = diffSaveReplayPlacement(placement(false), placement(false, true))
    expect(diff.saveToLibrary).toBe(true)
    expect(invertSaveReplayDiff(diff).saveToLibrary).toBe(false)
  })

  test('applying a diff and then its inverse restores the placement', () => {
    const before = placement(true, true, [1, 2])
    const after = placement(true, false, [2, 3])
    const forward = diffSaveReplayPlacement(before, after)
    const back = invertSaveReplayDiff(forward)
    expect(diffSaveReplayPlacement(after, before)).toEqual(back)
  })

  test('an empty diff stays empty', () => {
    const diff = diffSaveReplayPlacement(placement(true), placement(true))
    expect(hasSaveReplayChanges(invertSaveReplayDiff(diff))).toBe(false)
  })
})

describe('client/games/save-replay-diff/startingSaveReplayPlacement', () => {
  test('checks Library for a replay that is not in the library, so it can be saved at once', () => {
    const initial = placement(false)
    const start = startingSaveReplayPlacement(initial)
    expect(start).toEqual(placement(true))
    expect(diffSaveReplayPlacement(initial, start).saveToLibrary).toBe(true)
  })

  test('starts a replay that is in the library where it is, with nothing to save', () => {
    const initial = placement(true, true, [4])
    const start = startingSaveReplayPlacement(initial)
    expect(start).toEqual(initial)
    expect(hasSaveReplayChanges(diffSaveReplayPlacement(initial, start))).toBe(false)
  })

  test('unchecking Library again leaves nothing to save', () => {
    const initial = placement(false)
    const start = startingSaveReplayPlacement(initial)
    expect(
      hasSaveReplayChanges(diffSaveReplayPlacement(initial, { ...start, inLibrary: false })),
    ).toBe(false)
  })
})
