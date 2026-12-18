import { TFunction } from 'i18next'
import { useAtomValue } from 'jotai'
import { ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { ReadonlyDeep } from 'type-fest'
import { MAP_DOWNLOAD_FAILED_MESSAGE } from '../../common/games/game-status'
import { TypedIpcRenderer } from '../../common/ipc'
import { filterColorCodes, MapInfoJson, SbMapId, tilesetToName } from '../../common/maps'
import { ALL_RACE_CHARS, RaceChar, raceCharToLabel } from '../../common/races'
import { ALL_SANDBOX_CHEATS, SandboxCheat } from '../../common/sandbox/sandbox-cheats'
import { SandboxScenarioSummary } from '../../common/sandbox/scenario'
import { SbUserId } from '../../common/users/sb-user-id'
import { ActiveGameError, ActiveGameQuitError } from '../active-game/wait-for-active-game'
import { useSelfUser } from '../auth/auth-utils'
import { ConnectedAvatar } from '../avatars/avatar'
import { openDialog } from '../dialogs/action-creators'
import { DialogType } from '../dialogs/dialog-type'
import { useRelativeTimeText } from '../i18n/date-formats'
import { TransInterpolation } from '../i18n/i18next'
import { numberFormat, useFormat } from '../i18n/locale-formats'
import { MaterialIcon } from '../icons/material/material-icon'
import { LoadErrorRow } from '../lists/load-error-row'
import { isInLobby } from '../lobbies/lobby-reducer'
import { RacePicker, RacePickerSize, StyledRaceIcon } from '../lobbies/race-picker'
import { SectionLabel } from '../lobbies/room/room-parts'
import logger from '../logging/logger'
import { getMapInfo } from '../maps/action-creators'
import { isInDraftAtom } from '../matchmaking/draft-atoms'
import { isMatchmakingAtom } from '../matchmaking/matchmaking-atoms'
import { FilledButton, IconButton, OutlinedButton } from '../material/button'
import { buttonReset } from '../material/button-reset'
import { CheckBox } from '../material/check-box'
import { EllipsizedText } from '../material/ellipsized-text'
import { FilterChip } from '../material/filter-chip'
import { DestructiveMenuItem, MenuItem } from '../material/menu/item'
import { MenuList } from '../material/menu/menu'
import { Popover, usePopoverController, useRefAnchorPosition } from '../material/popover'
import { Tooltip } from '../material/tooltip'
import { push } from '../navigation/routing'
import { DotsIndicator, LoadingDotsArea } from '../progress/dots'
import { useUserLocalStorageValue } from '../react/state-hooks'
import { useAppDispatch, useAppSelector } from '../redux-hooks'
import { healthChecked } from '../starcraft/health-checked'
import { ContainerLevel, containerStyles, getRaceColor } from '../styles/colors'
import {
  bodyMedium,
  bodySmall,
  labelLarge,
  labelMedium,
  singleLine,
  titleLarge,
  titleMedium,
} from '../styles/typography'
import {
  isInNonSandboxGame,
  SandboxComputer,
  SandboxSetup,
  SandboxTeams,
  startSandboxGame,
} from './action-creators'
import { SandboxStage, StageMark } from './sandbox-stage'
import { NamedStartLocation, nameStartLocations, startLocationLabel } from './start-locations'

// The page's vertical rhythm, which the stage's size is worked out from.
const PAGE_PADDING_TOP = 24
const PAGE_PADDING_BOTTOM = 16
const BLOCK_GAP = 24
const COLUMN_GAP = 32
const HEADER_HEIGHT = 52
const HINT_LINE_HEIGHT = 20
/** The hint under the stage: its gap above and one line of text. */
const HINT_HEIGHT = 8 + HINT_LINE_HEIGHT
/** The space kept between the hint and the strip over the status bar. */
const HINT_CLEARANCE = 8
/** The page background kept over the sticky status bar, so nothing scrolls right up to it. */
const STATUS_BAR_STRIP = 24
const STATUS_BAR_HEIGHT = 80

const STAGE_MIN = 280
const STAGE_MAX = 592
/** The smallest the stage gets when the window is too narrow for anything else. */
const STAGE_FLOOR = 200

const ipcRenderer = new TypedIpcRenderer()

const amountFormat = numberFormat()

// The player rows' grid: avatar | name | race picker | AI | start | remove.
const ROW_PADDING = 12
const ROW_GAP = 12
const AVATAR_COLUMN = 40
const RACE_COLUMN = 156
const AI_COLUMN = 64
const START_COLUMN = 120
const REMOVE_COLUMN = 40
const NAME_MIN = 96
/** The narrowest the right column gets: what a player row needs with the smallest name column. */
const RIGHT_COLUMN_MIN =
  2 +
  2 * ROW_PADDING +
  AVATAR_COLUMN +
  RACE_COLUMN +
  AI_COLUMN +
  START_COLUMN +
  REMOVE_COLUMN +
  5 * ROW_GAP +
  NAME_MIN

/**
 * Returns the stage's size for a scroll area whose content box is `width` x `height`, with a hint
 * under the stage that is `hintWidth` wide on one line: as tall as fits above the status bar with
 * the header and the hint (wrapped to the stage's width), up to {@link STAGE_MAX}, and never so
 * wide that the right column gets narrower than its player rows need. It only goes below
 * {@link STAGE_MIN} to keep the hint clear of the status bar, and never below
 * {@link STAGE_FLOOR}; a window too small even for that scrolls.
 */
function stageSizeFor(width: number, height: number, hintWidth: number): number {
  const available =
    height -
    PAGE_PADDING_TOP -
    HEADER_HEIGHT -
    BLOCK_GAP -
    HINT_HEIGHT -
    HINT_CLEARANCE -
    STATUS_BAR_STRIP -
    STATUS_BAR_HEIGHT -
    PAGE_PADDING_BOTTOM
  const byWidth = width - COLUMN_GAP - RIGHT_COLUMN_MIN
  let size = Math.min(available, STAGE_MAX, byWidth)
  // The hint is as wide as the stage, so a smaller stage can wrap it onto more lines, which leave
  // less room for the stage. A few rounds settle it.
  for (let i = 0; i < 4; i++) {
    const lines = Math.max(1, Math.ceil(hintWidth / Math.max(size, STAGE_MIN)))
    const room = available - (lines - 1) * HINT_LINE_HEIGHT
    size = Math.max(Math.min(STAGE_MIN, room), Math.min(room, STAGE_MAX, byWidth))
  }
  return Math.floor(Math.max(STAGE_FLOOR, size))
}

/** Which rules a sandbox game on a map with UMS content is played under. */
type SandboxRules = 'map' | 'melee'

/** The local user's place in the players list. */
const YOU = 'you'

/** A computer opponent being set up. `id` tells computers apart while the list changes. */
interface ComputerEntry extends SandboxComputer {
  id: number
}

const RESOURCE_CHOICES = [undefined, 10_000, 100_000] as const
type ResourceChoice = (typeof RESOURCE_CHOICES)[number]

/**
 * The choices made the last time a sandbox game was started, to fill the page in with next time.
 * Start locations and the slot played only make sense on the map they were picked on, so they're
 * only kept for the map last started.
 */
interface RememberedSandboxSetup {
  race: RaceChar
  computerRaces: RaceChar[]
  /** Whether each computer's AI is off, in the order of `computerRaces`. */
  computerAiOff?: boolean[]
  teams: SandboxTeams
  rules: SandboxRules
  resources?: number
  cheats: SandboxCheat[]
  mapId?: SbMapId
  startLocation?: number
  /** Each computer's start location, in the order of `computerRaces` (`null` for none). */
  computerStartLocations?: Array<number | null>
  umsPlayerId?: number
}

const REMEMBERED_SETUP_KEY = 'sandbox.lastSetup'

const DEFAULT_SETUP: RememberedSandboxSetup = {
  race: 't',
  computerRaces: [],
  teams: 'freeForAll',
  rules: 'map',
  cheats: [],
}

function toRaceChar(value: unknown): RaceChar | undefined {
  return ALL_RACE_CHARS.find(r => r === value)
}

function toSlot(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < 8
    ? value
    : undefined
}

function validateRememberedSetup(value: unknown): RememberedSandboxSetup | undefined {
  if (!value || typeof value !== 'object') {
    return undefined
  }
  const v = value as Record<string, unknown>
  const resources = RESOURCE_CHOICES.find(r => r !== undefined && r === v.resources)
  const cheats: unknown[] = Array.isArray(v.cheats) ? v.cheats : []
  return {
    race: toRaceChar(v.race) ?? DEFAULT_SETUP.race,
    computerRaces: Array.isArray(v.computerRaces)
      ? v.computerRaces.map(r => toRaceChar(r) ?? 'r').slice(0, 7)
      : [],
    computerAiOff: Array.isArray(v.computerAiOff)
      ? v.computerAiOff.map(off => off === true).slice(0, 7)
      : undefined,
    teams: v.teams === 'versusComputers' ? 'versusComputers' : 'freeForAll',
    rules: v.rules === 'melee' ? 'melee' : 'map',
    resources,
    cheats: ALL_SANDBOX_CHEATS.filter(c => cheats.includes(c)),
    mapId: typeof v.mapId === 'string' ? (v.mapId as SbMapId) : undefined,
    startLocation: toSlot(v.startLocation),
    computerStartLocations: Array.isArray(v.computerStartLocations)
      ? v.computerStartLocations.map(l => toSlot(l) ?? null)
      : undefined,
    umsPlayerId: toSlot(v.umsPlayerId),
  }
}

type Failure =
  | { kind: 'mapDownload' }
  | { kind: 'start' }
  /** The picked scenario's file couldn't be read, for `reason`. */
  | { kind: 'scenario'; reason: string }

type Phase =
  | { kind: 'ready' }
  | { kind: 'starting'; controller: AbortController }
  | { kind: 'failed'; failure: Failure }

function failureText(failure: Failure, t: TFunction) {
  switch (failure.kind) {
    case 'mapDownload':
      return t('sandbox.page.mapDownloadFailed', 'The map could not be downloaded.')
    case 'start':
      return t('sandbox.page.startFailed', 'The game could not be started.')
    case 'scenario':
      return t('sandbox.page.scenarioReadFailed', "The scenario couldn't be opened: {{reason}}", {
        reason: failure.reason,
      })
    default:
      return failure satisfies never
  }
}

function locationName(location: NamedStartLocation, t: TFunction) {
  return location.naming === 'clock'
    ? t('sandbox.page.clockLocation', "{{hour}} o'clock", { hour: location.hour })
    : t('sandbox.page.numberedLocation', 'Location {{number}}', { number: location.number })
}

function placeTooltip(name: string, location: NamedStartLocation, t: TFunction) {
  return location.naming === 'clock'
    ? t('sandbox.page.placeAtClock', "Place {{name}} at {{hour}} o'clock", {
        name,
        hour: location.hour,
      })
    : t('sandbox.page.placeAtNumbered', 'Place {{name}} at location {{number}}', {
        name,
        number: location.number,
      })
}

function computerName(index: number, t: TFunction) {
  return t('sandbox.page.computerName', 'Computer {{number}}', { number: index + 1 })
}

function cheatLabel(cheat: SandboxCheat, t: TFunction) {
  switch (cheat) {
    case 'revealMap':
      return t('sandbox.page.cheat.revealMap', 'Map revealed')
    case 'invincible':
      return t('sandbox.page.cheat.invincible', 'Invincible units')
    case 'fastBuild':
      return t('sandbox.page.cheat.fastBuild', 'Fast build')
    case 'noSupplyLimit':
      return t('sandbox.page.cheat.noSupplyLimit', 'No supply limit')
    case 'noTechRequirements':
      return t('sandbox.page.cheat.noTechRequirements', 'No tech requirements')
    case 'unlimitedEnergy':
      return t('sandbox.page.cheat.unlimitedEnergy', 'Unlimited energy')
    default:
      return cheat satisfies never
  }
}

function resourcesLabel(resources: ResourceChoice, t: TFunction) {
  switch (resources) {
    case undefined:
      return t('sandbox.page.resourcesNormal', 'Normal')
    case 10_000:
      return t('sandbox.page.resources10k', '10,000')
    case 100_000:
      return t('sandbox.page.resources100k', '100,000')
    default:
      return resources satisfies never
  }
}

/** A player slot of a map with UMS content, as its forces list it. */
interface UmsSlot {
  playerId: number
  forceName: string
  computer: boolean
  /** The race the map forces on the slot, if it does. */
  forcedRace?: RaceChar
}

interface UmsForce {
  name: string
  slots: UmsSlot[]
}

function getUmsForces(map: ReadonlyDeep<MapInfoJson>): UmsForce[] {
  return map.mapData.umsForces.map(force => {
    const name = filterColorCodes(force.name).trim()
    return {
      name,
      slots: force.players.map(p => ({
        playerId: p.id,
        forceName: name,
        computer: p.computer,
        forcedRace: p.race !== 'any' ? p.race : undefined,
      })),
    }
  })
}

const Root = styled.div`
  padding-block: ${PAGE_PADDING_TOP}px ${PAGE_PADDING_BOTTOM}px;

  display: flex;
  flex-direction: column;
  gap: ${BLOCK_GAP}px;
`

const Header = styled.div`
  display: flex;
  align-items: center;
  gap: 16px;
`

const TitleBlock = styled.div`
  min-width: 0;

  display: flex;
  flex-direction: column;
`

const Title = styled.h1`
  ${titleLarge};
  margin: 0;
  color: var(--theme-on-surface);
`

const Subtitle = styled(EllipsizedText)`
  ${bodyMedium};
  color: var(--theme-on-surface-variant);
`

const Columns = styled.div<{ $stageSize: number }>`
  display: grid;
  grid-template-columns: ${props => props.$stageSize}px minmax(0, 1fr);
  align-items: start;
  gap: ${COLUMN_GAP}px;
`

const StageColumn = styled.div`
  position: sticky;
  top: ${PAGE_PADDING_TOP}px;

  display: flex;
  flex-direction: column;
  gap: 8px;
`

const Hint = styled.div<{ $hidden?: boolean }>`
  position: relative;
  ${bodyMedium};
  color: var(--theme-on-surface-variant);
  visibility: ${props => (props.$hidden ? 'hidden' : 'visible')};
`

/** An invisible one-line copy of the hint, measured to tell how many lines the real one takes. */
const HintMeasure = styled.span`
  position: absolute;
  top: 0;
  left: 0;
  visibility: hidden;
  white-space: nowrap;
  pointer-events: none;
`

const HintName = styled.span`
  ${labelLarge};
  white-space: nowrap;
  color: var(--theme-on-surface);
`

const RightColumn = styled.div`
  min-width: 0;

  display: flex;
  flex-direction: column;
  gap: ${BLOCK_GAP}px;
`

const Section = styled.div`
  display: flex;
  flex-direction: column;
  gap: 8px;
`

const SectionHeader = styled.div`
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
`

const Overline = styled(SectionLabel)`
  && {
    padding: 0;
  }
`

const SectionDetail = styled.div`
  ${bodyMedium};
  color: var(--theme-on-surface-variant);
  white-space: nowrap;
`

const List = styled.div`
  display: flex;
  flex-direction: column;
  gap: 6px;
`

const ForceLabel = styled(EllipsizedText)`
  ${labelMedium};
  color: var(--theme-on-surface-variant);

  &:not(:first-child) {
    margin-top: 6px;
  }
`

const Row = styled.div<{ $selectable?: boolean; $active?: boolean }>`
  ${containerStyles(ContainerLevel.Low)};
  height: 56px;
  padding-inline: ${ROW_PADDING}px;

  display: grid;
  grid-template-columns:
    ${AVATAR_COLUMN}px minmax(0, 1fr) ${RACE_COLUMN}px ${AI_COLUMN}px ${START_COLUMN}px
    ${REMOVE_COLUMN}px;
  align-items: center;
  column-gap: ${ROW_GAP}px;

  border: 1px solid ${props => (props.$active ? 'var(--theme-amber)' : 'transparent')};
  border-radius: 8px;
  cursor: ${props => (props.$selectable ? 'pointer' : 'default')};

  &:hover {
    background-color: ${props =>
      props.$selectable ? 'var(--theme-container)' : 'var(--theme-container-low)'};
  }
`

const SelfAvatar = styled(ConnectedAvatar)`
  width: 40px;
  height: 40px;
`

const ComputerAvatar = styled.div`
  ${containerStyles(ContainerLevel.High)};
  width: 40px;
  height: 40px;

  display: flex;
  align-items: center;
  justify-content: center;

  border-radius: 50%;
  color: var(--theme-on-surface-variant);
`

const OpenAvatar = styled.div`
  width: 40px;
  height: 40px;

  border: 1px dashed var(--theme-outline);
  border-radius: 50%;
`

const Name = styled(EllipsizedText)<{ $secondary?: boolean }>`
  ${labelLarge};
  min-width: 0;
  color: ${props => (props.$secondary ? 'var(--theme-on-surface-variant)' : 'var(--theme-on-surface)')};
`

const RowRacePicker = styled(RacePicker)`
  display: flex;
`

const RaceValue = styled.div`
  ${bodyMedium};
  min-width: 0;

  display: flex;
  align-items: center;
  gap: 8px;

  color: var(--theme-on-surface);
`

const RaceValueIcon = styled(StyledRaceIcon)<{ $race: RaceChar }>`
  flex-shrink: 0;
  margin: 0 0 0 2px;
  color: ${props => getRaceColor(props.$race)};
`

const RaceValueName = styled.span`
  ${singleLine};
`

const StartCell = styled.div`
  min-width: 0;
  display: flex;
`

const StartChip = styled.div<{ $disabled?: boolean }>`
  ${labelLarge};
  height: 32px;
  max-width: 100%;
  padding: 0 4px 0 12px;

  display: inline-flex;
  align-items: center;
  gap: 4px;

  border: 1px solid
    ${props =>
      props.$disabled ? 'rgb(from var(--theme-on-surface) r g b / 0.12)' : 'var(--theme-outline)'};
  border-radius: 8px;
  color: ${props =>
    props.$disabled
      ? 'rgb(from var(--theme-on-surface) r g b / var(--theme-disabled-opacity))'
      : 'var(--theme-on-surface)'};
`

const StartChipText = styled(EllipsizedText)`
  min-width: 0;
`

const ChipClear = styled.button`
  ${buttonReset};
  flex-shrink: 0;
  width: 24px;
  height: 24px;

  display: flex;
  align-items: center;
  justify-content: center;

  border-radius: 50%;
  color: var(--theme-on-surface-variant);

  &:hover {
    background-color: rgb(from var(--theme-on-surface) r g b / 0.08);
  }

  &:focus-visible {
    outline: 3px solid var(--theme-grey-blue);
  }

  &:disabled {
    color: inherit;
  }
`

const SecondaryText = styled(EllipsizedText)`
  ${bodyMedium};
  min-width: 0;
  color: var(--theme-on-surface-variant);
`

const PlayThisSlot = styled(SecondaryText)`
  visibility: hidden;

  ${Row}:hover & {
    visibility: visible;
  }
`

const RemoveButton = styled(IconButton)`
  && {
    width: 40px;
    height: 40px;
    min-height: 40px;
  }
`

const AddRow = styled.button`
  ${buttonReset};
  ${labelLarge};
  width: 100%;
  height: 56px;

  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;

  border: 1px dashed var(--theme-outline);
  border-radius: 8px;
  color: var(--theme-on-surface-variant);

  &:hover:not(:disabled) {
    background-color: rgb(from var(--theme-on-surface) r g b / 0.04);
  }

  &:focus-visible {
    outline: 3px solid var(--theme-grey-blue);
  }

  &:disabled {
    cursor: default;
    opacity: var(--theme-disabled-opacity);
  }
`

const ChoiceLine = styled.div`
  display: grid;
  grid-template-columns: 88px minmax(0, 1fr);
  align-items: center;
  column-gap: 12px;
`

const ChoiceLabel = styled.div`
  ${bodyMedium};
  color: var(--theme-on-surface-variant);
`

const Chips = styled.div`
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
`

const Helper = styled.p`
  ${bodySmall};
  margin: 0;
  color: var(--theme-on-surface-variant);
`

const Checks = styled.div`
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  column-gap: 12px;

  /* CheckBox's root puts 2px before its box; the box's edge is the column's edge. */
  & > * {
    min-width: 0;
    margin-left: -2px;
  }
`

const StatusBar = styled.div`
  ${containerStyles(ContainerLevel.High)};

  /* Stays in view at the bottom while the right column runs past the window. */
  position: sticky;
  bottom: ${PAGE_PADDING_BOTTOM}px;
  z-index: 3;

  padding: 16px 20px;

  display: flex;
  align-items: center;
  gap: 16px;

  border-radius: 10px;

  /*
   * The page's own background above and below the bar: what scrolls under it is cut off
   * ${STATUS_BAR_STRIP}px above it and doesn't peek out below it. Where nothing scrolls, the strip
   * above sits in the page's gap and shows nothing.
   */
  &::before {
    position: absolute;
    bottom: 100%;
    left: 0;
    right: 0;
    height: ${STATUS_BAR_STRIP}px;

    background-color: var(--theme-surface);
    content: '';
  }

  &::after {
    position: absolute;
    top: 100%;
    left: 0;
    right: 0;
    height: ${PAGE_PADDING_BOTTOM}px;

    background-color: var(--theme-surface);
    content: '';
  }
`

const StatusText = styled.div`
  flex-grow: 1;
  min-width: 0;

  display: flex;
  flex-direction: column;
  gap: 2px;
`

const StatusHeadline = styled(EllipsizedText)`
  ${titleMedium};
  color: var(--theme-on-surface);
`

const StatusDetail = styled(EllipsizedText)<{ $error?: boolean }>`
  ${bodyMedium};
  color: ${props => (props.$error ? 'var(--theme-error)' : 'var(--theme-on-surface-variant)')};
`

const StatusDots = styled.div`
  flex-shrink: 0;
  display: flex;
  align-items: center;
`

const StatusFilledButton = styled(FilledButton)`
  && {
    min-width: 200px;
    min-height: 48px;
  }
`

const StatusOutlinedButton = styled(OutlinedButton)`
  && {
    min-width: 200px;
    min-height: 48px;
  }
`

const StatusButtons = styled.div`
  flex-shrink: 0;
  display: flex;
  align-items: center;
  gap: 12px;
`

const StatusEditButton = styled(OutlinedButton)`
  && {
    min-width: 120px;
    min-height: 48px;
  }
`

const LoadErrorArea = styled.div`
  padding: 32px 16px;
`

const AiCell = styled.div`
  min-width: 0;

  /* CheckBox's root puts 2px before its box; the box's edge is the column's edge. */
  & > * {
    margin-left: -2px;
  }
`

const ScenarioItem = styled.div<{ $active: boolean; $disabled: boolean }>`
  ${containerStyles(ContainerLevel.Low)};
  min-height: 56px;
  padding-inline: ${ROW_PADDING}px 4px;

  display: grid;
  grid-template-columns: 24px minmax(0, 1fr) ${REMOVE_COLUMN}px;
  align-items: center;
  column-gap: ${ROW_GAP}px;

  border: 1px solid ${props => (props.$active ? 'var(--theme-amber)' : 'transparent')};
  border-radius: 8px;
  cursor: ${props => (props.$disabled ? 'default' : 'pointer')};
  color: var(--theme-on-surface-variant);

  &:hover {
    background-color: ${props =>
      props.$disabled ? 'var(--theme-container-low)' : 'var(--theme-container)'};
  }

  &:focus-visible {
    outline: 3px solid var(--theme-grey-blue);
  }
`

const ScenarioText = styled.div`
  min-width: 0;
  padding-block: 8px;

  display: flex;
  flex-direction: column;
`

const ScenarioDetail = styled(EllipsizedText)`
  ${bodySmall};
  color: var(--theme-on-surface-variant);
`

/** One entry of the scenarios list: the blank map, or a saved scenario with its actions. */
function ScenarioListItem({
  icon,
  name,
  detail,
  active,
  disabled,
  onPick,
  scenario,
}: {
  icon: string
  name: string
  detail: string
  active: boolean
  disabled: boolean
  onPick: () => void
  /** The saved scenario the entry is, which can be renamed and deleted. */
  scenario?: SandboxScenarioSummary
}) {
  const { t } = useTranslation()
  const dispatch = useAppDispatch()
  const [anchor, anchorX, anchorY, refreshAnchorPos] = useRefAnchorPosition('right', 'bottom')
  const [menuOpen, openMenu, closeMenu] = usePopoverController({ refreshAnchorPos })
  const actionsLabel = t('sandbox.page.scenarioActions', 'Scenario actions')

  // The menu stays outside the entry: React passes events up from a portal to the components
  // around it, and a click in the menu would otherwise pick the scenario too.
  return (
    <>
      <ScenarioItem
        role='radio'
        aria-checked={active}
        aria-disabled={disabled}
        tabIndex={disabled ? -1 : 0}
        $active={active}
        $disabled={disabled}
        onClick={disabled ? undefined : onPick}
        onKeyDown={event => {
          if (!disabled && (event.key === 'Enter' || event.key === ' ')) {
            event.preventDefault()
            onPick()
          }
        }}>
        <MaterialIcon icon={icon} />
        <ScenarioText>
          <Name text={name} />
          <ScenarioDetail text={detail} />
        </ScenarioText>
        {scenario ? (
          <div>
            <Tooltip text={actionsLabel} position='left' tabIndex={-1} disabled={disabled}>
              <RemoveButton
                ref={anchor}
                icon={<MaterialIcon icon='more_vert' />}
                ariaLabel={actionsLabel}
                disabled={disabled}
                onClick={event => {
                  // The entry would otherwise pick the scenario.
                  event.stopPropagation()
                  openMenu(event)
                }}
              />
            </Tooltip>
          </div>
        ) : (
          <div />
        )}
      </ScenarioItem>
      {scenario ? (
        <Popover
          open={menuOpen}
          onDismiss={closeMenu}
          anchorX={anchorX ?? 0}
          anchorY={anchorY ?? 0}
          originX='right'
          originY='top'>
          <MenuList dense={true}>
            <MenuItem
              icon={<MaterialIcon icon='edit' />}
              text={t('common.actions.rename', 'Rename')}
              onClick={() => {
                closeMenu()
                dispatch(
                  openDialog({
                    type: DialogType.RenameSandboxScenario,
                    initData: { scenarioId: scenario.id, currentName: scenario.name },
                  }),
                )
              }}
            />
            <DestructiveMenuItem
              icon={<MaterialIcon icon='delete' />}
              text={t('common.actions.delete', 'Delete')}
              onClick={() => {
                closeMenu()
                dispatch(
                  openDialog({
                    type: DialogType.DeleteSandboxScenario,
                    initData: { scenarioId: scenario.id, name: scenario.name },
                  }),
                )
              }}
            />
          </MenuList>
        </Popover>
      ) : undefined}
    </>
  )
}

/** A saved scenario's entry, saying when it was last saved and how many units it holds. */
function SavedScenarioItem({
  scenario,
  active,
  disabled,
  onPick,
}: {
  scenario: SandboxScenarioSummary
  active: boolean
  disabled: boolean
  onPick: () => void
}) {
  const { t } = useTranslation()
  const saved = useRelativeTimeText(Date.parse(scenario.updatedAt))
  return (
    <ScenarioListItem
      icon='bookmark'
      name={scenario.name}
      detail={
        scenario.hasDrill
          ? t('sandbox.page.drillDetail', {
              defaultValue: 'Drill · Saved {{saved}} · {{count}} units',
              defaultValue_one: 'Drill · Saved {{saved}} · {{count}} unit',
              saved,
              count: scenario.unitCount,
            })
          : t('sandbox.page.scenarioDetail', {
              defaultValue: 'Saved {{saved}} · {{count}} units',
              defaultValue_one: 'Saved {{saved}} · {{count}} unit',
              saved,
              count: scenario.unitCount,
            })
      }
      active={active}
      disabled={disabled}
      onPick={onPick}
      scenario={scenario}
    />
  )
}

/**
 * The scenarios saved for the map whose hash is `mapHash`, kept up to date as games save them and
 * as they are renamed or deleted. `undefined` until first read.
 */
function useSavedScenarios(mapHash: string): SandboxScenarioSummary[] | undefined {
  const [scenarios, setScenarios] = useState<SandboxScenarioSummary[]>()
  useEffect(() => {
    let current = true
    const load = () => {
      ipcRenderer
        .invoke('sandboxScenarioList', mapHash)
        ?.then(list => {
          if (current) {
            setScenarios(list)
          }
        })
        .catch(err => {
          logger.error(`Error listing sandbox scenarios: ${err?.stack ?? err}`)
          if (current) {
            setScenarios([])
          }
        })
    }
    const onChanged = (_event: unknown, changedHash: string) => {
      if (changedHash === mapHash) {
        load()
      }
    }
    load()
    ipcRenderer.on('sandboxScenariosChanged', onChanged)
    return () => {
      current = false
      ipcRenderer.removeListener('sandboxScenariosChanged', onChanged)
    }
  }, [mapHash])
  return scenarios
}

export interface SandboxPageProps {
  /** The map file the sandbox game is played on. */
  mapId: SbMapId
  /** Where Back goes: the page of the map the file belongs to. */
  backUrl: string
  /** The scroll area the page is in, which the stage is sized to fit. */
  scrollParent: HTMLElement | null
}

/**
 * Sets up and starts a sandbox game on a map file: the players (the user and any number of
 * computers), where they start and how they're teamed up, or on a map with UMS content, whether to
 * play under the map's own settings and as which of its slots, plus what the user starts with.
 */
export function SandboxPage({ mapId, backUrl, scrollParent }: SandboxPageProps) {
  const { t } = useTranslation()
  const dispatch = useAppDispatch()
  const map = useAppSelector(s => s.maps.byId.get(mapId))
  const selfUser = useSelfUser()
  const [loadFailed, setLoadFailed] = useState(false)
  const [loadAttempt, setLoadAttempt] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    dispatch(
      getMapInfo(mapId, {
        signal: controller.signal,
        onSuccess: () => {},
        onError: err => {
          logger.error(`Error loading map [${mapId}] for a sandbox game: ${err?.stack ?? err}`)
          setLoadFailed(true)
        },
      }),
    )
    return () => controller.abort()
  }, [mapId, loadAttempt, dispatch])

  if (map && selfUser) {
    return (
      <SandboxSetupPage
        key={map.id}
        map={map}
        selfUser={selfUser}
        backUrl={backUrl}
        scrollParent={scrollParent}
      />
    )
  }

  return loadFailed ? (
    <LoadErrorArea>
      <LoadErrorRow
        message={t('sandbox.page.mapLoadFailed', "Couldn't load the map")}
        onRetry={() => {
          setLoadFailed(false)
          setLoadAttempt(a => a + 1)
        }}
      />
    </LoadErrorArea>
  ) : (
    <LoadingDotsArea />
  )
}

