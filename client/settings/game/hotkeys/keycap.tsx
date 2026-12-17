import styled, { css } from 'styled-components'
import { labelMedium, titleMedium } from '../../../styles/typography'

export type KeycapTone =
  /** A command on its default key. */
  | 'default'
  /** A command the player gave another key. */
  | 'changed'
  /** A command that shares its key with another on the same command card. */
  | 'conflict'

const TONES: Readonly<Record<KeycapTone, ReturnType<typeof css>>> = {
  default: css`
    border-color: var(--theme-outline-variant);
    background: var(--theme-container-highest);
    color: var(--theme-on-surface);
  `,
  changed: css`
    border-color: var(--theme-primary);
    background: var(--theme-primary);
    color: var(--theme-on-primary);
  `,
  conflict: css`
    border-color: var(--theme-negative);
    background: var(--theme-negative);
    color: var(--theme-on-surface);
  `,
}

const Root = styled.span<{ $tone: KeycapTone; $size: 'small' | 'large' }>`
  flex-shrink: 0;

  display: inline-flex;
  align-items: center;
  justify-content: center;

  border: 1px solid;
  border-radius: 4px;

  ${props =>
    props.$size === 'large'
      ? css`
          ${titleMedium};
          min-width: 40px;
          height: 40px;
        `
      : css`
          ${labelMedium};
          min-width: 20px;
          height: 20px;
        `}
  ${props => TONES[props.$tone]};
`

/** A key, the way the hotkey editor writes one everywhere. */
export function Keycap({
  hotkey,
  tone = 'default',
  size = 'small',
  className,
}: {
  hotkey: string
  tone?: KeycapTone
  size?: 'small' | 'large'
  className?: string
}) {
  return (
    <Root className={className} $tone={tone} $size={size}>
      {getScrHotkeyKeyLabel(hotkey)}
    </Root>
  )
}

/** How a command's key is written. */
export function getScrHotkeyKeyLabel(key: string): string {
  return key.toUpperCase()
}
