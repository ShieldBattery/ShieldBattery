import { Immutable } from 'immer'
import { debounce } from 'lodash-es'
import React, { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  ContextProp,
  TableBodyProps,
  TableComponents,
  TableVirtuoso,
  TableVirtuosoHandle,
} from 'react-virtuoso'
import styled from 'styled-components'
import { useRoute } from 'wouter'
import { assertUnreachable } from '../../common/assert-unreachable'
import { LadderPlayer, ladderPlayerToMatchmakingDivision } from '../../common/ladder/ladder'
import {
  ALL_MATCHMAKING_TYPES,
  DivisionContext,
  getDivisionContext,
  makeSeasonId,
  MatchmakingDivision,
  matchmakingDivisionToLabel,
  MatchmakingSeasonJson,
  MatchmakingType,
  matchmakingTypeToLabel,
  NUM_PLACEMENT_MATCHES,
  SeasonId,
} from '../../common/matchmaking'
import { RaceChar, raceCharToInitial, raceCharToLabel } from '../../common/races'
import { urlPath } from '../../common/urls'
import { SbUser } from '../../common/users/sb-user'
import { SbUserId } from '../../common/users/sb-user-id'
import { useSelfUser } from '../auth/auth-utils'
import { Avatar } from '../avatars/avatar'
import { useMediaQuery } from '../dom/use-media-query'
import { useTargetVisibleInScrollParent } from '../dom/visibility-hooks'
import { GuideLink } from '../guides/guide-link'
import { LADDER_GUIDE_PATH } from '../guides/guide-urls'
import { longTimestamp, narrowDuration, shortTimestamp } from '../i18n/date-formats'
import { useFormat, useFormatLocale } from '../i18n/locale-formats'
import { MaterialIcon } from '../icons/material/material-icon'
import { JsonLocalStorageValue } from '../local-storage'
import { getMatchmakingSeasons } from '../matchmaking/action-creators'
import {
  MatchmakingTypeNav,
  ORDERED_MATCHMAKING_TYPES,
  useMatchmakingTypeShortcuts,
} from '../matchmaking/matchmaking-type-nav'
import { getChampionRank, LadderPlayerIcon } from '../matchmaking/rank-icon'
import { useUpcomingSeasonEnd } from '../matchmaking/season-end-date'
import { IconButton, useButtonState } from '../material/button'
import { buttonReset } from '../material/button-reset'
import { LinkButton } from '../material/link-button'
import { Ripple } from '../material/ripple'
import { ScrollDivider, useScrollIndicatorState } from '../material/scroll-indicator'
import { SelectOption } from '../material/select/option'
import { Select } from '../material/select/select'
import { elevationPlus1, elevationPlus2, elevationPlus3 } from '../material/shadows'
import { Tooltip } from '../material/tooltip'
import { useLocationSearchParam } from '../navigation/router-hooks'
import { push, replace } from '../navigation/routing'
import { useVirtuosoScrollMemory } from '../navigation/virtuoso-scroll-memory'
import { LoadingDotsArea } from '../progress/dots'
import { useCurrentMinuteMs } from '../react/date-hooks'
import { useValueAsRef } from '../react/state-hooks'
import { useAppDispatch, useAppSelector } from '../redux-hooks'
import { SearchInput, SearchInputHandle } from '../search/search-input'
import { getRaceColor } from '../styles/colors'
import { FlexSpacer } from '../styles/flex-spacer'
import {
  bodyLarge,
  bodyMedium,
  labelLarge,
  labelMedium,
  labelSmall,
  singleLine,
  sofiaSansCondensed,
  TitleLarge,
  titleLarge,
  titleMedium,
  titleSmall,
} from '../styles/typography'
import { LiveUsersContext } from '../twitch/live-state'
import { navigateToUserProfile } from '../users/action-creators'
import { getMostPlayedRace } from '../users/most-played-race'
import { RaceSelectionTooltip } from '../users/race-selection-tooltip'
import {
  getCurrentSeasonRankings,
  getPreviousSeasonRankings,
  navigateToLadder,
  searchCurrentSeasonRankings,
  searchPreviousSeasonRankings,
} from './action-creators'
import { FinalRanksPending } from './final-ranks-pending'
import { SeasonStrip } from './season-strip'

/**
 * Viewport width below which the 224px mode rail is dropped in favor of a strip of Mode/Season
 * selects above the content. With the rail beside it, a viewport this narrow leaves the content
 * column under ~576px, which is only enough room for four of the rankings table's columns. The
 * Electron window can't be resized below 1024px wide, so the desktop app never goes compact.
 */
const COMPACT_NAV_BELOW_PX = 800
const COMPACT_NAV_QUERY = `(width < ${COMPACT_NAV_BELOW_PX}px)`

/**
 * Widths of the content column (the `ladder-content` container) below which the layout above each
 * one no longer fits. They come from the fixed widths of the pieces inside it: the header's search
 * input and division select, the podium cards, and the table's cells (rank 112 + player 176 +
 * points 56 + MMR 56 + win/loss 112 + last played 140 = 652) plus the table container's 32px of
 * horizontal padding and its 16px scrollbar gutter.
 *
 * Below `STACKED_LAYOUT_BELOW_PX` the header controls wrap under the heading, the subtitle
 * truncates, the runners-up stack and the Last played column is hidden. Below `HIDE_MMR_BELOW_PX`
 * the MMR column is hidden too. Below `NARROW_LAYOUT_BELOW_PX` the win/loss column is hidden, the
 * #1 card switches to a two-row grid, and the side paddings drop to 16px.
 */
const STACKED_LAYOUT_BELOW_PX = 720
const HIDE_MMR_BELOW_PX = 560
const NARROW_LAYOUT_BELOW_PX = 504

const LadderPage = styled.div`
  width: 100%;
  height: 100%;

  display: flex;
  flex-direction: row;

  overflow: hidden;

  @media ${COMPACT_NAV_QUERY} {
    flex-direction: column;
  }
`

const Rail = styled.div`
  flex-shrink: 0;
  width: 224px;
  height: 100%;
  padding: 16px 12px;

  display: flex;
  flex-direction: column;
  gap: 4px;

  background-color: var(--theme-container-lowest);
  border-right: 1px solid rgb(from var(--color-blue80) r g b / 0.07);
  overflow-y: auto;
`

const RailTitle = styled(TitleLarge)`
  padding: 0 12px 8px;
`

const RailGuideLink = styled(GuideLink)`
  /* Lines the text up with the season eyebrow below it. */
  margin: 0 12px 4px;
  align-self: flex-start;
`

const SeasonSection = styled.div`
  padding: 12px 4px 0;

  display: flex;
  flex-direction: column;
  gap: 4px;
`

const RailEyebrow = styled.div`
  ${labelMedium};
  padding: 0 8px;

  color: var(--theme-on-surface-variant);
  letter-spacing: 0.8px;
  text-transform: uppercase;
`

const SeasonSelect = styled(Select)`
  width: 100%;
`

const CompactNav = styled.div`
  flex-shrink: 0;
  padding: 12px 16px;

  display: flex;
  gap: 12px;

  background-color: var(--theme-container-lowest);
  border-bottom: 1px solid rgb(from var(--color-blue80) r g b / 0.07);
`

