import { act, fireEvent, render, screen } from '@testing-library/react'
import i18next from 'i18next'
import { LazyMotion } from 'motion/react'
import { initReactI18next } from 'react-i18next'
import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest'
import { KeyListenerBoundary, useKeyListener } from '../keyboard/key-listener'
import { domMax } from '../motion-features'
import { UpdateOverlay } from './update-overlay'
import { changeUpdateState } from './updater-state'

beforeAll(async () => {
  await i18next
    .use(initReactI18next)
    .init({ lng: 'en', resources: {}, interpolation: { escapeValue: false } })
})

afterEach(async () => {
  await act(async () => {
    changeUpdateState(draft => {
      draft.hasUpdate = false
    })
  })
})

function KeysBeneath({ onKeyDown }: { onKeyDown: (event: KeyboardEvent) => boolean }) {
  useKeyListener({ onKeyDown })
  return null
}

function renderOverlay(onKeyDown: (event: KeyboardEvent) => boolean) {
  render(
    <KeyListenerBoundary>
      <LazyMotion features={domMax}>
        <KeysBeneath onKeyDown={onKeyDown} />
        <UpdateOverlay />
      </LazyMotion>
    </KeyListenerBoundary>,
  )
}

describe('UpdateOverlay', () => {
  test('page-level key handlers run when there is no update', async () => {
    const keysBeneath = vi.fn(() => true)
    renderOverlay(keysBeneath)
    await act(async () => {})

    fireEvent.keyDown(document, { key: 'Enter', code: 'Enter' })

    expect(screen.queryByRole('dialog')).toBeNull()
    expect(keysBeneath).toHaveBeenCalledTimes(1)
  })

  test('page-level key handlers do not run while the overlay is shown', async () => {
    const keysBeneath = vi.fn(() => true)
    renderOverlay(keysBeneath)
    await act(async () => {
      changeUpdateState(draft => {
        draft.hasUpdate = true
        draft.readyToInstall = true
      })
    })
    await screen.findByRole('dialog')

    fireEvent.keyDown(document, { key: 'Enter', code: 'Enter' })

    expect(keysBeneath).not.toHaveBeenCalled()
  })
})
