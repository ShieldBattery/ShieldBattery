import { TFunction } from 'i18next'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import styled, { css } from 'styled-components'
import {
  HotkeyProblemKind,
  HotkeyProblems,
  worstHotkeyProblem,
} from '../../../../common/hotkeys/hotkey-problems'
import {
  SCR_HOTKEY_ACTIONS,
  SCR_HOTKEY_UNITS,
  ScrHotkeyAction,
} from '../../../../common/hotkeys/scr-hotkey-data'
import {
  ALL_SCR_HOTKEY_UNIT_KINDS,
  isScrHotkeyKey,
  ScrHotkeyCardKind,
  ScrHotkeyKeys,
  ScrHotkeyRace,
  ScrHotkeyUnit,
  ScrHotkeyUnitKind,
  unitsWithScrHotkey,
} from '../../../../common/hotkeys/scr-hotkeys'
import { TextButton } from '../../../material/button'
import { buttonReset } from '../../../material/button-reset'
import {
  bodyMedium,
  bodySmall,
  labelMedium,
  labelSmall,
  titleSmall,
} from '../../../styles/typography'
import { CommandIcon } from './command-icon'
import { Keycap, KeyCapture } from './key-capture'
import { ProblemBadge, problemColor } from './problem-badge'
import { getScrHotkeyActionLabel, getScrHotkeyUnitName } from './scr-hotkey-labels'

/** How many other units a binding names before summarizing the rest as a count. */
const SHARED_UNITS_NAMED = 4

function getUnitKindLabel(kind: ScrHotkeyUnitKind, t: TFunction): string {
  switch (kind) {
    case 'ground':
      return t('settings.game.hotkeys.unitKinds.ground', 'Ground units')
    case 'air':
      return t('settings.game.hotkeys.unitKinds.air', 'Air units')
    case 'basicBuilding':
      return t('settings.game.hotkeys.unitKinds.basicBuildings', 'Basic buildings')
    case 'advancedBuilding':
      return t('settings.game.hotkeys.unitKinds.advancedBuildings', 'Advanced buildings')
    default:
      return kind satisfies never
  }
}

