import { Immutable } from 'immer'
import { useEffect, useState } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { ReadonlyDeep } from 'type-fest'
import { SbMapId } from '../../common/maps'
import {
  getMatchmakingModeInfo,
  MatchmakingPreferencesData1v1,
  MatchmakingPreferencesDraft,
  MatchmakingType,
} from '../../common/matchmaking'
import {
  filterMapSelections,
  getMapPoolChangeNotice,
  MapPoolChangeNotice,
  MatchmakingMapPoolJson,
} from '../../common/matchmaking/matchmaking-map-pools'
import { AssignedRaceChar, RaceChar } from '../../common/races'
import { SbUserId } from '../../common/users/sb-user-id'
import { useSelfUser } from '../auth/auth-utils'
import { useForm, useFormCallbacks } from '../forms/form-hook'
import { RacePickerSize } from '../lobbies/race-picker'
import { CheckBox } from '../material/check-box'
import { LoadingDotsArea } from '../progress/dots'
import { useAppDispatch, useAppSelector } from '../redux-hooks'
import { updateMatchmakingPreferences } from './action-creators'
import {
  DescriptionText,
  FixedMapDisplay,
  MapPoolChangeInfo,
  MapSelectionControl,
  MapSelectionsHeader,
  MapVetoesControl,
  SectionTitle,
  StyledRaceSelect,
  VetoDescriptionText,
} from './find-match-forms'
import { selectMainRace } from './race-selection'

/**
 * The unified editing model for any matchmaking mode. `useAlternateRace`/`alternateRace` are only
 * meaningful for modes whose descriptor has `supportsAlternateRace`; they're ignored otherwise.
 */
interface FindMatchModel {
  race: RaceChar | null
  mapSelections: SbMapId[]
  useAlternateRace: boolean
  alternateRace: AssignedRaceChar
}

interface FindMatchFormProps {
  type: MatchmakingType
  disabled: boolean
  model: FindMatchModel
  mapPool?: ReadonlyDeep<MatchmakingMapPoolJson>
  /** How the map pool changed since the player last saw it, if it did. */
  poolChange?: ReadonlyDeep<MapPoolChangeNotice>
  onValidatedChange: (model: ReadonlyDeep<FindMatchModel>) => void
}

/**
 * A single, descriptor-driven settings form that renders the right controls for any matchmaking
 * mode: race selection (plus an alternate-race option for modes that support it), and the map
 * control matching the mode's `mapSelectionStyle` (veto / pick / fixed).
 */
