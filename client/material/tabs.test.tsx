import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import keycode from 'keycode'
import * as React from 'react'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { KeyListenerBoundary } from '../keyboard/key-listener'
import { TabItem, Tabs } from './tabs'

afterEach(() => {
  cleanup()
})

function renderTabs(
  children: React.ComponentProps<typeof Tabs>['children'],
  activeTab: string = 'a',
) {
  const onChange = vi.fn()
  const makeUi = (newChildren: typeof children) => (
    <KeyListenerBoundary>
      <Tabs activeTab={activeTab} onChange={onChange}>
        {newChildren}
      </Tabs>
    </KeyListenerBoundary>
  )
  const { rerender } = render(makeUi(children))
  return {
    onChange,
    rerenderTabs: (newChildren: typeof children) => rerender(makeUi(newChildren)),
  }
}

/** Presses Ctrl + the key, returning whether something handled it. */
function pressCtrl(key: string): boolean {
  return !fireEvent.keyDown(document.body, { keyCode: keycode(key), ctrlKey: true })
}

const TAB_A = <TabItem key='a' text='Tab A' value='a' />
const TAB_B = <TabItem key='b' text='Tab B' value='b' />
const TAB_C = <TabItem key='c' text='Tab C' value='c' />
const DISABLED_B = <TabItem key='b' text='Tab B' value='b' disabled={true} />

describe('client/material/tabs', () => {
  test('clicking a tab selects it', () => {
    const { onChange } = renderTabs([TAB_A, TAB_B])

    fireEvent.click(screen.getByText('Tab B'))

    expect(onChange.mock.calls).toEqual([['b']])
  })

  test('clicking a disabled tab does nothing', () => {
    const { onChange } = renderTabs([TAB_A, DISABLED_B])

    fireEvent.click(screen.getByText('Tab B'))

    expect(onChange).not.toHaveBeenCalled()
  })

  test('ctrl + a number selects the tab at that position', () => {
    const { onChange } = renderTabs([TAB_A, TAB_B, TAB_C])

    expect(pressCtrl('2')).toBe(true)
    expect(pressCtrl('3')).toBe(true)
    expect(pressCtrl('4')).toBe(false)

    expect(onChange.mock.calls).toEqual([['b'], ['c']])
  })

  test('ctrl + a number leaves the key unhandled for a disabled tab', () => {
    const { onChange } = renderTabs([TAB_A, DISABLED_B, TAB_C])

    expect(pressCtrl('2')).toBe(false)

    expect(onChange).not.toHaveBeenCalled()
  })

  test('ctrl + 9 selects the last tab', () => {
    const { onChange } = renderTabs([TAB_A, TAB_B, TAB_C])

    expect(pressCtrl('9')).toBe(true)

    expect(onChange.mock.calls).toEqual([['c']])
  })

  test('ctrl + page up/down moves between tabs, skipping disabled ones and wrapping around', () => {
    const { onChange } = renderTabs([TAB_A, DISABLED_B, TAB_C])

    expect(pressCtrl('page down')).toBe(true)
    expect(pressCtrl('page up')).toBe(true)
    expect(onChange.mock.calls).toEqual([['c'], ['c']])

    cleanup()
    const { onChange: onChangeFromLast } = renderTabs([TAB_A, DISABLED_B, TAB_C], 'c')

    expect(pressCtrl('page down')).toBe(true)
    expect(pressCtrl('page up')).toBe(true)
    expect(onChangeFromLast.mock.calls).toEqual([['a'], ['a']])
  })

  test('hotkeys only count the tabs that are shown', () => {
    const { onChange } = renderTabs([TAB_A, null, TAB_C, null])

    expect(pressCtrl('2')).toBe(true)
    expect(pressCtrl('3')).toBe(false)
    expect(pressCtrl('9')).toBe(true)

    expect(onChange.mock.calls).toEqual([['c'], ['c']])
  })

  test('works with tabs that are not direct children', () => {
    function WrappedTab() {
      return TAB_C
    }
    const { onChange } = renderTabs([
      TAB_A,
      <React.Fragment key='wrapped'>
        {TAB_B}
        <WrappedTab />
      </React.Fragment>,
    ])

    fireEvent.click(screen.getByText('Tab B'))
    expect(pressCtrl('3')).toBe(true)
    expect(pressCtrl('page up')).toBe(true)

    expect(onChange.mock.calls).toEqual([['b'], ['c'], ['c']])
  })

  test('hotkeys follow the displayed order when a tab is added in the middle', () => {
    const { onChange, rerenderTabs } = renderTabs([TAB_A, null, TAB_C])
    rerenderTabs([TAB_A, TAB_B, TAB_C])

    expect(pressCtrl('2')).toBe(true)
    expect(pressCtrl('3')).toBe(true)
    expect(pressCtrl('page down')).toBe(true)

    expect(onChange.mock.calls).toEqual([['b'], ['c'], ['b']])
  })
})