function getCardLabel(kind: ScrHotkeyCardKind, t: TFunction): string {
  switch (kind) {
    case 'general':
      return t('settings.game.hotkeys.cards.general', 'Commands')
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

/** How a command's key is written on its cap. */
function scrHotkeyKeyLabel(key: string): string {
  return key.toUpperCase()
}

const Layout = styled.div`
  display: grid;
  grid-template-columns: 224px minmax(0, 1fr);
  gap: 24px;
  align-items: start;
`

const UnitList = styled.div`
  display: flex;
  flex-direction: column;
  gap: 16px;
`

const UnitGroup = styled.div`
  display: flex;
  flex-direction: column;
  gap: 2px;
`

const UnitGroupTitle = styled.div`
  ${labelMedium};
  padding: 0 12px 4px;
  color: var(--theme-on-surface-variant);
`

const UnitButton = styled.button<{ $selected: boolean }>`
  ${buttonReset};
  ${bodyMedium};
  min-height: 36px;
  padding: 4px 8px;

  display: flex;
  align-items: center;
  gap: 10px;

  border-radius: 6px;
  color: var(--theme-on-surface);
  cursor: pointer;
  text-align: left;

  &:hover {
    background: var(--theme-container-high);
  }

  &:focus-visible {
    outline: 3px solid var(--theme-grey-blue);
    outline-offset: -3px;
  }

  ${props =>
    props.$selected &&
    css`
      background: var(--theme-container-highest);
      &:hover {
        background: var(--theme-container-highest);
      }
    `}
`

const UnitName = styled.span`
  flex-grow: 1;
`

const UnitPanel = styled.div`
  display: flex;
  flex-direction: column;
  gap: 24px;
`

const Cards = styled.div`
  display: flex;
  flex-wrap: wrap;
  gap: 24px;
`

const Card = styled.div`
  display: flex;
  flex-direction: column;
  gap: 8px;
`

const CardTitle = styled.div`
  ${titleSmall};
  color: var(--theme-on-surface-variant);
`

const CELL_SIZE = 72

/** SC:R's command card: three columns by three rows. */
const CardGrid = styled.div`
  padding: 6px;

  display: grid;
  grid-template-columns: repeat(3, ${CELL_SIZE}px);
  grid-template-rows: repeat(3, ${CELL_SIZE}px);
  gap: 4px;

  border-radius: 8px;
  background: var(--theme-container-lowest);
`

const CommandButton = styled.button<{
  $x: number
  $y: number
  $selected: boolean
  $problem: HotkeyProblemKind | undefined
}>`
  ${buttonReset};
  grid-column: ${props => props.$x};
  grid-row: ${props => props.$y};
  position: relative;
  padding: 4px;

  display: flex;
  align-items: center;
  justify-content: center;

  border-radius: 4px;
  border: 1px solid var(--theme-outline-variant);
  background: var(--theme-container);
  color: var(--theme-on-surface);
  cursor: pointer;

  &:hover {
    background: var(--theme-container-high);
  }

  &:focus-visible {
    outline: 3px solid var(--theme-grey-blue);
    outline-offset: 1px;
  }

  ${props =>
    props.$problem &&
    css`
      border-color: ${problemColor(props.$problem)};
      background: rgb(from ${problemColor(props.$problem)} r g b / 0.1);
    `}

  ${props =>
    props.$selected &&
    css`
      border-color: var(--theme-primary);
      box-shadow: 0 0 0 1px var(--theme-primary);
    `}
`

const CommandFallbackLabel = styled.span`
  ${labelSmall};
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
  text-align: center;
  color: var(--theme-on-surface-variant);
`

const CommandKey = styled(Keycap).attrs({ $small: true })`
  position: absolute;
  right: 3px;
  bottom: 3px;
`

const EmptyCell = styled.div<{ $x: number; $y: number }>`
  grid-column: ${props => props.$x};
  grid-row: ${props => props.$y};
  border-radius: 4px;
  background: var(--theme-container-low);
`

const Rebind = styled.div`
  padding: 16px;

  display: flex;
  flex-direction: column;
  gap: 12px;

  border-radius: 8px;
  background: var(--theme-container-low);
`

const RebindHeader = styled.div`
  display: flex;
  align-items: center;
  gap: 12px;
`

const RebindTitle = styled.div`
  ${titleSmall};
  flex-grow: 1;
`

const RebindDetails = styled.div`
  ${bodySmall};
  display: flex;
  flex-direction: column;
  gap: 4px;
  color: var(--theme-on-surface-variant);
`

const DefaultKey = styled.div`
  display: flex;
  align-items: center;
  gap: 8px;
`

const ProblemText = styled.div<{ $kind: HotkeyProblemKind }>`
  ${bodySmall};
  color: ${props => problemColor(props.$kind)};
`

const Instructions = styled.div`
  ${bodyMedium};
  padding: 24px 0;
  color: var(--theme-on-surface-variant);
`

function CommandCard({
  unit,
  kind,
  actions,
  keys,
  problems,
  selectedAction,
  onSelectAction,
}: {
  unit: ScrHotkeyUnit
  kind: ScrHotkeyCardKind
  actions: ReadonlyArray<ScrHotkeyAction>
  keys: Readonly<ScrHotkeyKeys>
  problems: HotkeyProblems
  selectedAction: ScrHotkeyAction | undefined
  onSelectAction: (action: ScrHotkeyAction) => void
}) {
  const { t } = useTranslation()
  const taken = new Set(
    actions.map(action => `${SCR_HOTKEY_ACTIONS[action].x},${SCR_HOTKEY_ACTIONS[action].y}`),
  )
  const empty = []
  for (let y = 1; y <= 3; y++) {
    for (let x = 1; x <= 3; x++) {
      if (!taken.has(`${x},${y}`)) {
        empty.push(<EmptyCell key={`${x},${y}`} $x={x} $y={y} />)
      }
    }
  }

  return (
    <Card>
      {unit.cards.length > 1 ? <CardTitle>{getCardLabel(kind, t)}</CardTitle> : null}
      <CardGrid>
        {actions.map(action => {
          const info = SCR_HOTKEY_ACTIONS[action]
          const label = getScrHotkeyActionLabel(action, t)
          const key = keys[action]
          const problem = problems.get(action)?.kind
          return (
            <CommandButton
              key={action}
              type='button'
              title={label}
              aria-label={label}
              $x={info.x}
              $y={info.y}
              $selected={action === selectedAction}
              $problem={problem}
              onClick={() => onSelectAction(action)}
              data-testid={`hotkey-command-${action}`}>
              <CommandIcon
                frame={info.icon}
                size={CELL_SIZE - 16}
                fallback={<CommandFallbackLabel>{label}</CommandFallbackLabel>}
              />
              <CommandKey $problem={problem}>
                {key === null ? '!' : scrHotkeyKeyLabel(key)}
              </CommandKey>
            </CommandButton>
          )
        })}
        {empty}
      </CardGrid>
    </Card>
  )
}

function RebindPanel({
  action,
  unit,
  keys,
  problems,
  capturing,
  onStartCapture,
  onCancelCapture,
  onRebind,
}: {
  action: ScrHotkeyAction
  unit: ScrHotkeyUnit
  keys: Readonly<ScrHotkeyKeys>
  problems: HotkeyProblems
  capturing: boolean
  onStartCapture: () => void
  onCancelCapture: () => void
  onRebind: (action: ScrHotkeyAction, key: string) => void
}) {
  const { t } = useTranslation()
  const [rejectedKey, setRejectedKey] = useState(false)
  const info = SCR_HOTKEY_ACTIONS[action]
  const key = keys[action]
  const problem = problems.get(action)
  const others = unitsWithScrHotkey(action).filter(other => other !== unit)
  const named = others
    .slice(0, SHARED_UNITS_NAMED)
    .map(other => getScrHotkeyUnitName(other.unitId, t))
  const unnamed = others.length - named.length

  let problemText: { kind: HotkeyProblemKind; text: string } | undefined
  if (rejectedKey) {
    problemText = {
      kind: 'conflict',
      text: t(
        'settings.game.hotkeys.commandKeyRule',
        "StarCraft only accepts a letter or one of ` ' , . ; [ \\ ] for commands.",
      ),
    }
  } else if (problem?.kind === 'unassigned') {
    problemText = {
      kind: 'unassigned',
      text: t(
        'settings.game.hotkeys.commandUnassigned',
        'Another command on the same card took this key. Choose a new one.',
      ),
    }
  } else if (problem?.kind === 'conflict') {
    problemText = {
      kind: 'conflict',
      text: t('settings.game.hotkeys.conflictsWith', 'Conflicts with {{commands}}', {
        commands: problem.with.map(other => getScrHotkeyActionLabel(other, t)).join(', '),
      }),
    }
  }

  return (
    <Rebind>
      <RebindHeader>
        <CommandIcon frame={info.icon} size={40} />
        <RebindTitle>{getScrHotkeyActionLabel(action, t)}</RebindTitle>
        <KeyCapture
          keyLabel={key === null ? undefined : scrHotkeyKeyLabel(key)}
          capturing={capturing}
          problem={problem?.kind}
          onStartCapture={() => {
            setRejectedKey(false)
            onStartCapture()
          }}
          onCancel={onCancelCapture}
          onKey={event => {
            const pressed = event.key.toLowerCase()
            if (!event.ctrlKey && !event.altKey && !event.metaKey && isScrHotkeyKey(pressed)) {
              setRejectedKey(false)
              onRebind(action, pressed)
            } else {
              setRejectedKey(true)
            }
          }}
          testName='hotkey-command-capture'
        />
      </RebindHeader>
      <RebindDetails>
        <DefaultKey>
          {t('settings.game.hotkeys.defaultKey', 'Default key')}
          <Keycap $small={true}>{scrHotkeyKeyLabel(info.defaultKey)}</Keycap>
          {key !== info.defaultKey ? (
            <TextButton
              label={t('settings.game.hotkeys.useDefault', 'Use default')}
              onClick={() => onRebind(action, info.defaultKey)}
            />
          ) : null}
        </DefaultKey>
        {others.length > 0 ? (
          <div>
            {unnamed > 0
              ? t('settings.game.hotkeys.sharedWithMore', {
                  defaultValue_one: 'Also changes it for {{units}} and {{count}} more unit',
                  defaultValue_other: 'Also changes it for {{units}} and {{count}} more units',
                  units: named.join(', '),
                  count: unnamed,
                })
              : t('settings.game.hotkeys.sharedWith', 'Also changes it for {{units}}', {
                  units: named.join(', '),
                })}
          </div>
        ) : null}
      </RebindDetails>
      {problemText ? <ProblemText $kind={problemText.kind}>{problemText.text}</ProblemText> : null}
    </Rebind>
  )
}

export function CommandHotkeys({
  race,
  keys,
  problems,
  onRebind,
}: {
  race: ScrHotkeyRace
  keys: Readonly<ScrHotkeyKeys>
  problems: HotkeyProblems
  onRebind: (action: ScrHotkeyAction, key: string) => void
}) {
  const { t } = useTranslation()
  const units = SCR_HOTKEY_UNITS.filter(unit => unit.race === race)
  const [unit, setUnit] = useState<ScrHotkeyUnit | undefined>(undefined)
  const [action, setAction] = useState<ScrHotkeyAction | undefined>(undefined)
  const [capturing, setCapturing] = useState(false)

  return (
    <Layout>
      <UnitList>
        {ALL_SCR_HOTKEY_UNIT_KINDS.map(kind => {
          const ofKind = units.filter(u => u.kind === kind)
          if (!ofKind.length) {
            return null
          }
          return (
            <UnitGroup key={kind}>
              <UnitGroupTitle>{getUnitKindLabel(kind, t)}</UnitGroupTitle>
              {ofKind.map(u => {
                const problem = worstHotkeyProblem([u], problems)
                return (
                  <UnitButton
                    key={u.unitId}
                    type='button'
                    $selected={u === unit}
                    onClick={() => {
                      setUnit(u)
                      setAction(undefined)
                      setCapturing(false)
                    }}
                    data-testid={`hotkey-unit-${u.unitId}`}>
                    <CommandIcon frame={u.icon} size={28} />
                    <UnitName>{getScrHotkeyUnitName(u.unitId, t)}</UnitName>
                    {problem ? <ProblemBadge kind={problem} /> : null}
                  </UnitButton>
                )
              })}
            </UnitGroup>
          )
        })}
      </UnitList>

      {unit ? (
        <UnitPanel>
          <Cards>
            {unit.cards.map(card => (
              <CommandCard
                key={card.kind}
                unit={unit}
                kind={card.kind}
                actions={card.actions}
                keys={keys}
                problems={problems}
                selectedAction={action}
                onSelectAction={a => {
                  setAction(a)
                  // Choosing a command waits for its key straight away, as SC:R's editor does.
                  setCapturing(true)
                }}
              />
            ))}
          </Cards>
          {action ? (
            <RebindPanel
              key={action}
              action={action}
              unit={unit}
              keys={keys}
              problems={problems}
              capturing={capturing}
              onStartCapture={() => setCapturing(true)}
              onCancelCapture={() => setCapturing(false)}
              onRebind={(a, key) => {
                onRebind(a, key)
                setCapturing(false)
              }}
            />
          ) : (
            <Instructions>
              {t(
                'settings.game.hotkeys.commandInstructions',
                'Choose a command, then assign a hotkey.',
              )}
            </Instructions>
          )}
        </UnitPanel>
      ) : (
        <Instructions>
          {t(
            'settings.game.hotkeys.unitInstructions',
            'Choose a unit or building to see its command card.',
          )}
        </Instructions>
      )}
    </Layout>
  )
}
