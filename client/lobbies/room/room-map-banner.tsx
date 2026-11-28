import { TFunction } from 'i18next'
import * as React from 'react'
import { useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import styled, { css } from 'styled-components'
import { assertUnreachable } from '../../../common/assert-unreachable'
import { GameType, gameTypeToLabel, isTeamType } from '../../../common/games/game-type'
import { getGameDurationString } from '../../../common/games/games'
import {
  getLobbySlots,
  hasControlledOpens,
  hasLockedAlliances,
  isUms,
  Lobby,
  slotCount,
} from '../../../common/lobbies'
import {
  getBestOfGameNumber,
  getBestOfScore,
  getBestOfSideName,
  getRunningBestOf,
  LobbyBestOfJson,
  LobbyBestOfLaunchedGameJson,
} from '../../../common/lobbies/lobby-best-of'
import { LobbySeriesGameJson } from '../../../common/lobbies/lobby-network'
import { findSeriesGameWinner, LobbySeriesWinner } from '../../../common/lobbies/lobby-series'
import { SlotType } from '../../../common/lobbies/slot'
import { MapInfo, tilesetToName } from '../../../common/maps'
import { SbUserId } from '../../../common/users/sb-user-id'
import { openDialog } from '../../dialogs/action-creators'
import { DialogType } from '../../dialogs/dialog-type'
import { useObservedDimensions } from '../../dom/dimension-hooks'
import { PlayerResultMarker } from '../../games/result-chip'
import { MaterialIcon } from '../../icons/material/material-icon'
import { batchGetMapInfo } from '../../maps/action-creators'
import { MapInfoImage } from '../../maps/map-image'
import { ReduxMapThumbnail } from '../../maps/map-thumbnail'
import { IconButton, TextButton } from '../../material/button'
import { buttonReset } from '../../material/button-reset'
import { EllipsizedText } from '../../material/ellipsized-text'
import { MenuItem } from '../../material/menu/item'
import { MenuList } from '../../material/menu/menu'
import { Popover } from '../../material/popover'
import { Tooltip } from '../../material/tooltip'
import { useAppDispatch, useAppSelector } from '../../redux-hooks'
import {
  bodyMedium,
  headlineMedium,
  labelLarge,
  labelMedium,
  labelSmall,
  singleLine,
  titleLarge,
  titleMedium,
} from '../../styles/typography'
import { getBatchUserInfo } from '../../users/action-creators'
import { WarpFieldDescriptionInfo } from '../warp-field'
import {
  getBestOfSeriesGames,
  getBestOfSideResult,
  getDisplayedBestOf,
  getOneAgainstOneResult,
  getRecentGameLimit,
  groupSessionGames,
  NumberedSeriesGame,
} from './best-of-display'
import { bestOfLabel, useBestOfSideLabel, useUserNames } from './best-of-parts'
import { BestOfScoreTile, timelineTileButton } from './best-of-score-tile'
import { LobbyScoreboard } from './lobby-scoreboard'
import {
  lobbyTeamLabel,
  SectionLabel,
  TeamArrangement,
  useAnchoredMenu,
  useLobbyLifecycle,
} from './room-parts'
import { getFeaturedSeriesMapId, getSeriesResultRows } from './series-results-model'
import { SeriesScore } from './series-score'
import { getSeriesPipCount, SeriesBackdrop, SeriesMapBand, SeriesPips } from './series-visuals'

const BannerRoot = styled.div`
  position: relative;
  overflow: hidden;
  flex-shrink: 0;
  isolation: isolate;

  border-bottom: 1px solid var(--theme-outline-variant);
`

const Backdrop = styled.div`
  position: absolute;
  inset: 0;

  filter: saturate(0.6) brightness(0.65) contrast(1.1);
  /* Zoomed past the frame so the crop reads as terrain, not a shrunken whole map. */
  transform: scale(1.3);
`

const TintLayer = styled.div`
  position: absolute;
  inset: 0;

  background-color: var(--theme-primary);
  mix-blend-mode: color;
  opacity: 0.4;
`

const Scrim = styled.div`
  position: absolute;
  inset: 0;

  background: linear-gradient(
    97deg,
    rgb(from var(--theme-surface) r g b / 0.92) 0%,
    rgb(from var(--theme-surface) r g b / 0.78) 34%,
    rgb(from var(--theme-surface) r g b / 0.25) 62%,
    rgb(from var(--theme-surface) r g b / 0.05) 100%
  );
`

const Content = styled.div`
  position: relative;

  display: flex;
  align-items: center;
  gap: 24px;
  padding: 20px;
`

/**
 * Sized by the map's own aspect ratio. The frame must have a definite height of its own: the
 * thumbnail inside sizes itself with percentage heights, which collapse to zero against an
 * auto-height ancestor.
 */
const ThumbnailCard = styled.div<{ $aspectRatio: number }>`
  height: 256px;
  aspect-ratio: ${props => props.$aspectRatio};
  flex-shrink: 0;

  border-radius: 8px;
  overflow: hidden;
  box-shadow: 0 4px 16px rgb(0 0 0 / 0.5);
  outline: 1px solid rgb(from var(--theme-on-surface) r g b / 0.12);
`

const InfoColumn = styled.div`
  align-self: stretch;
  flex-grow: 1;
  min-width: 0;

  display: flex;
  flex-direction: column;
  gap: 12px;
`

/**
 * Wraps rather than squeezing: six stats and their dividers outgrow the column beside the
 * thumbnail, and a stat truncated to its first letters reads as nothing.
 */
const StatsRow = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 20px;
  min-width: 0;
`

const StatBlock = styled.div`
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
`

const StatLabel = styled.div`
  ${labelSmall};
  ${singleLine};

  color: var(--theme-on-surface-variant);
  text-transform: uppercase;
  letter-spacing: 0.08em;
`

const StatLabelRow = styled.div`
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
`

const StatValue = styled.div`
  ${titleMedium};
  ${singleLine};
`

/** The slanted hairline between stats, styled after a broadcast ticker's dividers. */
const StatDivider = styled.div`
  width: 1px;
  height: 28px;
  flex-shrink: 0;

  background-color: rgb(from var(--theme-on-surface) r g b / 0.16);
  transform: skewX(-14deg);
`

/**
 * `margin-left` cancels `TextButton`'s 8px start padding, so the first button's label lines up
 * with the stat labels above it.
 */
const HostTools = styled.div`
  display: flex;
  align-items: center;
  gap: 8px;
  margin-left: -8px;
`

const HostToolButton = styled(TextButton)`
  min-width: 0;
  min-height: 32px;
  padding-inline: 8px 10px;

  color: var(--theme-on-surface-variant);
`

const ShuffleCount = styled.span`
  ${labelMedium};
  color: var(--theme-on-surface-variant);
`

const TimelineSection = styled.div`
  margin-top: auto;

  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
`

const TimelineLabelRow = styled.div`
  display: flex;
  align-items: center;
  gap: 12px;
`

const TimelineSpacer = styled.div`
  flex-grow: 1;
`

/** The section's label, which gives up width to the "All games" button and ellipsizes. */
const TimelineLabel = styled(EllipsizedText)`
  ${labelSmall};
  flex: 0 1 auto;
  min-width: 0;
  padding: 0 4px;

  color: var(--theme-on-surface-variant);
  text-transform: uppercase;
  letter-spacing: 0.08em;
`

/** A quiet text action at the end of the timeline's label row. */
const TimelineTextButton = styled.button`
  ${buttonReset};
  ${labelMedium};
  color: var(--theme-on-surface-variant);

  display: flex;
  align-items: center;
  flex-shrink: 0;
  gap: 2px;
  padding: 2px 6px;
  margin: -2px -6px;
  white-space: nowrap;

  border-radius: 6px;

  &:hover,
  &:focus-visible {
    background-color: rgb(from var(--theme-on-surface) r g b / 0.08);
  }

  &:hover {
    color: var(--theme-on-surface);
  }
`

const TimelineStrip = styled.div`
  display: flex;
  align-items: stretch;
  gap: 8px;
  min-width: 0;
`

const OverflowChipTooltip = styled(Tooltip)`
  flex-shrink: 0;
`

const OverflowChip = styled.button`
  ${buttonReset};
  ${labelMedium};
  align-self: center;
  flex-shrink: 0;
  padding: 6px 10px;

  border-radius: 999px;
  background-color: rgb(from var(--theme-container-low) r g b / 0.7);
  color: var(--theme-on-surface-variant);

  &:hover {
    background-color: rgb(from var(--theme-container-low) r g b / 0.9);
    color: var(--theme-on-surface);
  }
`

const GameTileFrame = styled.div`
  position: relative;
  flex: 1 1 0;
  min-width: 96px;

  display: flex;
`

/** Leaves room on the right for an action laid over the tile, when it has one. */
const GameTileButton = styled.button<{ $hasAction?: boolean }>`
  ${timelineTileButton};
  flex-grow: 1;
  min-width: 0;
  padding: 8px ${props => (props.$hasAction ? '40px' : '12px')} 8px 12px;

  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 4px;
`

const GameTileTopRow = styled.div`
  display: flex;
  justify-content: space-between;
  gap: 8px;
`

const GameTileNumber = styled.span`
  ${labelMedium};
`

const GameTileDuration = styled.span`
  ${labelSmall};
  color: var(--theme-on-surface-variant);
`

const GameTileBottomRow = styled.div`
  min-width: 0;

  display: flex;
  align-items: center;
`

const GameTileWinner = styled.span`
  ${bodyMedium};
  ${singleLine};
  min-width: 0;
`

const GameTileUnresolved = styled(GameTileWinner)`
  color: var(--theme-on-surface-variant);
`

/** An action laid over the right end of a game tile, beside the menu the tile itself opens. */
const GameTileAction = styled(Tooltip)`
  position: absolute;
  top: 50%;
  right: 6px;
  transform: translateY(-50%);
`

const CompactIconButton = styled(IconButton)`
  width: 28px;
  min-height: 28px;
  padding: 0;
`

const NextSlotRoot = styled.div<{ $state: 'idle' | 'countdown' | 'loading' | 'playing' }>`
  flex: 0 0 auto;
  min-width: 96px;
  padding: 8px 12px;

  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 4px;

  border-radius: 8px;
  border: 1px dashed var(--theme-outline);
  background: none;

  ${props =>
    props.$state !== 'idle'
      ? css`
          border: 1px solid var(--theme-primary);
        `
      : ''}
`

const NextSlotLabel = styled.div`
  ${labelSmall};
  color: var(--theme-on-surface-variant);
  text-transform: uppercase;
  letter-spacing: 0.08em;
`

const NextSlotNumeral = styled.div`
  ${titleLarge};
`

const NextSlotValue = styled.div`
  ${titleMedium};
  white-space: nowrap;
`

/**
 * The timeline's tile for the maps queued up after the next game. Dashed like the next-game slot,
 * since these are games still to come, but without its breathing, since only the next game is
 * actually on its way.
 */
const QueuedMapsTile = styled.button`
  ${buttonReset};
  flex: 0 1 144px;
  min-width: 80px;
  padding: 8px 12px;

  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 4px;

  border-radius: 8px;
  border: 1px dashed var(--theme-outline-variant);
  text-align: left;

  &:hover,
  &:focus-visible {
    background-color: rgb(from var(--theme-on-surface) r g b / 0.08);
  }
`

const QueuedMapsLabel = styled(NextSlotLabel)`
  ${singleLine};
`

const QueuedMapsName = styled.div`
  ${bodyMedium};
  ${singleLine};
`

const SeriesList = styled.div`
  width: 420px;
  max-width: calc(100vw - 32px);
  /**
   * The popover sizes its frame to the space between the anchor and the screen edge but leaves
   * scrolling to its content, so the list caps itself to that space (inherited from the popover
   * as --sb-popover-max-height) or a comfortable reading height, whichever is smaller.
   */
  max-height: min(560px, var(--sb-popover-max-height, 560px));
  padding: 12px 16px;

  display: flex;
  flex-direction: column;
  gap: 16px;

  overflow-y: auto;
  overscroll-behavior: contain;
`

const SeriesSection = styled.div`
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
`

const SeriesRows = styled.div`
  display: flex;
  flex-direction: column;
  gap: 4px;
`

/** `SectionLabel` carries a 4px horizontal padding meant for the roster rail; the popover's
 * sections instead need a flush left edge shared with the rows below them. */
const PopoverSectionLabel = styled(SectionLabel)`
  padding: 0;
`

/**
 * A card in the list: a finished game, or whatever else the list gives a row to. Its map band and
 * any hover highlight sit behind its content, which the row's own stacking context keeps inside it.
 */
const SeriesRow = styled.div`
  position: relative;
  overflow: hidden;
  isolation: isolate;
  min-height: 40px;
  padding-inline: 10px 4px;
  gap: 8px;

  display: flex;
  align-items: center;

  border-radius: 6px;
  background-color: var(--theme-container-low);

  /* Above the row's map band, which a highlight on the row's own background would sit under. */
  &::after {
    content: '';
    position: absolute;
    inset: 0;
    z-index: -1;
    pointer-events: none;
  }

  &:hover::after {
    background-color: rgb(from var(--theme-on-surface) r g b / 0.08);
  }
`

/** A game the lobby has queued but not played: outlined like the timeline's upcoming tiles. */
const QueuedMapListRow = styled(SeriesRow)`
  min-height: 36px;
  padding-inline: 10px;

  border: 1px dashed var(--theme-outline-variant);
  background: transparent;

  &:hover::after {
    background-color: transparent;
  }
`

/** The map's terrain behind a finished game's number and map name, fading out toward the row's end. */
const SeriesRowBand = styled(SeriesMapBand)`
  top: 0;
  bottom: 0;
  left: 0;
  width: 180px;
`

const mapTextShadow = css`
  text-shadow: 0 1px 2px rgb(from var(--theme-surface) r g b / 0.8);
`

const SeriesGameNumber = styled.div`
  ${labelMedium};
  ${mapTextShadow};
  width: 24px;
  flex-shrink: 0;
  color: var(--theme-on-surface-variant);
`

/** A row's map, which gives up its width to the result beside it last. */
const SeriesMapName = styled(EllipsizedText)`
  ${bodyMedium};
  ${mapTextShadow};
  flex: 1 1 auto;
  min-width: 48px;
  font-weight: 500;
`

/** A queued map's name, quieter than a played one's and over no map band. */
const QueuedMapName = styled(SeriesMapName)`
  color: var(--theme-on-surface-variant);
  text-shadow: none;
`

/** A game's result at the end of its row: who won it (and lost it), or why nobody did. */
const SeriesResult = styled.div`
  flex: 0 1 auto;
  min-width: 0;

  display: flex;
  align-items: center;
  gap: 8px;
`

/** One player or side of a game: its result chip, then its name. */
const SeriesResultGroup = styled.span`
  min-width: 0;
  flex: 0 1 auto;

  display: inline-flex;
  align-items: center;
`

function resultNameStyle(result: 'win' | 'loss' | undefined) {
  switch (result) {
    case 'win':
      return 'font-weight: 600; color: var(--theme-on-surface);'
    case 'loss':
      return 'color: rgb(from var(--theme-on-surface) r g b / 0.64);'
    default:
      return ''
  }
}

/** A name beside its result chip. It ellipsizes before the chip or its neighbours do. */
const SeriesResultName = styled(EllipsizedText)<{ $result?: 'win' | 'loss' }>`
  ${bodyMedium};
  flex: 0 1 auto;
  min-width: 0;
  max-width: 120px;
  ${props => resultNameStyle(props.$result)}
`

const SeriesResultNote = styled.span`
  ${labelMedium};
  ${singleLine};
  min-width: 0;
  color: var(--theme-on-surface-variant);
`

const SeriesActions = styled.div`
  flex-shrink: 0;

  display: flex;
  align-items: center;
`

const QuietIconButton = styled(CompactIconButton)`
  color: var(--theme-on-surface-variant);

  &:hover,
  &:focus-visible {
    color: var(--theme-on-surface);
  }
`

/**
 * A best-of series in the full list of the lobby's games, standing for all of its games: a
 * miniature of its results page's header that opens the series' full results.
 */
const BestOfListButton = styled.button`
  ${buttonReset};
  position: relative;
  overflow: hidden;
  isolation: isolate;
  width: 100%;
  padding: 10px 12px 12px;

  border: 1px solid var(--theme-outline-variant);
  border-radius: 8px;
  background-color: var(--theme-container-low);
  text-align: left;

  &:hover,
  &:focus-visible {
    border-color: rgb(from var(--theme-on-surface) r g b / 0.32);
  }
`

/** The card's content, positioned so it sits above the map behind it. */
const BestOfListBody = styled.div`
  position: relative;

  display: flex;
  flex-direction: column;
  gap: 8px;
`

const BestOfListTopRow = styled.div`
  min-width: 0;

  display: flex;
  align-items: center;
  gap: 8px;
`

const BestOfListTitle = styled(EllipsizedText)`
  ${labelSmall};
  flex: 1 1 auto;
  min-width: 0;

  color: var(--theme-on-surface-variant);
  text-transform: uppercase;
  letter-spacing: 0.08em;
`

const BestOfListChevron = styled(MaterialIcon)`
  flex-shrink: 0;
  margin-inline: -2px -4px;
  color: var(--theme-on-surface-variant);
`

/** The two sides around the score, with each side's pips under its name. */
const BestOfListMatchup = styled.div<{ $hasPips: boolean }>`
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
  grid-template-areas: ${props =>
    props.$hasPips ? `'side1 score side2' 'pips1 score pips2'` : `'side1 score side2'`};
  align-items: center;
  column-gap: 8px;
`

const BestOfListSide = styled.div<{ $half: 'start' | 'end' }>`
  grid-area: ${props => (props.$half === 'start' ? 'side1' : 'side2')};
  min-width: 0;

  display: flex;
  align-items: center;
  justify-content: ${props => (props.$half === 'start' ? 'flex-end' : 'flex-start')};
  gap: 6px;
`

const BestOfListSideLabel = styled(EllipsizedText)<{ $lost: boolean }>`
  ${labelLarge};
  font-weight: 600;
  flex: 0 1 auto;
  min-width: 0;
  ${props => (props.$lost ? 'color: rgb(from var(--theme-on-surface) r g b / 0.64);' : '')}
`

const BestOfListScore = styled(SeriesScore)`
  ${headlineMedium};
  grid-area: score;
  gap: 6px;
`

const BestOfListPips = styled(SeriesPips)<{ $half: 'start' | 'end' }>`
  grid-area: ${props => (props.$half === 'start' ? 'pips1' : 'pips2')};
  margin-top: 6px;
  justify-self: ${props => (props.$half === 'start' ? 'end' : 'start')};
`

/**
 * Names whoever won a finished game, or `undefined` when there is nobody to name: the winning side
 * in the lobby's own team labels, or the winning player in a game played as a single side, where no
 * team took anything.
 *
 * A lobby's earlier games can name people who have since left it, whom nothing else in the room has
 * any reason to have loaded, so the winner's name is fetched on demand.
 */
function useWinnerLabel(winner: LobbySeriesWinner | undefined): string | undefined {
  const { t } = useTranslation()
  const dispatch = useAppDispatch()
  const winnerUserId = winner?.kind === 'player' ? winner.userId : undefined
  const winnerName = useAppSelector(s =>
    winnerUserId !== undefined ? s.users.byId.get(winnerUserId)?.name : undefined,
  )

  useEffect(() => {
    if (winnerUserId !== undefined) {
      dispatch(getBatchUserInfo(winnerUserId))
    }
  }, [dispatch, winnerUserId])

  if (winner === undefined) {
    return undefined
  }
  return winner.kind === 'team' ? lobbyTeamLabel(winner, t) : (winnerName ?? '…')
}

/** An empty side, shared so it reads the same on every render. */
const NO_PLAYERS: ReadonlyArray<SbUserId> = Object.freeze([])

/** How a finished game turned out, as the room's timeline and full list of games tell it. */
type GameOutcome =
  | { kind: 'won'; winnerLabel: string }
  /** Played in a best-of series without counting towards it. */
  | { kind: 'notCounted' }
  | { kind: 'noWinner' }
  | { kind: 'pending' }

/**
 * Works out how a finished game turned out. A game of a best-of series reads the way the series
 * counted it, naming the side that won it as the side stands now; any other game names its winner
 * the way the lobby labels it.
 */
function useGameOutcome(
  game: LobbySeriesGameJson,
  bestOf: LobbyBestOfJson | undefined,
  bestOfGame: LobbyBestOfLaunchedGameJson | undefined,
): GameOutcome {
  const isWon = bestOf && bestOfGame?.status === 'won'
  const winningSide = isWon ? bestOf.sides[bestOfGame.winner] : NO_PLAYERS
  const sideLabel = useBestOfSideLabel(
    winningSide,
    isWon ? getBestOfSideName(bestOf, bestOfGame.winner) : undefined,
  )
  const winnerLabel = useWinnerLabel(bestOfGame ? undefined : findSeriesGameWinner(game))

  if (bestOfGame) {
    switch (bestOfGame.status) {
      case 'won':
        return { kind: 'won', winnerLabel: sideLabel }
      case 'noWinner':
      case 'notCounted':
        return { kind: 'notCounted' }
      case 'pending':
        return { kind: 'pending' }
      default:
        return assertUnreachable(bestOfGame)
    }
  }

  if (winnerLabel !== undefined) {
    return { kind: 'won', winnerLabel }
  }
  return game.result ? { kind: 'noWinner' } : { kind: 'pending' }
}

/**
 * Stops a game of the running best-of series that is still waiting for its result from counting,
 * so the series can go on without it.
 */
function DiscardGameButton({ onDiscard }: { onDiscard: () => void }) {
  const { t } = useTranslation()
  return (
    <CompactIconButton
      icon={<MaterialIcon icon='block' size={18} />}
      ariaLabel={t('lobbies.room.bestOf.discardGame', "Don't count this game")}
      onClick={onDiscard}
    />
  )
}

/**
 * One finished game the lobby played outside any best-of series, as the full list of its games
 * shows it: what was played, who took it, and how to revisit it.
 */
function SeriesGameRow({
  game,
  gameNumber,
  onWatchReplay,
  onViewGameSummary,
}: {
  game: LobbySeriesGameJson
  gameNumber: number
  onWatchReplay: (gameId: string) => void
  onViewGameSummary: (gameId: string) => void
}) {
  const { t } = useTranslation()
  const dispatch = useAppDispatch()
  const map = useAppSelector(s => s.maps.byId.get(game.mapId))

  // A lobby's earlier games can be on maps it has since moved off of, which nothing else here has
  // any reason to have loaded.
  useEffect(() => {
    dispatch(batchGetMapInfo(game.mapId))
  }, [dispatch, game.mapId])

  const outcome = useGameOutcome(game, undefined, undefined)
  const oneAgainstOne = getOneAgainstOneResult(game)
  const [winnerName, loserName] = useUserNames(
    oneAgainstOne ? [oneAgainstOne.winner, oneAgainstOne.loser] : NO_PLAYERS,
  )

  let result: React.ReactNode
  if (oneAgainstOne) {
    result = (
      <>
        <SeriesResultGroup>
          <PlayerResultMarker result='win' />
          <SeriesResultName text={winnerName} $result='win' />
        </SeriesResultGroup>
        <SeriesResultGroup>
          <PlayerResultMarker result='loss' />
          <SeriesResultName text={loserName} $result='loss' />
        </SeriesResultGroup>
      </>
    )
  } else if (outcome.kind === 'won') {
    result = (
      <SeriesResultGroup>
        <PlayerResultMarker result='win' />
        <SeriesResultName text={outcome.winnerLabel} $result='win' />
      </SeriesResultGroup>
    )
  } else {
    result = (
      <SeriesResultNote>
        {outcome.kind === 'pending'
          ? t('lobbies.room.series.waitingForResults', 'Waiting for results')
          : t('lobbies.room.series.noRecordedWinner', 'No recorded winner')}
      </SeriesResultNote>
    )
  }

  return (
    <SeriesRow data-testid='series-game-row'>
      {map ? <SeriesRowBand map={map} fade='end' /> : null}
      <SeriesGameNumber>
        {t('lobbies.room.series.gameNumberShort', 'G{{number}}', { number: gameNumber })}
      </SeriesGameNumber>
      <SeriesMapName text={map?.name ?? t('lobbies.room.series.unknownMap', 'unknown map')} />
      <SeriesResult data-testid='series-game-result'>{result}</SeriesResult>
      <SeriesActions>
        <Tooltip text={t('lobbies.room.series.watchReplay', 'Watch replay')} tabIndex={-1}>
          <QuietIconButton
            icon={<MaterialIcon icon='play_arrow' size={18} />}
            ariaLabel={t('lobbies.room.series.watchReplay', 'Watch replay')}
            onClick={() => onWatchReplay(game.gameId)}
          />
        </Tooltip>
        <Tooltip text={t('lobbies.room.series.fullSummary', 'Full summary')} tabIndex={-1}>
          <QuietIconButton
            icon={<MaterialIcon icon='summarize' size={18} />}
            ariaLabel={t('lobbies.room.series.fullSummary', 'Full summary')}
            onClick={() => onViewGameSummary(game.gameId)}
          />
        </Tooltip>
      </SeriesActions>
    </SeriesRow>
  )
}

/**
 * A best-of series in the full list of the lobby's games: its format and state over who plays it
 * and the score, on the map of its latest game. Its games are listed on its full results page,
 * which it opens.
 */
function BestOfListRow({
  bestOf,
  games,
  playingGameId,
  onOpenResults,
}: {
  bestOf: LobbyBestOfJson
  /** The lobby's finished games, which the series' maps are looked up in. */
  games: ReadonlyArray<LobbySeriesGameJson>
  playingGameId: string | undefined
  onOpenResults: () => void
}) {
  const { t } = useTranslation()
  const dispatch = useAppDispatch()
  const labels = [
    useBestOfSideLabel(bestOf.sides[0], getBestOfSideName(bestOf, 0)),
    useBestOfSideLabel(bestOf.sides[1], getBestOfSideName(bestOf, 1)),
  ]
  const score = getBestOfScore(bestOf)
  const winsNeeded = getSeriesPipCount(bestOf)

  const featuredMapId = getFeaturedSeriesMapId(getSeriesResultRows(bestOf, games, playingGameId))
  const featuredMap = useAppSelector(s =>
    featuredMapId ? s.maps.byId.get(featuredMapId) : undefined,
  )
  useEffect(() => {
    if (featuredMapId) {
      dispatch(batchGetMapInfo(featuredMapId))
    }
  }, [dispatch, featuredMapId])

  // Kept in reading order, side 1 then the score then side 2, whatever the grid does with them.
  const sides = ([0, 1] as const).map(side => {
    const result = getBestOfSideResult(bestOf, side)
    return (
      <BestOfListSide key={side} $half={side === 0 ? 'start' : 'end'}>
        {side === 1 && result ? <PlayerResultMarker result={result} /> : null}
        <BestOfListSideLabel text={labels[side]} $lost={result === 'loss'} />
        {side === 0 && result ? <PlayerResultMarker result={result} /> : null}
      </BestOfListSide>
    )
  })

  return (
    <BestOfListButton type='button' onClick={onOpenResults} data-testid='series-best-of-row'>
      {featuredMap ? <SeriesBackdrop map={featuredMap} scrim='card' /> : null}
      <BestOfListBody>
        <BestOfListTopRow>
          <BestOfListTitle text={timelineBestOfLabel(bestOf, t)} />
          <BestOfListChevron icon='chevron_right' size={18} />
        </BestOfListTopRow>
        <BestOfListMatchup $hasPips={winsNeeded !== undefined}>
          {sides[0]}
          <BestOfListScore score={score} />
          {sides[1]}
          {winsNeeded !== undefined
            ? ([0, 1] as const).map(side => (
                <BestOfListPips
                  key={side}
                  $half={side === 0 ? 'start' : 'end'}
                  side={side}
                  wins={score[side]}
                  winsNeeded={winsNeeded}
                  pipWidth={12}
                  pipHeight={3}
                  gap={3}
                />
              ))
            : null}
        </BestOfListMatchup>
      </BestOfListBody>
    </BestOfListButton>
  )
}

/**
 * One tile in the session's games timeline: a finished game's number, length, and who took it,
 * opening a small menu to watch its replay or read its full summary.
 */
function GameTile({
  game,
  gameNumber,
  bestOf,
  bestOfGame,
  onDiscard,
  onWatchReplay,
  onViewGameSummary,
}: {
  game: LobbySeriesGameJson
  gameNumber: number
  bestOf?: LobbyBestOfJson
  bestOfGame?: LobbyBestOfLaunchedGameJson
  /** Stops the game counting towards its best-of series, when the viewer can. */
  onDiscard?: () => void
  onWatchReplay: (gameId: string) => void
  onViewGameSummary: (gameId: string) => void
}) {
  const { t } = useTranslation()
  const { anchorRef, anchorX, anchorY, isOpen, openMenu, closeMenu } =
    useAnchoredMenu<HTMLButtonElement>('left', 'bottom')

  const outcome = useGameOutcome(game, bestOf, bestOfGame)
  let outcomeNote: string | undefined
  if (outcome.kind === 'notCounted') {
    outcomeNote = t('lobbies.room.bestOf.notCounted', 'Not counted')
  } else if (outcome.kind === 'noWinner') {
    outcomeNote = t('lobbies.room.series.tileNoWinner', 'No winner')
  } else if (outcome.kind === 'pending') {
    outcomeNote = t('lobbies.room.series.tilePending', 'Pending')
  }

  return (
    <GameTileFrame>
      <GameTileButton
        ref={anchorRef}
        type='button'
        aria-haspopup='menu'
        aria-expanded={isOpen}
        $hasAction={!!onDiscard}
        onClick={openMenu}>
        <GameTileTopRow>
          <GameTileNumber>
            {t('lobbies.room.series.gameNumberShort', 'G{{number}}', { number: gameNumber })}
          </GameTileNumber>
          {game.result && !onDiscard ? (
            <GameTileDuration>{getGameDurationString(game.result.durationMs)}</GameTileDuration>
          ) : null}
        </GameTileTopRow>
        <GameTileBottomRow>
          {outcome.kind === 'won' ? (
            <>
              <PlayerResultMarker result='win' />
              <GameTileWinner>{outcome.winnerLabel}</GameTileWinner>
            </>
          ) : (
            <GameTileUnresolved>{outcomeNote}</GameTileUnresolved>
          )}
        </GameTileBottomRow>
      </GameTileButton>
      {onDiscard ? (
        <GameTileAction
          text={t('lobbies.room.bestOf.discardGame', "Don't count this game")}
          tabIndex={-1}>
          <DiscardGameButton onDiscard={onDiscard} />
        </GameTileAction>
      ) : null}
      <Popover
        open={isOpen}
        onDismiss={closeMenu}
        anchorX={anchorX ?? 0}
        anchorY={anchorY ?? 0}
        originX='left'
        originY='top'>
        <MenuList dense>
          <MenuItem
            dense
            text={t('lobbies.room.series.watchReplay', 'Watch replay')}
            onClick={() => {
              onWatchReplay(game.gameId)
              closeMenu()
            }}
          />
          <MenuItem
            dense
            text={t('lobbies.room.series.fullSummary', 'Full summary')}
            onClick={() => {
              onViewGameSummary(game.gameId)
              closeMenu()
            }}
          />
        </MenuList>
      </Popover>
    </GameTileFrame>
  )
}

/** A map the lobby has queued up for a game after its next one, as listed in the series popover. */
function QueuedMapRow({ map, gameNumber }: { map: MapInfo; gameNumber: number }) {
  const { t } = useTranslation()

  return (
    <QueuedMapListRow data-testid='series-queued-row'>
      <SeriesGameNumber>
        {t('lobbies.room.series.gameNumberShort', 'G{{number}}', { number: gameNumber })}
      </SeriesGameNumber>
      <QueuedMapName text={map.name} />
    </QueuedMapListRow>
  )
}

/**
 * The timeline's trailing slot: the game the lobby is headed into. It counts down once the host has
 * started one, follows the load as the game launches, and stands in for the game while it runs,
 * becoming a preview of the next one again as soon as the lobby regroups.
 */
function NextGameSlot({ nextGameNumber }: { nextGameNumber: number }) {
  const { t } = useTranslation()
  const lifecycle = useLobbyLifecycle()
  const countdownTimer = useAppSelector(s => s.lobby.loadingState.countdownTimer)
  const gameLabel = t('lobbies.room.series.gameNumber', 'Game {{number}}', {
    number: nextGameNumber,
  })

  switch (lifecycle) {
    case 'countingDown':
      return (
        <NextSlotRoot $state='countdown'>
          <NextSlotLabel>{t('lobbies.room.series.starting', 'Starting')}</NextSlotLabel>
          <NextSlotNumeral>{countdownTimer}</NextSlotNumeral>
        </NextSlotRoot>
      )
    case 'loading':
      return (
        <NextSlotRoot $state='loading'>
          <NextSlotLabel>{t('lobbies.room.series.starting', 'Starting')}</NextSlotLabel>
          <NextSlotValue>{gameLabel}</NextSlotValue>
        </NextSlotRoot>
      )
    case 'inGame':
      return (
        <NextSlotRoot $state='playing'>
          <NextSlotLabel>{t('lobbies.room.series.playing', 'Playing')}</NextSlotLabel>
          <NextSlotValue>{gameLabel}</NextSlotValue>
        </NextSlotRoot>
      )
    case 'gathering':
      return (
        <NextSlotRoot $state='idle'>
          <NextSlotLabel>{t('lobbies.room.series.next', 'Next')}</NextSlotLabel>
          <NextSlotValue>{gameLabel}</NextSlotValue>
        </NextSlotRoot>
      )
    default:
      return assertUnreachable(lifecycle)
  }
}

/** Labels the timeline for a best-of series, adding how it ended once it's over. */
function timelineBestOfLabel(bestOf: LobbyBestOfJson, t: TFunction): string {
  const label = bestOfLabel(bestOf, t)
  switch (bestOf.outcome?.kind) {
    case undefined:
      return label
    case 'won':
      return t('lobbies.room.bestOf.labelFinal', {
        defaultValue: '{{label}} · Final',
        label,
      })
    case 'drawn':
      return t('lobbies.room.bestOf.labelDrawn', {
        defaultValue: '{{label}} · Drawn',
        label,
      })
    case 'unfinished':
      return t('lobbies.room.bestOf.labelEndedEarly', {
        defaultValue: '{{label}} · Ended early',
        label,
      })
    default:
      return assertUnreachable(bestOf.outcome)
  }
}

/** A label for the way a lobby's seats are split up, e.g. "3 vs 5" or "3 teams". */
function gameSubTypeLabel(lobby: Lobby, t: TFunction): string {
  if (lobby.gameType === GameType.TopVsBottom) {
    return t('lobbies.createLobby.gameSubTypeOptionTvB', {
      defaultValue: '{{topSlots}} vs {{bottomSlots}}',
      topSlots: lobby.gameSubType,
      bottomSlots: slotCount(lobby) - lobby.gameSubType,
    })
  }

  return t('lobbies.createLobby.gameSubTypeOption', {
    defaultValue: '{{numTeams}} teams',
    numTeams: lobby.gameSubType,
  })
}

/**
 * The lobby room's map banner: a full-bleed, theme-tinted crop of the map sits behind a
 * thumbnail card, the lobby's key facts, and the host's seating tools, giving the room a sense of
 * place. Below that runs a horizontal timeline of the lobby's games so far, ending in a slot for the
 * game it is headed into, which follows that game from the countdown through to its finish.
 *
 * While a best-of series is up (see `getDisplayedBestOf`), the timeline is that series instead: its
 * score, and only its games, numbered the way it counts them.
 */
export function RoomMapBanner({
  viewerId,
  onArrangeTeams,
  onOpenSeriesSetup,
  onOpenSeriesResults,
  focusSeriesTool = false,
  onEndBestOf,
  onDiscardBestOfGame,
  onWatchReplay,
  onViewGameSummary,
}: {
  viewerId: SbUserId
  onArrangeTeams: (arrangement: TeamArrangement) => void
  /** Opens the page that starts a series, or edits the running one. */
  onOpenSeriesSetup: () => void
  /** Opens the page with the full results of the series with the given id. */
  onOpenSeriesResults: (bestOfId: string) => void
  /**
   * Whether the button that opens the series page takes focus as the banner mounts, for when the
   * host comes back to the room from that page.
   */
  focusSeriesTool?: boolean
  onEndBestOf: () => void
  onDiscardBestOfGame: (gameId: string) => void
  onWatchReplay: (gameId: string) => void
  onViewGameSummary: (gameId: string) => void
}) {
  const { t } = useTranslation()
  const dispatch = useAppDispatch()
  const lobby = useAppSelector(s => s.lobby.info)
  const map = lobby.map!
  const series = useAppSelector(s => s.lobby.series)
  const playingGameId = useAppSelector(s => s.lobby.runState?.gameId)
  const bestOfs = useAppSelector(s => s.lobby.bestOfs)
  const shuffleCount = useAppSelector(s => s.lobby.shuffleCount)
  const lifecycle = useLobbyLifecycle()

  const runningBestOf = getRunningBestOf(bestOfs)
  const displayedBestOf = getDisplayedBestOf(bestOfs, series, lifecycle !== 'gathering')

  const isHost = lobby.host.userId === viewerId
  const playerTeams = lobby.teams.filter(team => !team.isObserver)
  // Trading two teams' occupants only means anything between two equally sized sides, and a UMS
  // lobby's teams are the map's own forces, which cannot trade places at all. Shuffling needs teams
  // to deal between, and in game types where a computer takes a whole team rather than a seat of
  // its own, there is no seat to deal it into.
  const canSwap =
    !isUms(lobby.gameType) &&
    playerTeams.length === 2 &&
    playerTeams[0].slots.length === playerTeams[1].slots.length
  const canShuffle = playerTeams.length >= 2
  const shuffleBlockedByComputers =
    hasControlledOpens(lobby.gameType) &&
    getLobbySlots(lobby).some(slot => slot.type === SlotType.Computer)
  // Only a gathering lobby's layout can be rearranged, or its series started, changed or ended; from
  // the countdown until the game ends, its seats are what the game was configured with.
  const showHostTools = isHost && lifecycle === 'gathering'

  const mapStats: Array<[label: string, value: React.ReactNode, labelInfo?: React.ReactNode]> = [
    [t('lobbies.room.banner.statMode', 'Mode'), gameTypeToLabel(lobby.gameType, t)],
  ]
  if (isTeamType(lobby.gameType)) {
    mapStats.push([t('lobbies.lobby.gameSubType', 'Teams'), gameSubTypeLabel(lobby, t)])
  }
  mapStats.push(
    [t('lobbies.room.banner.statSize', 'Size'), `${map.mapData.width}×${map.mapData.height}`],
    [t('lobbies.room.banner.statTileset', 'Tileset'), tilesetToName(map.mapData.tileset, t)],
    [
      t('lobbies.lobby.unitLimit', 'Unit limit'),
      lobby.useLegacyLimits
        ? t('lobbies.lobby.unitLimitLegacy', 'Legacy')
        : t('lobbies.lobby.unitLimitExtended', 'Extended'),
    ],
  )
  if (hasLockedAlliances(lobby)) {
    mapStats.push([
      t('lobbies.room.banner.statAlliances', 'Alliances'),
      t('lobbies.room.banner.alliancesLocked', 'Locked'),
    ])
  }
  if (!lobby.starcraftCompatibleReplays) {
    mapStats.push([
      t('lobbies.room.banner.statWarpField', 'Warp Field'),
      t('lobbies.room.banner.warpFieldActive', 'Active'),
      <WarpFieldDescriptionInfo key='info' size={12} />,
    ])
  }
  mapStats.push([
    t('lobbies.summary.slotsLabel', 'Slots'),
    isUms(lobby.gameType) ? map.mapData.umsSlots : map.mapData.slots,
  ])

  const mapQueue = lobby.mapQueue
  // While a series runs, every game the lobby launches is one of its games, so the games still to
  // come are numbered the way it counts them.
  const nextGameNumber = runningBestOf
    ? getBestOfGameNumber(runningBestOf, runningBestOf.games.length)
    : series.length + 1
  // An ended series stays up for the games it was, but the games to come aren't part of it.
  const showUpcoming = !displayedBestOf || !displayedBestOf.outcome

  const timelineGames: NumberedSeriesGame[] = displayedBestOf
    ? getBestOfSeriesGames(displayedBestOf, series)
    : series.map((game, i) => ({ game, gameNumber: i + 1 }))
  const sessionEntries = groupSessionGames(series, bestOfs)
  // The lobby's standings only mean something for games no series counted its own way.
  const showStandings = series.length > 0 && !sessionEntries.some(entry => entry.kind === 'bestOf')
  // A list holding nothing but the series the timeline already shows would add nothing to its full
  // results, which the timeline opens directly.
  const showAllGames =
    mapQueue.length > 0 ||
    sessionEntries.some(entry => entry.kind !== 'bestOf' || entry.bestOf.id !== displayedBestOf?.id)

  const [timelineRef, timelineSize] = useObservedDimensions<HTMLDivElement>()
  const recentGameLimit = getRecentGameLimit({
    stripWidth: timelineSize?.width ?? 0,
    hasScoreTile: !!displayedBestOf,
    hasNextGame: showUpcoming,
    hasQueuedMaps: showUpcoming && mapQueue.length > 0,
  })
  const recentStartIndex = Math.max(0, timelineGames.length - recentGameLimit)
  const recentGames = timelineGames.slice(recentStartIndex)

  // Only the host can stop a game counting, and only while the lobby is gathering for its next one.
  const canDiscard = isHost && lifecycle === 'gathering'
  const discardHandlerFor = (bestOfGame: LobbyBestOfLaunchedGameJson | undefined) =>
    canDiscard && bestOfGame?.status === 'pending'
      ? () => onDiscardBestOfGame(bestOfGame.gameId)
      : undefined

  const seriesToolRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (focusSeriesTool) {
      seriesToolRef.current?.focus()
    }
  }, [focusSeriesTool])

  const openEndBestOfDialog = () => {
    dispatch(openDialog({ type: DialogType.LobbyEndBestOf, initData: { onConfirm: onEndBestOf } }))
  }

  const {
    anchorRef: allGamesAnchorRef,
    anchorX: allGamesAnchorX,
    anchorY: allGamesAnchorY,
    isOpen: allGamesOpen,
    openMenu: openAllGames,
    closeMenu: closeAllGames,
  } = useAnchoredMenu<HTMLButtonElement>('right', 'bottom')

  let shuffleTool: React.ReactNode = null
  if (canShuffle) {
    const shuffleButton = (
      <HostToolButton
        label={t('lobbies.room.banner.shuffle', 'Shuffle')}
        iconStart={<MaterialIcon icon='shuffle' size={18} />}
        disabled={shuffleBlockedByComputers}
        onClick={() => onArrangeTeams(TeamArrangement.Shuffle)}
      />
    )
    shuffleTool = shuffleBlockedByComputers ? (
      <Tooltip
        text={t(
          'lobbies.room.banner.shuffleBlockedByComputers',
          'Remove the computers to shuffle',
        )}>
        {shuffleButton}
      </Tooltip>
    ) : (
      shuffleButton
    )
  }

  return (
    <BannerRoot>
      <Backdrop>
        {/* Decorative: the map is named and shown for real in the thumbnail card alongside it. */}
        <MapInfoImage map={map} size={512} altText='' />
      </Backdrop>
      <TintLayer />
      <Scrim />
      <Content>
        <ThumbnailCard $aspectRatio={map.mapData.width / map.mapData.height}>
          <ReduxMapThumbnail
            mapId={map.id}
            size={512}
            showInfoLayer={true}
            hasMapPoolChips={true}
          />
        </ThumbnailCard>
        <InfoColumn>
          <StatsRow>
            {mapStats.map(([label, value, labelInfo], i) => (
              <React.Fragment key={label}>
                {i > 0 ? <StatDivider /> : null}
                <StatBlock>
                  <StatLabelRow>
                    <StatLabel>{label}</StatLabel>
                    {labelInfo}
                  </StatLabelRow>
                  <StatValue>{value}</StatValue>
                </StatBlock>
              </React.Fragment>
            ))}
          </StatsRow>
          {showHostTools ? (
            <HostTools>
              {canSwap ? (
                <HostToolButton
                  label={t('lobbies.room.banner.swapTeams', 'Swap teams')}
                  iconStart={<MaterialIcon icon='swap_horiz' size={18} />}
                  onClick={() => onArrangeTeams(TeamArrangement.Swap)}
                />
              ) : null}
              {shuffleTool}
              {canShuffle && shuffleCount > 0 ? (
                <ShuffleCount>
                  {t('lobbies.room.banner.shuffleCount', {
                    defaultValue: 'Shuffled {{count}} times',
                    defaultValue_one: 'Shuffled {{count}} time',
                    count: shuffleCount,
                  })}
                </ShuffleCount>
              ) : null}
              {runningBestOf ? (
                <>
                  <HostToolButton
                    ref={seriesToolRef}
                    label={t('lobbies.room.banner.editSeries', 'Edit series')}
                    iconStart={<MaterialIcon icon='edit' size={18} />}
                    onClick={onOpenSeriesSetup}
                    testName='edit-series-button'
                  />
                  <HostToolButton
                    label={t('lobbies.room.banner.endSeries', 'End series')}
                    iconStart={<MaterialIcon icon='stop' size={18} />}
                    onClick={openEndBestOfDialog}
                    testName='banner-end-series-button'
                  />
                </>
              ) : (
                <HostToolButton
                  ref={seriesToolRef}
                  label={t('lobbies.room.banner.startSeries', 'Start series')}
                  iconStart={<MaterialIcon icon='add' size={18} />}
                  onClick={onOpenSeriesSetup}
                  testName='start-series-button'
                />
              )}
            </HostTools>
          ) : null}
          <TimelineSection>
            <TimelineLabelRow>
              <TimelineLabel
                text={
                  displayedBestOf
                    ? timelineBestOfLabel(displayedBestOf, t)
                    : t('lobbies.room.series.gamesLabel', 'Games')
                }
              />
              <TimelineSpacer />
              {displayedBestOf ? (
                <TimelineTextButton
                  type='button'
                  onClick={() => onOpenSeriesResults(displayedBestOf.id)}
                  data-testid='timeline-full-results-button'>
                  <span>{t('lobbies.room.bestOf.fullResults', 'Full results')}</span>
                  <MaterialIcon icon='chevron_right' size={16} />
                </TimelineTextButton>
              ) : null}
              {showAllGames ? (
                <TimelineTextButton
                  ref={allGamesAnchorRef}
                  type='button'
                  aria-haspopup='dialog'
                  aria-expanded={allGamesOpen}
                  onClick={openAllGames}>
                  <span>{t('lobbies.room.series.allGames', 'All games')}</span>
                  <MaterialIcon icon='expand_more' size={16} />
                </TimelineTextButton>
              ) : null}
            </TimelineLabelRow>
            <TimelineStrip ref={timelineRef}>
              {displayedBestOf ? (
                <BestOfScoreTile
                  bestOf={displayedBestOf}
                  onOpenResults={() => onOpenSeriesResults(displayedBestOf.id)}
                />
              ) : null}
              {recentStartIndex > 0 ? (
                <OverflowChipTooltip
                  text={t('lobbies.room.series.earlierGames', 'Earlier games')}
                  tabIndex={-1}>
                  {/* A series' earlier games are on its full results page, not in the list. */}
                  <OverflowChip
                    type='button'
                    aria-haspopup={displayedBestOf ? undefined : 'dialog'}
                    aria-expanded={displayedBestOf ? undefined : allGamesOpen}
                    onClick={
                      displayedBestOf ? () => onOpenSeriesResults(displayedBestOf.id) : openAllGames
                    }
                    data-testid='timeline-overflow-chip'>
                    +{recentStartIndex}
                  </OverflowChip>
                </OverflowChipTooltip>
              ) : null}
              {recentGames.map(({ game, gameNumber, bestOfGame }) => (
                <GameTile
                  key={game.gameId}
                  game={game}
                  gameNumber={gameNumber}
                  bestOf={displayedBestOf}
                  bestOfGame={bestOfGame}
                  onDiscard={discardHandlerFor(bestOfGame)}
                  onWatchReplay={onWatchReplay}
                  onViewGameSummary={onViewGameSummary}
                />
              ))}
              {showUpcoming ? <NextGameSlot nextGameNumber={nextGameNumber} /> : null}
              {showUpcoming && mapQueue.length > 0 ? (
                <QueuedMapsTile
                  type='button'
                  aria-haspopup='dialog'
                  aria-expanded={allGamesOpen}
                  onClick={openAllGames}>
                  <QueuedMapsLabel>
                    {mapQueue.length > 1
                      ? t('lobbies.room.series.queuedThenMore', {
                          defaultValue: 'Then · +{{count}} more',
                          count: mapQueue.length - 1,
                        })
                      : t('lobbies.room.series.queuedThen', 'Then')}
                  </QueuedMapsLabel>
                  <QueuedMapsName title={mapQueue[0].name}>{mapQueue[0].name}</QueuedMapsName>
                </QueuedMapsTile>
              ) : null}
            </TimelineStrip>
            <Popover
              open={allGamesOpen}
              onDismiss={closeAllGames}
              anchorX={allGamesAnchorX ?? 0}
              anchorY={allGamesAnchorY ?? 0}
              originX='right'
              originY='top'>
              <SeriesList>
                {showStandings ? (
                  <SeriesSection>
                    <PopoverSectionLabel>
                      {t('lobbies.room.series.standings', 'Standings')}
                    </PopoverSectionLabel>
                    <LobbyScoreboard />
                  </SeriesSection>
                ) : null}
                {sessionEntries.length > 0 ? (
                  <SeriesSection>
                    <PopoverSectionLabel>
                      {t('lobbies.room.series.gamesLabel', 'Games')}
                    </PopoverSectionLabel>
                    <SeriesRows>
                      {sessionEntries.map(entry => {
                        switch (entry.kind) {
                          case 'bestOf':
                            return (
                              <BestOfListRow
                                key={entry.key}
                                bestOf={entry.bestOf}
                                games={series}
                                playingGameId={playingGameId}
                                onOpenResults={() => {
                                  closeAllGames()
                                  onOpenSeriesResults(entry.bestOf.id)
                                }}
                              />
                            )
                          case 'game':
                            return (
                              <SeriesGameRow
                                key={entry.key}
                                game={entry.game}
                                gameNumber={entry.gameNumber}
                                onWatchReplay={onWatchReplay}
                                onViewGameSummary={onViewGameSummary}
                              />
                            )
                          default:
                            return assertUnreachable(entry)
                        }
                      })}
                    </SeriesRows>
                  </SeriesSection>
                ) : null}
                {mapQueue.length > 0 ? (
                  <SeriesSection>
                    <PopoverSectionLabel>
                      {t('lobbies.room.series.upNext', 'Up next')}
                    </PopoverSectionLabel>
                    <SeriesRows>
                      {mapQueue.map((map, index) => (
                        <QueuedMapRow
                          key={index}
                          map={map}
                          gameNumber={nextGameNumber + 1 + index}
                        />
                      ))}
                    </SeriesRows>
                  </SeriesSection>
                ) : null}
              </SeriesList>
            </Popover>
          </TimelineSection>
        </InfoColumn>
      </Content>
    </BannerRoot>
  )
}
