import * as React from 'react'
import styled from 'styled-components'
import { MaterialIcon } from '../icons/material/material-icon'
import { IconButton, OutlinedButton } from './button'
import { Popover, usePopoverController, useRefAnchorPosition } from './popover'
import { Tooltip } from './tooltip'

/** The space between the button and what it opens. */
const POPOVER_GAP = 4

const Root = styled.div`
  display: inline-flex;
  gap: 2px;
`

const LeadingButton = styled(OutlinedButton)`
  padding-inline: ${props => (props.iconStart ? '12px 16px' : '16px 12px')};
  border-start-end-radius: 2px;
  border-end-end-radius: 2px;
`

const TrailingButton = styled(IconButton)<{ $open: boolean }>`
  width: 40px;
  min-height: 40px;

  border: 1px solid ${props => (props.$open ? 'var(--color-blue70)' : 'var(--theme-outline)')};
  border-radius: 2px 6px 6px 2px;
  background-color: ${props => (props.$open ? 'var(--color-blue40)' : 'transparent')};
  color: ${props => (props.$open ? 'var(--color-blue99)' : 'var(--color-blue80)')};

  &:disabled {
    border-color: rgb(from var(--theme-on-surface) r g b / 0.12);
  }
`

export interface SplitButtonProps {
  label: string | React.ReactNode
  /** An icon at the start or the end of the label (see `OutlinedButton`). */
  iconStart?: React.ReactNode
  iconEnd?: React.ReactNode
  /** Does the main action. */
  onClick: (event: React.MouseEvent) => void
  /** Whether the main action can't be done. The arrow is disabled on its own. */
  disabled?: boolean
  testName?: string
  /** What the arrow opens, as its tooltip and its name for assistive technology. */
  popoverLabel: string
  popoverDisabled?: boolean
  popoverTestName?: string
  /** What the arrow opens: options of the main action, and actions related to it. */
  children: (close: () => void) => React.ReactNode
  className?: string
}

/**
 * An outlined button for a main action, joined with an arrow that opens the options of that action
 * and the actions related to it.
 */
export function SplitButton({
  label,
  iconStart,
  iconEnd,
  onClick,
  disabled,
  testName,
  popoverLabel,
  popoverDisabled,
  popoverTestName,
  children,
  className,
}: SplitButtonProps) {
  const [anchorRef, anchorX, anchorY, refreshAnchorPos] = useRefAnchorPosition<HTMLDivElement>(
    'left',
    'bottom',
  )
  const [open, openPopover, closePopover] = usePopoverController({ refreshAnchorPos })

  return (
    <>
      <Root ref={anchorRef} className={className}>
        <LeadingButton
          label={label}
          iconStart={iconStart}
          iconEnd={iconEnd}
          disabled={disabled}
          testName={testName}
          onClick={onClick}
        />
        <Tooltip text={popoverLabel} position='bottom' tabIndex={-1} disabled={open}>
          <TrailingButton
            $open={open}
            icon={<MaterialIcon icon={open ? 'arrow_drop_up' : 'arrow_drop_down'} />}
            ariaLabel={popoverLabel}
            ariaHasPopup='dialog'
            ariaExpanded={open}
            disabled={popoverDisabled}
            testName={popoverTestName}
            onClick={openPopover}
          />
        </Tooltip>
      </Root>
      <Popover
        open={open}
        onDismiss={closePopover}
        anchorX={anchorX ?? 0}
        anchorY={(anchorY ?? 0) + POPOVER_GAP}
        originX='left'
        originY='top'>
        {children(closePopover)}
      </Popover>
    </>
  )
}