const CompactSelect = styled(Select)`
  flex: 1 1 0;
  min-width: 0;
`

/**
 * The column holding the ladder's header, podium and rankings table. It's a named container so that
 * everything inside it can size itself to the room the column actually has, which depends on the
 * window width, whether the mode rail is showing, and whether the social sidebar is pinned.
 */
export const LadderContentColumn = styled.div`
  position: relative;
  flex-grow: 1;
  min-width: 0;
  height: 100%;

  display: flex;
  flex-direction: column;

  container: ladder-content / inline-size;

  /*
    Stacked under the compact nav it shares the page's height rather than filling it on its own; a
    full-height column would overflow the page and have its bottom clipped.
  */
  @media ${COMPACT_NAV_QUERY} {
    height: auto;
    flex: 1 1 0;
    min-height: 0;
  }
`

const ContentHeader = styled.div`
  position: relative;
  flex-shrink: 0;
  padding: 16px 24px 12px;

  @container ladder-content (width < ${NARROW_LAYOUT_BELOW_PX}px) {
    padding: 12px 16px;
  }
`

const HeaderRow = styled.div`
  display: flex;
  align-items: center;
  gap: 16px;

  @container ladder-content (width < ${STACKED_LAYOUT_BELOW_PX}px) {
    flex-wrap: wrap;
    row-gap: 12px;
  }
`

const ModeHeading = styled.div`
  min-width: 0;

  /* Claiming the whole line pushes the search input and division select onto a row of their own. */
  @container ladder-content (width < ${STACKED_LAYOUT_BELOW_PX}px) {
    flex: 1 1 100%;
  }
`

const ModeTitle = styled.div`
  ${titleLarge};
  ${singleLine};
`

const ModeSubtitle = styled.div`
  ${bodyMedium};
  margin-top: 2px;

  color: var(--theme-on-surface-variant);

  /* Wrapping in a column this narrow puts a word or two on each line; an ellipsis reads better. */
  @container ladder-content (width < ${STACKED_LAYOUT_BELOW_PX}px) {
    ${singleLine};
  }
`

// The Tooltip's wrapper inherits its parent's display, which would put the text on its own line
// inside the subtitle.
const InlineTooltip = styled(Tooltip)`
  display: inline;
`

/* Only earns its keep while the heading shares a line with the controls it pushes apart. */
const HeaderSpacer = styled(FlexSpacer)`
  @container ladder-content (width < ${STACKED_LAYOUT_BELOW_PX}px) {
    display: none;
  }
`

const HeaderSearchInput = styled(SearchInput)`
  width: 220px;

  /* On a row of its own it takes whatever width the division select beside it leaves. */
  @container ladder-content (width < ${STACKED_LAYOUT_BELOW_PX}px) {
    flex: 1 1 0;
    width: auto;
    min-width: 0;
  }
`

const DivisionSelect = styled(Select)`
  width: 148px;
  flex-shrink: 0;
`

const ContentBody = styled.div`
  position: relative;
  flex-grow: 1;
  min-height: 0;
`

const savedLadderTab = new JsonLocalStorageValue<MatchmakingType>('ladderTab')

export function LadderRouteComponent(props: { params: any }) {
  const [matches, params] = useRoute('/ladder/:matchmakingType?/:seasonId?')

  if (!matches) {
    return null
  }

  const matchmakingType = ALL_MATCHMAKING_TYPES.includes(params.matchmakingType as MatchmakingType)
    ? (params.matchmakingType as MatchmakingType)
    : undefined
  const seasonId = params.seasonId ? makeSeasonId(Number(params.seasonId)) : undefined

  return <Ladder matchmakingType={matchmakingType} seasonId={seasonId} />
}

export interface LadderProps {
  matchmakingType?: MatchmakingType
  seasonId?: SeasonId
}

/**
 * Displays a ranked table of players on the ladder(s).
 */
