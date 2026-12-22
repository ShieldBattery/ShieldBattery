import * as React from 'react'
import { useTranslation } from 'react-i18next'
import styled, { css } from 'styled-components'
import { labelLarge } from '../styles/typography'
import { useButtonState } from './button'
import { buttonReset } from './button-reset'
import { fastOutSlowInShort } from './curves'
import { Ripple } from './ripple'
import { Tooltip } from './tooltip'

/** One choice in a `SegmentedButtonGroup`. */
export interface Segment<T> {
  value: T
  /** The segment's text. For an `iconOnly` segment, its accessible name and tooltip instead. */
  label: string
  /** Shown before the label, or in its place for an `iconOnly` segment. */
  icon?: React.ReactNode
  /** Shows just the icon. The label then names the segment in a tooltip. */
  iconOnly?: boolean
  /**
   * Whether this choice turns something off. Selected, it's filled with a quiet neutral rather than
   * the primary color, so a row of groups shows at a glance which things are in use.
   */
  neutral?: boolean
  /**
   * The color this segment's content takes when it is selected or hovered. Selected, the segment is
   * then filled with the neutral color rather than the primary one, so the content color carries
   * which choice was made.
   */
  color?: string
  /** Text for the segment's tooltip, in place of the label (e.g. why the segment is disabled). */
  tooltip?: string
  /** Disables just this segment. */
  disabled?: boolean
  testName?: string
}

const Root = styled.div<{ $disabled?: boolean }>`
  display: inline-flex;
  padding: 2px;

  /* A group can set its own backdrop and outline, e.g. to sit on a translucent card. */
  border: 1px solid var(--sb-segment-group-border-color, var(--theme-grey-blue-container));
  border-radius: 6px;
  background-color: var(--sb-segment-group-background, var(--theme-surface));
  opacity: ${props => (props.$disabled ? 'var(--theme-disabled-opacity)' : '1')};
`

const SegmentTooltip = styled(Tooltip)`
  display: flex;
`

function segmentRestColor({ $selected, $neutral }: { $selected: boolean; $neutral: boolean }) {
  if (!$selected) {
    return 'var(--theme-on-surface-variant)'
  }
  return $neutral ? 'var(--sb-segment-color, var(--theme-on-surface))' : 'var(--theme-on-primary)'
}

const SegmentRoot = styled.button<{
  $selected: boolean
  $neutral: boolean
  $iconOnly: boolean
  $first: boolean
  $last: boolean
  $dimmed: boolean
}>`
  ${buttonReset};
  ${fastOutSlowInShort};
  ${labelLarge};

  position: relative;
  min-width: ${props => (props.$iconOnly ? '40px' : '64px')};
  /* A group can set a shorter height where it has less room, e.g. in a dense list row. */
  height: var(--sb-segment-height, 36px);
  padding-inline: ${props => (props.$iconOnly ? '10px' : '12px')};

  display: inline-flex;
  align-items: center;
  justify-content: center;

  /* Only the group's outer corners are rounded, so neighboring segments meet flush. */
  border-radius: 0;
  border-start-start-radius: ${props => (props.$first ? '4px' : '0')};
  border-end-start-radius: ${props => (props.$first ? '4px' : '0')};
  border-start-end-radius: ${props => (props.$last ? '4px' : '0')};
  border-end-end-radius: ${props => (props.$last ? '4px' : '0')};
  contain: content;

  background-color: ${props => {
    if (!props.$selected) return 'transparent'
    return props.$neutral ? 'var(--theme-grey-blue-container)' : 'var(--theme-primary)'
  }};
  color: ${segmentRestColor};

  &:not(:disabled):hover,
  &:not(:disabled):focus-visible {
    color: var(--sb-segment-color, ${segmentRestColor});
  }

  &:disabled {
    pointer-events: none;
  }

  ${props =>
    props.$dimmed
      ? css`
          & > * {
            opacity: var(--theme-disabled-opacity);
          }
        `
      : ''}
`

const SegmentContent = styled.span`
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
`

