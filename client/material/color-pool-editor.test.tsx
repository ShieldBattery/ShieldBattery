import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import i18next from 'i18next'
import { initReactI18next } from 'react-i18next'
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { ColorPoolEditor } from './color-pool-editor'

const SWATCHES = [
  { color: '#F40404', label: 'Red' },
  { color: '#0C48CC', label: 'Blue' },
]

const setPointerCapture = vi.fn()
const originals = {
  setPointerCapture: Element.prototype.setPointerCapture,
  hasPointerCapture: Element.prototype.hasPointerCapture,
  releasePointerCapture: Element.prototype.releasePointerCapture,
}

beforeAll(async () => {
  await i18next
    .use(initReactI18next)
    .init({ lng: 'en', resources: {}, interpolation: { escapeValue: false } })
})

beforeEach(() => {
  setPointerCapture.mockClear()
  Element.prototype.setPointerCapture = setPointerCapture
  Element.prototype.hasPointerCapture = () => false
  Element.prototype.releasePointerCapture = () => {}
})

afterEach(() => {
  cleanup()
  Object.assign(Element.prototype, originals)
})

function renderEditor(onReorder = vi.fn()) {
  render(
    <ColorPoolEditor
      colors={['#F40404', '#0C48CC']}
      editable={true}
      minLength={1}
      maxLength={4}
      swatches={SWATCHES}
      colorLabel={c => c}
      getPickerSubtitle={i => `Chip ${i}`}
      addLabel='Add'
      removeLabel='Remove'
      onSwatchChange={vi.fn()}
      onRemove={vi.fn()}
      onReorder={onReorder}
      onAdd={vi.fn()}
    />,
  )
  return onReorder
}

const pointer = { pointerId: 1, button: 0, clientX: 10, clientY: 10 }

describe('client/material/color-pool-editor', () => {
  test('pressing a chip starts a drag gesture', () => {
    renderEditor()
    const chip = screen.getAllByRole('button')[0]
    fireEvent.pointerDown(chip, pointer)
    expect(setPointerCapture).toHaveBeenCalledWith(1)
  })

  test('pressing inside an open picker popover does not drag the chip', () => {
    const onReorder = renderEditor()
    fireEvent.click(screen.getAllByRole('button')[0])
    const done = screen.getByText('Done')

    fireEvent.pointerDown(done, pointer)
    fireEvent.pointerMove(done, { ...pointer, clientX: 60 })
    fireEvent.pointerUp(done, { ...pointer, clientX: 60 })

    expect(setPointerCapture).not.toHaveBeenCalled()
    expect(onReorder).not.toHaveBeenCalled()
  })
})