export function Ladder({ matchmakingType: routeType, seasonId }: LadderProps) {
  const savedType = savedLadderTab.getValue()
  const matchmakingType =
    routeType ??
    (savedType && ALL_MATCHMAKING_TYPES.includes(savedType) ? savedType : MatchmakingType.Match1v1)
  const { t } = useTranslation()
  const shortTimestampFormat = useFormat(shortTimestamp)
  const longTimestampFormat = useFormat(longTimestamp)
  const compactNav = useMediaQuery(COMPACT_NAV_QUERY)
  const dispatch = useAppDispatch()
  const selfUser = useSelfUser()
  const seasons = useAppSelector(s => s.matchmakingSeasons.byId)
  const currentSeasonId = useAppSelector(s => s.matchmakingSeasons.currentSeasonId)
  const rankings = useAppSelector(s => {
    if (seasonId) {
      return s.ladder.typeAndSeasonToRankings.get(`${matchmakingType}|${seasonId}`)
    } else if (currentSeasonId) {
      return s.ladder.typeAndSeasonToRankings.get(`${matchmakingType}|${currentSeasonId}`)
    } else {
      return undefined
    }
  })
  const searchResults = useAppSelector(s => {
    if (seasonId) {
      return s.ladder.typeAndSeasonToSearchResults.get(`${matchmakingType}|${seasonId}`)
    } else if (currentSeasonId) {
      return s.ladder.typeAndSeasonToSearchResults.get(`${matchmakingType}|${currentSeasonId}`)
    } else {
      return undefined
    }
  })
  const usersById = useAppSelector(s => s.users.byId)

  const searchInputRef = useRef<SearchInputHandle>(null)
  const onTabChange = useCallback(
    (tab: MatchmakingType) => {
      searchInputRef.current?.clear()
      navigateToLadder(tab, seasonId)
    },
    [seasonId],
  )

  const onSeasonChange = useCallback(
    (seasonId: SeasonId) => {
      navigateToLadder(matchmakingType, seasonId)
    },
    [matchmakingType],
  )

  const [lastError, setLastError] = useState<Error>()
  const [searchQuery, setSearchQuery] = useLocationSearchParam('q')
  const finalRanksDueAt = (searchQuery && searchResults ? searchResults : rankings)?.finalRanksDueAt
  const currentMinuteMs = useCurrentMinuteMs()
  // Changes every minute while final ranks are due but not here yet, to check for them again
  const overdueCheckMs =
    finalRanksDueAt !== undefined && currentMinuteMs >= finalRanksDueAt
      ? currentMinuteMs
      : undefined
  const [filteredDivision, setFilteredDivision] = useLocationSearchParam('division', push)

  const setSearchQueryRef = useValueAsRef(setSearchQuery)
  const debouncedSearchRef = useRef(
    // eslint-disable-next-line react-hooks/refs -- ref is only read when the debounced handler fires, not during render
    debounce((searchQuery: string) => {
      // TODO(2Pac): Find out why the component gets re-rendered a bunch of times after updating the
      // location and see if there's anything we can do to stop that.
      setSearchQueryRef.current(searchQuery)
    }, 100),
  )

  const [isAtTop, , topNode, bottomNode] = useScrollIndicatorState({
    refreshToken: matchmakingType,
  })

  const onSearchChange = useCallback(
    (searchQuery: string) => {
      if (searchQuery) {
        debouncedSearchRef.current(searchQuery)
      } else {
        // When user clears the search, we don't need to debounce showing the full rankings as
        // they're saved separately from search results.
        setSearchQuery('')
      }
    },
    [setSearchQuery],
  )

  useEffect(() => {
    dispatch(
      getMatchmakingSeasons({
        onSuccess: () => setLastError(undefined),
        onError: err => setLastError(err),
      }),
    )
  }, [dispatch])

  // NOTE(2Pac): We want to initiate the requests for retrieving the rankings and retrieving all of
  // the seasons at the same time (without having the waterfall requests), which is possible as long
  // as there's no season in the URL. If there is one, this is `undefined` until the current season
  // is known, since past seasons' rankings come from a different request than the current one's.
  let isForCurrentSeason: boolean | undefined
  if (!seasonId) {
    isForCurrentSeason = true
  } else if (currentSeasonId) {
    isForCurrentSeason = seasonId === currentSeasonId
  }

  useEffect(() => {
    const getRankingsAbortController = new AbortController()
    const searchRankingsAbortController = new AbortController()
    const getPastRankingsAbortController = new AbortController()
    const searchPastRankingsAbortController = new AbortController()
    const debouncedSearch = debouncedSearchRef.current

    if (isForCurrentSeason === undefined) {
      return undefined
    }

    if (!seasonId || isForCurrentSeason) {
      if (searchQuery) {
        dispatch(
          searchCurrentSeasonRankings(matchmakingType, searchQuery, {
            signal: searchRankingsAbortController.signal,
            onSuccess: () => setLastError(undefined),
            onError: err => setLastError(err),
          }),
        )
      } else {
        dispatch(
          getCurrentSeasonRankings(matchmakingType, {
            signal: getRankingsAbortController.signal,
            onSuccess: () => setLastError(undefined),
            onError: err => setLastError(err),
          }),
        )
      }
    } else {
      if (searchQuery) {
        dispatch(
          searchPreviousSeasonRankings(matchmakingType, seasonId, searchQuery, {
            signal: searchPastRankingsAbortController.signal,
            onSuccess: () => setLastError(undefined),
            onError: err => setLastError(err),
          }),
        )
      } else {
        dispatch(
          getPreviousSeasonRankings(matchmakingType, seasonId, {
            signal: getPastRankingsAbortController.signal,
            onSuccess: () => setLastError(undefined),
            onError: err => setLastError(err),
          }),
        )
      }
    }

    return () => {
      getRankingsAbortController.abort()
      searchRankingsAbortController.abort()
      getPastRankingsAbortController.abort()
      searchPastRankingsAbortController.abort()
      debouncedSearch.cancel()
    }
  }, [dispatch, isForCurrentSeason, matchmakingType, overdueCheckMs, searchQuery, seasonId])

  // A URL without a valid mode still renders the saved/default mode, so immediately reflect that
  // mode into the URL. This keeps every history entry naming the mode it displays, ensuring
  // back/forward traversal can't show content that disagrees with the URL.
  useEffect(() => {
    if (!routeType) {
      replace(
        urlPath`/ladder/${matchmakingType}` +
          (seasonId ? urlPath`/${seasonId}` : '') +
          location.search,
      )
    }
  }, [routeType, matchmakingType, seasonId])

  useEffect(() => {
    if (routeType) {
      savedLadderTab.setValue(routeType)
    }
  }, [routeType])

  useEffect(() => {
    if (filteredDivision) {
      if (!ALL_DIVISION_FILTERS.includes(filteredDivision as DivisionFilter)) {
        setFilteredDivision('')
      }
    }
  }, [filteredDivision, setFilteredDivision])

  let rankingsData = {
    lastUpdated: 0,
    totalCount: 0,
    players: undefined as Immutable<LadderPlayer[]> | undefined,
    curTime: 0,
  }
  if (searchQuery && searchResults) {
    rankingsData = {
      lastUpdated: searchResults.lastUpdated,
      totalCount: searchResults.totalCount,
      players: searchResults.players,
      curTime: Number(searchResults.fetchTime),
    }
  } else if (rankings) {
    rankingsData = {
      lastUpdated: rankings.lastUpdated,
      totalCount: rankings.totalCount,
      players: rankings.players,
      curTime: Number(rankings.fetchTime),
    }
  }

  const activeSeasonId = seasonId ?? currentSeasonId
  const season = activeSeasonId ? seasons.get(activeSeasonId) : undefined

  const seasonEnd = useUpcomingSeasonEnd(season?.id === currentSeasonId ? season : undefined)
  const showSeasonStrip = season !== undefined && seasonEnd !== undefined

  const subtitleSegments = [
    // The season strip names the season itself.
    season && !showSeasonStrip ? <span key='season'>{season.name}</span> : null,
    finalRanksDueAt === undefined ? (
      <span key='players'>
        {t('ladder.playerCount', '{{total}} players', { total: rankingsData.totalCount })}
      </span>
    ) : null,
    rankingsData.lastUpdated && finalRanksDueAt === undefined ? (
      <InlineTooltip
        key='updated'
        text={longTimestampFormat.format(rankingsData.lastUpdated)}
        position='bottom'>
        {t('ladder.updatedText', 'Updated: {{timestamp}}', {
          timestamp: shortTimestampFormat.format(rankingsData.lastUpdated),
        })}
      </InlineTooltip>
    ) : null,
  ].filter(segment => segment !== null)

  const seasonOptions = Array.from(seasons.values()).map(s => (
    <SelectOption key={s.id} value={s.id} text={s.name} />
  ))

  return (
    <LadderPage>
      {compactNav ? (
        <CompactModeControls
          activeType={matchmakingType}
          onTypeChange={onTabChange}
          seasonId={season?.id}
          onSeasonChange={onSeasonChange}
          seasonOptions={seasonOptions}
        />
      ) : (
        <Rail>
          <RailTitle>{t('ladder.pageHeadline', 'Ladder')}</RailTitle>
          <MatchmakingTypeNav
            label={t('ladder.modeLabel', 'Mode')}
            activeType={matchmakingType}
            onChange={onTabChange}
          />
          <FlexSpacer />
          <RailGuideLink
            label={t('ladder.explainer.linkLabel', 'How ladder works')}
            href={LADDER_GUIDE_PATH}
          />
          <SeasonSection>
            <RailEyebrow>{t('ladder.season', 'Season')}</RailEyebrow>
            <SeasonSelect
              dense={true}
              value={season?.id}
              onChange={onSeasonChange}
              allowErrors={false}>
              {seasonOptions}
            </SeasonSelect>
          </SeasonSection>
        </Rail>
      )}
      <LadderContentColumn>
        <ContentHeader>
          <HeaderRow>
            <ModeHeading>
              <ModeTitle>{matchmakingTypeToLabel(matchmakingType, t)}</ModeTitle>
              <ModeSubtitle>
                {subtitleSegments.flatMap((segment, i) => (i > 0 ? [' · ', segment] : [segment]))}
              </ModeSubtitle>
            </ModeHeading>
            <HeaderSpacer />
            <HeaderSearchInput
              ref={searchInputRef}
              searchQuery={searchQuery}
              onSearchChange={onSearchChange}
            />
            <DivisionSelect
              dense={true}
              label={t('ladder.division', 'Division')}
              value={(filteredDivision || 'all') as DivisionFilter}
              onChange={setFilteredDivision}
              allowErrors={false}>
              <SelectOption
                value={DivisionFilter.All}
                text={t('ladder.divisionGroup.all', 'All')}
              />
              <SelectOption
                value={DivisionFilter.Champion}
                text={t('ladder.divisionGroup.champion', 'Champion')}
              />
              <SelectOption
                value={DivisionFilter.Diamond}
                text={t('ladder.divisionGroup.diamond', 'Diamond')}
              />
              <SelectOption
                value={DivisionFilter.Platinum}
                text={t('ladder.divisionGroup.platinum', 'Platinum')}
              />
              <SelectOption
                value={DivisionFilter.Gold}
                text={t('ladder.divisionGroup.gold', 'Gold')}
              />
              <SelectOption
                value={DivisionFilter.Silver}
                text={t('ladder.divisionGroup.silver', 'Silver')}
              />
              <SelectOption
                value={DivisionFilter.Bronze}
                text={t('ladder.divisionGroup.bronze', 'Bronze')}
              />
              <SelectOption
                value={DivisionFilter.Unrated}
                text={t('ladder.divisionGroup.unrated', 'Unrated')}
              />
            </DivisionSelect>
          </HeaderRow>
          <ScrollDivider $show={!isAtTop} $showAt='bottom' />
        </ContentHeader>
        <ContentBody>
          {rankingsData && currentSeasonId ? (
            <LadderTable
              {...rankingsData}
              season={season}
              finalRanksDueAt={finalRanksDueAt}
              usersById={usersById}
              lastError={lastError}
              searchQuery={searchQuery}
              filteredDivision={(filteredDivision || 'all') as DivisionFilter}
              selfUserId={selfUser?.id}
              topNode={topNode}
              seasonStrip={
                showSeasonStrip ? (
                  <SeasonStrip
                    name={season.name}
                    startDate={season.startDate}
                    endDate={seasonEnd}
                  />
                ) : undefined
              }
              bottomNode={bottomNode}
            />
          ) : (
            <LoadingDotsArea />
          )}
        </ContentBody>
      </LadderContentColumn>
    </LadderPage>
  )
}

