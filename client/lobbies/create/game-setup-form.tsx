import { TFunction } from 'i18next'
import { useId, useImperativeHandle, useState } from 'react'
import { useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { ReadonlyDeep } from 'type-fest'
import {
  ALL_GAME_TYPES,
  GameType,
  gameTypeAllowsAllianceChanges,
  gameTypeToDescription,
  gameTypeToLabel,
  isTeamType,
} from '../../../common/games/game-type'
import { adjustedGameSubType, isUms, MAX_OBSERVERS } from '../../../common/lobbies'
import { carriedOverGameSubType, gameSetupForMap } from '../../../common/lobbies/map-game-type'
import { LocalMapFileDetails } from '../../../common/map-library'
import { SbMapId, tilesetToName } from '../../../common/maps'
import { useForm, useFormCallbacks, Validator } from '../../forms/form-hook'
import { IconRoot, MaterialIcon } from '../../icons/material/material-icon'
import {
  isServerMap,
  localMapChoiceInfo,
  MapChoice,
  MapChoiceInfo,
  useMapChoiceInfo,
} from '../../maps/map-choice'
import { MapDefaultNudge } from '../../maps/map-default-nudge'
import { LocalMapThumbnail, ReduxMapThumbnail } from '../../maps/map-thumbnail'
import { OutlinedButton } from '../../material/button'
import { buttonReset } from '../../material/button-reset'
import { CheckBox } from '../../material/check-box'
import { FilterChip } from '../../material/filter-chip'
import { InputError } from '../../material/input-error'
import { useAppDispatch, useAppSelector } from '../../redux-hooks'
import { bodyLarge, bodySmall, labelLarge, singleLine } from '../../styles/typography'
import { warpFieldDescription, WarpFieldFixesInfo } from '../warp-field'
import { SlotsPreview } from './slots-preview'
import { TeamSplitPicker } from './team-split-picker'

export const Section = styled.div`
  display: flex;
  flex-direction: column;
  gap: 8px;
`

export const SectionHeader = styled.div`
  ${labelLarge};
  color: var(--theme-on-surface-variant);
`

const Form = styled.form`
  container-type: inline-size;
`

/**
 * Splits the form into the settings fields on the left and a map showcase/recent-maps column on
 * the right. A container query (rather than a media query) drives the split so the same form lays
 * out correctly whether it's rendered in the wide "Host a game" page or the narrower in-lobby
 * settings dialog; below the breakpoint, the map column moves above the settings so a map is the
 * first thing visible.
 */
const Columns = styled.div`
  display: flex;
  flex-direction: column;
  gap: 32px;

  @container (min-width: 720px) {
    flex-direction: row;
    gap: 24px;
    align-items: flex-start;
  }
`

const MapColumn = styled.div`
  display: flex;
  flex-direction: column;
  gap: 8px;
  order: -1;

  @container (min-width: 720px) {
    order: 0;
    width: 300px;
    flex-shrink: 0;
  }
`

const SettingsColumn = styled.div`
  display: flex;
  flex-direction: column;
  gap: 28px;
  flex-grow: 1;
  min-width: 0;
`

/**
 * Arranges the map thumbnail alongside its name and meta line. Narrow containers lay these out as
 * a single compact row; wide containers turn the whole thing into a card, stacking the full-width
 * thumbnail (whose own name bar takes over what the row would otherwise show inline) above the
 * meta line and the change-map button.
 */
const MapPanel = styled.div`
  display: flex;
  flex-direction: row;
  align-items: center;
  gap: 12px;

  @container (min-width: 720px) {
    flex-direction: column;
    align-items: stretch;
    gap: 0;

    background-color: var(--theme-container-low);
    border-radius: 8px;
    overflow: hidden;
  }
`

const MapThumbnailWrapper = styled.div`
  width: 96px;
  height: 96px;
  aspect-ratio: 1;
  flex-shrink: 0;

  @container (min-width: 720px) {
    width: 100%;
    height: auto;
  }
`

const MapInfo = styled.div`
  display: flex;
  flex-direction: column;
  gap: 4px;
  flex-grow: 1;
  min-width: 0;

  @container (min-width: 720px) {
    padding: 10px 12px 0;
  }
`

const MapName = styled.div`
  ${bodyLarge};
  ${singleLine};

  @container (min-width: 720px) {
    display: none;
  }
`

const MapMeta = styled.div`
  ${bodySmall};
  color: var(--theme-on-surface-variant);
`

/** Says that the chosen map is a file on this PC that isn't uploaded yet. */
const LocalMapNote = styled.div`
  ${bodySmall};
  display: flex;
  align-items: center;
  gap: 4px;
  color: var(--theme-on-surface);

  & > ${IconRoot} {
    flex-shrink: 0;
    color: var(--theme-on-surface-variant);
  }
`

const ChangeMapButton = styled(OutlinedButton)`
  flex-shrink: 0;

  @container (min-width: 720px) {
    align-self: stretch;

    /* Inside the map card, inset the button to sit within the card's padded footer area. */
    ${MapPanel} > & {
      margin: 12px;
    }
  }
`

const EmptyMapPlaceholder = styled.button`
  ${buttonReset};

  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;

  width: 96px;
  height: 96px;
  aspect-ratio: 1;
  flex-shrink: 0;

  border: 1px dashed var(--theme-outline);
  border-radius: 4px;

  &:hover {
    background-color: rgb(from var(--theme-on-surface) r g b / 0.08);
  }

  &:disabled {
    cursor: default;
    opacity: var(--theme-disabled-opacity);
    pointer-events: none;
  }

  @container (min-width: 720px) {
    width: 100%;
    height: auto;
  }
`

const EmptyMapIcon = styled(MaterialIcon)`
  color: var(--theme-on-surface-variant);
`

const EmptyMapText = styled.div`
  ${labelLarge};
`

const RecentMapsGrid = styled.div`
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 8px;
`

const RecentMapWrapper = styled.div<{ $selected: boolean }>`
  aspect-ratio: 1;
  padding: 1px;
  border-radius: 6px;
  border: 2px solid ${props => (props.$selected ? 'var(--theme-amber)' : 'transparent')};
`

const GameTypeRow = styled.div`
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
`

const GameTypeDescription = styled.div`
  ${bodySmall};
  min-height: 16px;
  color: var(--theme-on-surface-variant);
`

const OptionsRow = styled.div`
  display: flex;
  flex-wrap: wrap;
  gap: 4px 24px;
`

const AdvancedOption = styled.div`
  display: flex;
  flex-direction: column;
`

const AdvancedOptionRow = styled.div`
  display: flex;
  align-items: center;
  gap: 4px;
`

/** Lines up with the text of the checkbox label above it, past the box and its spacing. */
const AdvancedOptionCaption = styled.div`
  ${bodySmall};
  margin-top: -4px;
  padding-left: 30px;
  color: var(--theme-on-surface-variant);
`

export interface GameSetupModel {
  map?: MapChoice
  gameType: GameType
  gameSubType: number
  useLegacyLimits: boolean
  starcraftCompatibleReplays: boolean
  lockedAlliances: boolean
  allowObservers: boolean
}

export interface GameSetupFormHandle {
  submit(): void
  /** Changes the chosen map, whose info has to be in the store if it's one the server has. */
  setMap(map: MapChoice): void
  /** Shows a newer save of the chosen file on this PC. Does nothing if another map is chosen. */
  updateLocalMap(file: LocalMapFileDetails): void
}

const mapValidator: Validator<MapChoice | undefined, GameSetupModel> = (
  value,
  _model,
  _dirty,
  t,
) => {
  if (!value) {
    return t('lobbies.createLobby.mapRequired', 'Select a map to play')
  }

  return undefined
}

function RecentMapEntry({
  mapId,
  selected,
  disabled,
  onClick,
}: {
  mapId: SbMapId
  selected: boolean
  disabled?: boolean
  onClick: () => void
}) {
  const mapName = useAppSelector(s => s.maps.byId.get(mapId)?.name)

  return (
    <RecentMapWrapper $selected={selected} title={mapName}>
      <ReduxMapThumbnail
        mapId={mapId}
        size={256}
        forceAspectRatio={1}
        hasMapDetailsAction={false}
        hasDownloadAction={false}
        hasFavoriteAction={false}
        hasMapPreviewAction={false}
        hasRegenMapImageAction={false}
        onClick={disabled ? undefined : onClick}
      />
    </RecentMapWrapper>
  )
}

/** Says that a map chosen for a lobby is a file on this PC, and when it's uploaded. */
export function localMapNote(t: TFunction): string {
  return t('lobbies.createLobby.localMapNote', 'Uploads when you create the lobby')
}

export interface GameSetupFormProps {
  disabled?: boolean
  /** The form's starting values; only read once, when the form mounts. */
  model: GameSetupModel
  onValidatedChange?: (model: ReadonlyDeep<GameSetupModel>) => void
  onSubmit: (model: ReadonlyDeep<GameSetupModel>) => void
  /**
   * Called when the user asks to pick a different map. The host surface decides how the map
   * browser is shown; it delivers the result back through the form handle's `setMap`.
   */
  onChangeMap: () => void
  /** Host-page-owned content rendered at the top of the settings column, e.g. a lobby name field. */
  nameSection?: React.ReactNode
  /** Host-page-owned content rendered between the Slots and Options sections. */
  visibilitySection?: React.ReactNode
  /** Host-page-owned content rendered in the map column, below the selected map. */
  mapQueueSection?: React.ReactNode
  /** Maps to offer as one-click picks below the map card, in display order. */
  recentMaps?: ReadonlyArray<SbMapId>
  ref?: React.Ref<GameSetupFormHandle>
}

/**
 * The shared core of the map/game-type/teams/observers/unit-limit fields used both when creating a
 * lobby and when a host is changing an existing one's settings. Owns its own form state (seeded
 * from `model` at mount) and reports validated changes and submissions through the callback props.
 * The settings column can also host caller-owned content (`nameSection`, `visibilitySection`)
 * alongside its own fields, and the map column can offer `recentMaps` as one-click picks below any
 * caller-owned `mapQueueSection`.
 */
export function GameSetupForm({
  disabled,
  model,
  onValidatedChange,
  onSubmit,
  onChangeMap,
  nameSection,
  visibilitySection,
  mapQueueSection,
  recentMaps,
  ref,
}: GameSetupFormProps) {
  const { t } = useTranslation()
  const dispatch = useAppDispatch()
  const warpFieldCaptionId = useId()
  // The model prop is only read at mount, so this only affects the initial form seeding: a saved
  // sub-type may be unset (0) or stale relative to the saved map, and is normalized against that
  // map before the form ever holds it. Afterwards the map/game-type change handlers below keep the
  // sub-type valid, adjusting it in the same event that changes what it must be valid for.
  const initialMapInfo = useMapChoiceInfo(model.map)
  const { bindCheckable, bindCustom, getInputValue, setInputValue, form, submit } =
    useForm<GameSetupModel>(
      initialMapInfo && isTeamType(model.gameType)
        ? {
            ...model,
            gameSubType: adjustedGameSubType({
              gameType: model.gameType,
              subType: model.gameSubType,
              slots: initialMapInfo.mapData.slots,
            }),
          }
        : model,
      {
        map: mapValidator,
      },
    )

  useFormCallbacks(form, {
    onValidatedChange,
    onSubmit,
  })

  const map = getInputValue('map')
  const mapError = bindCustom('map').errorText
  const gameType = getInputValue('gameType')
  const selectedMapInfo = useMapChoiceInfo(map)
  // The last game type other than Use Map Settings, to go back to when a UMS map that switched the
  // form to it is swapped for a melee one
  const [regularGameType, setRegularGameType] = useState<GameType>()

  const changeMap = (newMap: MapChoice, { isNewSave = false } = {}) => {
    // A file on this PC brings its own info, and every path that delivers a map the server has
    // (recent maps, the server browser, uploads) has already put its info in the store, so the new
    // map's slot count and kind are available in the same event that changes the map and the
    // sub-type never exists in an invalid state. The thunk runs synchronously; it exists just to
    // read the new map's info from the store.
    dispatch((_dispatch, getState) => {
      const newMapInfo: ReadonlyDeep<MapChoiceInfo> | undefined = isServerMap(newMap)
        ? getState().maps.byId.get(newMap)
        : localMapChoiceInfo(newMap)
      if (!newMapInfo) {
        return
      }

      const next = gameSetupForMap({
        gameType,
        gameSubType: getInputValue('gameSubType'),
        prevMap: selectedMapInfo,
        map: newMapInfo,
        isNewSave,
        regularGameType,
      })
      changeSetup(next.gameType, next.gameSubType)
    })
    setInputValue('map', newMap)
  }

  /** Changes the game type, keeping the sub-type valid for the selected map. */
  const changeGameType = (newGameType: GameType) => {
    const gameSubType = getInputValue('gameSubType')
    changeSetup(
      newGameType,
      isTeamType(newGameType) && selectedMapInfo
        ? carriedOverGameSubType({
            gameType,
            gameSubType,
            prevSlots: selectedMapInfo.mapData.slots,
            nextGameType: newGameType,
            slots: selectedMapInfo.mapData.slots,
          })
        : gameSubType,
    )
  }

  const changeSetup = (newGameType: GameType, newSubType: number) => {
    if (newSubType !== getInputValue('gameSubType')) {
      setInputValue('gameSubType', newSubType)
    }
    if (newGameType !== gameType) {
      setInputValue('gameType', newGameType)
      if (!isUms(gameType)) {
        setRegularGameType(gameType)
      }
    }
  }

  useImperativeHandle(ref, () => ({
    submit,
    setMap: newMap => changeMap(newMap),
    updateLocalMap: file => {
      if (map && !isServerMap(map) && map.path === file.path && map.hash !== file.hash) {
        changeMap(file, { isNewSave: true })
      }
    },
  }))

  const mapMetaParts = selectedMapInfo
    ? [
        t('lobbies.createLobby.mapPlayerCount', {
          defaultValue: '{{count}} players',
          defaultValue_one: '{{count}} player',
          count: selectedMapInfo.mapData.slots,
        }),
        tilesetToName(selectedMapInfo.mapData.tileset, t),
        `${selectedMapInfo.mapData.width}×${selectedMapInfo.mapData.height}`,
      ]
    : []

  return (
    <Form noValidate={true} onSubmit={submit}>
      <Columns>
        <SettingsColumn>
          {nameSection}

          <Section>
            <SectionHeader>{t('lobbies.createLobby.gameTypeHeader', 'Game type')}</SectionHeader>
            <GameTypeRow>
              {ALL_GAME_TYPES.map(type => (
                <FilterChip
                  key={type}
                  label={gameTypeToLabel(type, t)}
                  selected={type === gameType}
                  checkmark={false}
                  disabled={disabled}
                  onClick={() => changeGameType(type)}
                />
              ))}
            </GameTypeRow>
            <GameTypeDescription>{gameTypeToDescription(gameType, t)}</GameTypeDescription>
          </Section>

          {isTeamType(gameType) && selectedMapInfo ? (
            <Section>
              <SectionHeader>
                {gameType === GameType.TopVsBottom
                  ? t('lobbies.createLobby.teamSplitHeader', 'Team split')
                  : t('lobbies.createLobby.gameSubTypeHeader', 'Teams')}
              </SectionHeader>
              <TeamSplitPicker
                gameType={gameType}
                slots={selectedMapInfo.mapData.slots}
                value={getInputValue('gameSubType')}
                onChange={value => setInputValue('gameSubType', value)}
                disabled={disabled}
              />
            </Section>
          ) : null}

          {selectedMapInfo ? (
            <Section>
              <SectionHeader>{t('lobbies.createLobby.slotsHeader', 'Slots')}</SectionHeader>
              <SlotsPreview
                gameType={gameType}
                gameSubType={getInputValue('gameSubType')}
                slots={
                  gameType === GameType.UseMapSettings
                    ? selectedMapInfo.mapData.umsSlots
                    : selectedMapInfo.mapData.slots
                }
                mapName={selectedMapInfo.name}
              />
            </Section>
          ) : null}

          {visibilitySection}

          <Section>
            <SectionHeader>{t('lobbies.createLobby.optionsHeader', 'Options')}</SectionHeader>
            <OptionsRow>
              <CheckBox
                {...bindCheckable('allowObservers')}
                label={t('lobbies.createLobby.allowObserversWithMax', {
                  defaultValue: 'Allow observers (up to {{maxObservers}})',
                  maxObservers: MAX_OBSERVERS,
                })}
                disabled={disabled}
                inputProps={{ tabIndex: 0 }}
              />
              <CheckBox
                {...bindCheckable('useLegacyLimits')}
                label={t('lobbies.createLobby.useLegacyLimits', 'Use legacy unit limit')}
                disabled={disabled}
                inputProps={{ tabIndex: 0 }}
              />
              {gameTypeAllowsAllianceChanges(gameType) ? (
                <CheckBox
                  {...bindCheckable('lockedAlliances')}
                  label={t('lobbies.createLobby.lockedAlliances', 'Lock alliances')}
                  disabled={disabled}
                  inputProps={{ tabIndex: 0 }}
                />
              ) : null}
            </OptionsRow>
          </Section>

          <Section>
            <SectionHeader>{t('lobbies.createLobby.advancedHeader', 'Advanced')}</SectionHeader>
            <AdvancedOption>
              <AdvancedOptionRow>
                <CheckBox
                  name='warpField'
                  checked={!getInputValue('starcraftCompatibleReplays')}
                  onChange={event =>
                    setInputValue('starcraftCompatibleReplays', !event.target.checked)
                  }
                  label={t('lobbies.createLobby.useWarpField', 'Use Warp Field')}
                  disabled={disabled}
                  inputProps={{
                    tabIndex: 0,
                    'aria-describedby': warpFieldCaptionId,
                  }}
                />
                <WarpFieldFixesInfo />
              </AdvancedOptionRow>
              <AdvancedOptionCaption id={warpFieldCaptionId}>
                {warpFieldDescription(t)}
              </AdvancedOptionCaption>
            </AdvancedOption>
          </Section>
        </SettingsColumn>

        <MapColumn>
          {map ? (
            <MapPanel>
              <MapThumbnailWrapper>
                {isServerMap(map) ? (
                  <ReduxMapThumbnail
                    mapId={map}
                    forceAspectRatio={1}
                    size={512}
                    showInfoLayer={true}
                    hasMapPoolChips={true}
                    onClick={disabled ? undefined : onChangeMap}
                  />
                ) : (
                  <LocalMapThumbnail
                    file={map}
                    showInfoLayer={true}
                    hasMapPreviewAction={true}
                    onClick={disabled ? undefined : onChangeMap}
                  />
                )}
              </MapThumbnailWrapper>
              <MapInfo>
                <MapName>{selectedMapInfo?.name ?? ''}</MapName>
                <MapMeta>{mapMetaParts.join(' · ')}</MapMeta>
                {isServerMap(map) ? (
                  <MapDefaultNudge
                    mapId={map}
                    disabled={disabled}
                    onSwitch={mapId => changeMap(mapId)}
                  />
                ) : (
                  <LocalMapNote>
                    <MaterialIcon icon='computer' size={16} />
                    {localMapNote(t)}
                  </LocalMapNote>
                )}
              </MapInfo>
              <ChangeMapButton
                type='button'
                label={t('lobbies.hostGame.changeMap', 'Change map')}
                iconStart='map'
                disabled={disabled}
                onClick={onChangeMap}
              />
            </MapPanel>
          ) : (
            <EmptyMapPlaceholder type='button' disabled={disabled} onClick={onChangeMap}>
              <EmptyMapIcon icon='map' />
              <EmptyMapText>{t('lobbies.createLobby.selectMap', 'Select map')}</EmptyMapText>
            </EmptyMapPlaceholder>
          )}
          {mapError ? <InputError error={mapError} /> : null}

          {mapQueueSection}

          {recentMaps?.length ? (
            <Section>
              <SectionHeader>
                {t('lobbies.createLobby.recentMapsHeader', 'Recent maps')}
              </SectionHeader>
              <RecentMapsGrid>
                {recentMaps.map(id => (
                  <RecentMapEntry
                    key={id}
                    mapId={id}
                    selected={id === map}
                    disabled={disabled}
                    onClick={() => changeMap(id)}
                  />
                ))}
              </RecentMapsGrid>
            </Section>
          ) : null}
        </MapColumn>
      </Columns>
    </Form>
  )
}
