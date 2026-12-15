import { TFunction } from 'i18next'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { ReadonlyDeep } from 'type-fest'
import { MAP_DOWNLOAD_FAILED_MESSAGE } from '../../common/games/game-status'
import { filterColorCodes, MapInfoJson, SbMapId } from '../../common/maps'
import { ALL_RACE_CHARS, RaceChar, raceCharToLabel } from '../../common/races'
import { ActiveGameError, ActiveGameQuitError } from '../active-game/wait-for-active-game'
import { CommonDialogProps } from '../dialogs/common-dialog-props'
import { useResizeObserver } from '../dom/dimension-hooks'
import { RacePicker, RacePickerSize, StyledRaceIcon } from '../lobbies/race-picker'
import logger from '../logging/logger'
import { getMapInfo } from '../maps/action-creators'
import { useAutoFocusRef } from '../material/auto-focus'
import { FilledButton, OutlinedButton } from '../material/button'
import { CheckBox } from '../material/check-box'
import { Dialog, Overline } from '../material/dialog'
import { Divider } from '../material/menu/divider'
import { Segment, SegmentedButtonGroup } from '../material/segmented-button'
import { SelectOption } from '../material/select/option'
import { Select } from '../material/select/select'
import { Tooltip } from '../material/tooltip'
import { DotsIndicator } from '../progress/dots'
import { useUserLocalStorageValue } from '../react/state-hooks'
import { useAppDispatch, useAppSelector } from '../redux-hooks'
import { healthChecked } from '../starcraft/health-checked'
import { getRaceColor } from '../styles/colors'
import { bodyMedium, BodySmall, headlineMedium } from '../styles/typography'
import {
  isInNonSandboxGame,
  openSandboxBlockedDialog,
  SandboxOptions,
  startSandboxGame,
} from './action-creators'
import { SandboxStage, StagePick } from './sandbox-stage'
import { NamedStartLocation, nameStartLocations } from './start-locations'

const DIALOG_WIDTH = 768
const DIALOG_HEIGHT = 448
/** The map takes a square the dialog's full height, flush with its left edge. */
const STAGE_SIZE = DIALOG_HEIGHT

/** Which rules a sandbox game on a map with UMS content is played under. */
type SandboxRules = 'map' | 'melee'

/**
 * The choices made the last time a sandbox game was started, to fill the dialog in with next time.
 * Start locations and the slot played only make sense on the map they were picked on, so they're
 * only kept for the map last tried.
 */
interface RememberedSandboxSetup {
  race: RaceChar
  computer: boolean
  computerRace: RaceChar
  rules: SandboxRules
  mapId?: SbMapId
  startLocation?: number
  computerStartLocation?: number
  umsPlayerId?: number
}

const REMEMBERED_SETUP_KEY = 'sandbox.lastSetup'

const DEFAULT_SETUP: RememberedSandboxSetup = {
  race: 't',
  computer: false,
  computerRace: 'r',
  rules: 'map',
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
  return {
    race: toRaceChar(v.race) ?? DEFAULT_SETUP.race,
    computer: v.computer === true,
    computerRace: toRaceChar(v.computerRace) ?? DEFAULT_SETUP.computerRace,
    rules: v.rules === 'melee' ? 'melee' : 'map',
    mapId: typeof v.mapId === 'string' ? (v.mapId as SbMapId) : undefined,
    startLocation: toSlot(v.startLocation),
    computerStartLocation: toSlot(v.computerStartLocation),
    umsPlayerId: toSlot(v.umsPlayerId),
  }
}

/** The start location Selects' value for leaving the start location to the game. */
const RANDOM_LOCATION = 'random'

type FailureKind = 'mapLoad' | 'mapDownload' | 'start'

type Phase = { kind: 'setup' } | { kind: 'starting' } | { kind: 'failed'; failure: FailureKind }

function failureText(failure: FailureKind, t: TFunction) {
  switch (failure) {
    case 'mapLoad':
      return t('sandbox.setup.mapLoadFailed', "Couldn't load the map")
    case 'mapDownload':
      return t('sandbox.setup.mapDownloadFailed', "Couldn't download the map")
    case 'start':
      return t('sandbox.setup.startFailed', 'The game could not be started')
    default:
      return failure satisfies never
  }
}