/**
 * The ladder's mode and season pickers for layouts too narrow to fit the mode rail beside the
 * content, laid out as a strip above it. The rail's keyboard shortcuts stay available even though
 * the rail itself isn't rendered.
 */
function CompactModeControls({
  activeType,
  onTypeChange,
  seasonId,
  onSeasonChange,
  seasonOptions,
}: {
  activeType: MatchmakingType
  onTypeChange: (type: MatchmakingType) => void
  seasonId: SeasonId | undefined
  onSeasonChange: (seasonId: SeasonId) => void
  seasonOptions: React.ReactNode
}) {
  const { t } = useTranslation()
  useMatchmakingTypeShortcuts({ activeType, onChange: onTypeChange })

  return (
    <CompactNav>
      <CompactSelect
        dense={true}
        label={t('ladder.modeLabel', 'Mode')}
        value={activeType}
        onChange={onTypeChange}
        allowErrors={false}>
        {ORDERED_MATCHMAKING_TYPES.map(type => (
          <SelectOption key={type} value={type} text={matchmakingTypeToLabel(type, t)} />
        ))}
      </CompactSelect>
      <CompactSelect
        dense={true}
        label={t('ladder.season', 'Season')}
        value={seasonId}
        onChange={onSeasonChange}
        allowErrors={false}>
        {seasonOptions}
      </CompactSelect>
      <LinkButton href={LADDER_GUIDE_PATH}>
        <IconButton
          styledAs='div'
          icon={<MaterialIcon icon='help' />}
          title={t('ladder.explainer.linkLabel', 'How ladder works')}
        />
      </LinkButton>
    </CompactNav>
  )
}

const TableContainer = styled.div`
  position: relative;
  width: 100%;
  height: 100%;
  margin: 0;
  /*
    NOTE(tec27): since we always have a scrollbar gutter, that effectively adds padding to the
    right side, so we need less there to make it even
  */
  padding: 0 8px 24px 24px;

  overflow-x: hidden;
  overflow-y: auto;
  scrollbar-gutter: stable;

  @container ladder-content (width < ${NARROW_LAYOUT_BELOW_PX}px) {
    padding: 0 0 16px 16px;
  }
`

/**
 * Holds the season strip at the top of the rankings' scrolling content. The space under the strip
 * is padding rather than a margin so that it adds to the podium's top margin instead of collapsing
 * into it.
 */
const SeasonStripArea = styled.div`
  padding-bottom: 12px;
`

const Podium = styled.div`
  width: 100%;
  max-width: 800px;
  margin: 16px auto 8px;

  display: flex;
  flex-direction: column;
  gap: 12px;
`

const RunnersUp = styled.div`
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;

  @container ladder-content (width < ${STACKED_LAYOUT_BELOW_PX}px) {
    grid-template-columns: 1fr;
  }
`

/**
 * The #1 player's card. It has two layouts: a single row of rank, icon, name and point total at
 * normal widths, and at narrow widths a grid that moves the points onto a second row underneath the
 * name, so the name keeps the card's width instead of being squeezed by the points beside it.
 */
const SpotlightCard = styled.button<{ $hasRankNumeral: boolean }>`
  ${buttonReset};
  ${elevationPlus1};

  position: relative;
  padding: 18px 22px;

  display: flex;
  align-items: center;
  gap: 18px;

  border-radius: 10px;
  overflow: hidden;
  text-align: left;
  background: linear-gradient(
    120deg,
    var(--color-blue30),
    var(--color-blue20) 55%,
    var(--color-purple30)
  );

  @container ladder-content (width < ${NARROW_LAYOUT_BELOW_PX}px) {
    display: grid;
    grid-template-columns: ${props =>
      props.$hasRankNumeral ? 'auto auto minmax(0, 1fr)' : 'auto minmax(0, 1fr)'};
    grid-template-areas: ${props =>
      props.$hasRankNumeral ? "'rank icon info' '. . points'" : "'icon info' '. points'"};
    gap: 8px 12px;
    padding: 14px 16px;
  }
`

const SpotlightRank = styled.div`
  ${sofiaSansCondensed};
  flex-shrink: 0;
  grid-area: rank;

  color: var(--theme-amber);
  font-size: 54px;
  line-height: 1;

  @container ladder-content (width < ${NARROW_LAYOUT_BELOW_PX}px) {
    font-size: 40px;
  }
`

/**
 * `$wideArt` marks a badge whose art reaches past its box (a Champion's podium wreath), which gets
 * room at its sides so the art doesn't touch the card's edge or the player's name.
 */
const SpotlightIcon = styled(LadderPlayerIcon)<{ $wideArt: boolean }>`
  width: 80px;
  height: 80px;
  margin: ${props => (props.$wideArt ? '0 14px' : '0')};
  flex-shrink: 0;

  @container ladder-content (width < ${NARROW_LAYOUT_BELOW_PX}px) {
    width: 64px;
    height: 64px;
    margin: ${props => (props.$wideArt ? '0 10px' : '0')};
  }
`

