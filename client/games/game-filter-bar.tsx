import { TFunction } from 'i18next'
import { Variants } from 'motion/react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import styled from 'styled-components'
import {
  ALL_GAME_FORMATS,
  createEmptyMatchup,
  decodeMatchup,
  EncodedMatchupString,
  encodeMatchup,
  GameDurationFilter,
  GameFormat,
  GameSortOption,
  GameSourceFilter,
  getDurationLabel,
  getSortLabel,
  getSourceLabel,
} from '../../common/games/game-filters'
import {
  FEATURED_REPLAY_GAME_TYPES,
  replayGameTypeToLabel,
  SupportedReplayGameType,
} from '../../common/replays'
import { monthDay } from '../i18n/date-formats'
import { useFormat } from '../i18n/locale-formats'
import { MaterialIcon } from '../icons/material/material-icon'
import { useKeyListener } from '../keyboard/key-listener'
import { TextButton } from '../material/button'
import { CheckBox } from '../material/check-box'
import { DateTextField } from '../material/date-text-field'
import { FilterChip } from '../material/filter-chip'
import { SelectableMenuItem } from '../material/menu/selectable-item'
import { Popover, usePopoverController, useRefAnchorPosition } from '../material/popover'
import { TextField } from '../material/text-field'
import { useCurrentMinuteMs } from '../react/date-hooks'
import { ContainerLevel, containerStyles } from '../styles/colors'
import { labelLarge, labelMedium } from '../styles/typography'
import { resolveDateRangeMs } from './day-header'
import { MatchupFilter } from './matchup-filter'

/**
 * Bar widths below which the chips switch from a wrapping line to an aligned grid of equal-width
 * cells: three columns first, then two. The full flex line is kept while the filter chips (label,
 * source, duration, date, advanced) still fit on one line, which for the widest surface (the games
 * page) takes about 565px, plus slack for a date-range label. The three-column floor is set by the
 * widest chip (the sort chip, ~146px) fitting a column with 8px gaps: 3 × 146 + 2 × 8 ≈ 460px.
 */
const GRID_LAYOUT_BELOW_PX = 600
const TWO_COLUMNS_BELOW_PX = 460

const FilterBarContainer = styled.div`
  container: game-filter-bar / inline-size;
  width: 100%;
`

const FilterBarLayout = styled.div`
  display: flex;
  /* Wraps in source order: a bar too wide for one line keeps the filters on top and moves the
     trailing view controls down below them. */
  flex-wrap: wrap;
  align-items: center;
  gap: 16px;
  min-height: 56px;

  /* Narrow bars trade the wrapping line for a grid of equal-width cells, so every row lines up
     instead of leaving ragged, differently-aligned lines. */
  @container game-filter-bar (width < ${GRID_LAYOUT_BELOW_PX}px) {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 8px;
  }

  @container game-filter-bar (width < ${TWO_COLUMNS_BELOW_PX}px) {
    grid-template-columns: repeat(2, 1fr);
  }
`

/**
 * Sized to the chips' 32px height so mounting it only when there's something to clear doesn't grow
 * its line and shift the neighboring chips.
 */
const ClearButton = styled(TextButton)`
  min-height: 32px;

  /* In the grid layout it becomes a footer row under all the chips (view controls included) so the
     chip cells stay packed; it keeps its place in the focus order. */
  @container game-filter-bar (width < ${GRID_LAYOUT_BELOW_PX}px) {
    grid-column: 1 / -1;
    justify-self: start;
    order: 1;
  }
`

/**
 * Groups the view controls (spoiler-free, sort) so they wrap as a unit and stay right-aligned when
 * they land on a line of their own, rather than orphaning one chip at a time.
 */
const ViewControls = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 16px;
  margin-left: auto;

  /* In the grid layout its chips take cells of their own. */
  @container game-filter-bar (width < ${GRID_LAYOUT_BELOW_PX}px) {
    display: contents;
  }
`

const FiltersLabel = styled.div`
  ${labelLarge};
  display: flex;
  align-items: center;
  gap: 4px;
  color: var(--theme-on-surface-variant);

  /* The grid layout is all chips; the caption would take a cell for nothing. */
  @container game-filter-bar (width < ${GRID_LAYOUT_BELOW_PX}px) {
    display: none;
  }