function SegmentButton<T>({
  segment,
  selected,
  disabled,
  first,
  last,
  onSelect,
}: {
  segment: Segment<T>
  selected: boolean
  disabled?: boolean
  first: boolean
  last: boolean
  onSelect: (value: T) => void
}) {
  const isDisabled = disabled || segment.disabled
  const [buttonProps, rippleRef] = useButtonState({
    disabled: isDisabled,
    onClick: () => onSelect(segment.value),
  })

  const iconOnly = !!segment.iconOnly
  let content: React.ReactNode = segment.label
  if (iconOnly) {
    content = segment.icon
  } else if (segment.icon) {
    content = (
      <SegmentContent>
        {segment.icon}
        {segment.label}
      </SegmentContent>
    )
  }

  const button = (
    <SegmentRoot
      type='button'
      aria-pressed={selected}
      aria-label={iconOnly ? segment.label : undefined}
      $selected={selected}
      $neutral={!!segment.neutral || segment.color !== undefined}
      $iconOnly={iconOnly}
      $first={first}
      $last={last}
      $dimmed={!!segment.disabled && !disabled && !selected}
      style={
        segment.color !== undefined
          ? ({ '--sb-segment-color': segment.color } as React.CSSProperties)
          : undefined
      }
      data-testid={segment.testName}
      {...buttonProps}>
      {content}
      <Ripple ref={rippleRef} disabled={isDisabled} />
    </SegmentRoot>
  )

  if (!iconOnly && segment.tooltip === undefined) {
    return button
  }

  return (
    <SegmentTooltip text={segment.tooltip ?? segment.label} position='top' tabIndex={-1}>
      {button}
    </SegmentTooltip>
  )
}

export interface SegmentedButtonGroupProps<T> {
  segments: ReadonlyArray<Segment<T>>
  value: T
  onChange: (value: T) => void
  /** Called to compare two values. Optional, defaults to `Object.is`. */
  compareValues?: (a: T, b: T) => boolean
  /** An accessible name for the group, when no visible label is tied to it. */
  ariaLabel?: string
  /** The id of an element naming the group, such as a label beside it. */
  ariaLabelledBy?: string
  disabled?: boolean
  className?: string
  testName?: string
}

/**
 * A short row of mutually exclusive choices, all visible at once, with the selected one filled.
 * Suits a setting with two to four short options, where a select would hide them behind a click.
 * Segments can also be icons (named by a tooltip), and `value` can match no segment at all, for a
 * choice that hasn't been made yet.
 */
export function SegmentedButtonGroup<T>({
  segments,
  value,
  onChange,
  compareValues = Object.is,
  ariaLabel,
  ariaLabelledBy,
  disabled,
  className,
  testName,
}: SegmentedButtonGroupProps<T>) {
  return (
    <Root
      role='group'
      aria-label={ariaLabel}
      aria-labelledby={ariaLabelledBy}
      className={className}
      data-testid={testName}
      $disabled={disabled}>
      {segments.map((segment, i) => (
        <SegmentButton
          key={i}
          segment={segment}
          selected={compareValues(segment.value, value)}
          disabled={disabled}
          first={i === 0}
          last={i === segments.length - 1}
          onSelect={onChange}
        />
      ))}
    </Root>
  )
}

export interface OnOffSegmentedButtonsProps {
  value: boolean
  onChange: (value: boolean) => void
  ariaLabel?: string
  ariaLabelledBy?: string
  disabled?: boolean
  className?: string
  testName?: string
}

/** A `SegmentedButtonGroup` for turning something off or on. */
export function OnOffSegmentedButtons({
  value,
  onChange,
  ariaLabel,
  ariaLabelledBy,
  disabled,
  className,
  testName,
}: OnOffSegmentedButtonsProps) {
  const { t } = useTranslation()
  const segments: ReadonlyArray<Segment<boolean>> = [
    { value: false, label: t('material.segmentedButton.off', 'Off'), neutral: true },
    { value: true, label: t('material.segmentedButton.on', 'On') },
  ]

  return (
    <SegmentedButtonGroup
      segments={segments}
      value={value}
      onChange={onChange}
      ariaLabel={ariaLabel}
      ariaLabelledBy={ariaLabelledBy}
      disabled={disabled}
      className={className}
      testName={testName}
    />
  )
}