const SpotlightInfo = styled.div`
  min-width: 0;
  flex-grow: 1;
  grid-area: info;
`

/* Every child of the grid layout is placed by area, so an auto-placed spacer would claim a cell. */
const SpotlightSpacer = styled(FlexSpacer)`
  @container ladder-content (width < ${NARROW_LAYOUT_BELOW_PX}px) {
    display: none;
  }
`

const SpotlightName = styled.div`
  ${titleLarge};
  ${singleLine};
`

const SpotlightMeta = styled.div`
  ${bodyMedium};
  margin-top: 6px;

  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;

  color: var(--theme-on-surface-variant);
`

const SpotlightPoints = styled.div`
  flex-shrink: 0;
  grid-area: points;
  text-align: right;

  @container ladder-content (width < ${NARROW_LAYOUT_BELOW_PX}px) {
    display: flex;
    align-items: baseline;
    gap: 12px;
    text-align: left;
  }
`

const SpotlightPointsValue = styled.div`
  ${sofiaSansCondensed};

  color: var(--theme-amber);
  font-size: 38px;
  line-height: 1;

  @container ladder-content (width < ${NARROW_LAYOUT_BELOW_PX}px) {
    font-size: 28px;
  }
`

const SpotlightPointsLabel = styled.span`
  ${labelLarge};
  color: var(--color-amber70);
`

const SpotlightMmr = styled.div`
  ${bodyMedium};
  margin-top: 6px;

  color: var(--theme-on-surface-variant);

  @container ladder-content (width < ${NARROW_LAYOUT_BELOW_PX}px) {
    margin-top: 0;
  }
`

const RunnerUpCard = styled.button<{ $medalColor: string }>`
  ${buttonReset};
  ${elevationPlus1};

  padding: 14px 16px;

  display: flex;
  align-items: center;
  gap: 12px;

  border: 1px solid ${props => `rgb(from ${props.$medalColor} r g b / 0.3)`};
  border-radius: 8px;
  text-align: left;
  background: ${props =>
    `linear-gradient(120deg, rgb(from ${props.$medalColor} r g b / 0.13), var(--theme-container-low) 70%)`};
`

const RunnerUpRank = styled.div<{ $medalColor: string }>`
  ${sofiaSansCondensed};
  flex-shrink: 0;
  min-width: 28px;

  color: ${props => props.$medalColor};
  font-size: 30px;
  line-height: 1;
`

const RunnerUpIcon = styled(LadderPlayerIcon)<{ $wideArt: boolean }>`
  width: 56px;
  height: 56px;
  margin: ${props => (props.$wideArt ? '0 8px' : '0')};
  flex-shrink: 0;
`

const RunnerUpInfo = styled.div`
  min-width: 0;
  flex-grow: 1;
`

const RunnerUpName = styled.div`
  ${titleSmall};
  ${singleLine};
`

const RunnerUpMeta = styled.div`
  display: flex;
  align-items: center;
  gap: 8px;
`

const RunnerUpPoints = styled.div`
  flex-shrink: 0;
  text-align: right;
`

const RunnerUpPointsValue = styled.div`
  ${titleSmall};
  color: var(--color-amber70);
`

const RunnerUpMmr = styled.div`
  ${labelMedium};
  margin-top: 2px;

  color: var(--theme-on-surface-variant);
`

const DivisionLabelText = styled.span<{ $color: string }>`
  ${labelLarge};
  color: ${props => props.$color};
`

const RaceBadge = styled.span<{ $race: RaceChar }>`
  ${labelMedium};
  flex-shrink: 0;

  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;

  border-radius: 4px;
  background-color: ${props => getRaceColor(props.$race)};
  color: var(--color-grey10);
`

/** Sized to fit inside a `labelLarge` line so it doesn't make the runner-up cards taller. */
const SmallRaceBadge = styled(RaceBadge)`
  ${labelSmall};
  width: 18px;
  height: 18px;
`

const JumpButton = styled.button`
  ${buttonReset};
  ${elevationPlus3};

  position: absolute;
  right: 24px;
  bottom: 22px;
  z-index: 5;

  height: 44px;
  padding: 0 20px;

  display: inline-flex;
  align-items: center;
  gap: 8px;

  border-radius: 22px;
  background-color: var(--theme-amber);
  color: var(--theme-on-amber);
  font-weight: 600;
`

// There's no theme token for a bronze/copper tone, so we use the value from the design directly.
const BRONZE_COLOR = '#cf9069'

function getDivisionColor(division: MatchmakingDivision): string {
  if (division === MatchmakingDivision.Champion) {
    return 'var(--theme-amber)'
  } else if (division.startsWith('diamond')) {
    return 'var(--color-purple80)'
  } else if (division.startsWith('platinum')) {
    return 'var(--color-blue80)'
  } else if (division.startsWith('gold')) {
    return 'var(--color-amber80)'
  } else if (division.startsWith('silver')) {
    return 'var(--color-grey-blue80)'
  } else if (division.startsWith('bronze')) {
    return BRONZE_COLOR
  } else {
    return 'var(--theme-on-surface-variant)'
  }
}

const TableRoot = styled.div`
  width: 100%;
  max-width: 800px;
  height: auto;
  margin: 8px auto 0px;
  padding-bottom: 16px;

  border: 1px solid var(--theme-outline-variant);
  border-radius: 4px;
  contain: content;
`

const Table: TableComponents['Table'] = ({ context, ...rest }) => <TableRoot {...rest} />

const RowContainer = styled.button<{ $isEven: boolean; $isSelf: boolean }>`
  ${buttonReset};

  ${bodyLarge};
  width: 100%;
  height: 72px;
  padding: 0;

  display: flex;
  align-items: center;

  --sb-ladder-row-height: 72px;

  ${props =>
    props.$isSelf
      ? `
    background-color: rgb(from var(--color-amber60) r g b / 0.1);
    box-shadow: inset 3px 0 0 var(--theme-amber);
  `
      : ''}
`

const HEADER_STUCK_CLASS = 'sb-ladder-table-sticky-header'

const HeaderRowContainerElem = styled.div`
  ${labelMedium};
  width: 100%;
  height: 48px;
  position: sticky !important;
  top: 0;

  display: flex;
  align-items: center;

  background-color: var(--theme-container-low);
  color: var(--theme-on-surface-variant) !important;
  contain: content;

  --sb-ladder-row-height: 48px;

  .${HEADER_STUCK_CLASS} & {
    ${elevationPlus2};
    border-bottom: 1px solid var(--theme-outline-variant);
  }
`

// NOTE(tec27): This just strips the context prop off so styled-components doesn't give a warning
// about it getting passed to the DOM
function HeaderRowContainer(props: { context?: unknown }) {
  const { context: _context, ...rest } = props
  return <HeaderRowContainerElem {...rest} />
}

/**
 * A cell in the rankings table, shared by the header row and the body rows so the two stay aligned.
 * As the content column narrows, cells drop out in priority order - last played first, then MMR,
 * then win/loss - leaving rank, player and points readable at every width.
 */