function locationName(location: NamedStartLocation, t: TFunction) {
  return location.naming === 'clock'
    ? t('sandbox.setup.clockLocation', "{{hour}} o'clock", { hour: location.hour })
    : t('sandbox.setup.numberedLocation', 'Location {{number}}', { number: location.number })
}

function locationTooltip(location: NamedStartLocation, t: TFunction) {
  return location.naming === 'clock'
    ? t('sandbox.setup.startAtClock', "Start at {{hour}} o'clock", { hour: location.hour })
    : t('sandbox.setup.startAtNumbered', 'Start at location {{number}}', {
        number: location.number,
      })
}

/** A map player slot that a person can take under the map's own settings. */
interface HumanSlot {
  playerId: number
  forceName: string
  /** The race the map forces on the slot, if it does. */
  forcedRace?: RaceChar
}

function getHumanSlots(map: ReadonlyDeep<MapInfoJson>): HumanSlot[] {
  return map.mapData.umsForces.flatMap(force =>
    force.players
      .filter(p => !p.computer)
      .map(p => ({
        playerId: p.id,
        forceName: filterColorCodes(force.name).trim(),
        forcedRace: p.race !== 'any' ? p.race : undefined,
      })),
  )
}

const Content = styled.div`
  display: flex;
  width: ${DIALOG_WIDTH}px;
  height: ${DIALOG_HEIGHT}px;
`

const EmptyStage = styled.div`
  flex: 0 0 auto;
  width: ${STAGE_SIZE}px;
  height: ${STAGE_SIZE}px;
  background-color: var(--theme-container-low);
  border-right: 1px solid var(--theme-outline-variant);
`

const Pane = styled.div`
  ${bodyMedium};
  flex: 1 1 auto;
  min-width: 0;
  height: 100%;
  padding: 24px;

  display: flex;
  flex-direction: column;
`

const Eyebrow = styled(Overline)<{ $error?: boolean }>`
  flex-shrink: 0;
  ${props => (props.$error ? 'color: var(--theme-error);' : '')};
`

const MapNameTooltip = styled(Tooltip)`
  flex-shrink: 0;
  margin-bottom: 16px;
`

const MapName = styled.div`
  ${headlineMedium};
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  overflow: hidden;
  overflow-wrap: anywhere;

  color: var(--theme-on-surface);
`

const RulesGroup = styled(SegmentedButtonGroup<SandboxRules>)`
  flex-shrink: 0;
  margin-bottom: 10px;
`

const Side = styled.div`
  flex-shrink: 0;

  & + & {
    margin-top: 16px;
  }
`

const Row = styled.div`
  height: 36px;
  display: flex;
  align-items: center;
  justify-content: space-between;
`

const RowLabel = styled.span`
  ${bodyMedium};
`

const ComputerCheckBox = styled(CheckBox)`
  /* The box's own inset is pulled back, so its edge lines up with the labels above it. */
  margin-left: -2px;
`

const StyledRacePicker = styled(RacePicker)<{ $disabled?: boolean }>`
  display: flex;
  opacity: ${props => (props.$disabled ? 'var(--theme-disabled-opacity)' : '1')};
`

const StartSelect = styled(Select)`
  margin-top: 8px;
`

const ForcedRace = styled.div<{ $disabled?: boolean }>`
  display: flex;
  align-items: center;
  gap: 8px;
  opacity: ${props => (props.$disabled ? 'var(--theme-disabled-opacity)' : '1')};
`

const ForcedRaceIcon = styled(StyledRaceIcon)<{ $race: RaceChar }>`
  margin: 0;
  color: ${props => getRaceColor(props.$race)};
`

const Note = styled(BodySmall)<{ $first?: boolean }>`
  flex-shrink: 0;
  margin-top: ${props => (props.$first ? '12px' : '4px')};
  color: var(--theme-on-surface-variant);
`

const Spacer = styled.div`
  flex: 1 1 auto;
  min-height: 16px;
`

const Buttons = styled.div`
  flex-shrink: 0;
  height: 40px;
  display: flex;
  gap: 8px;
`

const PrimaryButton = styled(FilledButton)`
  flex: 1 1 auto;
`

const Progress = styled.div`
  flex-shrink: 0;
  height: 40px;
  display: flex;
  align-items: center;
  justify-content: center;
`

export interface SandboxSetupDialogProps extends CommonDialogProps {
  mapId: SbMapId
}

