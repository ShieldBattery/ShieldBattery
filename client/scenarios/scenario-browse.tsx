import * as React from 'react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { MapPageSubPage, urlForMap } from '../../common/map-url'
import { filterColorCodes, makeMapFamilyId } from '../../common/maps'
import { ALL_ASSIGNED_RACE_CHARS, AssignedRaceChar, raceCharToLabel } from '../../common/races'
import { GetScenariosQueryParams } from '../../common/sandbox/scenario-api'
import { useFragment } from '../gql'
import { LoadErrorRow } from '../lists/load-error-row'
import { CatalogSearchInput } from '../maps/map-catalog'
import { CatalogDensity, DENSITY_LAYOUT, EmptyText, Grid } from '../maps/map-catalog-list'
import {
  MapFamilyCandidate,
  MapFamilyCandidateRow,
  MapFamilySearch_FamilyFragment,
  useCandidateSearch,
  useFamilyCandidate,
} from '../maps/map-family-search'
import { useOpenNewScenario } from '../maps/map-host-action'
import { Rail } from '../maps/map-rail'
import { useAutoFocusRef } from '../material/auto-focus'
import { OutlinedButton } from '../material/button'
import { buttonReset } from '../material/button-reset'
import { FilterChip } from '../material/filter-chip'
import { SelectableMenuItem } from '../material/menu/selectable-item'
import { Popover, usePopoverController, useRefAnchorPosition } from '../material/popover'
import { TextField } from '../material/text-field'
import { useLocationSearchParam } from '../navigation/router-hooks'
import { LoadingDotsArea } from '../progress/dots'
import { bodyMedium, titleLarge } from '../styles/typography'
import { ScenarioList } from './scenario-lists'
import { ScenarioTile } from './scenario-tile'

/** How the tab and the map page lay out scenario tiles: as the map browser's roomy tiles. */
export const SCENARIO_TILE_LAYOUT = DENSITY_LAYOUT[CatalogDensity.Cozy]

/** The most tiles a rail of scenarios holds. */
export const SCENARIO_RAIL_SIZE = 8

const SectionRoot = styled.section`
  min-width: 0;

  display: flex;
  flex-direction: column;
  gap: 16px;
`

const SectionHeader = styled.div`
  min-height: 40px;
  display: flex;
  align-items: center;
  gap: 16px;
`

const SectionTitles = styled.div`
  flex: 1 1 auto;
  min-width: 0;

  display: flex;
  flex-direction: column;
  gap: 2px;
`

const SectionTitle = styled.h2`
  ${titleLarge};
  margin: 0;
  overflow-wrap: anywhere;
`

const SectionSubtitle = styled.div`
  ${bodyMedium};
  color: var(--theme-on-surface-variant);
`

/** A titled part of a page of scenarios, with an optional action beside its title. */
export function ScenarioSection({
  title,
  subtitle,
  action,
  children,
  testName,
}: {
  title: string
  subtitle?: string
  action?: React.ReactNode
  children: React.ReactNode
  testName?: string
}) {
  return (
    <SectionRoot data-test={testName}>
      <SectionHeader>
        <SectionTitles>
          <SectionTitle>{title}</SectionTitle>
          {subtitle ? <SectionSubtitle>{subtitle}</SectionSubtitle> : null}
        </SectionTitles>
        {action}
      </SectionHeader>
      {children}
    </SectionRoot>
  )
}

/** An outlined Show all button, for a section that shows the first part of a longer list. */
export function ShowAllButton({ onClick }: { onClick: () => void }) {
  const { t } = useTranslation()
  return <OutlinedButton label={t('scenarios.browse.showAll', 'Show all')} onClick={onClick} />
}

const QuietEmpty = styled.div`
  ${bodyMedium};
  padding-block: 8px;

  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 12px;

  color: var(--theme-on-surface-variant);
`

const CenteredEmpty = styled.div`
  padding: 48px 16px;

  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 16px;
`

export const LoadMoreRow = styled.div`
  padding-top: 24px;
  display: flex;
  justify-content: center;
`

/**
 * A list's state while it has nothing to show: loading, failed to load, or empty. `loaded` is
 * whether its first page has loaded.
 */
