import type React from 'react'
import { useTranslation } from 'react-i18next'
import styled, { css } from 'styled-components'
import { HotkeyProblemKind } from '../../../../common/hotkeys/hotkey-problems'
import { useKeyListener } from '../../../keyboard/key-listener'
import { buttonReset } from '../../../material/button-reset'
import { labelLarge, labelMedium } from '../../../styles/typography'
import { problemColor } from './problem-badge'

/** A key cap, the way the editor names a key everywhere. */
export const Keycap = styled.span<{ $problem?: HotkeyProblemKind; $small?: boolean }>`
  ${labelMedium};
  min-width: ${props => (props.$small ? '20px' : '28px')};
  height: ${props => (props.$small ? '20px' : '28px')};
  padding: 0 6px;

  display: inline-flex;
  align-items: center;
  justify-content: center;

  border-radius: 4px;
  border: 1px solid
    ${props => (props.$problem ? problemColor(props.$problem) : 'var(--theme-outline-variant)')};
  border-bottom-width: 2px;
  background: var(--theme-container-highest);
  color: ${props => (props.$problem ? problemColor(props.$problem) : 'var(--theme-on-surface)')};
  white-space: nowrap;
`

const CaptureButton = styled.button<{
  $capturing: boolean
  $problem: HotkeyProblemKind | undefined
}>`
  ${buttonReset};
  ${labelLarge};
  min-width: 132px;
  white-space: nowrap;
  height: 40px;
  padding: 0 12px;

  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;

  border-radius: 6px;
  border: 1px solid var(--theme-outline-variant);
  background: var(--theme-container-high);
  color: var(--theme-on-surface);
  cursor: pointer;

  &:hover {
    background: var(--theme-container-highest);
  }

  &:focus-visible {
    outline: 3px solid var(--theme-grey-blue);
    outline-offset: 2px;
  }

  ${props =>
    props.$problem &&
    css`
      border-color: ${problemColor(props.$problem)};
    `}

  ${props =>
    props.$capturing &&
    css`
      border-color: var(--theme-primary);
      box-shadow: 0 0 0 1px var(--theme-primary);
      color: var(--theme-primary);
    `}
`

function CaptureListener({
  onKey,
  onCancel,
}: {
  onKey: (event: KeyboardEvent) => void
  onCancel: () => void
}) {
  // Mounted only while capturing, so it is the newest handler and sees each key first; every key
  // is taken, so Escape cancels the capture rather than closing settings.
  useKeyListener({
    onKeyDown: event => {
      event.preventDefault()
      if (event.key === 'Escape') {
        onCancel()
      } else if (!event.repeat) {
        onKey(event)
      }
      return true
    },
    onKeyPress: event => {
      event.preventDefault()
      return true
    },
    onKeyUp: () => true,
  })
  return null
}

export interface KeyCaptureProps {
  /** What the bound key's cap says, or `undefined` for no key. */
  keyLabel: string | undefined
  capturing: boolean
  problem: HotkeyProblemKind | undefined
  onStartCapture: () => void
  onCancel: () => void
  onKey: (event: KeyboardEvent) => void
  testName?: string
}

/** Shows a binding's key, and takes the next key pressed as its new one once clicked. */
export function KeyCapture({
  keyLabel,
  capturing,
  problem,
  onStartCapture,
  onCancel,
  onKey,
  testName,
}: KeyCaptureProps) {
  const { t } = useTranslation()
  let content: React.ReactNode
  if (capturing) {
    content = t('settings.game.hotkeys.pressAKey', 'Press a key…')
  } else if (keyLabel !== undefined) {
    content = <Keycap $problem={problem}>{keyLabel}</Keycap>
  } else {
    content = t('settings.game.hotkeys.unbound', 'No key')
  }
  return (
    <>
      <CaptureButton
        type='button'
        $capturing={capturing}
        $problem={capturing ? undefined : problem}
        onClick={capturing ? onCancel : onStartCapture}
        data-testid={testName}>
        {content}
      </CaptureButton>
      {capturing ? <CaptureListener onKey={onKey} onCancel={onCancel} /> : null}
    </>
  )
}