function FindMatchForm({
  type,
  disabled,
  model,
  mapPool,
  poolChange,
  onValidatedChange,
}: FindMatchFormProps) {
  const { t } = useTranslation()
  const mode = getMatchmakingModeInfo(type)
  const { submit, bindCheckable, bindCustom, getInputValue, setInputValue, form } =
    useForm<FindMatchModel>(model, {})

  useFormCallbacks(form, { onValidatedChange })

  const race = getInputValue('race')
  const canUseAlternateRace = mode.supportsAlternateRace && !!race && race !== 'r'
  const useAlternateRace = canUseAlternateRace ? getInputValue('useAlternateRace') : false
  const hiddenAlternateRaces = race && race !== 'r' ? [race] : []
  const isTeamMode = mode.teamSize > 1

  const onRaceChange = (newRace: RaceChar) => {
    const selection = selectMainRace(
      {
        race,
        useAlternateRace: getInputValue('useAlternateRace'),
        alternateRace: getInputValue('alternateRace'),
      },
      newRace,
    )
    setInputValue('race', selection.race)
    setInputValue('useAlternateRace', selection.useAlternateRace)
    setInputValue('alternateRace', selection.alternateRace)
  }

  return (
    <form noValidate={true} onSubmit={submit}>
      <SectionTitle>
        {isTeamMode
          ? t('matchmaking.findMatch.presetRace', 'Preset race')
          : t('matchmaking.findMatch.race', 'Race')}
      </SectionTitle>
      {isTeamMode ? (
        <DescriptionText>
          {t(
            'matchmaking.findMatch.presetRaceDescription',
            'Your team drafts races before the game starts. This will be your starting pick in ' +
              'the draft.',
          )}
        </DescriptionText>
      ) : null}
      <StyledRaceSelect
        {...bindCustom('race')}
        onChange={onRaceChange}
        size={RacePickerSize.Large}
        allowInteraction={!disabled}
      />
      {canUseAlternateRace ? (
        <CheckBox
          {...bindCheckable('useAlternateRace')}
          label={t(
            'matchmaking.findMatch.useAlternateRace',
            'Use alternate race to avoid mirror matchups',
          )}
          disabled={disabled}
        />
      ) : null}
      {useAlternateRace ? (
        <>
          <SectionTitle>{t('matchmaking.findMatch.alternateRace', 'Alternate race')}</SectionTitle>
          <DescriptionText>
            {t(
              'matchmaking.findMatch.description',
              'Select a race to be used whenever your opponent has selected the same primary race.',
            )}
          </DescriptionText>
          <StyledRaceSelect
            {...bindCustom('alternateRace')}
            hiddenRaces={hiddenAlternateRaces}
            size={RacePickerSize.Large}
            allowRandom={false}
            allowInteraction={!disabled}
          />
        </>
      ) : null}
      {mapPool ? (
        <>
          <MapSelectionsHeader>
            <SectionTitle>{t('matchmaking.findMatch.mapPool', 'Map pool')}</SectionTitle>
          </MapSelectionsHeader>
          {poolChange ? <MapPoolChangeInfo notice={poolChange} mapPool={mapPool} /> : null}

          {(() => {
            switch (mode.mapSelectionStyle) {
              case 'veto':
                return (
                  <>
                    <VetoDescriptionText
                      maxVetoCount={mapPool.maxVetoCount}
                      mapPoolSize={mapPool.maps.length}
                      numberOfPlayers={mode.teamSize * 2}
                    />
                    <MapVetoesControl
                      {...bindCustom('mapSelections')}
                      mapPool={mapPool}
                      disabled={disabled}
                      newMapIds={poolChange?.addedMaps}
                    />
                  </>
                )
              case 'pick':
                return (
                  <>
                    <DescriptionText>
                      <Trans t={t} i18nKey='matchmaking.findMatch.mapSelectionDescription'>
                        Select the maps you would like to play on. Only selected maps will be
                        chosen.
                      </Trans>
                    </DescriptionText>
                    <MapSelectionControl
                      {...bindCustom('mapSelections')}
                      mapPool={mapPool}
                      disabled={disabled}
                      newMapIds={poolChange?.addedMaps}
                    />
                  </>
                )
              case 'fixed':
                return (
                  <>
                    <DescriptionText>
                      {t(
                        'matchmaking.findMatch.fixedMapDescription',
                        'This mode is always played on a fixed map.',
                      )}
                    </DescriptionText>
                    <FixedMapDisplay mapPool={mapPool} newMapIds={poolChange?.addedMaps} />
                  </>
                )
              default:
                return mode.mapSelectionStyle satisfies never
            }
          })()}
        </>
      ) : (
        <LoadingDotsArea />
      )}
    </form>
  )
}

function buildPreferences(
  type: MatchmakingType,
  model: ReadonlyDeep<FindMatchModel>,
  userId: SbUserId,
  mapPoolId: number,
): MatchmakingPreferencesDraft {
  const mode = getMatchmakingModeInfo(type)
  // The discriminant (`matchmakingType`) is only known at runtime here, so the union can't be
  // constructed without a cast; the descriptor decides which `data` shape is correct.
  return {
    userId,
    matchmakingType: type,
    race: model.race,
    mapPoolId,
    mapSelections: model.mapSelections,
    data: mode.supportsAlternateRace
      ? {
          useAlternateRace: model.race && model.race !== 'r' ? model.useAlternateRace : false,
          alternateRace: model.alternateRace,
        }
      : {},
  } as MatchmakingPreferencesDraft
}