/**
 * Returns the stage size for the scroll area `scrollParent` and the hint whose one-line width
 * `hintMeasure` shows, kept up to date as either resizes.
 */
function useStageSize(scrollParent: HTMLElement | null, hintMeasure: HTMLElement | null): number {
  const [box, setBox] = useState<{ width: number; height: number }>()
  const [hintWidth, setHintWidth] = useState(0)

  useLayoutEffect(() => {
    if (!scrollParent) {
      return undefined
    }
    const measure = () => {
      const style = getComputedStyle(scrollParent)
      const width =
        scrollParent.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
      const height = scrollParent.clientHeight
      setBox(old => (old?.width === width && old.height === height ? old : { width, height }))
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(scrollParent)
    return () => observer.disconnect()
  }, [scrollParent])

  useLayoutEffect(() => {
    if (!hintMeasure) {
      return undefined
    }
    const measure = () => setHintWidth(hintMeasure.getBoundingClientRect().width)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(hintMeasure)
    return () => observer.disconnect()
  }, [hintMeasure])

  return box ? stageSizeFor(box.width, box.height, hintWidth) : STAGE_MIN
}

function SandboxSetupPage({
  map,
  selfUser,
  backUrl,
  scrollParent,
}: {
  map: ReadonlyDeep<MapInfoJson>
  selfUser: { id: SbUserId; name: string }
  backUrl: string
  scrollParent: HTMLElement | null
}) {
  const { t } = useTranslation()
  const dispatch = useAppDispatch()
  const [hintMeasure, setHintMeasure] = useState<HTMLSpanElement | null>(null)
  const stageSize = useStageSize(scrollParent, hintMeasure)

  const inNonSandboxGame = useAppSelector(s => isInNonSandboxGame(s.gameClient))
  const inLobby = useAppSelector(s => isInLobby(s.lobby))
  const isMatchmaking = useAtomValue(isMatchmakingAtom)
  const isInDraft = useAtomValue(isInDraftAtom)

  const [remembered, storeRemembered] = useUserLocalStorageValue(
    REMEMBERED_SETUP_KEY,
    DEFAULT_SETUP,
    validateRememberedSetup,
  )

  const mapName = filterColorCodes(map.name).trim()
  const { width, height, tileset, startLocations, umsContent, isEud } = map.mapData
  const locations = nameStartLocations(startLocations, width, height)
  const totalSlots = Math.max(1, map.mapData.slots)
  const umsForces = getUmsForces(map)
  const humanSlots = umsForces.flatMap(f => f.slots).filter(s => !s.computer)
  const hasUmsContent = map.kind === 'ums' || umsContent === true
  const forMap = remembered.mapId === map.id ? remembered : undefined
  const knownLocation = (slot: number | null | undefined) =>
    locations.some(l => l.slot === slot) ? (slot ?? undefined) : undefined

  const [race, setRace] = useState(remembered.race)
  const [startLocation, setStartLocation] = useState(() => knownLocation(forMap?.startLocation))
  const [computers, setComputers] = useState<ComputerEntry[]>(() => {
    const taken = new Set<number>()
    if (startLocation !== undefined) {
      taken.add(startLocation)
    }
    return remembered.computerRaces.slice(0, totalSlots - 1).map((computerRace, i) => {
      let location = knownLocation(forMap?.computerStartLocations?.[i])
      if (location !== undefined && taken.has(location)) {
        location = undefined
      } else if (location !== undefined) {
        taken.add(location)
      }
      return {
        id: i + 1,
        race: computerRace,
        startLocation: location,
        aiOff: remembered.computerAiOff?.[i] === true,
      }
    })
  })
  const [active, setActive] = useState<typeof YOU | number>(YOU)
  const [teams, setTeams] = useState(remembered.teams)
  const [chosenRules, setChosenRules] = useState(remembered.rules)
  const [umsPlayerId, setUmsPlayerId] = useState(
    () =>
      humanSlots.find(s => s.playerId === forMap?.umsPlayerId)?.playerId ?? humanSlots[0]?.playerId,
  )
  const [resources, setResources] = useState<ResourceChoice>(remembered.resources as ResourceChoice)
  const [cheats, setCheats] = useState<ReadonlyArray<SandboxCheat>>(remembered.cheats)
  const [phase, setPhase] = useState<Phase>({ kind: 'ready' })
  const amounts = useFormat(amountFormat)
  const savedScenarios = useSavedScenarios(map.hash)
  const [pickedScenarioId, setPickedScenarioId] = useState<string>()
  // A scenario deleted while picked leaves the blank map picked.
  const scenario = savedScenarios?.find(s => s.id === pickedScenarioId)

  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  // A scenario is always played as melee.
  const rules: SandboxRules =
    hasUmsContent && humanSlots.length && !scenario ? chosenRules : 'melee'
  const melee = rules === 'melee'
  const starting = phase.kind === 'starting'
  const playedSlot = humanSlots.find(s => s.playerId === umsPlayerId)
  const activeComputerIndex = computers.findIndex(c => c.id === active)
  const activeName =
    activeComputerIndex === -1 ? selfUser.name : computerName(activeComputerIndex, t)
  const effectiveTeams: SandboxTeams = computers.length >= 2 ? teams : 'freeForAll'
  const slotsFull = computers.length + 1 >= totalSlots

  const placeActive = (slot: number) => {
    const activeLocation =
      activeComputerIndex === -1 ? startLocation : computers[activeComputerIndex].startLocation
    // Clicking the active player's own location puts them back on a random start.
    const target = activeLocation === slot ? undefined : slot
    if (activeComputerIndex === -1) {
      setStartLocation(target)
    } else if (target !== undefined && startLocation === target) {
      setStartLocation(undefined)
    }
    setComputers(
      computers.map((c, i) => {
        if (i === activeComputerIndex) {
          return { ...c, startLocation: target }
        }
        return target !== undefined && c.startLocation === target
          ? { ...c, startLocation: undefined }
          : c
      }),
    )
  }

  const setComputer = (id: number, update: Partial<SandboxComputer>) => {
    setComputers(computers.map(c => (c.id === id ? { ...c, ...update } : c)))
  }

  const addComputer = () => {
    const id = computers.reduce((max, c) => Math.max(max, c.id), 0) + 1
    setComputers([...computers, { id, race: 'r' }])
    setActive(id)
  }

  const removeComputer = (id: number) => {
    setComputers(computers.filter(c => c.id !== id))
    if (active === id) {
      setActive(YOU)
    }
  }

  const pickScenario = (picked: SandboxScenarioSummary | undefined) => {
    setPickedScenarioId(picked?.id)
    if (picked) {
      setCheats(picked.cheats)
    }
    if (phase.kind === 'failed') {
      setPhase({ kind: 'ready' })
    }
  }

  const toggleCheat = (cheat: SandboxCheat, on: boolean) => {
    setCheats(ALL_SANDBOX_CHEATS.filter(c => (c === cheat ? on : cheats.includes(c))))
  }

  const onStartError = (err: Error) => {
    if (!mounted.current) {
      return
    }
    if (err instanceof ActiveGameQuitError) {
      // The app quit the game on purpose (e.g. for a game the user takes part in).
      setPhase({ kind: 'ready' })
      return
    }
    if (err instanceof ActiveGameError && err.launchErrorKind !== undefined) {
      // A dialog of its own explains this failure, and the user can try again once it's fixed.
      setPhase({ kind: 'ready' })
      return
    }
    logger.error(`Error starting a sandbox game on map [${map.id}]: ${err?.stack ?? err}`)
    setPhase({
      kind: 'failed',
      failure: {
        kind:
          err instanceof ActiveGameError && err.message.includes(MAP_DOWNLOAD_FAILED_MESSAGE)
            ? 'mapDownload'
            : 'start',
      },
    })
  }

  const launch = (setup: SandboxSetup) => {
    const controller = new AbortController()
    setPhase({ kind: 'starting', controller })
    dispatch(
      startSandboxGame(map, setup, {
        signal: controller.signal,
        onSuccess: () => {
          if (mounted.current) {
            setPhase({ kind: 'ready' })
          }
        },
        onError: onStartError,
      }),
    )
  }

  const startScenario = async (picked: SandboxScenarioSummary, playDrill: boolean) => {
    const controller = new AbortController()
    setPhase({ kind: 'starting', controller })
    let result
    try {
      result = await ipcRenderer.invoke('sandboxScenarioRead', picked.id)
    } catch (err) {
      result = { ok: false as const, reason: String((err as Error)?.message ?? err) }
    }
    if (!mounted.current || controller.signal.aborted) {
      return
    }
    if (!result?.ok) {
      const reason = result?.reason ?? 'The app is not available.'
      logger.error(`Error reading sandbox scenario [${picked.id}]: ${reason}`)
      setPhase({ kind: 'failed', failure: { kind: 'scenario', reason } })
      return
    }
    launch({ rules: 'scenario', scenario: result.scenario, cheats, playDrill })
  }

  // A scenario that is a drill is played by default; Edit opens it in the builder instead.
  const onStart = ({ edit = false }: { edit?: boolean } = {}) =>
    healthChecked(() => {
      if (scenario) {
        startScenario(scenario, scenario.hasDrill && !edit).catch(onStartError)
        return
      }
      storeRemembered({
        race,
        computerRaces: computers.map(c => c.race),
        computerAiOff: computers.map(c => c.aiOff === true),
        teams,
        rules: chosenRules,
        resources,
        cheats: Array.from(cheats),
        mapId: map.id,
        startLocation,
        computerStartLocations: computers.map(c => c.startLocation ?? null),
        umsPlayerId,
      })
      const conditions = { resources, cheats }
      const setup: SandboxSetup = melee
        ? {
            ...conditions,
            rules: 'melee',
            race,
            startLocation,
            computers: computers.map(c => ({
              race: c.race,
              startLocation: c.startLocation,
              aiOff: c.aiOff,
            })),
            teams: effectiveTeams,
          }
        : { ...conditions, rules: 'map', race, umsPlayerId }
      launch(setup)
    })()

  const onCancel = () => {
    if (phase.kind === 'starting') {
      phase.controller.abort()
    }
    setPhase({ kind: 'ready' })
  }

  // The stage
  const marks: StageMark[] = []
  if (scenario) {
    // The scenario's units stand where they were saved; no start location is picked.
  } else if (melee) {
    for (const location of locations) {
      const holderIndex = computers.findIndex(c => c.startLocation === location.slot)
      const isYours = startLocation === location.slot
      if (!isYours && holderIndex === -1) {
        const tooltip = placeTooltip(activeName, location, t)
        marks.push({
          kind: 'free',
          key: String(location.slot),
          x: location.x,
          y: location.y,
          label: startLocationLabel(location),
          tooltip,
          onClick: () => placeActive(location.slot),
        })
        continue
      }
      const name = isYours ? selfUser.name : computerName(holderIndex, t)
      marks.push({
        kind: 'token',
        key: String(location.slot),
        x: location.x,
        y: location.y,
        race: isYours ? race : computers[holderIndex].race,
        name,
        active: isYours ? active === YOU : computers[holderIndex].id === active,
        ariaLabel: t('sandbox.page.playerAt', '{{name}}: {{location}}', {
          name,
          location: locationName(location, t),
        }),
        onClick: () => placeActive(location.slot),
      })
    }
  } else {
    for (const slot of umsForces.flatMap(f => f.slots)) {
      const location = startLocations.find(l => l.slot === slot.playerId)
      if (
        !location ||
        location.x < 0 ||
        location.y < 0 ||
        location.x > width * 32 ||
        location.y > height * 32
      ) {
        continue
      }
      const key = String(slot.playerId)
      const slotNumber = slot.playerId + 1
      if (slot.computer) {
        marks.push({
          kind: 'token',
          key,
          x: location.x,
          y: location.y,
          race: slot.forcedRace ?? 'r',
          mapComputer: true,
          ariaLabel: t('sandbox.page.computerAtSlot', 'Computer: slot {{slot}}', {
            slot: slotNumber,
          }),
        })
      } else if (slot.playerId === playedSlot?.playerId) {
        marks.push({
          kind: 'token',
          key,
          x: location.x,
          y: location.y,
          race: slot.forcedRace ?? race,
          name: selfUser.name,
          active: true,
          ariaLabel: t('sandbox.page.playerAtSlot', '{{name}}: slot {{slot}}', {
            name: selfUser.name,
            slot: slotNumber,
          }),
        })
      } else {
        marks.push({
          kind: 'free',
          key,
          x: location.x,
          y: location.y,
          label: String(slotNumber),
          tooltip: t('sandbox.page.playSlot', 'Play slot {{slot}}', { slot: slotNumber }),
          onClick: () => setUmsPlayerId(slot.playerId),
        })
      }
    }
  }

  let hint: ReactNode
  if (scenario) {
    hint = t(
      'sandbox.page.scenarioHint',
      "The scenario's units start where they were saved, with the orders they had.",
    )
  } else if (melee && !locations.length) {
    hint = t(
      'sandbox.page.noStartLocations',
      "Start locations aren't known for this map yet. Everyone starts at random.",
    )
  } else if (melee) {
    hint = (
      <Trans t={t} i18nKey='sandbox.page.placeHint'>
        Click a start location to place{' '}
        <HintName>{{ name: activeName } as TransInterpolation}</HintName> there.
      </Trans>
    )
  } else {
    hint = t('sandbox.page.playSlotHint', 'Click an open slot on the map to play it.')
  }

  // The right column
  const raceValue = (valueRace: RaceChar) => (
    <RaceValue>
      <RaceValueIcon
        race={valueRace}
        applyRaceColor={false}
        $size={RacePickerSize.Medium}
        $race={valueRace}
      />
      <RaceValueName>{raceCharToLabel(valueRace, t)}</RaceValueName>
    </RaceValue>
  )

  const startCell = (name: string, location: number | undefined, clear: () => void) => {
    const named = locations.find(l => l.slot === location)
    return (
      <StartCell>
        {named ? (
          <StartChip $disabled={starting}>
            <StartChipText text={locationName(named, t)} />
            <Tooltip
              text={t('sandbox.page.randomStartFor', 'Put {{name}} on a random start', { name })}
              position='bottom'
              tabIndex={-1}
              disabled={starting}>
              <ChipClear
                type='button'
                aria-label={t('sandbox.page.randomStartFor', 'Put {{name}} on a random start', {
                  name,
                })}
                disabled={starting}
                onClick={clear}>
                <MaterialIcon icon='close' size={18} />
              </ChipClear>
            </Tooltip>
          </StartChip>
        ) : (
          <SecondaryText text={t('sandbox.page.randomStart', 'Random start')} />
        )}
      </StartCell>
    )
  }

  const aiCell = (
    name: string,
    on: boolean,
    disabled: boolean,
    onChange?: (on: boolean) => void,
    tooltip?: string,
  ) => (
    <AiCell>
      <Tooltip
        text={
          tooltip ??
          (on
            ? t('sandbox.page.aiOn', '{{name}} plays with its AI.', { name })
            : t(
                'sandbox.page.aiOff',
                "{{name}}'s AI is off: its units only do what they're told and fight back.",
                { name },
              ))
        }
        position='bottom'
        tabIndex={-1}>
        <CheckBox
          checked={on}
          label={t('sandbox.page.ai', 'AI')}
          disabled={disabled}
          onChange={event => onChange?.(event.target.checked)}
        />
      </Tooltip>
    </AiCell>
  )

  const scenarioRows = scenario
    ? scenario.players.map((player, i) =>
        player.kind === 'you' ? (
          <Row key={i}>
            <SelfAvatar userId={selfUser.id} showLiveIndicator={false} />
            <Name text={selfUser.name} />
            {raceValue(player.race)}
            <div />
            <div />
            <div />
          </Row>
        ) : (
          <Row key={i}>
            <ComputerAvatar>
              <MaterialIcon icon='memory' />
            </ComputerAvatar>
            <Name text={computerName(i - 1, t)} />
            {raceValue(player.race)}
            {aiCell(
              computerName(i - 1, t),
              false,
              true,
              undefined,
              t(
                'sandbox.page.scenarioAiOff',
                "A scenario's computers play with their AI off: their units only do what " +
                  "they're told and fight back.",
              ),
            )}
            <div />
            <div />
          </Row>
        ),
      )
    : []

  const meleeRows = [
    <Row
      key={YOU}
      $selectable={!starting}
      $active={active === YOU}
      onClick={starting ? undefined : () => setActive(YOU)}>
      <SelfAvatar userId={selfUser.id} showLiveIndicator={false} />
      <Name text={selfUser.name} />
      <RowRacePicker race={race} allowInteraction={!starting} onSetRace={setRace} />
      <div />
      {startCell(selfUser.name, startLocation, () => setStartLocation(undefined))}
      <div />
    </Row>,
    ...computers.map((computer, i) => {
      const name = computerName(i, t)
      const removeLabel = t('sandbox.page.removeComputer', 'Remove {{name}}', { name })
      return (
        <Row
          key={computer.id}
          $selectable={!starting}
          $active={active === computer.id}
          onClick={starting ? undefined : () => setActive(computer.id)}>
          <ComputerAvatar>
            <MaterialIcon icon='memory' />
          </ComputerAvatar>
          <Name text={name} />
          <RowRacePicker
            race={computer.race}
            allowInteraction={!starting}
            onSetRace={(computerRace: RaceChar) => setComputer(computer.id, { race: computerRace })}
          />
          {aiCell(name, !computer.aiOff, starting, on => setComputer(computer.id, { aiOff: !on }))}
          {startCell(name, computer.startLocation, () =>
            setComputer(computer.id, { startLocation: undefined }),
          )}
          <div>
            <Tooltip text={removeLabel} position='left' tabIndex={-1} disabled={starting}>
              <RemoveButton
                icon={<MaterialIcon icon='delete' />}
                ariaLabel={removeLabel}
                disabled={starting}
                onClick={event => {
                  // The row would otherwise make the removed computer the active player.
                  event.stopPropagation()
                  removeComputer(computer.id)
                }}
              />
            </Tooltip>
          </div>
        </Row>
      )
    }),
  ]

  const umsRows: ReactNode[] = []
  if (!melee) {
    umsForces.forEach((force, forceIndex) => {
      if (force.name) {
        umsRows.push(<ForceLabel key={`force-${forceIndex}`} text={force.name} />)
      }
      for (const slot of force.slots) {
        const slotNumber = slot.playerId + 1
        if (slot.computer) {
          umsRows.push(
            <Row key={slot.playerId}>
              <ComputerAvatar>
                <MaterialIcon icon='memory' />
              </ComputerAvatar>
              <Name text={t('sandbox.page.mapComputer', 'Computer')} />
              {raceValue(slot.forcedRace ?? 'r')}
              <div />
              <div />
              <div />
            </Row>,
          )
        } else if (slot.playerId === playedSlot?.playerId) {
          umsRows.push(
            <Row key={slot.playerId} $selectable={!starting} $active={true}>
              <SelfAvatar userId={selfUser.id} showLiveIndicator={false} />
              <Name text={selfUser.name} />
              {slot.forcedRace ? (
                raceValue(slot.forcedRace)
              ) : (
                <RowRacePicker race={race} allowInteraction={!starting} onSetRace={setRace} />
              )}
              <div />
              <div />
              <div />
            </Row>,
          )
        } else {
          umsRows.push(
            <Row
              key={slot.playerId}
              $selectable={!starting}
              onClick={starting ? undefined : () => setUmsPlayerId(slot.playerId)}>
              <OpenAvatar />
              <Name
                $secondary={true}
                text={t('sandbox.page.openSlot', 'Open slot {{slot}}', { slot: slotNumber })}
              />
              {raceValue(slot.forcedRace ?? 'r')}
              <div />
              <StartCell>
                {starting ? null : (
                  <PlayThisSlot text={t('sandbox.page.playThisSlot', 'Play this slot')} />
                )}
              </StartCell>
              <div />
            </Row>,
          )
        }
      }
    })
  }

  let playerRows: ReactNode[]
  if (scenario) {
    playerRows = scenarioRows
  } else {
    playerRows = melee ? meleeRows : umsRows
  }

  // The status bar
  let headline: string
  let detail: string
  let detailIsError = false
  let button: ReactNode
  if (starting) {
    headline = t('sandbox.page.starting', 'Starting sandbox…')
    detail = t('sandbox.page.startingDetail', 'The game opens in a few seconds.')
    button = (
      <StatusOutlinedButton
        label={t('common.actions.cancel', 'Cancel')}
        testName='sandbox-cancel-button'
        onClick={onCancel}
      />
    )
  } else if (inNonSandboxGame) {
    headline = t('sandbox.page.cantStart', "Can't start right now")
    detail = t('sandbox.page.inGame', "You're in a game. A sandbox can start once it's over.")
    button = (
      <StatusFilledButton
        label={t('sandbox.page.start', 'Start sandbox')}
        testName='sandbox-start-button'
        disabled={true}
      />
    )
  } else if (phase.kind === 'failed') {
    headline = t('sandbox.page.failed', "Sandbox didn't start")
    detail = failureText(phase.failure, t)
    detailIsError = true
    button = (
      <StatusFilledButton
        label={t('sandbox.page.tryAgain', 'Try again')}
        testName='sandbox-start-button'
        onClick={() => onStart()}
      />
    )
  } else {
    headline = t('sandbox.page.ready', 'Ready to start')
    const parts: string[] = []
    if (scenario) {
      const scenarioComputers = scenario.players.length - 1
      parts.push(
        scenario.hasDrill
          ? t('sandbox.page.summaryDrill', 'Drill “{{name}}”', { name: scenario.name })
          : t('sandbox.page.summaryScenario', 'Scenario “{{name}}”', { name: scenario.name }),
        scenarioComputers
          ? t('sandbox.page.summaryComputers', {
              defaultValue: '{{count}} computers',
              defaultValue_one: '{{count}} computer',
              count: scenarioComputers,
            })
          : t('sandbox.page.summaryNoComputers', 'No computers'),
      )
    } else if (melee) {
      const at = locations.find(l => l.slot === startLocation)
      parts.push(
        t('sandbox.page.summaryMelee', 'Melee'),
        t('sandbox.page.summaryRaceAt', '{{race}} at {{location}}', {
          race: raceCharToLabel(race, t),
          location: at
            ? locationName(at, t)
            : t('sandbox.page.summaryRandomStart', 'a random start'),
        }),
        computers.length
          ? t('sandbox.page.summaryComputers', {
              defaultValue: '{{count}} computers',
              defaultValue_one: '{{count}} computer',
              count: computers.length,
            })
          : t('sandbox.page.summaryNoComputers', 'No computers'),
      )
      if (computers.length >= 2) {
        parts.push(
          effectiveTeams === 'versusComputers'
            ? t('sandbox.page.teamsVersusComputers', 'You vs computers')
            : t('sandbox.page.teamsFreeForAll', 'Free for all'),
        )
      }
    } else if (playedSlot) {
      parts.push(
        t('sandbox.page.mapSettings', 'Map settings'),
        playedSlot.forceName
          ? t('sandbox.page.summarySlotForce', 'Slot {{slot}}, {{force}}', {
              slot: playedSlot.playerId + 1,
              force: playedSlot.forceName,
            })
          : t('sandbox.page.summarySlot', 'Slot {{slot}}', { slot: playedSlot.playerId + 1 }),
      )
    }
    if (inLobby || isMatchmaking || isInDraft) {
      // A game the user takes part in replaces a running sandbox game when it launches.
      parts.push(t('sandbox.page.closesForMatch', 'Closes by itself when your match starts.'))
    }
    detail = parts.join(' · ')
    button = scenario?.hasDrill ? (
      <StatusButtons>
        <StatusEditButton
          label={t('sandbox.page.editDrill', 'Edit')}
          iconStart='edit'
          testName='sandbox-edit-button'
          onClick={() => onStart({ edit: true })}
        />
        <StatusFilledButton
          label={t('sandbox.page.playDrill', 'Play')}
          iconStart='play_arrow'
          testName='sandbox-start-button'
          onClick={() => onStart()}
        />
      </StatusButtons>
    ) : (
      <StatusFilledButton
        label={t('sandbox.page.start', 'Start sandbox')}
        testName='sandbox-start-button'
        onClick={() => onStart()}
      />
    )
  }

  const mapSettingsChip = (
    <FilterChip
      label={t('sandbox.page.mapSettings', 'Map settings')}
      selected={!melee}
      checkmark={false}
      disabled={starting || !humanSlots.length}
      onClick={() => setChosenRules('map')}
    />
  )

  return (
    <Root>
      <Header>
        <OutlinedButton
          label={t('common.actions.back', 'Back')}
          iconStart='arrow_back'
          disabled={starting}
          testName='sandbox-back-button'
          onClick={() => push(backUrl)}
        />
        <TitleBlock>
          <Title>{t('sandbox.page.title', 'Sandbox')}</Title>
          <Subtitle
            text={[mapName, `${width}×${height}`, tilesetToName(tileset, t)].join(' · ')}
            position='bottom'
          />
        </TitleBlock>
      </Header>
      <Columns $stageSize={stageSize}>
        <StageColumn>
          <SandboxStage map={map} marks={marks} size={stageSize} disabled={starting} />
          <Hint $hidden={starting}>
            <HintMeasure ref={setHintMeasure} aria-hidden={true}>
              {hint}
            </HintMeasure>
            {hint}
          </Hint>
        </StageColumn>
        <RightColumn>
          <Section>
            <SectionHeader>
              <Overline>{t('sandbox.page.scenario', 'Scenario')}</Overline>
            </SectionHeader>
            <List role='radiogroup' aria-label={t('sandbox.page.scenario', 'Scenario')}>
              <ScenarioListItem
                icon='map'
                name={t('sandbox.page.blankMap', 'Blank map')}
                detail={t('sandbox.page.blankMapDetail', 'Everyone starts with the usual units.')}
                active={!scenario}
                disabled={starting}
                onPick={() => pickScenario(undefined)}
              />
              {savedScenarios?.map(saved => (
                <SavedScenarioItem
                  key={saved.id}
                  scenario={saved}
                  active={saved.id === scenario?.id}
                  disabled={starting}
                  onPick={() => pickScenario(saved)}
                />
              ))}
            </List>
            {savedScenarios && !savedScenarios.length ? (
              <Helper>
                {t(
                  'sandbox.page.noScenarios',
                  'Save a sandbox game on this map as a scenario to play it again from here.',
                )}
              </Helper>
            ) : null}
          </Section>
          {hasUmsContent && !scenario ? (
            <Section>
              <SectionHeader>
                <Overline>{t('sandbox.page.rules', 'Rules')}</Overline>
              </SectionHeader>
              <Chips>
                {humanSlots.length ? (
                  mapSettingsChip
                ) : (
                  <Tooltip
                    text={t(
                      'sandbox.page.noHumanSlot',
                      'This map has no player slot a person can take under its own settings.',
                    )}
                    position='bottom'
                    tabIndex={-1}>
                    {mapSettingsChip}
                  </Tooltip>
                )}
                <FilterChip
                  label={t('sandbox.page.melee', 'Melee')}
                  selected={melee}
                  checkmark={false}
                  disabled={starting}
                  onClick={() => setChosenRules('melee')}
                />
              </Chips>
              <Helper>
                {melee
                  ? t(
                      'sandbox.page.meleeHelper',
                      "Plain melee on this map: its triggers don't run.",
                    )
                  : t(
                      'sandbox.page.mapSettingsHelper',
                      'The map decides forces, computers, starting units and how the game ends. ' +
                        'Victory and defeat are ignored here.',
                    )}
              </Helper>
              {isEud && !melee ? (
                <Helper>
                  {t('sandbox.page.eudNote', 'Save, Load and Reset are off on EUD maps.')}
                </Helper>
              ) : null}
            </Section>
          ) : null}
          <Section>
            <SectionHeader>
              <Overline>{t('sandbox.page.players', 'Players')}</Overline>
              {melee ? (
                <SectionDetail>
                  {t('sandbox.page.slotsUsed', '{{used}} of {{total}} slots', {
                    used: scenario ? scenario.players.length : computers.length + 1,
                    total: totalSlots,
                  })}
                </SectionDetail>
              ) : null}
            </SectionHeader>
            <List>
              {playerRows}
              {melee && !scenario ? (
                <AddRow
                  type='button'
                  disabled={slotsFull || starting}
                  data-test='sandbox-add-computer'
                  onClick={addComputer}>
                  {slotsFull ? null : <MaterialIcon icon='add' />}
                  {slotsFull
                    ? t('sandbox.page.slotsFull', {
                        defaultValue: 'This map has room for {{count}} players',
                        defaultValue_one: 'This map has room for {{count}} player',
                        count: totalSlots,
                      })
                    : t('sandbox.page.addComputer', 'Add a computer')}
                </AddRow>
              ) : null}
            </List>
            {scenario ? (
              <Helper>
                {t(
                  'sandbox.page.scenarioPlayers',
                  'The players, their races and teams are the ones the scenario was saved with.',
                )}
              </Helper>
            ) : null}
            {melee && !scenario && computers.length >= 2 ? (
              <ChoiceLine>
                <ChoiceLabel>{t('sandbox.page.teams', 'Teams')}</ChoiceLabel>
                <Chips>
                  <FilterChip
                    label={t('sandbox.page.teamsFreeForAll', 'Free for all')}
                    selected={teams === 'freeForAll'}
                    checkmark={false}
                    disabled={starting}
                    onClick={() => setTeams('freeForAll')}
                  />
                  <FilterChip
                    label={t('sandbox.page.teamsVersusComputers', 'You vs computers')}
                    selected={teams === 'versusComputers'}
                    checkmark={false}
                    disabled={starting}
                    onClick={() => setTeams('versusComputers')}
                  />
                </Chips>
              </ChoiceLine>
            ) : null}
          </Section>
          <Section>
            <SectionHeader>
              <Overline>{t('sandbox.page.startingConditions', 'Starting conditions')}</Overline>
            </SectionHeader>
            <ChoiceLine>
              <ChoiceLabel>{t('sandbox.page.resources', 'Resources')}</ChoiceLabel>
              {scenario ? (
                <SecondaryText
                  text={t(
                    'sandbox.page.resourcesAsSaved',
                    'As saved: {{minerals}} minerals, {{gas}} gas',
                    {
                      minerals: amounts.format(scenario.players[0].minerals),
                      gas: amounts.format(scenario.players[0].gas),
                    },
                  )}
                />
              ) : (
                <Chips>
                  {RESOURCE_CHOICES.map(choice => (
                    <FilterChip
                      key={choice ?? 'normal'}
                      label={resourcesLabel(choice, t)}
                      selected={resources === choice}
                      checkmark={false}
                      disabled={starting}
                      onClick={() => setResources(choice)}
                    />
                  ))}
                </Chips>
              )}
            </ChoiceLine>
            <Checks>
              {ALL_SANDBOX_CHEATS.map(cheat => (
                <div key={cheat}>
                  <CheckBox
                    checked={cheats.includes(cheat)}
                    label={cheatLabel(cheat, t)}
                    disabled={starting}
                    onChange={event => toggleCheat(cheat, event.target.checked)}
                  />
                </div>
              ))}
            </Checks>
          </Section>
        </RightColumn>
      </Columns>
      <StatusBar>
        <StatusText>
          <StatusHeadline text={headline} />
          <StatusDetail $error={detailIsError} text={detail} />
        </StatusText>
        {starting ? (
          <StatusDots>
            <DotsIndicator showImmediately={true} />
          </StatusDots>
        ) : null}
        {button}
      </StatusBar>
    </Root>
  )
}