const BaseCell = styled.div`
  height: 100%;
  flex: 1 1 auto;
  padding: 0 8px;
  line-height: var(--sb-ladder-row-height, 72px);
`

const RankCell = styled(BaseCell)`
  width: 112px;
  padding-left: 16px;

  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;

  /* With only rank, player and points left, any spare width is better spent on the name. */
  @container ladder-content (width < ${NARROW_LAYOUT_BELOW_PX}px) {
    width: 100px;
    padding-left: 12px;
    flex-grow: 0;
    gap: 12px;
  }
`

const PlayerCell = styled(BaseCell)`
  width: 176px;
  padding: 0 16px;
  display: flex;
  align-items: center;
`

const PointsCell = styled(BaseCell)`
  width: 56px;
  text-align: right;

  @container ladder-content (width < ${NARROW_LAYOUT_BELOW_PX}px) {
    flex-grow: 0;
  }
`

const RatingCell = styled(BaseCell)`
  width: 56px;
  text-align: right;

  @container ladder-content (width < ${HIDE_MMR_BELOW_PX}px) {
    display: none;
  }
`

const WinLossCell = styled(BaseCell)`
  width: 112px;
  height: 100%;

  display: flex;
  align-items: center;
  justify-content: flex-end;

  // Reset the line-height in here, the flex will handle vertical centering and this will allow
  // records to split across lines if needed
  line-height: 1.5;
  text-align: right;

  @container ladder-content (width < ${NARROW_LAYOUT_BELOW_PX}px) {
    display: none;
  }
`

const LastPlayedCell = styled(BaseCell)`
  width: 140px;
  padding: 0 16px 0 32px;
  color: var(--theme-on-surface-variant);
  text-align: right;

  @container ladder-content (width < ${STACKED_LAYOUT_BELOW_PX}px) {
    display: none;
  }
`

const StyledAvatar = styled(Avatar)`
  width: 32px;
  height: 32px;
  flex-shrink: 0;
  margin-right: 16px;
`

const PlayerNameAndRace = styled.div`
  width: 100%;

  display: flex;
  flex-direction: column;
  align-items: flex-start;

  overflow: hidden;
`

const PlayerName = styled.div`
  ${titleMedium};
  ${singleLine};
  max-width: 100%;
  overflow: hidden;
`

const PlayerRace = styled.div<{ $race: RaceChar }>`
  ${labelMedium};
  color: ${props => getRaceColor(props.$race)};
`

const ErrorText = styled.div`
  ${bodyLarge};
  padding: 16px;

  color: var(--theme-error);
  text-align: center;
`

const EmptyText = styled.div`
  ${bodyLarge};
  padding: 16px;

  color: var(--theme-on-surface-variant);
  text-align: center;
`

export enum DivisionFilter {
  All = 'all',
  Champion = 'champion',
  Diamond = 'diamond',
  Platinum = 'platinum',
  Gold = 'gold',
  Silver = 'silver',
  Bronze = 'bronze',
  Unrated = 'unrated',
}

const ALL_DIVISION_FILTERS: ReadonlyArray<DivisionFilter> = Object.values(DivisionFilter)

export interface LadderTableProps {
  curTime: number
  /** The ranked players, or `undefined` if they haven't been loaded yet. */
  players?: ReadonlyArray<LadderPlayer>
  usersById: Immutable<Map<SbUserId, SbUser>>
  lastUpdated: number
  season: MatchmakingSeasonJson | undefined
  /** When the season's final ranks are due, if it has ended and they haven't been saved yet. */
  finalRanksDueAt?: number
  lastError?: Error
  searchQuery: string
  filteredDivision: DivisionFilter
  selfUserId?: SbUserId
  topNode?: React.ReactNode
  /** Content shown at the top of the scrolling area, above the podium and the table. */
  seasonStrip?: React.ReactNode
  bottomNode?: React.ReactNode
}