/**
 * Sets up and starts a sandbox game on a map file: the race and start location of the user and of
 * an optional computer opponent, or on a map with UMS content, whether to play under the map's own
 * settings and as which of its slots. Starting (and a failure to start) is shown in the dialog, which
 * closes once the game is playing.
 */
export function SandboxSetupDialog({ mapId, onCancel, close }: SandboxSetupDialogProps) {
  const { t } = useTranslation()
  const dispatch = useAppDispatch()
  const map = useAppSelector(s => s.maps.byId.get(mapId))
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

  return (
    <Dialog
      fixedSize={{ width: DIALOG_WIDTH, height: DIALOG_HEIGHT }}
      fullBleed={true}
      onCancel={onCancel}>
      {map ? (
        <SandboxSetup key={map.id} map={map} onCancel={onCancel} close={close} />
      ) : (
        <Content>
          <EmptyStage />
          <Pane>
            <Eyebrow $error={loadFailed}>
              {loadFailed ? failureText('mapLoad', t) : t('sandbox.setup.eyebrow', 'Try map')}
            </Eyebrow>
            <Spacer />
            {loadFailed ? (
              <Buttons>
                <OutlinedButton label={t('common.actions.close', 'Close')} onClick={onCancel} />
                <PrimaryButton
                  label={t('sandbox.setup.retry', 'Try again')}
                  onClick={() => {
                    setLoadFailed(false)
                    setLoadAttempt(a => a + 1)
                  }}
                />
              </Buttons>
            ) : (
              <Progress>
                <DotsIndicator />
              </Progress>
            )}
          </Pane>
        </Content>
      )}
    </Dialog>
  )
}

