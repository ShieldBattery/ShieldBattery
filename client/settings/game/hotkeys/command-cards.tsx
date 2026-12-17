import { TFunction } from 'i18next'
import { useTranslation } from 'react-i18next'
import styled, { css, keyframes } from 'styled-components'
import { SCR_HOTKEY_ACTIONS, ScrHotkeyAction } from '../../../../common/hotkeys/scr-hotkey-data'
import {
  getScrHotkeyPosition,
  ScrHotkeyCard,
  ScrHotkeyCardKind,
  ScrHotkeyKeys,
  ScrHotkeyUnit,
} from '../../../../common/hotkeys/scr-hotkeys'
import { buttonReset } from '../../../material/button-reset'
import { Tooltip } from '../../../material/tooltip'
import { labelMedium, labelSmall } from '../../../styles/typography'
import { CommandIcon } from './command-icon'
import { getScrHotkeyKeyLabel, Keycap, KeycapTone } from './keycap'
import { getScrHotkeyActionLabel, getScrHotkeyUnitName } from './scr-hotkey-labels'

function getCardLabel(unit: ScrHotkeyUnit, kind: ScrHotkeyCardKind, t: TFunction): string {
  switch (kind) {
    case 'general':
      return getScrHotkeyUnitName(unit.unitId, t)
    case 'basicStructures':
      return t('settings.game.hotkeys.cards.basicStructures', 'Basic structures')
    case 'advancedStructures':
      return t('settings.game.hotkeys.cards.advancedStructures', 'Advanced structures')
    case 'uncloaked':
      return t('settings.game.hotkeys.cards.uncloaked', 'Uncloaked')
    case 'cloaked':
      return t('settings.game.hotkeys.cards.cloaked', 'Cloaked')
    case 'tankMode':
      return t('settings.game.hotkeys.cards.tankMode', 'Tank mode')
    case 'siegeMode':
      return t('settings.game.hotkeys.cards.siegeMode', 'Siege mode')
    case 'lifted':
      return t('settings.game.hotkeys.cards.lifted', 'Lifted off')
    case 'burrowed':
      return t('settings.game.hotkeys.cards.burrowed', 'Burrowed')
    default:
      return kind satisfies never
  }
}

/** The commands whose keys the player last changed, to point out on the cards. */
export interface HotkeyChange {
  /** Tells this change from an earlier one of the same commands. */
  id: number
  actions: ReadonlyArray<ScrHotkeyAction>
}

const Cards = styled.div`
  display: flex;
  flex-wrap: wrap;
  gap: 16px;
`

const Card = styled.div`
  display: flex;
  flex-direction: column;
  gap: 4px;
`

const CardTitle = styled.div`
  ${labelMedium};
  color: var(--theme-on-surface-variant);
`

const CELL_SIZE = 56

/** SC:R's command card: three columns by three rows. */
const CardGrid = styled.div`
  padding: 6px;

  display: grid;
  grid-template-columns: repeat(3, ${CELL_SIZE}px);
  grid-template-rows: repeat(3, ${CELL_SIZE}px);
  gap: 4px;

  border-radius: 8px;
  background: var(--theme-container-low);
`

const CommandCell = styled(Tooltip)<{ $x: number; $y: number }>`
  grid-column: ${props => props.$x};
  grid-row: ${props => props.$y};
`

const CommandButton = styled.button<{ $conflict: boolean }>`
  ${buttonReset};
  position: relative;
  width: 100%;
  height: 100%;
  padding: 4px;

  display: flex;
  align-items: flex-start;
  justify-content: flex-start;

  border-radius: 4px;
  background: var(--theme-container-high);
  color: var(--theme-on-surface);
  cursor: pointer;

  &:hover {
    background: var(--theme-container-highest);
  }

  &:focus-visible {
    outline: 3px solid var(--theme-grey-blue);
    outline-offset: 1px;
  }

  ${props =>
    props.$conflict &&
    css`
      box-shadow: inset 0 0 0 1px var(--theme-negative);
    `}
`

const highlightFade = keyframes`
  from {
    opacity: 1;
  }
  to {
    opacity: 0;
  }
`