export interface FindMatchContentProps {
  type: MatchmakingType
  disabled: boolean
}

/**
 * Redux-connected settings content for a single matchmaking mode, used in the find-match settings
 * drawer. Reads the player's stored preferences for `type` and persists edits as they're made.
 */
export function FindMatchContent({ type, disabled }: FindMatchContentProps) {
  const dispatch = useAppDispatch()
  const selfUser = useSelfUser()!
  const prefs = useAppSelector(
    s =>
      s.matchmakingPreferences.byType.get(type)?.preferences as
        | Immutable<MatchmakingPreferencesDraft>
        | undefined,
  )
  const mapPool = useAppSelector(s => s.mapPools.byType.get(type))
  const mapPoolChanges = useAppSelector(s => s.mapPools.changesByType.get(type))
  const mapSelections = mapPool
    ? filterMapSelections(mapPool, prefs?.mapSelections)
    : [...(prefs?.mapSelections ?? [])]

  // Opening these settings acknowledges a pool change (see the re-save below), after which the
  // stored preferences no longer differ from the current pool. The change is captured once per
  // pool, when the preferences and that pool are first both known, so it stays on screen for as
  // long as these settings are open and is gone the next time they're opened. Capturing per pool
  // also covers a newer pool arriving while the settings are open.
  const [capturedPoolChange, setCapturedPoolChange] = useState<
    { mapPoolId: number; notice: ReadonlyDeep<MapPoolChangeNotice> | undefined } | undefined
  >(undefined)
  if (prefs && mapPool && capturedPoolChange?.mapPoolId !== mapPool.id) {
    setCapturedPoolChange({
      mapPoolId: mapPool.id,
      notice: getMapPoolChangeNotice(prefs, mapPool, mapPoolChanges),
    })
  }

  const selfId = selfUser.id
  const mapPoolId = mapPool?.id ?? 0

  // The stored preferences are stamped with the map pool they were last saved against, and the
  // find-match rows show a pool change badge whenever that differs from the current pool. Form
  // callbacks only fire when the user changes a value, so re-save on open with the current pool
  // id: opening the settings (and thereby seeing the current pool) is what acknowledges the
  // update and clears the badge.
  useEffect(() => {
    if (disabled || !prefs || !mapPool || prefs.mapPoolId === mapPool.id) {
      return
    }
    const data = prefs.data as Immutable<MatchmakingPreferencesData1v1> | undefined
    dispatch(
      updateMatchmakingPreferences(
        type,
        buildPreferences(
          type,
          {
            race: prefs.race,
            useAlternateRace: data?.useAlternateRace ?? false,
            alternateRace: data?.alternateRace ?? 'z',
            mapSelections: filterMapSelections(mapPool, prefs.mapSelections),
          },
          selfUser.id,
          mapPool.id,
        ),
      ),
    )
  }, [disabled, dispatch, mapPool, prefs, selfUser.id, type])

  if (!prefs) {
    return <LoadingDotsArea />
  }

  const data = prefs.data as Immutable<MatchmakingPreferencesData1v1> | undefined
  const race = prefs.race

  return (
    <FindMatchForm
      type={type}
      disabled={disabled}
      model={{
        race,
        useAlternateRace: data?.useAlternateRace ?? false,
        alternateRace: data?.alternateRace ?? 'z',
        mapSelections,
      }}
      mapPool={mapPool}
      poolChange={capturedPoolChange?.notice}
      onValidatedChange={model => {
        if (disabled) {
          return
        }
        dispatch(
          updateMatchmakingPreferences(type, buildPreferences(type, model, selfId, mapPoolId)),
        )
      }}
    />
  )
}