function SandboxSetup({
  map,
  onCancel,
  close,
}: {
  map: ReadonlyDeep<MapInfoJson>
  onCancel: () => void
  close: () => void
}) {
  const { t } = useTranslation()
  const dispatch = useAppDispatch()
  const gameClient = useAppSelector(s => s.gameClient)
  const [remembered, storeRemembered] = useUserLocalStorageValue(
    REMEMBERED_SETUP_KEY,
    DEFAULT_SETUP,
    validateRememberedSetup,
  )
  const startButtonRef = useAutoFocusRef<HTMLButtonElement>()

  const mapName = filterColorCodes(map.name).trim()
  const { width, height, startLocations, umsContent, isEud } = map.mapData
  const locations = nameStartLocations(startLocations, width, height)
  const humanSlots = getHumanSlots(map)
  const hasUmsContent = map.kind === 'ums' || umsContent === true
  const forMap = remembered.mapId === map.id ? remembered : undefined
  const rememberedLocation = (slot: number | undefined) =>
    locations.some(l => l.slot === slot) ? slot : undefined

  const [race, setRace] = useState(remembered.race)
  const [computer, setComputer] = useState(remembered.computer)
  const [computerRace, setComputerRace] = useState(remembered.computerRace)
  const [chosenRules, setChosenRules] = useState(remembered.rules)
  const [startLocation, setStartLocation] = useState(() =>
    rememberedLocation(forMap?.startLocation),
  )
  const [computerStartLocation, setComputerStartLocation] = useState(() =>
    rememberedLocation(forMap?.computerStartLocation),
  )
  const [umsPlayerId, setUmsPlayerId] = useState(
    () =>
      humanSlots.find(s => s.playerId === forMap?.umsPlayerId)?.playerId ?? humanSlots[0]?.playerId,
  )
  const [phase, setPhase] = useState<Phase>({ kind: 'setup' })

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
  const playAsSlot = humanSlots.find(s => s.playerId === umsPlayerId)

  const pickStart = (side: 'you' | 'computer', slot: number | undefined) => {
    if (side === 'you') {
      setStartLocation(slot)
      if (slot !== undefined && slot === computerStartLocation) {
        setComputerStartLocation(undefined)
      }
    } else {
      setComputerStartLocation(slot)
      if (slot !== undefined && slot === startLocation) {
        setStartLocation(undefined)
      }
    }
  }

  const onStartError = (err: Error) => {
    if (!mounted.current) {
      return
    }
    if (err instanceof ActiveGameQuitError) {
      // The app quit the game on purpose (e.g. for a game the user takes part in).
      close()
      return
    }
    if (err instanceof ActiveGameError && err.launchErrorKind !== undefined) {
      // A dialog of its own explains this failure, and the user can try again once it's fixed.
      setPhase({ kind: 'setup' })
      return
    }
    logger.error(`Error starting a sandbox game on map [${map.id}]: ${err?.stack ?? err}`)
    setPhase({
      kind: 'failed',
      failure:
        err instanceof ActiveGameError && err.message.includes(MAP_DOWNLOAD_FAILED_MESSAGE)
          ? 'mapDownload'
          : 'start',
    })
  }

  const onStart = () => {
    if (isInNonSandboxGame(gameClient)) {
      dispatch(openSandboxBlockedDialog())
      return
    }

    healthChecked(() => {
      storeRemembered({
        race,
        computer,
        computerRace,
        rules: chosenRules,
        mapId: map.id,
        startLocation,
        computerStartLocation,
        umsPlayerId,
      })
      const options: SandboxOptions = melee
        ? {
            race,
            startLocation,
            computers: computer ? [computerRace] : [],
            computerStartLocation: computer ? computerStartLocation : undefined,
          }
        : { race, useMapSettings: true, umsPlayerId }
      setPhase({ kind: 'starting' })
      dispatch(
        startSandboxGame(map, options, {
          onSuccess: () => {
            if (mounted.current) {
              close()
            }
          },
          onError: onStartError,
        }),
      )
    })()
  }

  const picks: StagePick[] = []
  if (melee && startLocation !== undefined) {
    picks.push({ slot: startLocation, race, label: t('sandbox.setup.you', 'You') })
  }
  if (melee && computer && computerStartLocation !== undefined) {
    picks.push({
      slot: computerStartLocation,
      race: computerRace,
      label: t('sandbox.setup.computer', 'Computer'),
    })
  }

  const onStageClick = (slot: number) => {
    // Clicking your own location goes back to Random; any other puts you there.
    pickStart('you', slot === startLocation ? undefined : slot)
  }

  const startLocationOptions = [
    <SelectOption
      key='random'
      value={RANDOM_LOCATION}
      text={t('sandbox.setup.random', 'Random')}
    />,
    ...locations.map(l => <SelectOption key={l.slot} value={l.slot} text={locationName(l, t)} />),
  ]

  let eyebrow: string
  if (phase.kind === 'starting') {
    eyebrow = t('sandbox.setup.starting', 'Starting sandbox…')
  } else if (phase.kind === 'failed') {
    eyebrow = failureText(phase.failure, t)
  } else {
    eyebrow = t('sandbox.setup.eyebrow', 'Try map')
  }

  const rulesSegments: ReadonlyArray<Segment<SandboxRules>> = [
    {
      value: 'map',
      label: t('sandbox.setup.mapSettings', 'Map settings'),
      disabled: !humanSlots.length,
      tooltip: humanSlots.length
        ? undefined
        : t(
            'sandbox.setup.noHumanSlot',
            'This map has no player slot a person can take under its own settings.',
          ),
    },
    { value: 'melee', label: t('sandbox.setup.melee', 'Melee') },
  ]

  const playAsOptions: React.ReactNode[] = []
  humanSlots.forEach((slot, i) => {
    if (i > 0 && slot.forceName !== humanSlots[i - 1].forceName) {
      playAsOptions.push(<Divider key={`divider-${slot.playerId}`} $dense={true} />)
    }
    playAsOptions.push(
      <SelectOption
        key={slot.playerId}
        value={slot.playerId}
        text={
          slot.forceName
            ? t('sandbox.setup.playAsSlotForce', 'Slot {{slot}} · {{force}}', {
                slot: slot.playerId + 1,
                force: slot.forceName,
              })
            : t('sandbox.setup.playAsSlot', 'Slot {{slot}}', { slot: slot.playerId + 1 })
        }
      />,
    )
  })

  return (
    <Content>
      <SandboxStage
        map={map}
        locations={melee ? locations : []}
        picks={picks}
        size={STAGE_SIZE}
        disabled={starting}
        onLocationClick={onStageClick}
        locationTooltip={l => locationTooltip(l, t)}
      />
      <Pane>
        <Eyebrow $error={phase.kind === 'failed'}>{eyebrow}</Eyebrow>
        <ClampedMapName name={mapName} />
        {hasUmsContent ? (
          <RulesGroup
            segments={rulesSegments}
            value={rules}
            onChange={setChosenRules}
            ariaLabel={t('sandbox.setup.rules', 'Rules')}
            disabled={starting}
            fullWidth={true}
          />
        ) : null}
        {melee ? (
          <>
            <Side>
              <Row>
                <RowLabel>{t('sandbox.setup.you', 'You')}</RowLabel>
                <StyledRacePicker
                  race={race}
                  allowInteraction={!starting}
                  $disabled={starting}
                  onSetRace={setRace}
                />
              </Row>
              {locations.length ? (
                <StartSelect
                  dense={true}
                  label={t('sandbox.setup.startLocation', 'Start location')}
                  value={startLocation ?? RANDOM_LOCATION}
                  allowErrors={false}
                  disabled={starting}
                  onChange={(value: number | typeof RANDOM_LOCATION) =>
                    pickStart('you', value === RANDOM_LOCATION ? undefined : value)
                  }>
                  {startLocationOptions}
                </StartSelect>
              ) : null}
            </Side>
            <Side>
              <Row>
                <ComputerCheckBox
                  checked={computer}
                  label={t('sandbox.setup.computer', 'Computer')}
                  disabled={starting}
                  onChange={event => setComputer(event.target.checked)}
                />
                <StyledRacePicker
                  race={computerRace}
                  allowInteraction={computer && !starting}
                  $disabled={!computer || starting}
                  onSetRace={setComputerRace}
                />
              </Row>
              {locations.length ? (
                <StartSelect
                  dense={true}
                  label={t('sandbox.setup.startLocation', 'Start location')}
                  value={computerStartLocation ?? RANDOM_LOCATION}
                  allowErrors={false}
                  disabled={!computer || starting}
                  onChange={(value: number | typeof RANDOM_LOCATION) =>
                    pickStart('computer', value === RANDOM_LOCATION ? undefined : value)
                  }>
                  {startLocationOptions}
                </StartSelect>
              ) : null}
            </Side>
          </>
        ) : (
          <>
            <Side>
              <Select
                dense={true}
                label={t('sandbox.setup.playAs', 'Play as')}
                value={umsPlayerId}
                allowErrors={false}
                disabled={starting}
                onChange={setUmsPlayerId}>
                {playAsOptions}
              </Select>
            </Side>
            <Side>
              <Row>
                <RowLabel>{t('sandbox.setup.race', 'Race')}</RowLabel>
                {playAsSlot?.forcedRace ? (
                  <ForcedRace $disabled={starting}>
                    <ForcedRaceIcon
                      race={playAsSlot.forcedRace}
                      applyRaceColor={false}
                      $size={RacePickerSize.Medium}
                      $race={playAsSlot.forcedRace}
                    />
                    <RowLabel>{raceCharToLabel(playAsSlot.forcedRace, t)}</RowLabel>
                  </ForcedRace>
                ) : (
                  <StyledRacePicker
                    race={race}
                    allowInteraction={!starting}
                    $disabled={starting}
                    onSetRace={setRace}
                  />
                )}
              </Row>
            </Side>
            <Note $first={true}>
              {t('sandbox.setup.mapSettingsNote', 'The map sets teams and starting units.')}
            </Note>
            {isEud ? (
              <Note>{t('sandbox.setup.eudNote', 'Save, Load and Reset are off on EUD maps.')}</Note>
            ) : null}
          </>
        )}
        <Spacer />
        {starting ? (
          <Progress>
            <DotsIndicator showImmediately={true} />
          </Progress>
        ) : (
          <Buttons>
            <OutlinedButton
              label={
                phase.kind === 'failed'
                  ? t('common.actions.close', 'Close')
                  : t('common.actions.cancel', 'Cancel')
              }
              onClick={onCancel}
            />
            <PrimaryButton
              ref={startButtonRef}
              label={
                phase.kind === 'failed'
                  ? t('sandbox.setup.retry', 'Try again')
                  : t('sandbox.setup.start', 'Start')
              }
              testName='sandbox-start-button'
              onClick={onStart}
            />
          </Buttons>
        )}
      </Pane>
    </Content>
  )
}

/** The map's name as the dialog's headline: up to two lines, with all of it in a tooltip if cut. */
function ClampedMapName({ name }: { name: string }) {
  const [ref, entry] = useResizeObserver<HTMLDivElement>()
  const target = entry?.target as HTMLElement | undefined
  const clipped = !!target && target.scrollHeight > target.clientHeight + 1

  return (
    <MapNameTooltip text={name} position='bottom' tabIndex={-1} disabled={!clipped}>
      <MapName ref={ref}>{name}</MapName>
    </MapNameTooltip>
  )
}
