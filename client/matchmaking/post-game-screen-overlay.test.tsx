import { act, fireEvent, render, screen } from '@testing-library/react'
import { Provider as ReduxProvider } from 'react-redux'
import { describe, expect, test, vi } from 'vitest'
import createStore from '../create-store'
import { closeDialog, openSimpleDialog } from '../dialogs/action-creators'
import { KeyListenerBoundary } from '../keyboard/key-listener'
import { PostGameScreenLayer } from './post-game-screen-overlay'

vi.mock('../audio/audio-manager', () => ({
  audioManager: { playSound: vi.fn(), playFadeableSound: vi.fn() },
  AvailableSound: {},
}))

function renderLayer(store: ReturnType<typeof createStore>, onClose: () => void) {
  render(
    <ReduxProvider store={store}>
      <KeyListenerBoundary>
        <PostGameScreenLayer onClose={onClose}>
          <div data-testid='screen' />
        </PostGameScreenLayer>
      </KeyListenerBoundary>
    </ReduxProvider>,
  )
}

function pressEscape() {
  fireEvent.keyDown(document, { code: 'Escape', key: 'Escape' })
}

describe('client/matchmaking/post-game-screen-overlay/PostGameScreenLayer', () => {
  test('takes Esc and focus when no dialog is open', () => {
    const onClose = vi.fn()
    renderLayer(createStore(), onClose)

    expect(screen.getByTestId('screen').parentElement?.parentElement).toBe(document.activeElement)
    pressEscape()
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  test('leaves Esc and focus to a dialog that was open before it appeared', () => {
    const store = createStore()
    store.dispatch(openSimpleDialog('Title', 'Content'))
    const onClose = vi.fn()
    renderLayer(store, onClose)

    expect(screen.getByTestId('screen').parentElement?.parentElement).not.toBe(
      document.activeElement,
    )
    pressEscape()
    expect(onClose).not.toHaveBeenCalled()

    act(() => {
      store.dispatch(closeDialog('all'))
    })
    expect(screen.getByTestId('screen').parentElement?.parentElement).toBe(document.activeElement)
    pressEscape()
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})