export function LadderTable(props: LadderTableProps) {
  const [containerElem, setContainerElem] = useState<HTMLDivElement | null>(null)
  const virtuosoRef = useRef<TableVirtuosoHandle>(null)
  const restoreStateFrom = useVirtuosoScrollMemory(containerElem, virtuosoRef)
  // Whether the user's own row (tagged with `data-self-row`) is currently within the scroll viewport,
  // used to hide the "jump to my rank" button when it's already on screen.
  const isSelfRowVisible = useTargetVisibleInScrollParent(containerElem, '[data-self-row]')

  const {
    players,
    usersById,
    lastError,
    curTime,
    season,
    finalRanksDueAt,
    searchQuery,
    filteredDivision,
    selfUserId,
    topNode,
    seasonStrip,
    bottomNode,
  } = props
  const [isHeaderUnstuck, , topHeaderNode, bottomHeaderNode] = useScrollIndicatorState({
    refreshToken: players,
  })

  // Memoized because it feeds the division filtering's memo below
  const divisionContext = useMemo<DivisionContext>(
    () => (season ? getDivisionContext(new Date(curTime), season) : { bonusPool: 0 }),
    [season, curTime],
  )

  const onRowSelected = useCallback((userId: SbUserId, username: string) => {
    navigateToUserProfile(userId, username)
  }, [])

  const renderRow = (index: number, player: LadderPlayer) => {
    const user = usersById.get(player.userId)

    return (
      <Row
        key={player.userId}
        isEven={index % 2 === 0}
        isSelf={player.userId === selfUserId}
        player={player}
        username={user?.name ?? ''}
        avatarUrl={user?.avatarUrl}
        curTime={curTime}
        divisionContext={divisionContext}
        onSelected={onRowSelected}
      />
    )
  }
  const { t } = useTranslation()
  let emptyContent = <EmptyText>{t('ladder.noMatchingPlayers', 'No matching players.')}</EmptyText>
  if (lastError) {
    emptyContent = (
      <ErrorText>
        {t('ladder.errorRetrievingRankings', 'There was an error retrieving the current rankings.')}
      </ErrorText>
    )
  } else if (season && finalRanksDueAt !== undefined) {
    emptyContent = <FinalRanksPending seasonName={season.name} dueAt={finalRanksDueAt} />
  } else if (!players) {
    emptyContent = <LoadingDotsArea />
  } else if (players.length === 0 && !searchQuery) {
    const hasEnded = season?.endDate !== undefined && season.endDate <= curTime
    emptyContent = (
      <EmptyText>
        {hasEnded
          ? t('ladder.noRankedPlayersPastSeason', 'No one was ranked in this mode.')
          : t('ladder.noRankedPlayers', 'No one is ranked here yet.')}
      </EmptyText>
    )
  }

  const data = useMemo(() => {
    if (
      !players ||
      filteredDivision === DivisionFilter.All ||
      !ALL_DIVISION_FILTERS.includes(filteredDivision)
    ) {
      return players
    }

    const playersWithDivs = players.map(
      p =>
        [p, ladderPlayerToMatchmakingDivision(p, divisionContext)] satisfies [
          player: LadderPlayer,
          division: MatchmakingDivision,
        ],
    )

    switch (filteredDivision) {
      case DivisionFilter.Bronze:
        return playersWithDivs
          .filter(
            ([, div]) =>
              div === MatchmakingDivision.Bronze1 ||
              div === MatchmakingDivision.Bronze2 ||
              div === MatchmakingDivision.Bronze3,
          )
          .map(([p]) => p)
      case DivisionFilter.Silver:
        return playersWithDivs
          .filter(
            ([, div]) =>
              div === MatchmakingDivision.Silver1 ||
              div === MatchmakingDivision.Silver2 ||
              div === MatchmakingDivision.Silver3,
          )
          .map(([p]) => p)
      case DivisionFilter.Gold:
        return playersWithDivs
          .filter(
            ([, div]) =>
              div === MatchmakingDivision.Gold1 ||
              div === MatchmakingDivision.Gold2 ||
              div === MatchmakingDivision.Gold3,
          )
          .map(([p]) => p)
      case DivisionFilter.Platinum:
        return playersWithDivs
          .filter(
            ([, div]) =>
              div === MatchmakingDivision.Platinum1 ||
              div === MatchmakingDivision.Platinum2 ||
              div === MatchmakingDivision.Platinum3,
          )
          .map(([p]) => p)
      case DivisionFilter.Diamond:
        return playersWithDivs
          .filter(
            ([, div]) =>
              div === MatchmakingDivision.Diamond1 ||
              div === MatchmakingDivision.Diamond2 ||
              div === MatchmakingDivision.Diamond3,
          )
          .map(([p]) => p)
      case DivisionFilter.Champion:
        return playersWithDivs
          .filter(([, div]) => div === MatchmakingDivision.Champion)
          .map(([p]) => p)
      case DivisionFilter.Unrated:
        return playersWithDivs
          .filter(([, div]) => div === MatchmakingDivision.Unrated)
          .map(([p]) => p)

      default:
        return assertUnreachable(filteredDivision)
    }
  }, [players, filteredDivision, divisionContext])

  // The podium (#1 spotlight + #2/#3 runners-up) is only meaningful for the unfiltered, full
  // rankings; while searching or filtering by division we only have/show a subset.
  const showPodium =
    !searchQuery && filteredDivision === DivisionFilter.All && (players?.length ?? 0) >= 3

  const selfIndex = selfUserId ? (data?.findIndex(p => p.userId === selfUserId) ?? -1) : -1
  const onJumpToSelf = () => {
    if (selfIndex >= 0) {
      virtuosoRef.current?.scrollToIndex({ index: selfIndex, align: 'center' })
    }
  }

  return (
    <>
      <TableContainer ref={setContainerElem}>
        {topNode}
        {seasonStrip ? <SeasonStripArea>{seasonStrip}</SeasonStripArea> : null}
        {showPodium && players ? (
          <Podium>
            <SpotlightPlayer
              player={players[0]}
              username={usersById.get(players[0].userId)?.name ?? ''}
              divisionContext={divisionContext}
              onSelected={onRowSelected}
            />
            <RunnersUp>
              <RunnerUpPlayer
                place={2}
                player={players[1]}
                username={usersById.get(players[1].userId)?.name ?? ''}
                divisionContext={divisionContext}
                onSelected={onRowSelected}
              />
              <RunnerUpPlayer
                place={3}
                player={players[2]}
                username={usersById.get(players[2].userId)?.name ?? ''}
                divisionContext={divisionContext}
                onSelected={onRowSelected}
              />
            </RunnersUp>
          </Podium>
        ) : null}
        {topHeaderNode}
        {containerElem && (data?.length ?? 0) > 0 ? (
          <TableVirtuoso
            ref={virtuosoRef}
            className={isHeaderUnstuck ? '' : HEADER_STUCK_CLASS}
            customScrollParent={containerElem}
            restoreStateFrom={restoreStateFrom}
            fixedHeaderContent={Header}
            components={{
              Table,
              // NOTE(tec27): virtuoso expects a table section here, even though it doesn't *really*
              // care. Because of that though, the typings clash with what is acceptable for `ref`
              // props, so we cast to `any` to get past that error
              TableHead: HeaderRowContainer as any,
              TableBody,
              TableRow,
              FillerRow,
            }}
            data={data}
            itemContent={renderRow}
          />
        ) : (
          emptyContent
        )}
        {bottomHeaderNode}
        {bottomNode}
      </TableContainer>
      {selfIndex >= 0 && data && !isSelfRowVisible ? (
        <JumpButton onClick={onJumpToSelf}>
          <MaterialIcon icon='my_location' size={20} />
          {t('ladder.jumpToMyRank', 'Jump to my rank · #{{rank}}', {
            rank: data[selfIndex].rank,
          })}
        </JumpButton>
      ) : null}
    </>
  )
}

interface PodiumPlayerProps {
  player: Readonly<LadderPlayer>
  username: string
  divisionContext: Readonly<DivisionContext>
  onSelected: (userId: SbUserId, username: string) => void
}

// The Tooltip wraps its child in a `display: inherit` element that flex can stretch, so keep it from
// growing/shrinking the way the bare icon wouldn't.
const PodiumIconTooltip = styled(Tooltip)`
  flex-shrink: 0;
`

const SpotlightIconTooltip = styled(PodiumIconTooltip)`
  grid-area: icon;
`

const RaceBadgeTooltip = styled(RaceSelectionTooltip)`
  flex-shrink: 0;
`

