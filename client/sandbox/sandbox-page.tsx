import { TFunction } from 'i18next'
import { useAtomValue } from 'jotai'
import { ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { ReadonlyDeep } from 'type-fest'
import { MAP_DOWNLOAD_FAILED_MESSAGE } from '../../common/games/game-status'
import { filterColorCodes, MapInfoJson, SbMapId, tilesetToName } from '../../common/maps'
import { ALL_RACE_CHARS, RaceChar, raceCharToLabel } from '../../common/races'
import { ALL_SANDBOX_CHEATS, SandboxCheat } from '../../common/sandbox/sandbox-cheats'
import { SbUserId } from '../../common/users/sb-user-id'
import { ActiveGameError, ActiveGameQuitError } from '../active-game/wait-for-active-game'
import { useSelfUser } from '../auth/auth-utils'
import { ConnectedAvatar } from '../avatars/avatar'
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
import { SegmentedButtonGroup } from '../material/segmented-button'
import { Tooltip } from '../material/tooltip'
import { push } from '../navigation/routing'
import { DotsIndicator, LoadingDotsArea } from '../progress/dots'
import { useUserLocalStorageValue } from '../react/state-hooks'
import { useAppDispatch, useAppSelector } from '../redux-hooks'
import { healthChecked } from '../starcraft/health-checked'
import { ContainerLevel, containerStyles, getRaceColor } from '../styles/colors'
import {
  bodyMedium,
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
/** The status bar's height with its summary on one line, until it has been measured. */
const STATUS_BAR_HEIGHT = 80

const STAGE_MIN = 280
const STAGE_MAX = 592
/** The smallest the stage gets when the window is too narrow for anything else. */
const STAGE_FLOOR = 200

// The player rows' grid: avatar | name | race picker | start | remove, with a computer's choices
// on a line of their own under its name.
const ROW_PADDING = 12
const ROW_GAP = 12
const AVATAR_COLUMN = 40
const RACE_COLUMN = 156
const START_COLUMN = 120
const REMOVE_COLUMN = 40
const NAME_MIN = 96
/** The narrowest the right column gets: what a player row needs with the smallest name column. */
const RIGHT_COLUMN_MIN =
  2 +
  2 * ROW_PADDING +
  AVATAR_COLUMN +
  RACE_COLUMN +
  START_COLUMN +
  REMOVE_COLUMN +
  4 * ROW_GAP +
  NAME_MIN

/**
 * Returns the stage's size for a scroll area whose content box is `width` x `height`, with a hint
 * under the stage that is `hintWidth` wide on one line, if there is one: as tall as fits above the
 * status bar with the header and the hint (wrapped to the stage's width), up to {@link STAGE_MAX},
 * and never so wide that the right column gets narrower than its player rows need. It only goes
 * below {@link STAGE_MIN} to keep the hint clear of the status bar, and never below
 * {@link STAGE_FLOOR}; a window too small even for that scrolls.
 */
function stageSizeFor(
  width: number,
  height: number,
  hintWidth: number | undefined,
  statusBarHeight: number,
): number {
  const available =
    height -
    PAGE_PADDING_TOP -
    HEADER_HEIGHT -
    BLOCK_GAP -
    (hintWidth === undefined ? 0 : HINT_HEIGHT) -
    HINT_CLEARANCE -
    STATUS_BAR_STRIP -
    statusBarHeight -
    PAGE_PADDING_BOTTOM
  const byWidth = width - COLUMN_GAP - RIGHT_COLUMN_MIN
  let size = Math.min(available, STAGE_MAX, byWidth)
  // The hint is as wide as the stage, so a smaller stage can wrap it onto more lines, which leave
  // less room for the stage. A few rounds settle it.
  for (let i = 0; i < 4; i++) {
    const lines = Math.max(1, Math.ceil((hintWidth ?? 0) / Math.max(size, STAGE_MIN)))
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
  /** Whether each computer is the user's ally under teams, in the order of `computerRaces`. */
  computerAllies?: boolean[]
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
    computerAllies: Array.isArray(v.computerAllies)
      ? v.computerAllies.map(ally => ally === true).slice(0, 7)
      : undefined,
    // Teams were once only the user against every computer, which is teams without allies.
    teams: v.teams === 'teams' || v.teams === 'versusComputers' ? 'teams' : 'freeForAll',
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

type Failure = { kind: 'mapDownload' } | { kind: 'start' }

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

/**
 * A player's row. The active one, whom the stage places, is ringed in the color that rings their
 * token on the stage.
 */
const Row = styled.div<{ $selectable?: boolean; $active?: boolean }>`
  ${containerStyles(ContainerLevel.Low)};
  padding-inline: ${ROW_PADDING}px;

  display: flex;
  flex-direction: column;

  border-radius: 8px;
  box-shadow: ${props => (props.$active ? 'inset 0 0 0 2px var(--theme-amber)' : 'none')};
  background-color: ${props =>
    props.$active ? 'var(--theme-container)' : 'var(--theme-container-low)'};
  cursor: ${props => (props.$selectable && !props.$active ? 'pointer' : 'default')};

  &:hover {
    background-color: ${props =>
      props.$selectable || props.$active ? 'var(--theme-container)' : 'var(--theme-container-low)'};
  }
`

const RowMain = styled.div`
  height: 56px;

  display: grid;
  grid-template-columns:
    ${AVATAR_COLUMN}px minmax(0, 1fr) ${RACE_COLUMN}px ${START_COLUMN}px
    ${REMOVE_COLUMN}px;
  align-items: center;
  column-gap: ${ROW_GAP}px;
`

/** A computer's choices, under its name. */
const RowChoices = styled.div`
  padding: 0 0 10px ${AVATAR_COLUMN + ROW_GAP}px;

  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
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

const StatusDetail = styled.div<{ $error?: boolean }>`
  ${bodyMedium};
  color: ${props => (props.$error ? 'var(--theme-error)' : 'var(--theme-on-surface-variant)')};
  overflow-wrap: anywhere;
`

/** The parts of the summary that differ from a normal game, which stand out from the rest. */
const StatusChanges = styled.span`
  color: var(--theme-on-surface);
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

const LoadErrorArea = styled.div`
  padding: 32px 16px;
`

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
 * Returns the stage size for the scroll area `scrollParent`, the hint whose one-line width
 * `hintMeasure` shows (`null` without a hint) and the status bar `statusBar`, whose summary can
 * take more than one line, kept up to date as any of them resizes.
 */
function useStageSize(
  scrollParent: HTMLElement | null,
  hintMeasure: HTMLElement | null,
  statusBar: HTMLElement | null,
): number {
  const [box, setBox] = useState<{ width: number; height: number }>()
  const [hintWidth, setHintWidth] = useState(0)
  const [statusBarHeight, setStatusBarHeight] = useState(STATUS_BAR_HEIGHT)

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

  useLayoutEffect(() => {
    if (!statusBar) {
      return undefined
    }
    const measure = () => setStatusBarHeight(statusBar.offsetHeight)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(statusBar)
    return () => observer.disconnect()
  }, [statusBar])

  return box
    ? stageSizeFor(box.width, box.height, hintMeasure ? hintWidth : undefined, statusBarHeight)
    : STAGE_MIN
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
  const [statusBar, setStatusBar] = useState<HTMLDivElement | null>(null)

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
        ally: remembered.computerAllies?.[i] === true,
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

  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const rules: SandboxRules = hasUmsContent && humanSlots.length ? chosenRules : 'melee'
  const melee = rules === 'melee'
  const starting = phase.kind === 'starting'
  const playedSlot = humanSlots.find(s => s.playerId === umsPlayerId)
  const activeComputerIndex = computers.findIndex(c => c.id === active)
  const activeName =
    activeComputerIndex === -1 ? selfUser.name : computerName(activeComputerIndex, t)
  const activeRace = activeComputerIndex === -1 ? race : computers[activeComputerIndex].race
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

  const onStart = () =>
    healthChecked(() => {
      storeRemembered({
        race,
        computerRaces: computers.map(c => c.race),
        computerAiOff: computers.map(c => c.aiOff === true),
        computerAllies: computers.map(c => c.ally === true),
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
              ally: c.ally,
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
  if (melee) {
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
          race: activeRace,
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
          race: slot.forcedRace ?? race,
          tooltip: t('sandbox.page.playSlot', 'Play slot {{slot}}', { slot: slotNumber }),
          onClick: () => setUmsPlayerId(slot.playerId),
        })
      }
    }
  }

  // The stage shows where everyone can go by itself, but not why nobody can be placed.
  const hint =
    melee && !locations.length
      ? t(
          'sandbox.page.noStartLocations',
          "Start locations aren't known for this map yet. Everyone starts at random.",
        )
      : undefined
  const stageSize = useStageSize(scrollParent, hint ? hintMeasure : null, statusBar)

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

  const meleeRows = [
    <Row
      key={YOU}
      $selectable={!starting}
      $active={active === YOU}
      onClick={starting ? undefined : () => setActive(YOU)}>
      <RowMain>
        <SelfAvatar userId={selfUser.id} showLiveIndicator={false} />
        <Name text={selfUser.name} />
        <RowRacePicker race={race} allowInteraction={!starting} onSetRace={setRace} />
        {startCell(selfUser.name, startLocation, () => setStartLocation(undefined))}
        <div />
      </RowMain>
    </Row>,
    ...computers.map((computer, i) => {
      const name = computerName(i, t)
      const removeLabel = t('sandbox.page.removeComputer', 'Remove {{name}}', { name })
      return (
        <Row
          key={computer.id}
          $selectable={!starting}
          $active={active === computer.id}
          data-test='sandbox-computer-row'
          onClick={starting ? undefined : () => setActive(computer.id)}>
          <RowMain>
            <ComputerAvatar>
              <MaterialIcon icon='memory' />
            </ComputerAvatar>
            <Name text={name} />
            <RowRacePicker
              race={computer.race}
              allowInteraction={!starting}
              onSetRace={(computerRace: RaceChar) =>
                setComputer(computer.id, { race: computerRace })
              }
            />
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
          </RowMain>
          <RowChoices>
            <SegmentedButtonGroup
              ariaLabel={t('sandbox.page.computerBehaviour', 'What {{name}} does', { name })}
              segments={[
                { value: false, label: t('sandbox.page.plays', 'Plays') },
                {
                  value: true,
                  label: t('sandbox.page.holdsStill', 'Holds still'),
                  neutral: true,
                  tooltip: t(
                    'sandbox.page.holdsStillTip',
                    'Its units move only when told to, and fight back',
                  ),
                },
              ]}
              value={computer.aiOff === true}
              disabled={starting}
              testName='sandbox-computer-ai'
              onChange={aiOff => setComputer(computer.id, { aiOff })}
            />
            {effectiveTeams === 'teams' ? (
              <SegmentedButtonGroup
                ariaLabel={t('sandbox.page.computerSide', "{{name}}'s side", { name })}
                segments={[
                  { value: true, label: t('sandbox.page.ally', 'Ally') },
                  { value: false, label: t('sandbox.page.enemy', 'Enemy') },
                ]}
                value={computer.ally === true}
                disabled={starting}
                testName='sandbox-computer-side'
                onChange={ally => setComputer(computer.id, { ally })}
              />
            ) : null}
          </RowChoices>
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
              <RowMain>
                <ComputerAvatar>
                  <MaterialIcon icon='memory' />
                </ComputerAvatar>
                <Name text={t('sandbox.page.mapComputer', 'Computer')} />
                {raceValue(slot.forcedRace ?? 'r')}
                <div />
                <div />
              </RowMain>
            </Row>,
          )
        } else if (slot.playerId === playedSlot?.playerId) {
          umsRows.push(
            <Row key={slot.playerId} $selectable={!starting} $active={true}>
              <RowMain>
                <SelfAvatar userId={selfUser.id} showLiveIndicator={false} />
                <Name text={selfUser.name} />
                {slot.forcedRace ? (
                  raceValue(slot.forcedRace)
                ) : (
                  <RowRacePicker race={race} allowInteraction={!starting} onSetRace={setRace} />
                )}
                <div />
                <div />
              </RowMain>
            </Row>,
          )
        } else {
          umsRows.push(
            <Row
              key={slot.playerId}
              $selectable={!starting}
              onClick={starting ? undefined : () => setUmsPlayerId(slot.playerId)}>
              <RowMain>
                <OpenAvatar />
                <Name
                  $secondary={true}
                  text={t('sandbox.page.openSlot', 'Open slot {{slot}}', { slot: slotNumber })}
                />
                {raceValue(slot.forcedRace ?? 'r')}
                <StartCell>
                  {starting ? null : (
                    <PlayThisSlot text={t('sandbox.page.playThisSlot', 'Play this slot')} />
                  )}
                </StartCell>
                <div />
              </RowMain>
            </Row>,
          )
        }
      }
    })
  }

  const playerRows = melee ? meleeRows : umsRows

  // The status bar
  let headline: string
  let detail: string
  /** What differs from a normal game, which the summary lists after the rest. */
  let changes: string[] = []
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
    if (melee) {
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
        const allies = computers.filter(c => c.ally).length
        parts.push(
          effectiveTeams === 'teams'
            ? t('sandbox.page.summaryTeams', 'Teams {{top}} vs {{bottom}}', {
                top: 1 + allies,
                bottom: computers.length - allies,
              })
            : t('sandbox.page.teamsFreeForAll', 'Free for all'),
        )
      }
      const holdingStill = computers.flatMap((c, i) => (c.aiOff ? [computerName(i, t)] : []))
      if (holdingStill.length && holdingStill.length === computers.length && computers.length > 1) {
        changes.push(t('sandbox.page.summaryAllHoldStill', 'All computers hold still'))
      } else if (holdingStill.length === 1) {
        changes.push(
          t('sandbox.page.summaryHoldsStill', '{{name}} holds still', { name: holdingStill[0] }),
        )
      } else if (holdingStill.length) {
        changes.push(
          t('sandbox.page.summarySomeHoldStill', '{{count}} computers hold still', {
            count: holdingStill.length,
          }),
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
    if (!melee && isEud) {
      changes.push(t('sandbox.page.summaryEud', 'No Save, Load or Reset on an EUD map'))
    }
    if (resources !== undefined) {
      changes.push(
        t('sandbox.page.summaryResources', '{{amount}} minerals and gas', {
          amount: resourcesLabel(resources, t),
        }),
      )
    }
    changes = [...changes, ...cheats.map(cheat => cheatLabel(cheat, t))]
    if (inLobby || isMatchmaking || isInDraft) {
      // A game the user takes part in replaces a running sandbox game when it launches.
      changes.push(t('sandbox.page.closesForMatch', 'Closes by itself when your match starts.'))
    }
    detail = parts.join(' · ')
    button = (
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
  const meleeChip = (
    <FilterChip
      label={t('sandbox.page.melee', 'Melee')}
      selected={melee}
      checkmark={false}
      disabled={starting}
      onClick={() => setChosenRules('melee')}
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
          {hint ? (
            <Hint $hidden={starting}>
              <HintMeasure ref={setHintMeasure} aria-hidden={true}>
                {hint}
              </HintMeasure>
              {hint}
            </Hint>
          ) : null}
        </StageColumn>
        <RightColumn>
          {hasUmsContent ? (
            <Section>
              <SectionHeader>
                <Overline>{t('sandbox.page.rules', 'Rules')}</Overline>
              </SectionHeader>
              <Chips>
                <Tooltip
                  text={
                    humanSlots.length
                      ? t(
                          'sandbox.page.mapSettingsTip',
                          'The map decides forces, computers, starting units and triggers',
                        )
                      : t(
                          'sandbox.page.noHumanSlot',
                          'This map has no player slot a person can take under its own settings.',
                        )
                  }
                  position='bottom'
                  tabIndex={-1}>
                  {mapSettingsChip}
                </Tooltip>
                <Tooltip
                  text={t('sandbox.page.meleeTip', "Plain melee: the map's triggers don't run")}
                  position='bottom'
                  tabIndex={-1}>
                  {meleeChip}
                </Tooltip>
              </Chips>
            </Section>
          ) : null}
          <Section>
            <SectionHeader>
              <Overline>{t('sandbox.page.players', 'Players')}</Overline>
              {melee ? (
                <SectionDetail>
                  {t('sandbox.page.slotsUsed', '{{used}} of {{total}} slots', {
                    used: computers.length + 1,
                    total: totalSlots,
                  })}
                </SectionDetail>
              ) : null}
            </SectionHeader>
            <List>
              {playerRows}
              {melee ? (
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
            {melee && computers.length >= 2 ? (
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
                    label={t('sandbox.page.teamsTwo', 'Two teams')}
                    selected={teams === 'teams'}
                    checkmark={false}
                    disabled={starting}
                    onClick={() => setTeams('teams')}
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
      <StatusBar ref={setStatusBar}>
        <StatusText>
          <StatusHeadline text={headline} />
          <StatusDetail $error={detailIsError} data-test='sandbox-summary'>
            {detail}
            {changes.length ? (
              <>
                {detail ? ' · ' : ''}
                <StatusChanges>{changes.join(' · ')}</StatusChanges>
              </>
            ) : null}
          </StatusDetail>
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
