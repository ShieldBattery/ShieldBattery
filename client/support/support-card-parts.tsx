import { useTranslation } from 'react-i18next'
import styled, { css } from 'styled-components'
import { MaterialIcon } from '../icons/material/material-icon'
import { FilledButton, IconButton, Label, OutlinedButton } from '../material/button'
import { buttonReset } from '../material/button-reset'
import { EllipsizedText } from '../material/ellipsized-text'
import { elevationPlus3 } from '../material/shadows'
import { Tooltip } from '../material/tooltip'
import { ContainerLevel, containerStyles } from '../styles/colors'
import { bodySmall, labelLarge, titleLarge } from '../styles/typography'

/** The surface of the cards in the Support page's card column. */
export const SupportCardRoot = styled.div`
  ${containerStyles(ContainerLevel.High)};
  ${elevationPlus3};

  min-width: 0;
  padding: 24px;
  border-radius: 8px;

  display: flex;
  flex-direction: column;
  gap: 16px;
`

/** The support card's main action, spanning the card. */
export const CardButton = styled(FilledButton)`
  width: 100%;
  min-height: 52px;

  & ${Label} {
    font-size: 16px;
    font-weight: 600;
  }
`

/** A compact outlined button for secondary actions beside a heading or a line of text. */
export const SmallOutlinedButton = styled(OutlinedButton)`
  min-height: 32px;
  padding-inline: 16px;
  flex-shrink: 0;
`

export const Presets = styled.div`
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
`

export const PresetTile = styled.button<{ $selected: boolean }>`
  ${buttonReset};

  height: 80px;
  padding: 0 4px;

  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;

  border-radius: 8px;
  color: var(--theme-on-surface);
  cursor: pointer;

  transition:
    border-color 150ms linear,
    background-color 150ms linear;

  ${props =>
    props.$selected
      ? css`
          border: 2px solid var(--theme-amber);
          background-color: rgb(from var(--theme-amber) r g b / 0.08);
          color: var(--theme-amber);
        `
      : css`
          border: 1px solid var(--theme-outline-variant);
          background-color: rgb(from var(--theme-surface) r g b / 0.35);

          &:hover {
            background-color: rgb(from var(--theme-on-surface) r g b / 0.04);
          }
        `}

  &:focus-visible {
    outline: 3px solid var(--theme-grey-blue);
    outline-offset: 2px;
  }
`

export const PresetAmount = styled.span`
  ${titleLarge};
  font-size: 32px;
  line-height: 36px;
`

export const PresetPeriod = styled.span`
  ${bodySmall};
  color: var(--theme-on-surface-variant);
`

export const FieldNote = styled.div<{ $error?: boolean }>`
  ${bodySmall};
  padding: 4px 12px 0;
  color: ${props => (props.$error ? 'var(--theme-error)' : 'var(--theme-on-surface-variant)')};
`

export const DollarSign = styled.span`
  color: var(--theme-on-surface-variant);
`

const GoalTagRoot = styled.div`
  ${labelLarge};
  height: 32px;
  padding: 0 2px 0 12px;

  display: flex;
  align-items: center;
  gap: 8px;

  border: 1px solid rgb(from var(--theme-primary) r g b / 0.5);
  border-radius: 8px;
  background-color: rgb(from var(--theme-primary) r g b / 0.16);
  color: var(--theme-on-surface);
`

const GoalTagIcon = styled(MaterialIcon)`
  flex-shrink: 0;
  color: var(--theme-on-surface-variant);
`

const GoalTagText = styled(EllipsizedText)`
  flex: 1 1 auto;
  min-width: 0;
`

const GoalTagRemoveButton = styled(IconButton)`
  width: 28px;
  min-height: 28px;
  flex-shrink: 0;
`

/**
 * The goal the support card's payment goes toward, with a button to stop making it toward the
 * goal.
 */
export function FundingGoalTag({
  title,
  disabled,
  onRemove,
}: {
  title: string
  /** Whether the goal can't be removed right now. */
  disabled?: boolean
  onRemove: () => void
}) {
  const { t } = useTranslation()
  const removeLabel = t('support.goalTag.remove', 'Remove goal')
  return (
    <GoalTagRoot data-testid='funding-goal-tag'>
      <GoalTagIcon icon='flag' size={18} />
      <GoalTagText
        text={t('support.goalTag.toward', { defaultValue: 'Toward: {{title}}', title })}
        position='bottom'
      />
      <Tooltip text={removeLabel} position='top' tabIndex={-1}>
        <GoalTagRemoveButton
          icon={<MaterialIcon icon='close' size={18} />}
          ariaLabel={removeLabel}
          testName='funding-goal-tag-remove'
          disabled={disabled}
          onClick={onRemove}
        />
      </Tooltip>
    </GoalTagRoot>
  )
}