/** Points out a command whose key just changed, then fades away. */
const ChangedHighlight = styled.div`
  position: absolute;
  inset: 0;

  border: 2px solid var(--theme-amber);
  border-radius: 4px;
  pointer-events: none;

  animation: ${highlightFade} 1s linear 2s both;
`

const CommandFallbackLabel = styled.span`
  ${labelSmall};
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  color: var(--theme-on-surface-variant);
`

const CommandKey = styled(Keycap)`
  position: absolute;
  right: 3px;
  bottom: 3px;
`

const EmptyCell = styled.div<{ $x: number; $y: number }>`
  grid-column: ${props => props.$x};
  grid-row: ${props => props.$y};
  border-radius: 4px;
  background: var(--theme-container-lowest);
`

const CARD_CELLS = [1, 2, 3].flatMap(y => [1, 2, 3].map(x => ({ x, y })))

function CommandCard({
  unit,
  card,
  keys,
  conflicts,
  lastChange,
  onSelectAction,
}: {
  unit: ScrHotkeyUnit
  card: ScrHotkeyCard
  keys: Readonly<ScrHotkeyKeys>
  conflicts: ReadonlyMap<ScrHotkeyAction, unknown>
  lastChange: HotkeyChange | undefined
  onSelectAction: (action: ScrHotkeyAction) => void
}) {
  const { t } = useTranslation()

  return (
    <Card>
      <CardTitle>{getCardLabel(unit, card.kind, t)}</CardTitle>
      <CardGrid>
        {CARD_CELLS.map(({ x, y }) => {
          const action = card.actions.find(a => {
            const position = getScrHotkeyPosition(unit, a)
            return position.x === x && position.y === y
          })
          if (!action) {
            return <EmptyCell key={`${x},${y}`} $x={x} $y={y} />
          }

          const info = SCR_HOTKEY_ACTIONS[action]
          const label = getScrHotkeyActionLabel(action, t)
          const key = keys[action]
          const hasConflict = conflicts.has(action)
          let tone: KeycapTone = key === info.defaultKey ? 'default' : 'changed'
          if (hasConflict) {
            tone = 'conflict'
          }
          const tooltip =
            key === info.defaultKey
              ? label
              : t('settings.game.hotkeys.commandTooltip', '{{command}} (default {{key}})', {
                  command: label,
                  key: getScrHotkeyKeyLabel(info.defaultKey),
                })
          return (
            <CommandCell
              key={`${x},${y}`}
              $x={x}
              $y={y}
              text={tooltip}
              position='top'
              tabIndex={-1}>
              <CommandButton
                type='button'
                aria-label={`${label} (${getScrHotkeyKeyLabel(key)})`}
                $conflict={hasConflict}
                onClick={() => onSelectAction(action)}
                data-testid={`hotkey-command-${action}`}>
                <CommandIcon
                  frame={info.icon}
                  size={40}
                  fallback={<CommandFallbackLabel>{label}</CommandFallbackLabel>}
                />
                <CommandKey hotkey={key} tone={tone} />
                {lastChange?.actions.includes(action) ? (
                  <ChangedHighlight key={lastChange.id} />
                ) : null}
              </CommandButton>
            </CommandCell>
          )
        })}
      </CardGrid>
    </Card>
  )
}

/** A unit's command cards, each command showing its key. */
export function CommandCards({
  unit,
  keys,
  conflicts,
  lastChange,
  onSelectAction,
}: {
  unit: ScrHotkeyUnit
  keys: Readonly<ScrHotkeyKeys>
  conflicts: ReadonlyMap<ScrHotkeyAction, unknown>
  lastChange: HotkeyChange | undefined
  onSelectAction: (action: ScrHotkeyAction) => void
}) {
  return (
    <Cards>
      {unit.cards.map(card => (
        <CommandCard
          key={card.kind}
          unit={unit}
          card={card}
          keys={keys}
          conflicts={conflicts}
          lastChange={lastChange}
          onSelectAction={onSelectAction}
        />
      ))}
    </Cards>
  )
}
