import { useEffect, useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { ReadonlyDeep } from 'type-fest'
import { getErrorStack } from '../../common/errors'
import { MapInfoJson, SbMapId } from '../../common/maps'
import { RaceChar } from '../../common/races'
import { ALL_SANDBOX_CHEATS, SandboxCheat } from '../../common/sandbox/sandbox-cheats'
import { RacePicker } from '../lobbies/race-picker'
import logger from '../logging/logger'
import { getMapInfo } from '../maps/action-creators'
import { FilterChip } from '../material/filter-chip'
import { useAppDispatch, useAppSelector } from '../redux-hooks'
import { bodyMedium } from '../styles/typography'
import {
  againstComputer,
  rememberedChoicesFor,
  RESOURCE_CHOICES,
  rulesOn,
  useRememberedSetup,
} from './remembered-setup'
import { cheatLabel, resourcesLabel } from './setup-labels'

/** The cheats that are always offered. Any other is only listed when it was left on. */
const COMMON_CHEATS: ReadonlyArray<SandboxCheat> = ['revealMap', 'fastBuild']

const Root = styled.div`
  width: 400px;
  max-width: 100%;
  padding: 16px 16px 12px;

  display: grid;
  grid-template-columns: max-content minmax(0, 1fr);
  align-items: start;
  gap: 12px 16px;
`

const RowLabel = styled.div`
  ${bodyMedium};
  min-height: 32px;

  display: flex;
  align-items: center;
`

const RowChoices = styled.div`
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
`

function OptionRow({ label, children }: { label: string; children: React.ReactNode }) {
  const id = useId()
  return (
    <>
      <RowLabel id={id}>{label}</RowLabel>
      <RowChoices role='group' aria-labelledby={id}>
        {children}
      </RowChoices>
    </>
  )
}

/**
 * The options most often changed about how a map is tried out. Each is stored as it's changed, so
 * the next game started without asking has it.
 */
export function DemoOptions({
  map,
  isUms,
}: {
  /** The map, once it has loaded. */
  map?: ReadonlyDeep<MapInfoJson>
  isUms: boolean
}) {
  const { t } = useTranslation()
  const [remembered, storeRemembered] = useRememberedSetup()
  // One turned off stays listed, to be turned back on
  const [listedCheats] = useState(() =>
    ALL_SANDBOX_CHEATS.filter(c => COMMON_CHEATS.includes(c) || remembered.cheats.includes(c)),
  )

  // Until the map has loaded, only its kind says whether it has settings of its own.
  const melee = map
    ? rulesOn(map, remembered.rules) === 'melee'
    : !isUms || remembered.rules === 'melee'
  const choices = map ? rememberedChoicesFor(map, remembered) : undefined
  const slotRace = melee
    ? undefined
    : map?.mapData.umsForces.flatMap(f => f.players).find(p => p.id === choices?.umsPlayerId)?.race
  const raceForced = slotRace !== undefined && slotRace !== 'any'
  const computers = (choices?.computers ?? remembered.computerRaces).length

  return (
    <Root data-test='demo-options'>
      {raceForced ? null : (
        <OptionRow label={t('sandbox.demo.race', 'Race')}>
          <RacePicker
            race={remembered.race}
            onSetRace={(race: RaceChar) => storeRemembered({ ...remembered, race })}
          />
        </OptionRow>
      )}
      {melee ? (
        <OptionRow label={t('sandbox.demo.against', 'Against')}>
          <FilterChip
            label={t('sandbox.demo.noOne', 'No one')}
            selected={!computers}
            checkmark={false}
            onClick={() => storeRemembered(againstComputer(remembered, false))}
          />
          <FilterChip
            label={
              computers > 1
                ? t('sandbox.page.summaryComputers', {
                    defaultValue: '{{count}} computers',
                    defaultValue_one: '{{count}} computer',
                    count: computers,
                  })
                : t('sandbox.page.mapComputer', 'Computer')
            }
            selected={computers > 0}
            checkmark={false}
            disabled={!!map && map.mapData.slots < 2}
            onClick={() => {
              if (!computers) {
                storeRemembered(againstComputer(remembered, true))
              }
            }}
          />
        </OptionRow>
      ) : null}
      <OptionRow label={t('sandbox.page.resources', 'Resources')}>
        {RESOURCE_CHOICES.map(resources => (
          <FilterChip
            key={resources ?? 'normal'}
            label={resourcesLabel(resources, t)}
            selected={remembered.resources === resources}
            checkmark={false}
            onClick={() => storeRemembered({ ...remembered, resources })}
          />
        ))}
      </OptionRow>
      <OptionRow label={t('sandbox.demo.cheats', 'Cheats')}>
        {listedCheats.map(cheat => (
          <FilterChip
            key={cheat}
            label={cheatLabel(cheat, t)}
            selected={remembered.cheats.includes(cheat)}
            checkmark={false}
            onClick={() =>
              storeRemembered({
                ...remembered,
                cheats: ALL_SANDBOX_CHEATS.filter(
                  c => remembered.cheats.includes(c) !== (c === cheat),
                ),
              })
            }
          />
        ))}
      </OptionRow>
    </Root>
  )
}

/** The {@link DemoOptions} of one of the server's maps, which they load. */
export function ServerMapDemoOptions({ mapId, isUms }: { mapId: SbMapId; isUms: boolean }) {
  const dispatch = useAppDispatch()
  const map = useAppSelector(s => s.maps.byId.get(mapId))

  useEffect(() => {
    const controller = new AbortController()
    dispatch(
      getMapInfo(mapId, {
        signal: controller.signal,
        onSuccess: () => {},
        onError: err => {
          logger.error(`Error loading map [${mapId}] for its options: ${getErrorStack(err)}`)
        },
      }),
    )
    return () => controller.abort()
  }, [mapId, dispatch])

  return <DemoOptions map={map} isUms={isUms} />
}
