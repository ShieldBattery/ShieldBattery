import styled, { css } from 'styled-components'
import { MaterialIcon } from '../icons/material/material-icon'
import { labelSmall } from '../styles/typography'
import { IconButton } from './button'
import { Tooltip } from './tooltip'

const Root = styled.div`
  ${labelSmall};
  display: flex;
  flex-direction: column;
  gap: 4px;

  color: var(--theme-on-surface-variant);
  text-align: center;
`

const CloseButton = styled(IconButton)<{ $filled: boolean }>`
  ${props =>
    props.$filled
      ? css`
          background-color: rgb(from var(--theme-container-high) r g b / 0.92);
        `
      : ''}

  &::after {
    content: '';
    position: absolute;
    width: 100%;
    height: 100%;
    border: 2px solid var(--theme-outline);
    border-radius: inherit;
  }
`

/**
 * The close button of a layer that covers the app's content (such as Settings), with the Esc key
 * that also closes it named underneath. Position it through `className`.
 */
export function LabeledCloseButton({
  label,
  onClick,
  filled = false,
  testName,
  className,
}: {
  /** What the button does, for its tooltip and accessible name. */
  label: string
  onClick: () => void
  /** Whether the button gets an opaque fill, for a layer drawn over an image. */
  filled?: boolean
  testName?: string
  className?: string
}) {
  return (
    <Root className={className}>
      <Tooltip text={label} position='left' tabIndex={-1}>
        <CloseButton
          $filled={filled}
          ariaLabel={label}
          icon={<MaterialIcon icon='close' />}
          onClick={onClick}
          testName={testName}
        />
      </Tooltip>
      <span>ESC</span>
    </Root>
  )
}