`

const popoverVariants: Variants = {
  entering: { opacity: 0, y: -8 },
  visible: { opacity: 1, y: 0 },
  exiting: { opacity: 0, y: -8 },
}

const SOURCE_OPTIONS = [
  GameSourceFilter.All,
  GameSourceFilter.Ranked,
  GameSourceFilter.Custom,
] as const

const DURATION_OPTIONS = [
  GameDurationFilter.All,
  GameDurationFilter.Under10,
  GameDurationFilter.From10To20,
  GameDurationFilter.From20To30,
  GameDurationFilter.Over30,
] as const

const SORT_OPTIONS = [
  GameSortOption.LatestFirst,
  GameSortOption.OldestFirst,
  GameSortOption.ShortestFirst,
  GameSortOption.LongestFirst,
] as const

/** Formats a `Date` as a local (not UTC) `yyyy-mm-dd` string, suitable for `<input type='date'>`. */
function toLocalDateString(date: Date): string {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

/** A quick-range option offered in the Date filter's popover. */
enum DatePreset {
  PastWeek = 'pastWeek',
  PastMonth = 'pastMonth',
  Past3Months = 'past3Months',
  PastYear = 'pastYear',
}

/**
 * Returns the local date `months` calendar months before `date`, clamping the day to the target
 * month's length. Plain `Date` month arithmetic overflows instead (Mar 31 minus one month becomes
 * Mar 3), which would make a "Past month" range shorter than a month.
 */
function subtractCalendarMonths(date: Date, months: number): Date {
  const firstOfTargetMonth = new Date(date.getFullYear(), date.getMonth() - months, 1)
  const targetYear = firstOfTargetMonth.getFullYear()
  const targetMonth = firstOfTargetMonth.getMonth()
  const daysInTargetMonth = new Date(targetYear, targetMonth + 1, 0).getDate()
  return new Date(targetYear, targetMonth, Math.min(date.getDate(), daysInTargetMonth))
}

const DATE_PRESETS: ReadonlyArray<{
  preset: DatePreset
  fromDate: (today: Date) => Date
}> = [
  {
    preset: DatePreset.PastWeek,
    fromDate: today => new Date(today.getFullYear(), today.getMonth(), today.getDate() - 7),
  },
  {
    preset: DatePreset.PastMonth,
    fromDate: today => subtractCalendarMonths(today, 1),
  },
  {
    preset: DatePreset.Past3Months,
    fromDate: today => subtractCalendarMonths(today, 3),
  },
  {
    preset: DatePreset.PastYear,
    fromDate: today => subtractCalendarMonths(today, 12),
  },
]

function getDatePresetLabel(preset: DatePreset, t: TFunction): string {
  switch (preset) {
    case DatePreset.PastWeek:
      return t('game.filters.datePastWeek', 'Past week')
    case DatePreset.PastMonth:
      return t('game.filters.datePastMonth', 'Past month')
    case DatePreset.Past3Months:
      return t('game.filters.datePast3Months', 'Past 3 months')
    case DatePreset.PastYear:
      return t('game.filters.datePastYear', 'Past year')
    default:
      return preset satisfies never
  }
}

/**
 * Formats the Date filter chip's label: the generic label when unset, or a compact rendering of
 * the active bound(s) otherwise (an open start or end reads as "From X"/"Until X", a full range as
 * "X – Y").
 */
function getDateFilterChipLabel(
  startDate: string,
  endDate: string,
  t: TFunction,
  monthDayFormat: Intl.DateTimeFormat,
): string {
  const { startMs, endMs } = resolveDateRangeMs(startDate, endDate)

  if (startMs !== undefined && endMs !== undefined) {
    return t('game.filters.dateRangeBetween', {
      defaultValue: '{{start}} – {{end}}',
      start: monthDayFormat.format(startMs),
      end: monthDayFormat.format(endMs),
    })
  } else if (startMs !== undefined) {
    return t('game.filters.dateRangeFrom', {
      defaultValue: 'From {{date}}',
      date: monthDayFormat.format(startMs),
    })
  } else if (endMs !== undefined) {
    return t('game.filters.dateRangeUntil', {
      defaultValue: 'Until {{date}}',
      date: monthDayFormat.format(endMs),
    })
  }

  return t('game.filters.date', 'Date')
}

export interface GameFilterBarProps {
  /** When false, hides Ranked and Custom filter chips (e.g. for Games page which only shows matchmaking). */
  showRankedCustom?: boolean
  ranked?: boolean
  setRanked?: (v: boolean) => void
  custom?: boolean
  setCustom?: (v: boolean) => void
  /** When true, shows the game source (All/Ranked/Custom) filter chip (games page only). */
  showSourceFilter?: boolean
  source?: GameSourceFilter
  setSource?: (v: GameSourceFilter) => void
  duration: GameDurationFilter
  setDuration: (v: GameDurationFilter) => void
  sort: GameSortOption
  setSort: (v: GameSortOption) => void
  mapName: string
  setMapName: (v: string) => void
  /** When false, hides the map name search (for views that only show games on one map). */
  showMapName?: boolean
  playerName: string
  setPlayerName: (v: string) => void
  format?: GameFormat
  setFormat: (v?: GameFormat) => void
  matchup?: EncodedMatchupString
  setMatchup: (v?: EncodedMatchupString) => void
  /** Whether games shorter than 2 minutes are hidden. */
  hideShort: boolean
  setHideShort: (v: boolean) => void
  /**
   * When false, omits the hide-short checkbox (for views the minimum-length floor doesn't apply
   * to).
   */
  showHideShort?: boolean
  /** When true, shows the game mode (game type) filter chip. */
  showGameType?: boolean
  gameType?: SupportedReplayGameType | 'others'
  setGameType?: (v: SupportedReplayGameType | 'others' | undefined) => void
  /**
   * When `setSpoilerFree` is provided, shows a spoiler-free toggle that hides the game length and,
   * where shown, the match result.
   */
  spoilerFree?: boolean
  setSpoilerFree?: (v: boolean) => void
  /**
   * The active date range bounds, as `yyyy-mm-dd` strings (empty = unset). The Date filter chip is
   * only shown when `setStartDate` is provided.
   */
  startDate?: string
  setStartDate?: (value: string) => void
  endDate?: string
  setEndDate?: (value: string) => void
  className?: string
}

/**
 * A filter bar for game history with immediate-apply filters (chips, dropdowns)
 * and an advanced filters panel with draft state.
 */
export function GameFilterBar({
  showRankedCustom = true,
  ranked = false,
  setRanked,
  custom = false,
  setCustom,
  showSourceFilter = false,
  source = GameSourceFilter.All,
  setSource,
  duration,
  setDuration,
  sort,
  setSort,
  mapName,
  setMapName,
  showMapName = true,
  playerName,
  setPlayerName,
  format,
  setFormat,
  matchup,
  setMatchup,
  hideShort,
  setHideShort,
  showHideShort = true,
  showGameType = false,
  gameType,
  setGameType,
  spoilerFree = false,
  setSpoilerFree,
  startDate = '',
  setStartDate,
  endDate = '',
  setEndDate,
  className,
}: GameFilterBarProps) {
  const { t } = useTranslation()
  const monthDayFormat = useFormat(monthDay)
  const [anchorRef, anchorX, anchorY, refreshAnchorPos] = useRefAnchorPosition('left', 'bottom')
  const [opened, openPopover, closePopover] = usePopoverController({ refreshAnchorPos })
  const [dateAnchorRef, dateAnchorX, dateAnchorY, refreshDateAnchorPos] = useRefAnchorPosition(
    'left',
    'bottom',
  )
  const [dateOpened, openDatePopover, closeDatePopover] = usePopoverController({
    refreshAnchorPos: refreshDateAnchorPos,
  })

  const hasAdvancedFilters = !!mapName || !!playerName || !!format || !!matchup || hideShort
  const hasDateRange = !!startDate || !!endDate
  const hasActiveFilters =
    (showRankedCustom && (ranked || custom)) ||
    (showSourceFilter && source !== GameSourceFilter.All) ||
    duration !== GameDurationFilter.All ||
    hasAdvancedFilters ||
    (showGameType && gameType !== undefined) ||
    hasDateRange

  let gameTypeLabel = t('game.filters.mode', 'Mode')
  if (gameType === 'others') {
    gameTypeLabel = t('game.filters.modeOthers', 'Others')
  } else if (gameType !== undefined) {
    gameTypeLabel = replayGameTypeToLabel(gameType, t)
  }

  return (
    <FilterBarContainer className={className}>
      <FilterBarLayout>
        <FiltersLabel>
          <MaterialIcon icon='filter_list' size={20} />
          {t('game.filters.label', 'Filters')}
        </FiltersLabel>

        {showRankedCustom && (
          <>
            <FilterChip
              label={t('game.filters.ranked', 'Ranked')}
              selected={ranked}
              onClick={() => setRanked?.(!ranked)}
            />
            <FilterChip
              label={t('game.filters.custom', 'Custom')}
              selected={custom}
              onClick={() => setCustom?.(!custom)}
            />
          </>
        )}

        {showSourceFilter && (
          <FilterChip
            label={getSourceLabel(source, t)}
            icon={<MaterialIcon icon='strategy' filled={false} size={18} />}>
            {SOURCE_OPTIONS.map(s => (
              <SelectableMenuItem
                key={s}
                text={getSourceLabel(s, t)}
                selected={source === s}
                onClick={() => setSource?.(s)}
              />
            ))}
          </FilterChip>
        )}

        {showGameType && (
          <FilterChip label={gameTypeLabel} selected={gameType !== undefined}>
            <SelectableMenuItem
              text={t('game.filters.modeAny', 'Any mode')}
              selected={gameType === undefined}
              onClick={() => setGameType?.(undefined)}
            />
            {FEATURED_REPLAY_GAME_TYPES.map(gt => (
              <SelectableMenuItem
                key={gt}
                text={replayGameTypeToLabel(gt, t)}
                selected={gameType === gt}
                onClick={() => setGameType?.(gt)}
              />
            ))}
            <SelectableMenuItem
              text={t('game.filters.modeOthers', 'Others')}
              selected={gameType === 'others'}
              onClick={() => setGameType?.('others')}
            />
          </FilterChip>
        )}

        <FilterChip
          label={getDurationLabel(duration, t)}
          icon={<MaterialIcon icon='timer' filled={false} size={18} />}>
          {DURATION_OPTIONS.map(d => (
            <SelectableMenuItem
              key={d}
              text={getDurationLabel(d, t)}
              selected={duration === d}
              onClick={() => setDuration(d)}
            />
          ))}
        </FilterChip>

        {setStartDate && (
          <FilterChip
            ref={dateAnchorRef}
            label={getDateFilterChipLabel(startDate, endDate, t, monthDayFormat)}
            icon={<MaterialIcon icon='calendar_month' size={18} />}
            selected={hasDateRange || dateOpened}
            onClick={e => (dateOpened ? closeDatePopover() : openDatePopover(e))}
          />
        )}

        <FilterChip
          ref={anchorRef}
          label={t('game.filters.advanced', 'Advanced')}
          icon={<MaterialIcon icon='instant_mix' size={18} />}
          selected={!!hasAdvancedFilters || opened}
          onClick={e => (opened ? closePopover() : openPopover(e))}
        />

        {hasActiveFilters ? (
          <ClearButton
            label={t('common.actions.clear', 'Clear')}
            iconStart='close'
            onClick={() => {
              setRanked?.(false)
              setCustom?.(false)
              setSource?.(GameSourceFilter.All)
              setDuration(GameDurationFilter.All)
              setMapName('')
              setPlayerName('')
              setFormat(undefined)
              setMatchup(undefined)
              setHideShort(false)
              setGameType?.(undefined)
              setStartDate?.('')
              setEndDate?.('')
            }}
          />
        ) : null}

        <ViewControls>
          {setSpoilerFree && (
            <FilterChip
              label={t('game.filters.spoilerFree', 'Spoiler-free')}
              icon={<MaterialIcon icon='visibility_off' size={18} />}
              selected={spoilerFree}
              onClick={() => setSpoilerFree(!spoilerFree)}
            />
          )}

          <FilterChip label={getSortLabel(sort, t)} icon={<MaterialIcon icon='sort' size={18} />}>
            {SORT_OPTIONS.map(s => (
              <SelectableMenuItem
                key={s}
                text={getSortLabel(s, t)}
                selected={sort === s}
                onClick={() => setSort(s)}
              />
            ))}
          </FilterChip>
        </ViewControls>

        <Popover
          open={opened}
          onDismiss={closePopover}
          anchorX={anchorX ?? 0}
          anchorY={anchorY ?? 0}
          originX='left'
          originY='top'
          motionVariants={popoverVariants}
          motionInitial='entering'
          motionAnimate='visible'
          motionExit='exiting'>
          <AdvancedFiltersPanel
            mapName={mapName}
            showMapName={showMapName}
            playerName={playerName}
            format={format}
            matchup={matchup}
            hideShort={hideShort}
            showHideShort={showHideShort}
            onApply={advancedValues => {
              setMapName(advancedValues.mapName)
              setPlayerName(advancedValues.playerName)
              setFormat(advancedValues.format)
              setMatchup(advancedValues.matchup)
              setHideShort(advancedValues.hideShort)
              closePopover()
            }}
            onClose={closePopover}
          />
        </Popover>

        {setStartDate && (
          <Popover
            open={dateOpened}
            onDismiss={closeDatePopover}
            anchorX={dateAnchorX ?? 0}
            anchorY={dateAnchorY ?? 0}
            originX='left'
            originY='top'
            motionVariants={popoverVariants}
            motionInitial='entering'
            motionAnimate='visible'
            motionExit='exiting'>
            <DateFiltersPanel
              startDate={startDate}
              endDate={endDate}
              onApply={dateValues => {
                setStartDate(dateValues.startDate)
                setEndDate?.(dateValues.endDate)
                closeDatePopover()
              }}
            />
          </Popover>
        )}
      </FilterBarLayout>
    </FilterBarContainer>
  )
}

/** Shared popover panel shell for the filter bar's draft-state panels (Advanced, Date). */
const FilterPanelContainer = styled.div`
  ${containerStyles(ContainerLevel.Low)};

  display: flex;
  flex-direction: column;

  border-radius: 8px;
  width: 364px;