export function ListPlaceholder({
  failed,
  loaded,
  onRetry,
  errorText,
  emptyText,
  emptyAction,
  quiet,
}: {
  failed: boolean
  loaded: boolean
  onRetry: () => void
  /** What a failure to load says, if not that scenarios couldn't be loaded. */
  errorText?: string
  emptyText: string
  emptyAction?: React.ReactNode
  /** Whether the empty text is a quiet line, as in a section of a longer page. */
  quiet?: boolean
}) {
  const { t } = useTranslation()
  if (failed) {
    return (
      <LoadErrorRow
        message={errorText ?? t('scenarios.browse.loadError', "Couldn't load these scenarios")}
        onRetry={onRetry}
      />
    )
  } else if (!loaded) {
    return <LoadingDotsArea />
  }
  return quiet ? (
    <QuietEmpty>
      {emptyText}
      {emptyAction}
    </QuietEmpty>
  ) : (
    <CenteredEmpty>
      <EmptyText>{emptyText}</EmptyText>
      {emptyAction}
    </CenteredEmpty>
  )
}

/** One row of scenario tiles, as many as fit, or the list's placeholder while it has none. */
export function ScenarioRail({
  list,
  emptyText,
  emptyAction,
  showVisibility,
}: {
  list: ScenarioList
  emptyText: string
  emptyAction?: React.ReactNode
  showVisibility?: boolean
}) {
  if (!list.scenarios?.length) {
    return (
      <ListPlaceholder
        failed={list.failed}
        loaded={!!list.scenarios}
        onRetry={list.loadMore}
        emptyText={emptyText}
        emptyAction={emptyAction}
        quiet={true}
      />
    )
  }
  return (
    <Rail minCardWidth={SCENARIO_TILE_LAYOUT.minTileWidth} maxColumns={SCENARIO_RAIL_SIZE}>
      {list.scenarios.slice(0, SCENARIO_RAIL_SIZE).map(s => (
        <ScenarioTile
          key={s.id}
          scenario={s}
          progress={list.progress.filter(p => p.scenarioId === s.id)}
          imageSize={SCENARIO_TILE_LAYOUT.imageSize}
          showVisibility={showVisibility}
        />
      ))}
    </Rail>
  )
}

/** Every scenario of a list in a grid of tiles, with a button that loads more of them. */
export function ScenarioGrid({
  list,
  emptyText,
  emptyAction,
  showVisibility,
  quietEmpty,
}: {
  list: ScenarioList
  emptyText: string
  emptyAction?: React.ReactNode
  showVisibility?: boolean
  quietEmpty?: boolean
}) {
  const { t } = useTranslation()
  if (!list.scenarios?.length) {
    return (
      <ListPlaceholder
        failed={list.failed}
        loaded={!!list.scenarios}
        onRetry={list.loadMore}
        emptyText={emptyText}
        emptyAction={emptyAction}
        quiet={quietEmpty}
      />
    )
  }
  return (
    <div>
      <Grid $minTileWidth={SCENARIO_TILE_LAYOUT.minTileWidth}>
        {list.scenarios.map(s => (
          <ScenarioTile
            key={s.id}
            scenario={s}
            progress={list.progress.filter(p => p.scenarioId === s.id)}
            imageSize={SCENARIO_TILE_LAYOUT.imageSize}
            showVisibility={showVisibility}
          />
        ))}
      </Grid>
      {list.failed ? (
        <LoadMoreRow>
          <LoadErrorRow
            message={t('scenarios.browse.loadError', "Couldn't load these scenarios")}
            onRetry={list.loadMore}
          />
        </LoadMoreRow>
      ) : null}
      {list.loading ? <LoadingDotsArea /> : null}
      {list.hasMore && !list.loading && !list.failed ? (
        <LoadMoreRow>
          <OutlinedButton
            label={t('scenarios.browse.loadMore', 'Load more')}
            onClick={list.loadMore}
          />
        </LoadMoreRow>
      ) : null}
    </div>
  )
}

/** The URL search params the scenario filters keep their state in. */
const SEARCH_PARAM = 'q'
const RACE_PARAM = 'race'
const VS_RACE_PARAM = 'vs'
const MAP_PARAM = 'map'

function toRace(value: string): AssignedRaceChar | undefined {
  return ALL_ASSIGNED_RACE_CHARS.find(r => r === value)
}

/** The filters of a page of scenarios, as its URL holds them. */
export function useScenarioFilterParams(): Pick<
  GetScenariosQueryParams,
  'q' | 'race' | 'vsRace' | 'mapId'
> {
  const [q] = useLocationSearchParam(SEARCH_PARAM)
  const [race] = useLocationSearchParam(RACE_PARAM)
  const [vsRace] = useLocationSearchParam(VS_RACE_PARAM)
  const [mapId] = useLocationSearchParam(MAP_PARAM)
  return {
    q: q.trim() || undefined,
    race: toRace(race),
    vsRace: toRace(vsRace),
    mapId: mapId || undefined,
  }
}

