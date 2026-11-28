import { TFunction } from 'i18next'
import { useReducedMotion } from 'motion/react'
import * as m from 'motion/react-m'
import { useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import styled, { css } from 'styled-components'
import { getGameDurationString } from '../../../common/games/games'
import {
  getResultLabel,
  getResultShortLabel,
  ReconciledResult,
} from '../../../common/games/results'
import {
  BestOfSideIndex,
  getBestOfScore,
  getBestOfSideName,
  getBestOfWinsNeeded,
  LobbyBestOfJson,
} from '../../../common/lobbies/lobby-best-of'
import { LobbySeriesGameJson } from '../../../common/lobbies/lobby-network'
import { SbUserId } from '../../../common/users/sb-user-id'
import { PlayerResultChip } from '../../games/result-chip'
import { MaterialIcon } from '../../icons/material/material-icon'
import { batchGetMapInfo } from '../../maps/action-creators'
import { MapInfoImage } from '../../maps/map-image'
import { IconButton } from '../../material/button'
import { EllipsizedText } from '../../material/ellipsized-text'
import { Tooltip } from '../../material/tooltip'
import { useAppDispatch, useAppSelector } from '../../redux-hooks'
import {
  bodyLarge,
  bodyMedium,
  bodySmall,
  headlineLarge,
  headlineMedium,
  labelLarge,
  labelMedium,
  labelSmall,
  titleMedium,
  titleSmall,
} from '../../styles/typography'
import { RaceIcon } from '../race-icon'
import { getBestOfSideResult } from './best-of-display'
import {
  bestOfFormatLabel,
  bestOfStateLabel,
  useBestOfSideLabel,
  useUserNames,
} from './best-of-parts'
import {
  getSeriesResultRows,
  getSeriesResultStrip,
  getSeriesRosters,
  SeriesMemberRecord,
  SeriesMemberResult,
  SeriesResultsPlayer,
  SeriesResultsRow,
} from './series-results-model'
import { SeriesScore } from './series-score'

/** Below this width the score card tightens up, and a member's results can wrap. */
const CARD_COMPACT_BELOW_PX = 440
/** Below this width the score card lists each member's results under their name. */
const ROSTER_STACKS_BELOW_PX = 560
/** The narrowest a result chip is. */
const CHIP_WIDTH_PX = 20
/** Below this width a game row gives up the spacer that keeps its centre cell on the page's axis. */
const GAME_ROW_COMPACT_BELOW_PX = 720

/** The most wins a side can need for its progress to still be drawn as one pip per win. */
const MAX_PIPS = 7

/** Which way a half of the sheet runs: side 1's half hugs the centre from the left, side 2's from the right. */
type Half = 'start' | 'end'

const halfOf = (side: BestOfSideIndex): Half => (side === 0 ? 'start' : 'end')

const Root = styled.div`
  container: series-results-sheet / inline-size;

  display: flex;
  flex-direction: column;
  gap: 24px;
`

const ScoreCard = styled.div<{ $hasMap: boolean }>`
  container: series-results-card / inline-size;
  position: relative;
  overflow: hidden;
  isolation: isolate;
  padding: 32px 24px 36px;

  display: flex;
  flex-direction: column;
  gap: 20px;

  border: 1px solid var(--theme-outline-variant);
  border-radius: 8px;
  ${props => (props.$hasMap ? '' : 'background-color: var(--theme-container-low);')}

  @container series-results-sheet (width < ${CARD_COMPACT_BELOW_PX + 48}px) {
    padding: 16px;
  }
`

/** Stretches its lines and centres their text, so a title too long for the card ellipsizes. */
const CardHead = styled.div`
  position: relative;
  min-width: 0;

  display: flex;
  flex-direction: column;
  gap: 2px;

  text-align: center;
`

const SeriesTitle = styled(EllipsizedText)`
  ${titleMedium};
`

const overline = css`
  ${labelSmall};
  color: var(--theme-on-surface-variant);
  text-transform: uppercase;
  letter-spacing: 0.08em;
`

/** The series' format and where it stands, as an overline above its title. */
const StateLine = styled.div`
  ${overline};
`

/** The map of the series' featured game, zoomed past the card so the crop reads as terrain. */
const Backdrop = styled.div`
  position: absolute;
  inset: 0;

  filter: saturate(0.6) brightness(0.65) contrast(1.1);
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

  background: radial-gradient(
    ellipse at center,
    rgb(from var(--theme-surface) r g b / 0.78) 0%,
    rgb(from var(--theme-surface) r g b / 0.5) 100%
  );
`

/**
 * The two sides around the score, and each side's roster under its name. The score's column is the
 * page's centre axis, which the games below share.
 */
const Matchup = styled.div<{ $hasPips: boolean; $hasRosters: boolean }>`
  position: relative;

  display: grid;
  grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
  grid-template-areas: ${props =>
    [
      `'side1 score side2'`,
      props.$hasPips ? `'pips1 score pips2'` : '',
      props.$hasRosters ? `'roster1 . roster2'` : '',
    ].join(' ')};
  align-items: center;
  column-gap: 32px;

  @container series-results-card (width < ${CARD_COMPACT_BELOW_PX}px) {
    column-gap: 12px;
  }
`

/*
 * The parts of the card that hug the centre axis are capped at their grid area (`max-width: 100%`),
 * since an item aligned to one end is otherwise as wide as its unbroken text, however little room
 * its column has.
 */

const SideName = styled.div<{ $half: Half }>`
  grid-area: ${props => (props.$half === 'start' ? 'side1' : 'side2')};
  min-width: 0;

  display: flex;
  flex-direction: ${props => (props.$half === 'start' ? 'row' : 'row-reverse')};
  justify-content: flex-start;
  align-items: center;
  gap: 8px;

  justify-self: ${props => (props.$half === 'start' ? 'end' : 'start')};
  max-width: 100%;
`

const SideNameText = styled(EllipsizedText)<{ $lost: boolean }>`
  ${headlineMedium};
  flex: 0 1 auto;
  min-width: 0;
  ${props => (props.$lost ? 'color: rgb(from var(--theme-on-surface) r g b / 0.64);' : '')}

  @container series-results-card (width < ${CARD_COMPACT_BELOW_PX}px) {
    ${titleMedium};
  }
`

/** How the series ended for a side, sized to sit beside the side's name. */
const SideResultChip = styled(PlayerResultChip)`
  ${labelMedium};
  min-width: 24px;
  height: 24px;
  padding: 0 4px;
  margin: 0;

  border-radius: 4px;
  font-weight: 700;
`

const Score = styled(SeriesScore)`
  ${headlineLarge};
  font-size: 88px;
  line-height: 88px;
  grid-area: score;
  gap: 16px;

  @container series-results-card (width < ${CARD_COMPACT_BELOW_PX}px) {
    ${headlineLarge};
    font-size: 48px;
    line-height: 52px;
  }
`

/**
 * A side's progress toward taking the series, one bar per win it needs. It fills from the centre
 * axis outward and hugs the axis like the side's name.
 */
const PipTrack = styled.div<{ $half: Half }>`
  grid-area: ${props => (props.$half === 'start' ? 'pips1' : 'pips2')};
  margin-top: 8px;

  display: flex;
  flex-direction: ${props => (props.$half === 'start' ? 'row-reverse' : 'row')};
  gap: 4px;

  justify-self: ${props => (props.$half === 'start' ? 'end' : 'start')};
`

const Pip = styled.span<{ $filled: boolean }>`
  width: 24px;
  height: 4px;
  border-radius: 2px;
  background: ${props =>
    props.$filled ? 'var(--theme-on-surface)' : 'rgb(from var(--theme-on-surface) r g b / 0.16)'};

  @container series-results-card (width < ${CARD_COMPACT_BELOW_PX}px) {
    width: 12px;
  }
`

/**
 * A side's people and their results. Names sit on the outer edge and the results toward the centre,
 * mirrored between the halves; in a narrow card each person's results go under their name.
 */
const Roster = styled.div<{ $half: Half }>`
  grid-area: ${props => (props.$half === 'start' ? 'roster1' : 'roster2')};
  align-self: start;
  margin-top: 20px;
  min-width: 0;

  display: grid;
  grid-template-columns: ${props =>
    props.$half === 'start' ? 'minmax(0, 1fr) auto' : 'auto minmax(0, 1fr)'};
  align-items: center;
  column-gap: 12px;
  row-gap: 6px;

  @container series-results-card (width < ${ROSTER_STACKS_BELOW_PX}px) {
    grid-template-columns: minmax(0, 1fr);
    row-gap: 8px;
  }
`

/** One person's row of a roster, which shares the roster's columns with the other rows. */
const MemberRow = styled.div`
  grid-column: 1 / -1;

  display: grid;
  grid-template-columns: subgrid;
  align-items: center;
  row-gap: 2px;
`

const MemberName = styled(EllipsizedText)<{ $half: Half }>`
  ${bodyLarge};
  grid-row: 1;
  grid-column: ${props => (props.$half === 'start' ? 1 : 2)};
  min-width: 0;
  max-width: 100%;
  justify-self: ${props => (props.$half === 'start' ? 'end' : 'start')};

  @container series-results-card (width < ${ROSTER_STACKS_BELOW_PX}px) {
    grid-column: 1;
  }
`

const MemberStrip = styled.div<{ $half: Half }>`
  grid-row: 1;
  grid-column: ${props => (props.$half === 'start' ? 2 : 1)};
  min-height: 20px;
  max-width: 100%;

  display: flex;
  align-items: center;
  gap: 4px;

  justify-self: ${props => (props.$half === 'start' ? 'start' : 'end')};

  @container series-results-card (width < ${ROSTER_STACKS_BELOW_PX}px) {
    grid-row: 2;
    grid-column: 1;
    justify-self: ${props => (props.$half === 'start' ? 'end' : 'start')};
  }

  /* Only the narrowest card is too narrow for a whole strip, which then wraps toward the centre. */
  @container series-results-card (width < ${CARD_COMPACT_BELOW_PX}px) {
    flex-wrap: wrap;
    justify-content: ${props => (props.$half === 'start' ? 'flex-end' : 'flex-start')};
    row-gap: 4px;
  }
`

const StripTally = styled.span`
  ${labelMedium};
  margin-inline-end: 2px;

  color: var(--theme-on-surface-variant);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
`

const StripNote = styled.span`
  ${bodySmall};
  color: var(--theme-on-surface-variant);
`

/**
 * A result chip laid out by the gap of the row it sits in, rather than its own margin. It is wide
 * enough for the widest one-letter label, so a column of chips keeps the names beside it lined up.
 */
const ResultChip = styled(PlayerResultChip)`
  ${labelMedium};
  min-width: ${CHIP_WIDTH_PX}px;
  height: ${CHIP_WIDTH_PX}px;
  margin: 0;
  font-weight: 700;
`

const GamesSection = styled.div`
  display: flex;
  flex-direction: column;
  gap: 8px;
`

const GamesHeader = styled.div`
  ${labelLarge};
  color: var(--theme-on-surface-variant);
`

const GameRows = styled.div`
  container: series-results-games / inline-size;

  display: flex;
  flex-direction: column;
  gap: 8px;
`

const NoGames = styled.div`
  ${bodyMedium};
  padding-block: 12px;
  color: var(--theme-on-surface-variant);
`

/**
 * One entry of the series' results: side 1's players, the game itself in the centre, side 2's
 * players and the game's actions. A spacer as wide as the actions leads the row, so the centre cell
 * stays on the same axis as the score above.
 */
const GameRowRoot = styled(m.div)<{ $playing?: boolean }>`
  position: relative;
  overflow: hidden;
  isolation: isolate;
  min-height: 72px;
  padding: 8px 16px;

  display: grid;
  grid-template-columns: 64px minmax(0, 1fr) 232px minmax(0, 1fr) 64px;
  grid-template-areas: '. side1 centre side2 actions';
  align-items: center;
  column-gap: 16px;

  border-radius: 8px;
  background-color: var(--theme-container-low);
  ${props =>
    props.$playing
      ? 'outline: 1px solid rgb(from var(--theme-primary) r g b / 0.6); outline-offset: -1px;'
      : ''}

  @container series-results-games (width < ${GAME_ROW_COMPACT_BELOW_PX}px) {
    grid-template-columns: minmax(0, 1fr) minmax(96px, 128px) minmax(0, 1fr) 32px;
    grid-template-areas: 'side1 centre side2 actions';
    column-gap: 8px;
  }
`

/** The map's terrain behind a game's centre cell, fading into the row on both sides. */
const MapBand = styled.div<{ $dimmed: boolean; $tall: boolean }>`
  position: absolute;
  ${props =>
    props.$tall
      ? 'top: 50%; height: 72px; transform: translate(-50%, -50%);'
      : 'top: 0; bottom: 0; transform: translateX(-50%);'}
  left: 50%;
  z-index: -1;
  width: 420px;

  filter: ${props =>
    props.$dimmed ? 'grayscale(1) brightness(0.4)' : 'saturate(0.7) brightness(0.5)'};
  /* The fades apply to the image and its tint together. A tall row's band is a strip, so it fades vertically too. */
  mask-image: ${props =>
    props.$tall
      ? 'linear-gradient(90deg, transparent 0%, #000 30%, #000 70%, transparent 100%), linear-gradient(180deg, transparent 0%, #000 25%, #000 75%, transparent 100%)'
      : 'linear-gradient(90deg, transparent 0%, #000 30%, #000 70%, transparent 100%)'};
  mask-composite: intersect;
  pointer-events: none;

  @container series-results-games (width < ${GAME_ROW_COMPACT_BELOW_PX}px) {
    width: 240px;
  }
`

/** Pulls the band's terrain toward the theme's colour, like the score card's. */
const BandTint = styled.div`
  position: absolute;
  inset: 0;

  background-color: var(--theme-primary);
  mix-blend-mode: color;
  opacity: 0.4;
`

/** Fades and lifts a row in once as it mounts; a row at rest under reduced motion. */
function useRowEntrance(index: number) {
  const reducedMotion = useReducedMotion()
  return reducedMotion
    ? { initial: false as const }
    : {
        initial: { opacity: 0, y: 6 },
        animate: { opacity: 1, y: 0 },
        transition: { duration: 0.2, delay: Math.min(index, 8) * 0.03 },
      }
}

const dimmed = css`
  opacity: 0.56;
`

const GamePlayers = styled.div<{ $half: Half; $dimmed?: boolean }>`
  grid-area: ${props => (props.$half === 'start' ? 'side1' : 'side2')};
  min-width: 0;

  display: flex;
  flex-direction: column;
  align-items: ${props => (props.$half === 'start' ? 'flex-end' : 'flex-start')};
  gap: 4px;

  ${props => (props.$dimmed ? dimmed : '')}
`

const PlayerLine = styled.div<{ $half: Half }>`
  max-width: 100%;
  height: 24px;

  display: flex;
  flex-direction: ${props => (props.$half === 'start' ? 'row-reverse' : 'row')};
  align-items: center;
  gap: 6px;
`

const PlayerName = styled(EllipsizedText)<{ $result?: ReconciledResult }>`
  ${bodyLarge};
  flex: 0 1 auto;
  min-width: 0;
  ${props => {
    switch (props.$result) {
      case 'win':
        return 'color: var(--theme-on-surface); font-weight: 600;'
      case 'loss':
        return 'color: rgb(from var(--theme-on-surface) r g b / 0.64);'
      default:
        return ''
    }
  }}
`

const ComputerName = styled.span`
  ${bodyLarge};
  flex-shrink: 0;
  white-space: nowrap;
  color: var(--theme-on-surface-variant);
`

const PlayerRace = styled(RaceIcon)`
  width: 18px;
  height: 18px;
  flex-shrink: 0;
`

/** Holds a chip's place in a game that gave nobody a result, so names line up down the list. */
const ChipSpace = styled.span`
  width: ${CHIP_WIDTH_PX}px;
  flex-shrink: 0;
`

/** Holds a race icon's place for someone in a game with no record to say what they played. */
const RaceSpace = styled.span`
  width: 18px;
  flex-shrink: 0;
`

const GameCentre = styled.div<{ $dimmed?: boolean }>`
  grid-area: centre;
  min-width: 0;

  display: flex;
  flex-direction: column;
  align-items: center;

  text-align: center;
  text-shadow: 0 1px 2px rgb(from var(--theme-surface) r g b / 0.8);

  ${props => (props.$dimmed ? dimmed : '')}
`

const GameNumber = styled.div`
  ${overline};
  white-space: nowrap;
`

const GameMapName = styled(EllipsizedText)`
  ${titleSmall};
  max-width: 100%;
`

const GameMeta = styled.div`
  ${bodySmall};
  max-width: 100%;

  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  column-gap: 4px;

  color: var(--theme-on-surface-variant);
`

const GameMetaPart = styled.span<{ $primary?: boolean }>`
  white-space: nowrap;
  ${props => (props.$primary ? 'color: var(--theme-primary);' : '')}
`

const GameActions = styled.div`
  grid-area: actions;

  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 4px;

  @container series-results-games (width < ${GAME_ROW_COMPACT_BELOW_PX}px) {
    flex-direction: column;
    gap: 0;
  }
`

const GameAction = styled(IconButton)`
  width: 28px;
  min-height: 28px;
  padding: 0;
  flex-shrink: 0;

  color: var(--theme-on-surface-variant);

  &:hover,
  &:focus-visible {
    color: var(--theme-on-surface);
  }
`

const AddedResultSide = styled.div<{ $half: Half }>`
  grid-area: ${props => (props.$half === 'start' ? 'side1' : 'side2')};

  display: flex;
  justify-content: ${props => (props.$half === 'start' ? 'flex-end' : 'flex-start')};
`

/** A result chip, read out by its full label. */
function ResultMark({ result }: { result: ReconciledResult }) {
  const { t } = useTranslation()
  return (
    <ResultChip $result={result} role='img' aria-label={getResultLabel(result, t)}>
      {getResultShortLabel(result, t)}
    </ResultChip>
  )
}

/** The overline above the series' title: its format, then its next game or how it ended. */
function seriesStateLine(bestOf: LobbyBestOfJson, t: TFunction): string {
  return t('lobbies.room.results.stateLine', {
    defaultValue: '{{seriesFormat}} · {{state}}',
    seriesFormat: bestOfFormatLabel(bestOf, t),
    state: bestOfStateLabel(bestOf, t),
  })
}

function SideHeading({ bestOf, side }: { bestOf: LobbyBestOfJson; side: BestOfSideIndex }) {
  const { t } = useTranslation()
  const label = useBestOfSideLabel(bestOf.sides[side], getBestOfSideName(bestOf, side))
  const result = getBestOfSideResult(bestOf, side)
  const decided = bestOf.outcome?.kind === 'won'
  return (
    <SideName $half={halfOf(side)} data-testid={`series-results-side-${side + 1}`}>
      <SideNameText text={label} $lost={decided && result === 'loss'} />
      {result ? (
        <SideResultChip
          $result={result}
          role='img'
          aria-label={getResultLabel(result, t)}
          data-testid={`series-results-side-${side + 1}-result`}>
          {getResultShortLabel(result, t)}
        </SideResultChip>
      ) : null}
    </SideName>
  )
}

/** How many pips each side's track has, or undefined when the series shows none. */
function getPipCount(bestOf: LobbyBestOfJson): number | undefined {
  if (bestOf.length === undefined || bestOf.playAll) {
    return undefined
  }
  const winsNeeded = getBestOfWinsNeeded(bestOf.length)
  return winsNeeded <= MAX_PIPS ? winsNeeded : undefined
}

/** A side's progress toward the wins it needs, or nothing when the series has no such count. */
function SidePips({
  bestOf,
  score,
  side,
}: {
  bestOf: LobbyBestOfJson
  score: readonly [number, number]
  side: BestOfSideIndex
}) {
  const winsNeeded = getPipCount(bestOf)
  if (winsNeeded === undefined) {
    return null
  }
  return (
    <PipTrack
      $half={halfOf(side)}
      aria-hidden={true}
      data-testid={`series-results-pips-${side + 1}`}>
      {Array.from({ length: winsNeeded }, (_, i) => (
        <Pip key={i} $filled={i < score[side]} />
      ))}
    </PipTrack>
  )
}

function MemberResults({
  record,
  half,
  testId,
}: {
  record: SeriesMemberRecord
  half: Half
  testId: string
}) {
  const { t } = useTranslation()
  if (!record.gamesPlayed) {
    return (
      <MemberStrip $half={half} data-testid={testId}>
        <StripNote>{t('lobbies.room.results.notPlayedYet', 'Not played yet')}</StripNote>
      </MemberStrip>
    )
  }
  if (!record.results.length) {
    return (
      <MemberStrip $half={half} data-testid={testId}>
        <StripNote>{t('lobbies.room.results.noCountedGames', 'No games counted')}</StripNote>
      </MemberStrip>
    )
  }

  const strip = getSeriesResultStrip(record.results)
  const chips = (results: ReadonlyArray<SeriesMemberResult>) =>
    results.map((result, i) => <ResultMark key={i} result={result} />)
  return (
    <MemberStrip $half={half} data-testid={testId}>
      {strip.kind === 'all' ? (
        chips(strip.results)
      ) : (
        <>
          <StripTally>
            {t('lobbies.room.results.tally', {
              defaultValue: '{{wins}}-{{losses}}',
              wins: strip.wins,
              losses: strip.losses,
            })}
          </StripTally>
          {chips(strip.recent)}
        </>
      )}
    </MemberStrip>
  )
}

function SideRoster({
  roster,
  side,
  names,
}: {
  roster: ReadonlyArray<SeriesMemberRecord>
  side: BestOfSideIndex
  names: ReadonlyMap<SbUserId, string>
}) {
  const half = halfOf(side)
  return (
    <Roster $half={half} data-testid={`series-results-roster-${side + 1}`}>
      {roster.map(record => {
        const testId = `series-results-member-${side + 1}-${record.userId}`
        return (
          <MemberRow key={record.userId}>
            <MemberName $half={half} text={names.get(record.userId) ?? '…'} />
            <MemberResults record={record} half={half} testId={testId} />
          </MemberRow>
        )
      })}
    </Roster>
  )
}

function GamePlayerLine({
  player,
  half,
  result,
  names,
}: {
  player: SeriesResultsPlayer
  half: Half
  result: ReconciledResult | undefined
  names: ReadonlyMap<SbUserId, string>
}) {
  const { t } = useTranslation()
  return (
    <PlayerLine $half={half}>
      {result ? <ResultMark result={result} /> : <ChipSpace />}
      {player.race ? <PlayerRace race={player.race} /> : <RaceSpace />}
      {player.kind === 'human' ? (
        <PlayerName text={names.get(player.userId) ?? '…'} $result={result} />
      ) : (
        <ComputerName>{t('game.playerName.computer', 'Computer')}</ComputerName>
      )}
    </PlayerLine>
  )
}

function GameRow({
  row,
  index,
  names,
  onWatchReplay,
  onViewGameSummary,
}: {
  row: Extract<SeriesResultsRow, { kind: 'game' }>
  index: number
  names: ReadonlyMap<SbUserId, string>
  onWatchReplay: (gameId: string) => void
  onViewGameSummary: (gameId: string) => void
}) {
  const { t } = useTranslation()
  const dispatch = useAppDispatch()
  const { mapId } = row
  const map = useAppSelector(s => (mapId ? s.maps.byId.get(mapId) : undefined))
  const entrance = useRowEntrance(index)

  // A series' earlier games can be on maps nothing else on the page has any reason to have loaded.
  useEffect(() => {
    if (mapId) {
      dispatch(batchGetMapInfo(mapId))
    }
  }, [dispatch, mapId])

  const { status } = row
  const isNotCounted = status.kind === 'notCounted'
  const meta: Array<{ text: string; primary?: boolean }> = []
  if (row.durationMs !== undefined) {
    meta.push({ text: getGameDurationString(row.durationMs) })
  }
  switch (status.kind) {
    case 'won':
      if (status.setByHost) {
        meta.push({ text: t('lobbies.room.bestOf.setByHost', 'Set by host') })
      }
      break
    case 'notCounted':
      meta.push({ text: t('lobbies.room.bestOf.notCounted', 'Not counted') })
      break
    case 'waiting':
      meta.push({ text: t('lobbies.room.series.waitingForResults', 'Waiting for results') })
      break
    case 'playing':
      meta.push({ text: t('lobbies.room.series.playing', 'Playing'), primary: true })
      break
    default:
      status satisfies never
  }

  return (
    <GameRowRoot
      {...entrance}
      $playing={status.kind === 'playing'}
      data-testid={`series-results-game-${row.gameId}`}>
      {map ? (
        <MapBand
          $dimmed={isNotCounted}
          $tall={row.players.some(side => side.length >= 3)}
          aria-hidden={true}>
          <MapInfoImage map={map} size={512} altText='' loading='lazy' noImageElem={null} />
          <BandTint />
        </MapBand>
      ) : null}
      {([0, 1] as const).map(side => {
        const half = halfOf(side)
        let result: ReconciledResult | undefined
        if (status.kind === 'won') {
          result = status.winner === side ? 'win' : 'loss'
        }
        return (
          <GamePlayers key={side} $half={half} $dimmed={isNotCounted}>
            {row.players[side].map((player, i) => (
              <GamePlayerLine
                key={player.kind === 'human' ? player.userId : `computer-${i}`}
                player={player}
                half={half}
                result={result}
                names={names}
              />
            ))}
          </GamePlayers>
        )
      })}
      <GameCentre $dimmed={isNotCounted}>
        <GameNumber>
          {t('lobbies.room.series.gameNumber', 'Game {{number}}', { number: row.gameNumber })}
        </GameNumber>
        {row.hasRecord ? (
          <GameMapName text={map?.name ?? t('lobbies.room.series.unknownMap', 'unknown map')} />
        ) : null}
        {meta.length ? (
          <GameMeta>
            {meta.map((part, i) => (
              <GameMetaPart key={i} $primary={part.primary}>
                {i < meta.length - 1 ? `${part.text} ·` : part.text}
              </GameMetaPart>
            ))}
          </GameMeta>
        ) : null}
      </GameCentre>
      {row.hasRecord ? (
        <GameActions>
          <Tooltip text={t('lobbies.room.series.watchReplay', 'Watch replay')} tabIndex={-1}>
            <GameAction
              icon={<MaterialIcon icon='play_arrow' size={20} />}
              ariaLabel={t('lobbies.room.series.watchReplay', 'Watch replay')}
              onClick={() => onWatchReplay(row.gameId)}
              testName={`series-results-replay-${row.gameId}`}
            />
          </Tooltip>
          <Tooltip text={t('lobbies.room.series.fullSummary', 'Full summary')} tabIndex={-1}>
            <GameAction
              icon={<MaterialIcon icon='summarize' size={20} />}
              ariaLabel={t('lobbies.room.series.fullSummary', 'Full summary')}
              onClick={() => onViewGameSummary(row.gameId)}
              testName={`series-results-summary-${row.gameId}`}
            />
          </Tooltip>
        </GameActions>
      ) : null}
    </GameRowRoot>
  )
}

function AddedResultRow({
  row,
  index,
}: {
  row: Extract<SeriesResultsRow, { kind: 'addedResult' }>
  index: number
}) {
  const { t } = useTranslation()
  const entrance = useRowEntrance(index)
  return (
    <GameRowRoot {...entrance} data-testid={`series-results-added-${row.resultId}`}>
      {([0, 1] as const).map(side => (
        <AddedResultSide key={side} $half={halfOf(side)}>
          <ResultMark result={row.winner === side ? 'win' : 'loss'} />
        </AddedResultSide>
      ))}
      <GameCentre>
        <GameNumber>
          {t('lobbies.room.series.gameNumber', 'Game {{number}}', { number: row.gameNumber })}
        </GameNumber>
        <GameMeta>
          <GameMetaPart>{t('lobbies.room.bestOf.addedByHost', 'Added by host')}</GameMetaPart>
        </GameMeta>
      </GameCentre>
    </GameRowRoot>
  )
}

/** The map the score card shows: the game being played's, else the latest game with a map. */
function getFeaturedMapId(rows: ReadonlyArray<SeriesResultsRow>) {
  const gameRows = rows.filter(row => row.kind === 'game')
  const playing = gameRows.find(row => row.status.kind === 'playing' && row.mapId)
  return playing?.mapId ?? gameRows.findLast(row => row.mapId)?.mapId
}

export interface SeriesResultsProps {
  bestOf: LobbyBestOfJson
  /** Finished games, which the series' games are looked up in for their maps, lengths and races. */
  games: ReadonlyArray<LobbySeriesGameJson>
  /** The game being played right now, if any. */
  playingGameId?: string
  onWatchReplay: (gameId: string) => void
  onViewGameSummary: (gameId: string) => void
}

/**
 * A best-of series' results as a mirrored match sheet, side 1 on the left and side 2 on the right
 * all the way down: a score card with each side's people and how the games they played went, then
 * every game of the series in order, with who played it for each side around the game itself.
 *
 * Everything shown comes from the series and the games given, so it reads the same wherever the
 * series is shown.
 */
export function SeriesResults({
  bestOf,
  games,
  playingGameId,
  onWatchReplay,
  onViewGameSummary,
}: SeriesResultsProps) {
  const { t } = useTranslation()
  const score = getBestOfScore(bestOf)
  const rosters = getSeriesRosters(bestOf)
  const rows = getSeriesResultRows(bestOf, games, playingGameId)
  // A side of one has nothing to list beyond its name.
  const showRosters = [rosters[0].length > 1, rosters[1].length > 1]

  const userIds = Array.from(
    new Set([
      ...rosters.flat().map(record => record.userId),
      ...rows.flatMap(row =>
        row.kind === 'game'
          ? row.players.flat().flatMap(player => (player.kind === 'human' ? [player.userId] : []))
          : [],
      ),
    ]),
  )
  const featuredMapId = getFeaturedMapId(rows)
  const featuredMap = useAppSelector(s =>
    featuredMapId ? s.maps.byId.get(featuredMapId) : undefined,
  )
  const hasPips = getPipCount(bestOf) !== undefined
  const userNames = useUserNames(userIds)
  const names = new Map(userIds.map((userId, i) => [userId, userNames[i]]))

  return (
    <Root data-testid='series-results'>
      <ScoreCard $hasMap={featuredMap !== undefined}>
        {featuredMap ? (
          <>
            <Backdrop aria-hidden={true}>
              <MapInfoImage map={featuredMap} size={512} altText='' noImageElem={null} />
            </Backdrop>
            <TintLayer aria-hidden={true} />
            <Scrim aria-hidden={true} />
          </>
        ) : null}
        <CardHead>
          <StateLine data-testid='series-results-state'>{seriesStateLine(bestOf, t)}</StateLine>
          <SeriesTitle text={bestOf.title ?? t('lobbies.seriesSetup.title', 'Series')} />
        </CardHead>
        <Matchup $hasPips={hasPips} $hasRosters={showRosters[0] || showRosters[1]}>
          <SideHeading bestOf={bestOf} side={0} />
          <Score score={score} testId='series-results-score' />
          <SideHeading bestOf={bestOf} side={1} />
          <SidePips bestOf={bestOf} score={score} side={0} />
          <SidePips bestOf={bestOf} score={score} side={1} />
          {([0, 1] as const).map(side =>
            showRosters[side] ? (
              <SideRoster key={side} roster={rosters[side]} side={side} names={names} />
            ) : null,
          )}
        </Matchup>
      </ScoreCard>

      <GamesSection>
        <GamesHeader>{t('lobbies.room.series.gamesLabel', 'Games')}</GamesHeader>
        <GameRows>
          {rows.length ? (
            rows.map((row, index) =>
              row.kind === 'game' ? (
                <GameRow
                  key={row.key}
                  row={row}
                  index={index}
                  names={names}
                  onWatchReplay={onWatchReplay}
                  onViewGameSummary={onViewGameSummary}
                />
              ) : (
                <AddedResultRow key={row.key} row={row} index={index} />
              ),
            )
          ) : (
            <NoGames>{t('lobbies.room.results.noGames', 'No games played yet')}</NoGames>
          )}
        </GameRows>
      </GamesSection>
    </Root>
  )
}
