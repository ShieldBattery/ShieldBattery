import keycode from 'keycode'
import * as React from 'react'
import { createContext, useContext, useEffect, useRef, useState } from 'react'
import styled from 'styled-components'
import { useKeyListener } from '../keyboard/key-listener'
import { assignRef } from '../react/refs'
import { labelLarge, singleLine } from '../styles/typography'
import { keyEventMatches, useButtonState } from './button'
import { buttonReset } from './button-reset'
import { Ripple } from './ripple'

const KEY_NUMBERS = [
  keycode('1'),
  keycode('2'),
  keycode('3'),
  keycode('4'),
  keycode('5'),
  keycode('6'),
  keycode('7'),
  keycode('8'),
  keycode('9'),
]
const LAST_TAB_KEY = keycode('9')
const PAGEUP = keycode('page up')
const PAGEDOWN = keycode('page down')

interface RegisteredTab {
  value: unknown
  disabled: boolean
}

interface TabsContextValue {
  isActive: (value: unknown) => boolean
  onSelect: (value: unknown) => void
  /** Makes a tab reachable by hotkeys. Returns a function that removes it again. */
  registerTab: (elem: HTMLButtonElement, tab: RegisteredTab) => () => void
}

const TabsContext = createContext<TabsContextValue | undefined>(undefined)

const Container = styled.div`
  position: relative;
  height: 40px;

  display: flex;
  flex-direction: row;
  align-items: center;
  contain: content;
`

export const TabTitle = styled.span`
  ${labelLarge};
  ${singleLine};
`

export const TabItemContainer = styled.button<{ $isActiveTab: boolean }>`
  ${buttonReset};

  flex: 1 1 auto;
  min-width: 64px;
  height: 40px;

  display: flex;
  flex-direction: row;
  justify-content: center;
  align-items: center;

  padding: 0 16px;

  background-color: ${props => (props.$isActiveTab ? 'var(--theme-container-low)' : 'transparent')};
  border: 2px solid
    ${props => (props.$isActiveTab ? 'var(--theme-amber)' : 'var(--theme-outline-variant)')};
  border-radius: 6px;
  color: ${props =>
    props.$isActiveTab ? 'var(--theme-amber)' : 'var(--theme-on-surface-variant)'};
  transition:
    background-color 30ms linear,
    border 60ms linear,
    color 30ms linear;

  &:disabled {
    background-color: transparent;
    opacity: var(--theme-disabled-opacity);
  }
`

/** The space before a tab, which the first tab goes without. */
const TabSpacer = styled.div`
  height: 1px;
  min-width: 8px;
  max-width: 24px;

  flex: 1 1 0;

  &:first-child {
    display: none;
  }
`

export interface TabItemProps<T> {
  text: React.ReactNode
  value: T
  disabled?: boolean
  className?: string
  /**
   * Optional title to show for the tab. If not specified, `text` will be used at the title (so it
   * should be a `string` in that case).
   */
  title?: string
  /** Rendered as the tab button's `data-testid`. */
  testName?: string
  ref?: React.Ref<HTMLButtonElement | null>
}

/** A single tab. Must be rendered somewhere within a `Tabs`. */
export function TabItem<T>({
  text,
  value,
  disabled = false,
  className,
  title: tooltipText,
  testName,
  ref,
}: TabItemProps<T>) {
  const tabs = useContext(TabsContext)
  if (!tabs) {
    throw new Error('TabItem must be used within Tabs')
  }
  const { isActive, onSelect, registerTab } = tabs

  const [buttonProps, rippleRef] = useButtonState({
    disabled,
    onClick: () => onSelect(value),
  })
  const [tabItemElem, setTabItemElem] = useState<HTMLButtonElement | null>(null)

  useEffect(
    () => (tabItemElem ? registerTab(tabItemElem, { value, disabled }) : undefined),
    [tabItemElem, registerTab, value, disabled],
  )

  // TODO(tec27): Use `<Tooltip>` instead for this (and maybe only set the title from `text` if
  // it's overflowing?)
  const title = !tooltipText && typeof text === 'string' ? text : tooltipText

  return (
    <>
      <TabSpacer />
      <TabItemContainer
        ref={r => {
          setTabItemElem(r)
          return assignRef(ref, r)
        }}
        className={className}
        $isActiveTab={isActive(value)}
        title={title}
        data-testid={testName}
        {...buttonProps}>
        {typeof text === 'string' ? <TabTitle>{text}</TabTitle> : text}
        <Ripple ref={rippleRef} disabled={disabled} />
      </TabItemContainer>
    </>
  )
}

export interface TabsProps<T> {
  /** The `TabItem`s to choose between. */
  children: React.ReactNode
  activeTab: T
  onChange?: (value: T) => void
  className?: string
}

/**
 * A row of tabs to switch between. Ctrl + 1-8 selects the tab at that position, Ctrl + 9 the last
 * tab, and Ctrl + Page Up/Page Down the tab before/after the active one.
 */
export function Tabs<T>({ children, activeTab, onChange, className }: TabsProps<T>) {
  const registeredTabsRef = useRef(new Map<HTMLButtonElement, RegisteredTab>())

  const registerTab = (elem: HTMLButtonElement, tab: RegisteredTab) => {
    const registeredTabs = registeredTabsRef.current
    registeredTabs.set(elem, tab)
    return () => {
      registeredTabs.delete(elem)
    }
  }

  const context: TabsContextValue = {
    isActive: value => value === activeTab,
    onSelect: value => onChange?.(value as T),
    registerTab,
  }

  useKeyListener({
    onKeyDown: (event: KeyboardEvent) => {
      if (!event.ctrlKey) {
        return false
      }

      // Tabs register in the order they mount, which isn't the order they're displayed in if one
      // was added between others later on
      const tabs = Array.from(registeredTabsRef.current, ([elem, tab]) => ({ elem, ...tab })).sort(
        (a, b) =>
          a.elem.compareDocumentPosition(b.elem) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1,
      )

      const hotkeyIndex = KEY_NUMBERS.findIndex(keyCode =>
        keyEventMatches(event, { keyCode, ctrlKey: true }),
      )
      if (hotkeyIndex !== -1) {
        const tab = event.keyCode === LAST_TAB_KEY ? tabs.at(-1) : tabs.at(hotkeyIndex)
        if (!tab || tab.disabled) {
          return false
        }

        tab.elem.click()
        return true
      }

      if (event.keyCode === PAGEUP || event.keyCode === PAGEDOWN) {
        if (!onChange) {
          return false
        }

        const selectableTabs = tabs.filter(tab => tab.value === activeTab || !tab.disabled)
        if (selectableTabs.length >= 2) {
          const activeIndex = Math.max(
            selectableTabs.findIndex(tab => tab.value === activeTab),
            0,
          )
          const offset = event.keyCode === PAGEUP ? -1 : 1
          const newTab = selectableTabs.at((activeIndex + offset) % selectableTabs.length)!
          onChange(newTab.value as T)
        }
        return true
      }

      return false
    },
  })

  return (
    <TabsContext.Provider value={context}>
      <Container className={className}>{children}</Container>
    </TabsContext.Provider>
  )
}