const FilterBar = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
`

const SearchSlot = styled.div`
  flex: 1 1 240px;
  max-width: 360px;
  display: flex;
`

/** A chip with a menu that picks one race, or any. */
function RaceFilterChip({
  label,
  value,
  onChange,
  testName,
}: {
  label: string
  value: AssignedRaceChar | undefined
  onChange: (value: AssignedRaceChar | undefined) => void
  testName?: string
}) {
  const { t } = useTranslation()
  return (
    <FilterChip
      label={value ? `${label}: ${raceCharToLabel(value, t)}` : label}
      selected={!!value}
      checkmark={false}
      testName={testName}>
      <SelectableMenuItem
        text={t('scenarios.filters.anyRace', 'Any race')}
        selected={!value}
        onClick={() => onChange(undefined)}
      />
      {ALL_ASSIGNED_RACE_CHARS.map(r => (
        <SelectableMenuItem
          key={r}
          text={raceCharToLabel(r, t)}
          selected={value === r}
          onClick={() => onChange(r)}
        />
      ))}
    </FilterChip>
  )
}

const MapPickerBody = styled.div`
  width: 360px;
  max-width: calc(100vw - 32px);
  padding: 12px;

  display: flex;
  flex-direction: column;
  gap: 8px;
`

const MapCandidates = styled.div`
  max-height: 264px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
`

const MapCandidateButton = styled.button`
  ${buttonReset};
  width: 100%;
  padding: 2px 8px;
  border-radius: 4px;
  text-align: start;

  &:hover,
  &:focus-visible {
    background-color: rgb(from var(--theme-on-surface) r g b / 0.08);
  }
`

const MapPickerNote = styled.div`
  ${bodyMedium};
  padding: 4px 8px;
  color: var(--theme-on-surface-variant);
