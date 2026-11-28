import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, test } from 'vitest'
import { parseRoomPageState, RoomPage, roomPageState, useRoomPages } from './room-pages'

const BASE_STATE = { entry: 'room' }

function renderPages(canOpen: (page: RoomPage) => boolean = () => true) {
  return renderHook(({ canOpen }) => useRoomPages(canOpen), { initialProps: { canOpen } })
}

function goBack() {
  act(() => history.back())
}

function goForward() {
  act(() => history.forward())
}

describe('room pages', () => {
  beforeEach(() => {
    // A fresh entry for the room, which drops whatever entries an earlier test left after it.
    history.pushState(BASE_STATE, '', '/lobbies/lobby-id/lobby')
  })

  test('round-trips every page through its history state', () => {
    const pages: RoomPage[] = [
      { kind: 'gameSetup' },
      { kind: 'series' },
      { kind: 'seriesCorrections' },
      { kind: 'seriesResults', bestOfId: 'best-of:1' },
    ]
    for (const page of pages) {
      expect(parseRoomPageState(roomPageState(page))).toEqual(page)
    }
    expect(parseRoomPageState('LOBBY_ROOM_PAGE:somethingElse')).toBeUndefined()
    expect(parseRoomPageState('LOBBY_ROOM_PAGE:seriesResults:')).toBeUndefined()
    expect(parseRoomPageState('SETTINGS:open')).toBeUndefined()
    expect(parseRoomPageState(BASE_STATE)).toBeUndefined()
  })

  test('opening a page pushes an entry for it, and closing it goes back to the room', () => {
    const { result } = renderPages()
    const length = history.length
    expect(result.current.openPage).toBeUndefined()

    act(() => result.current.openRoomPage({ kind: 'gameSetup' }))
    expect(history.length).toBe(length + 1)
    expect(history.state).toBe('LOBBY_ROOM_PAGE:gameSetup')
    expect(result.current.openPage).toEqual({ kind: 'gameSetup' })

    // Opening it again while it's open adds nothing.
    act(() => result.current.openRoomPage({ kind: 'gameSetup' }))
    expect(history.length).toBe(length + 1)

    act(() => result.current.closeRoomPage({ kind: 'gameSetup' }))
    expect(history.state).toEqual(BASE_STATE)
    expect(result.current.openPage).toBeUndefined()
  })

  test('closing a page whose entry is not the current one does nothing', () => {
    const { result } = renderPages()
    act(() => result.current.openRoomPage({ kind: 'seriesResults', bestOfId: 'a' }))

    act(() => result.current.closeRoomPage({ kind: 'gameSetup' }))
    act(() => result.current.closeRoomPage({ kind: 'seriesResults', bestOfId: 'b' }))
    expect(history.state).toBe('LOBBY_ROOM_PAGE:seriesResults:a')
    expect(result.current.openPage).toEqual({ kind: 'seriesResults', bestOfId: 'a' })

    goBack()
    // Already closed by Back, so a close from the page afterward leaves the room's entry alone.
    act(() => result.current.closeRoomPage({ kind: 'seriesResults', bestOfId: 'a' }))
    expect(history.state).toEqual(BASE_STATE)
  })

  test('Back closes the open page and Forward opens it again', () => {
    const { result } = renderPages()
    act(() => result.current.openRoomPage({ kind: 'series' }))

    goBack()
    expect(result.current.openPage).toBeUndefined()
    goForward()
    expect(result.current.openPage).toEqual({ kind: 'series' })
  })

  test('a page opened from another closes back to that one', () => {
    const { result } = renderPages()
    act(() => result.current.openRoomPage({ kind: 'seriesResults', bestOfId: 'a' }))
    act(() => result.current.openRoomPage({ kind: 'seriesCorrections' }))
    expect(result.current.openPage).toEqual({ kind: 'seriesCorrections' })

    act(() => result.current.closeRoomPage({ kind: 'seriesCorrections' }))
    expect(result.current.openPage).toEqual({ kind: 'seriesResults', bestOfId: 'a' })
    act(() => result.current.closeRoomPage({ kind: 'seriesResults', bestOfId: 'a' }))
    expect(result.current.openPage).toBeUndefined()
    expect(history.state).toEqual(BASE_STATE)
  })

  test('an entry for a page the viewer may no longer open is gone back from', () => {
    const { result, rerender } = renderPages()
    act(() => result.current.openRoomPage({ kind: 'series' }))
    goBack()

    rerender({ canOpen: page => page.kind === 'seriesResults' })
    goForward()
    expect(result.current.openPage).toBeUndefined()
    expect(history.state).toEqual(BASE_STATE)

    // It's dropped as often as it's arrived at.
    goForward()
    expect(result.current.openPage).toBeUndefined()
    expect(history.state).toEqual(BASE_STATE)
  })

  test('a page that is open stays open once the viewer may no longer open it', () => {
    let isHost = true
    const { result, rerender } = renderPages(() => isHost)
    act(() => result.current.openRoomPage({ kind: 'gameSetup' }))

    isHost = false
    rerender({ canOpen: () => isHost })
    expect(result.current.openPage).toEqual({ kind: 'gameSetup' })
    expect(history.state).toBe('LOBBY_ROOM_PAGE:gameSetup')
  })

  test('another overlay over a page keeps the page under it', () => {
    const { result } = renderPages()
    act(() => result.current.openRoomPage({ kind: 'series' }))

    act(() => history.pushState('SETTINGS:open', '', location.pathname))
    expect(result.current.openPage).toEqual({ kind: 'series' })
    goBack()
    expect(result.current.openPage).toEqual({ kind: 'series' })
  })

  test('says when the room shows again after the series page', () => {
    const { result } = renderPages()
    act(() => result.current.openRoomPage({ kind: 'seriesCorrections' }))
    expect(result.current.isReturningFromSeries).toBe(false)

    goBack()
    expect(result.current.isReturningFromSeries).toBe(true)

    act(() => result.current.openRoomPage({ kind: 'seriesResults', bestOfId: 'a' }))
    goBack()
    expect(result.current.isReturningFromSeries).toBe(false)
  })
})