function SpotlightPlayer({ player, username, divisionContext, onSelected }: PodiumPlayerProps) {
  const { t } = useTranslation()
  const locale = useFormatLocale()
  const division = ladderPlayerToMatchmakingDivision(player, divisionContext)
  const divisionLabel = matchmakingDivisionToLabel(division, t)
  const race = getMostPlayedRace(player) ?? 'p'
  const isRated = player.lifetimeGames >= NUM_PLACEMENT_MATCHES
  const hasNumberedBadge = getChampionRank(division, player.rank) !== undefined

  return (
    <SpotlightCard
      $hasRankNumeral={!hasNumberedBadge}
      onClick={() => onSelected(player.userId, username)}>
      {hasNumberedBadge ? null : <SpotlightRank>#1</SpotlightRank>}
      <SpotlightIconTooltip text={divisionLabel} position='bottom'>
        <SpotlightIcon
          player={player}
          divisionContext={divisionContext}
          size={80}
          $wideArt={hasNumberedBadge}
        />
      </SpotlightIconTooltip>
      <SpotlightInfo>
        <SpotlightName>{username}</SpotlightName>
        <SpotlightMeta>
          <DivisionLabelText $color={getDivisionColor(division)}>{divisionLabel}</DivisionLabelText>
          <span>
            · {player.wins} &ndash; {player.losses}
          </span>
          <RaceBadgeTooltip stats={player}>
            <RaceBadge $race={race} role='img' aria-label={raceCharToLabel(race, t)}>
              {raceCharToInitial(race, t)}
            </RaceBadge>
          </RaceBadgeTooltip>
        </SpotlightMeta>
      </SpotlightInfo>
      <SpotlightSpacer />
      <SpotlightPoints>
        <SpotlightPointsValue>
          {Math.round(player.points).toLocaleString(locale)}{' '}
          <SpotlightPointsLabel>{t('ladder.pointsAbbrev', 'pts')}</SpotlightPointsLabel>
        </SpotlightPointsValue>
        {isRated ? (
          <SpotlightMmr>
            {t('ladder.mmrValue', '{{mmr}} MMR', {
              mmr: Math.round(player.rating).toLocaleString(locale),
            })}
          </SpotlightMmr>
        ) : null}
      </SpotlightPoints>
    </SpotlightCard>
  )
}

const MEDAL_COLORS = ['var(--color-amber60)', 'var(--color-grey-blue80)', BRONZE_COLOR]

function RunnerUpPlayer({
  place,
  player,
  username,
  divisionContext,
  onSelected,
}: PodiumPlayerProps & { place: number }) {
  const { t } = useTranslation()
  const locale = useFormatLocale()
  const division = ladderPlayerToMatchmakingDivision(player, divisionContext)
  const divisionLabel = matchmakingDivisionToLabel(division, t)
  const medalColor = MEDAL_COLORS[place - 1] ?? MEDAL_COLORS[2]
  const race = getMostPlayedRace(player) ?? 'p'
  const isRated = player.lifetimeGames >= NUM_PLACEMENT_MATCHES
  const hasNumberedBadge = getChampionRank(division, player.rank) !== undefined

  return (
    <RunnerUpCard $medalColor={medalColor} onClick={() => onSelected(player.userId, username)}>
      {hasNumberedBadge ? null : <RunnerUpRank $medalColor={medalColor}>#{place}</RunnerUpRank>}
      <PodiumIconTooltip text={divisionLabel} position='bottom'>
        <RunnerUpIcon
          player={player}
          divisionContext={divisionContext}
          size={56}
          $wideArt={hasNumberedBadge}
        />
      </PodiumIconTooltip>
      <RunnerUpInfo>
        <RunnerUpName>{username}</RunnerUpName>
        <RunnerUpMeta>
          <DivisionLabelText $color={getDivisionColor(division)}>{divisionLabel}</DivisionLabelText>
          <RaceBadgeTooltip stats={player}>
            <SmallRaceBadge $race={race} role='img' aria-label={raceCharToLabel(race, t)}>
              {raceCharToInitial(race, t)}
            </SmallRaceBadge>
          </RaceBadgeTooltip>
        </RunnerUpMeta>
      </RunnerUpInfo>
      <RunnerUpPoints>
        <RunnerUpPointsValue>
          {Math.round(player.points).toLocaleString(locale)}
        </RunnerUpPointsValue>
        {isRated ? (
          <RunnerUpMmr>
            {t('ladder.mmrValue', '{{mmr}} MMR', {
              mmr: Math.round(player.rating).toLocaleString(locale),
            })}
          </RunnerUpMmr>
        ) : null}
      </RunnerUpPoints>
    </RunnerUpCard>
  )
}

const Header = () => {
  const { t } = useTranslation()
  return (
    <>
      <RankCell>
        <span></span>
        <span>{t('ladder.rankHeader', 'Rank')}</span>
      </RankCell>
      <PlayerCell>{t('ladder.playerHeader', 'Player')}</PlayerCell>
      <PointsCell>{t('ladder.pointsHeader', 'Points')}</PointsCell>
      <RatingCell>{t('ladder.mmrHeader', 'MMR')}</RatingCell>
      <WinLossCell>{t('ladder.winLossHeader', 'Win/loss')}</WinLossCell>
      <LastPlayedCell>{t('ladder.lastPlayedHeader', 'Last played')}</LastPlayedCell>
    </>
  )
}

// TODO(2Pac): react-virtuoso types expect the `ref` here to point to a `tbody` element. I opened an
// issue on their github page: https://github.com/petyosi/react-virtuoso/issues/644
const TableBody = ({
  context,
  ...rest
}: TableBodyProps &
  ContextProp<unknown> & {
    ref?: React.Ref<HTMLTableSectionElement>
    style?: React.CSSProperties
    className?: string
  }) => <div {...rest} />

const TableRow: TableComponents<any, any>['TableRow'] = ({ context, item, ...rest }) => {
  return <div {...rest} />
}

const FillerRowElem = styled.div.attrs<{ height: number }>(props => ({
  style: { height: `${props.height}px` },
}))<{ height: number }>``

const FillerRow: TableComponents<any, any>['FillerRow'] = ({ context, ...rest }) => (
  <FillerRowElem {...rest} />
)

const UnratedText = styled.span`
  color: var(--theme-on-surface-variant);
`

const DivisionIcon = styled(LadderPlayerIcon)`
  width: 44px;
  height: 44px;
`

interface RowProps {
  isEven: boolean
  isSelf: boolean
  player: LadderPlayer
  username: string
  avatarUrl?: string
  curTime: number
  divisionContext: Readonly<DivisionContext>
  onSelected?: (userId: SbUserId, username: string) => void
}

const Row = React.memo(
  ({
    isEven,
    isSelf,
    player,
    username,
    avatarUrl,
    curTime,
    divisionContext,
    onSelected,
  }: RowProps) => {
    const { t } = useTranslation()
    const narrowDurationFormat = useFormat(narrowDuration)
    const onClick = useCallback(() => {
      if (onSelected) {
        onSelected(player.userId, username)
      }
    }, [onSelected, player, username])
    const [buttonProps, rippleRef] = useButtonState({ onClick })

    const isLive = useContext(LiveUsersContext).has(player.userId)
    const mostPlayedRace = getMostPlayedRace(player) ?? 'p'

    const division = ladderPlayerToMatchmakingDivision(player, divisionContext)
    const divisionLabel = matchmakingDivisionToLabel(division, t)

    return (
      <RowContainer
        $isEven={isEven}
        $isSelf={isSelf}
        data-self-row={isSelf || undefined}
        {...buttonProps}>
        <RankCell>
          <Tooltip text={divisionLabel} position='bottom'>
            <DivisionIcon
              player={player}
              divisionContext={divisionContext}
              size={44}
              showRankNumber={false}
            />
          </Tooltip>
          <span>{player.rank}</span>
        </RankCell>
        <PlayerCell>
          <StyledAvatar
            user={username}
            image={avatarUrl}
            live={isLive}
            liveTitle={t('twitch.live.avatarTooltip', 'Live on Twitch')}
          />
          <PlayerNameAndRace>
            <PlayerName>{username}</PlayerName>
            <RaceSelectionTooltip stats={player}>
              <PlayerRace $race={mostPlayedRace}>{raceCharToLabel(mostPlayedRace, t)}</PlayerRace>
            </RaceSelectionTooltip>
          </PlayerNameAndRace>
        </PlayerCell>
        <PointsCell>{Math.round(player.points)}</PointsCell>
        <RatingCell>
          {player.lifetimeGames >= NUM_PLACEMENT_MATCHES ? (
            Math.round(player.rating)
          ) : (
            <UnratedText>&mdash;</UnratedText>
          )}
        </RatingCell>
        <WinLossCell>
          {player.wins} &ndash; {player.losses}
        </WinLossCell>
        <LastPlayedCell>
          {narrowDurationFormat.format(player.lastPlayedDate, curTime)}
        </LastPlayedCell>
        <Ripple ref={rippleRef} />
      </RowContainer>
    )
  },
)