`

/** The name of the map with the id `familyId`, once it has loaded. */
function useMapName(familyId: string | undefined): string | undefined {
  const candidate = useFamilyCandidate(familyId)
  const family = useFragment(MapFamilySearch_FamilyFragment, candidate?.family)
  return family ? filterColorCodes(family.name) : undefined
}

/** A chip that picks the map scenarios are on, by searching maps by name. */
function MapFilterChip({
  value,
  onChange,
}: {
  value: string | undefined
  onChange: (familyId: string | undefined) => void
}) {
  const { t } = useTranslation()
  const [search, setSearch] = useState('')
  const { results, fetching } = useCandidateSearch(search)
  const name = useMapName(value)
  const searchRef = useAutoFocusRef<HTMLInputElement>()
  const [anchorRef, anchorX, anchorY, refreshAnchorPos] = useRefAnchorPosition<HTMLButtonElement>(
    'left',
    'bottom',
  )
  const [open, openPopover, closePopover] = usePopoverController({ refreshAnchorPos })
  const label = t('scenarios.filters.map', 'Map')

  return (
    <>
      <FilterChip
        ref={anchorRef}
        label={value ? `${label}: ${name ?? '…'}` : label}
        selected={!!value}
        checkmark={false}
        testName='scenario-map-filter'
        onClick={event => (open ? closePopover() : openPopover(event))}
      />
      <Popover
        open={open}
        onDismiss={closePopover}
        anchorX={anchorX ?? 0}
        anchorY={anchorY ?? 0}
        originX='left'
        originY='top'>
        <MapPickerBody>
          <TextField
            label={t('scenarios.filters.searchMaps', 'Search maps')}
            dense={true}
            allowErrors={false}
            hasClearButton={true}
            value={search}
            ref={searchRef}
            onChange={e => setSearch(e.target.value)}
          />
          <MapCandidates>
            {value ? (
              <MapCandidateButton
                type='button'
                onClick={() => {
                  closePopover()
                  onChange(undefined)
                }}>
                <MapPickerNote>{t('scenarios.filters.anyMap', 'Any map')}</MapPickerNote>
              </MapCandidateButton>
            ) : null}
            {results.map(c => (
              <MapCandidateButton
                key={c.familyId}
                type='button'
                onClick={() => {
                  closePopover()
                  setSearch('')
                  onChange(c.familyId)
                }}>
                <MapFamilyCandidateRow candidate={c} />
              </MapCandidateButton>
            ))}
            {search.trim() && !fetching && !results.length ? (
              <MapPickerNote>{t('scenarios.filters.noMaps', 'No maps found.')}</MapPickerNote>
            ) : null}
          </MapCandidates>
        </MapPickerBody>
      </Popover>
    </>
  )
}

/** A map to start a sandbox on, in {@link NewSandboxButton}'s list. */
function SandboxMapCandidate({
  candidate,
  onPick,
}: {
  candidate: MapFamilyCandidate
  onPick: (url: string) => void
}) {
  const family = useFragment(MapFamilySearch_FamilyFragment, candidate.family)
  return (
    <MapCandidateButton
      type='button'
      onClick={() =>
        onPick(
          urlForMap(
            makeMapFamilyId(family.id),
            filterColorCodes(family.name),
            MapPageSubPage.NewScenario,
            candidate.file?.id,
          ),
        )
      }>
      <MapFamilyCandidateRow candidate={candidate} />
    </MapCandidateButton>
  )
}

/**
 * An outlined New sandbox button, which picks a map (the most played ones, or any by searching) and
 * opens the page that sets up a sandbox on it. Outside the app it offers the download instead.
 */
export function NewSandboxButton({
  align = 'left',
}: {
  /** Which edge of the button the map list lines up with. */
  align?: 'left' | 'right'
}) {
  const { t } = useTranslation()
  const openNewScenario = useOpenNewScenario()
  const [search, setSearch] = useState('')
  const { results, fetching } = useCandidateSearch(search, { popularWhenEmpty: true })
  const searchRef = useAutoFocusRef<HTMLInputElement>()
  const [anchorRef, anchorX, anchorY, refreshAnchorPos] = useRefAnchorPosition<HTMLButtonElement>(
    align,
    'bottom',
  )
  const [open, openPopover, closePopover] = usePopoverController({ refreshAnchorPos })

  const onPick = (url: string) => {
    closePopover()
    setSearch('')
    openNewScenario(url)
  }

  return (
    <>
      <OutlinedButton
        ref={anchorRef}
        label={t('scenarios.tab.newSandbox', 'New sandbox')}
        iconStart='add'
        testName='new-sandbox'
        onClick={event => {
          if (!IS_ELECTRON) {
            // Outside the app this offers the download, which no map pick would change.
            openNewScenario('')
          } else if (open) {
            closePopover()
          } else {
            openPopover(event)
          }
        }}
      />
      <Popover
        open={open}
        onDismiss={closePopover}
        anchorX={anchorX ?? 0}
        anchorY={anchorY ?? 0}
        originX={align}
        originY='top'>
        <MapPickerBody>
          <TextField
            label={t('scenarios.filters.searchMaps', 'Search maps')}
            dense={true}
            allowErrors={false}
            hasClearButton={true}
            value={search}
            ref={searchRef}
            onChange={e => setSearch(e.target.value)}
          />
          <MapCandidates>
            {results.map(c => (
              <SandboxMapCandidate key={c.familyId} candidate={c} onPick={onPick} />
            ))}
            {search.trim() && !fetching && !results.length ? (
              <MapPickerNote>{t('scenarios.filters.noMaps', 'No maps found.')}</MapPickerNote>
            ) : null}
          </MapCandidates>
        </MapPickerBody>
      </Popover>
    </>
  )
}

/**
 * The search field and filter chips of a page of scenarios: the player's race, the races they play
 * against and the map. Their state lives in the page's URL.
 */
export function ScenarioFilters({ showMap = true }: { showMap?: boolean }) {
  const { t } = useTranslation()
  const [q, setQ] = useLocationSearchParam(SEARCH_PARAM)
  const [race, setRace] = useLocationSearchParam(RACE_PARAM)
  const [vsRace, setVsRace] = useLocationSearchParam(VS_RACE_PARAM)
  const [mapId, setMapId] = useLocationSearchParam(MAP_PARAM)

  return (
    <FilterBar>
      <SearchSlot>
        <CatalogSearchInput
          value={q}
          label={t('scenarios.filters.search', 'Search scenarios')}
          maxLength={100}
          onChange={setQ}
        />
      </SearchSlot>
      <RaceFilterChip
        label={t('scenarios.filters.youPlay', 'You play')}
        value={toRace(race)}
        onChange={value => setRace(value ?? '')}
        testName='scenario-race-filter'
      />
      <RaceFilterChip
        label={t('scenarios.filters.against', 'Against')}
        value={toRace(vsRace)}
        onChange={value => setVsRace(value ?? '')}
        testName='scenario-vs-filter'
      />
      {showMap ? (
        <MapFilterChip value={mapId || undefined} onChange={value => setMapId(value ?? '')} />
      ) : null}
    </FilterBar>
  )
}

/** Whether any of the filters of a page of scenarios is set. */
export function hasScenarioFilters(
  params: Pick<GetScenariosQueryParams, 'q' | 'race' | 'vsRace' | 'mapId'>,
): boolean {
  return !!(params.q || params.race || params.vsRace || params.mapId)
}