`

const PanelContent = styled.div`
  display: flex;
  flex-direction: column;
  gap: 16px;
  padding: 16px;
`

const PanelSection = styled.div`
  display: flex;
  flex-direction: column;
  gap: 8px;
`

const SectionLabel = styled.div`
  ${labelMedium};
  color: var(--theme-on-surface-variant);
`

const FormatButtonsContainer = styled.div`
  display: flex;
  gap: 8px;
`

const PanelActions = styled.div`
  display: flex;
  justify-content: flex-end;
  padding: 8px 4px 4px;
`

interface AdvancedFiltersPanelProps {
  mapName: string
  showMapName: boolean
  playerName: string
  format?: GameFormat
  matchup?: EncodedMatchupString
  hideShort: boolean
  showHideShort: boolean
  onApply: (values: {
    mapName: string
    playerName: string
    format?: GameFormat
    matchup?: EncodedMatchupString
    hideShort: boolean
  }) => void
  onClose: () => void
}

function AdvancedFiltersPanel({
  mapName,
  showMapName,
  playerName,
  format,
  matchup,
  hideShort,
  showHideShort,
  onApply,
  onClose,
}: AdvancedFiltersPanelProps) {
  const { t } = useTranslation()

  const [draftMapName, setDraftMapName] = useState(mapName)
  const [draftPlayerName, setDraftPlayerName] = useState(playerName)
  const [draftFormat, setDraftFormat] = useState(format)
  const [draftMatchup, setDraftMatchup] = useState(matchup)
  const [draftHideShort, setDraftHideShort] = useState(hideShort)

  useKeyListener({
    onKeyDown: (event: KeyboardEvent) => {
      if (event.code === 'Enter' || event.code === 'NumpadEnter') {
        onApply({
          mapName: draftMapName,
          playerName: draftPlayerName,
          format: draftFormat,
          matchup: draftMatchup,
          hideShort: draftHideShort,
        })
        return true
      }

      return false
    },
  })

  return (
    <FilterPanelContainer>
      <PanelContent>
        <PanelSection>
          <SectionLabel>{t('common.actions.search', 'Search')}</SectionLabel>
          {showMapName ? (
            <TextField
              label={t('game.filters.mapName', 'Map name')}
              value={draftMapName}
              onChange={e => setDraftMapName(e.target.value)}
              dense={true}
              allowErrors={false}
            />
          ) : null}
          <TextField
            label={t('game.filters.playerName', 'Player name')}
            value={draftPlayerName}
            onChange={e => setDraftPlayerName(e.target.value)}
            dense={true}
            allowErrors={false}
          />
        </PanelSection>

        <PanelSection>
          <SectionLabel>{t('game.filters.format', 'Format')}</SectionLabel>
          <FormatButtonsContainer>
            {ALL_GAME_FORMATS.map(f => (
              <FilterChip
                key={f}
                label={f}
                selected={draftFormat === f}
                onClick={() => {
                  if (draftFormat === f) {
                    setDraftFormat(undefined)
                    setDraftMatchup(undefined)
                  } else {
                    setDraftFormat(f)
                    // Leave the matchup unset until an actual race is chosen, so we don't carry a
                    // no-op all-wildcard matchup (e.g. `____-____`) around in the URL.
                    setDraftMatchup(undefined)
                  }
                }}
              />
            ))}
          </FormatButtonsContainer>
        </PanelSection>

        {draftFormat && (
          <PanelSection>
            <SectionLabel>{t('game.filters.matchup', 'Matchup')}</SectionLabel>
            <MatchupFilter
              matchup={decodeMatchup(draftFormat, draftMatchup) ?? createEmptyMatchup(draftFormat)}
              onMatchupChange={m => {
                const hasNonUndefinedRace = [...m.team1, ...m.team2].some(r => r !== undefined)
                setDraftMatchup(hasNonUndefinedRace ? encodeMatchup(m) : undefined)
              }}
            />
          </PanelSection>
        )}

        {showHideShort && (
          <PanelSection>
            <CheckBox
              label={t('game.filters.hideShort', 'Hide games shorter than 2 minutes')}
              checked={draftHideShort}
              onChange={e => setDraftHideShort(e.target.checked)}
            />
          </PanelSection>
        )}
      </PanelContent>

      <PanelActions>
        <TextButton
          label={t('common.actions.reset', 'Reset')}
          onClick={() => {
            setDraftMapName('')
            setDraftPlayerName('')
            setDraftFormat(undefined)
            setDraftMatchup(undefined)
            setDraftHideShort(false)
          }}
        />
        <TextButton
          label={t('common.actions.apply', 'Apply')}
          onClick={() =>
            onApply({
              mapName: draftMapName,
              playerName: draftPlayerName,
              format: draftFormat,
              matchup: draftMatchup,
              hideShort: draftHideShort,
            })
          }
        />
      </PanelActions>
    </FilterPanelContainer>
  )
}

const PresetButtonsContainer = styled.div`
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
`

interface DateFiltersPanelProps {
  startDate: string
  endDate: string
  onApply: (values: { startDate: string; endDate: string }) => void
}

function DateFiltersPanel({ startDate, endDate, onApply }: DateFiltersPanelProps) {
  const { t } = useTranslation()

  const [draftStartDate, setDraftStartDate] = useState(startDate)
  const [draftEndDate, setDraftEndDate] = useState(endDate)

  useKeyListener({
    onKeyDown: (event: KeyboardEvent) => {
      if (event.code === 'Enter' || event.code === 'NumpadEnter') {
        onApply({ startDate: draftStartDate, endDate: draftEndDate })
        return true
      }

      return false
    },
  })

  const today = new Date(useCurrentMinuteMs())

  return (
    <FilterPanelContainer>
      <PanelContent>
        <PanelSection>
          <SectionLabel>{t('game.filters.datePresets', 'Quick ranges')}</SectionLabel>
          <PresetButtonsContainer>
            {DATE_PRESETS.map(({ preset, fromDate }) => {
              const presetStartDate = toLocalDateString(fromDate(today))
              const presetEndDate = toLocalDateString(today)
              return (
                <FilterChip
                  key={preset}
                  label={getDatePresetLabel(preset, t)}
                  selected={draftStartDate === presetStartDate && draftEndDate === presetEndDate}
                  onClick={() => {
                    setDraftStartDate(presetStartDate)
                    setDraftEndDate(presetEndDate)
                  }}
                />
              )
            })}
          </PresetButtonsContainer>
        </PanelSection>

        <PanelSection>
          <DateTextField
            label={t('game.filters.dateFrom', 'From')}
            value={draftStartDate}
            onChange={e => setDraftStartDate(e.target.value)}
            dense={true}
            allowErrors={false}
          />
          <DateTextField
            label={t('game.filters.dateTo', 'To')}
            value={draftEndDate}
            onChange={e => setDraftEndDate(e.target.value)}
            dense={true}
            allowErrors={false}
          />
        </PanelSection>
      </PanelContent>

      <PanelActions>
        <TextButton
          label={t('common.actions.reset', 'Reset')}
          onClick={() => {
            setDraftStartDate('')
            setDraftEndDate('')
          }}
        />
        <TextButton
          label={t('common.actions.apply', 'Apply')}
          onClick={() => onApply({ startDate: draftStartDate, endDate: draftEndDate })}
        />
      </PanelActions>
    </FilterPanelContainer>
  )
}
