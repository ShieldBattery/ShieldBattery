import { useTranslation } from 'react-i18next'
import styled, { css } from 'styled-components'
import { ReadonlyDeep } from 'type-fest'
import {
  getResultLabel,
  getResultShortLabel,
  ReconciledResult,
} from '../../../common/games/results'
import {
  BestOfSideIndex,
  getBestOfWinsNeeded,
  LobbyBestOfJson,
} from '../../../common/lobbies/lobby-best-of'
import { MapImageInfo } from '../../../common/maps'
import { PlayerResultChip } from '../../games/result-chip'
import { MapInfoImage } from '../../maps/map-image'
import { EllipsizedText } from '../../material/ellipsized-text'
import {
  headlineLarge,
  headlineMedium,
  labelMedium,
  labelSmall,
  titleMedium,
} from '../../styles/typography'
import { getSeriesResultStrip, SeriesStripResult } from './series-results-model'
import { SeriesScore } from './series-score'

/** The most wins a side can need for its progress to still be drawn as one pip per win. */
const MAX_PIPS = 7

/**
 * How many pips each side's track has: one per win a side needs to take the series. Undefined when
 * the series has no such count to draw: no set length, one played to its full length, or one that
 * needs more wins than fit.
 */
export function getSeriesPipCount(
  bestOf: Pick<LobbyBestOfJson, 'length' | 'playAll'>,
): number | undefined {
  if (bestOf.length === undefined || bestOf.playAll) {
    return undefined
  }
  const winsNeeded = getBestOfWinsNeeded(bestOf.length)
  return winsNeeded <= MAX_PIPS ? winsNeeded : undefined
}

const PipTrack = styled.div<{ $side: BestOfSideIndex }>`
  display: flex;
  flex-direction: ${props => (props.$side === 0 ? 'row-reverse' : 'row')};
`

const Pip = styled.span<{ $filled: boolean; $width: number; $height: number }>`
  /* A pip's width can be overridden by whoever places the track, e.g. in a narrow container. */
  width: var(--sb-pip-width, ${props => props.$width}px);
  height: ${props => props.$height}px;
  border-radius: ${props => props.$height / 2}px;
  background: ${props =>
    props.$filled ? 'var(--theme-on-surface)' : 'rgb(from var(--theme-on-surface) r g b / 0.16)'};
`

/**
 * A side's progress toward taking the series, one bar per win it needs, `wins` of them filled. The
 * bars fill from the centre axis outward: side 1's first win is its right-most pip and side 2's its
 * left-most. Decorative, since the score is read out where it is shown. Where it sits is up to
 * whoever styles it through `className`; a `--sb-pip-width` custom property there overrides
 * `pipWidth`.
 */
export function SeriesPips({
  side,
  wins,
  winsNeeded,
  pipWidth,
  pipHeight,
  gap,
  className,
  testId,
}: {
  side: BestOfSideIndex
  wins: number
  winsNeeded: number
  pipWidth: number
  pipHeight: number
  gap: number
  className?: string
  testId?: string
}) {
  return (
    <PipTrack
      $side={side}
      className={className}
      style={{ gap }}
      aria-hidden={true}
      data-testid={testId}>
      {Array.from({ length: winsNeeded }, (_, i) => (
        <Pip key={i} $filled={i < wins} $width={pipWidth} $height={pipHeight} />
      ))}
    </PipTrack>
  )
}

const BackdropLayer = styled.div`
  position: absolute;
  inset: 0;

  filter: saturate(0.6) brightness(0.65) contrast(1.1);
  /* Zoomed past the frame so the crop reads as terrain, not a shrunken whole map. */
  transform: scale(1.3);
`

const BackdropTint = styled.div`
  position: absolute;
  inset: 0;

  background-color: var(--theme-primary);
  mix-blend-mode: color;
  opacity: 0.4;
`

const BackdropScrim = styled.div<{ $scrim: 'hero' | 'card' }>`
  position: absolute;
  inset: 0;

  background: ${props =>
    props.$scrim === 'hero'
      ? `radial-gradient(
          ellipse at center,
          rgb(from var(--theme-surface) r g b / 0.78) 0%,
          rgb(from var(--theme-surface) r g b / 0.5) 100%
        )`
      : `linear-gradient(
          180deg,
          rgb(from var(--theme-surface) r g b / 0.45),
          rgb(from var(--theme-surface) r g b / 0.7)
        )`};
`

/**
 * A series' map as the backdrop of a card: tinted toward the theme and dimmed by a scrim so text
 * reads over it. Fills the nearest positioned ancestor, which should clip and isolate its layers;
 * the card's content has to be positioned to sit above it.
 */
export function SeriesBackdrop({
  map,
  scrim,
}: {
  map: ReadonlyDeep<MapImageInfo>
  scrim: 'hero' | 'card'
}) {
  return (
    <>
      <BackdropLayer aria-hidden={true}>
        <MapInfoImage map={map} size={512} altText='' noImageElem={null} />
      </BackdropLayer>
      <BackdropTint aria-hidden={true} />
      <BackdropScrim $scrim={scrim} aria-hidden={true} />
    </>
  )
}

const HORIZONTAL_FADE_CENTRE =
  'linear-gradient(90deg, transparent 0%, #000 30%, #000 70%, transparent 100%)'
const HORIZONTAL_FADE_TO_END = 'linear-gradient(90deg, #000 0%, transparent 100%)'
const VERTICAL_FADE =
  'linear-gradient(180deg, transparent 0%, #000 25%, #000 75%, transparent 100%)'

const BandRoot = styled.div<{
  $fade: 'centre' | 'end'
  $verticalFade: boolean
  $dimmed: boolean
}>`
  position: absolute;
  z-index: -1;

  filter: ${props =>
    props.$dimmed ? 'grayscale(1) brightness(0.4)' : 'saturate(0.7) brightness(0.5)'};
  /* The fades apply to the image and its tint together. */
  mask-image: ${props => {
    const horizontal = props.$fade === 'centre' ? HORIZONTAL_FADE_CENTRE : HORIZONTAL_FADE_TO_END
    return props.$verticalFade ? `${horizontal}, ${VERTICAL_FADE}` : horizontal
  }};
  mask-composite: intersect;
  pointer-events: none;
`

const BandTint = styled.div`
  position: absolute;
  inset: 0;

  background-color: var(--theme-primary);
  mix-blend-mode: color;
  opacity: 0.4;
`

/**
 * A strip of a game's map terrain, tinted toward the theme, that fades into the row it sits in:
 * toward both of its sides (`centre`) or toward its far end (`end`, for a band at a row's start),
 * and optionally top and bottom as well. The row must be positioned and isolated; the band's
 * position and size are up to whoever styles it through `className`.
 */
export function SeriesMapBand({
  map,
  fade,
  verticalFade = false,
  dimmed = false,
  className,
}: {
  map: ReadonlyDeep<MapImageInfo>
  fade: 'centre' | 'end'
  verticalFade?: boolean
  /** Drains the band of colour, for a game that did not count. */
  dimmed?: boolean
  className?: string
}) {
  return (
    <BandRoot
      className={className}
      $fade={fade}
      $verticalFade={verticalFade}
      $dimmed={dimmed}
      aria-hidden={true}>
      <MapInfoImage map={map} size={512} altText='' loading='lazy' noImageElem={null} />
      <BandTint />
    </BandRoot>
  )
}

/** The small uppercase line above a series' title or a game's map, e.g. its format or game number. */
export const seriesOverline = css`
  ${labelSmall};
  color: var(--theme-on-surface-variant);
  text-transform: uppercase;
  letter-spacing: 0.08em;
`

/** Lifts text off a map band or backdrop behind it. */
export const overMapText = css`
  text-shadow: 0 1px 2px rgb(from var(--theme-surface) r g b / 0.8);
`

/** Below this width a series hero card tightens up its matchup. */
export const SERIES_HERO_COMPACT_BELOW_PX = 440

/**
 * How big a series hero card is drawn: the full card that heads a series' results, or a compact
 * one that previews a series as it is set up.
 */
export type SeriesHeroSize = 'full' | 'compact'

/**
 * Which way a half of a mirrored series layout runs: side 1's half hugs the centre from the left,
 * side 2's from the right.
 */
export type SeriesHalf = 'start' | 'end'

export const seriesHalfOf = (side: BestOfSideIndex): SeriesHalf => (side === 0 ? 'start' : 'end')

/**
 * The card that heads a series: its head, then its matchup. A card on a map holds a
 * `SeriesBackdrop`; one without has a plain surface. It is the `series-hero` container that the
 * parts within it tighten up against.
 */
export const SeriesHeroCard = styled.div<{ $hasMap: boolean; $size: SeriesHeroSize }>`
  container: series-hero / inline-size;
  position: relative;
  overflow: hidden;
  isolation: isolate;
  padding: ${props => (props.$size === 'full' ? '32px 24px 36px' : '20px 24px 24px')};

  display: flex;
  flex-direction: column;
  gap: ${props => (props.$size === 'full' ? '20px' : '16px')};

  border: 1px solid var(--theme-outline-variant);
  border-radius: 8px;
  ${props => (props.$hasMap ? '' : 'background-color: var(--theme-container-low);')}
`

/** Stretches its lines and centres their text, so a title too long for the card ellipsizes. */
export const SeriesHeroHead = styled.div`
  position: relative;
  min-width: 0;

  display: flex;
  flex-direction: column;
  gap: 2px;

  text-align: center;
`

/** The overline of a hero card's head: the series' format, and where it stands. */
export const SeriesHeroOverline = styled.div`
  ${seriesOverline};
`

export const SeriesHeroTitle = styled(EllipsizedText)`
  ${titleMedium};
`

/**
 * The two sides of a hero card around its centre, with each side's pips under its name and,
 * optionally, its roster under those. The centre's column is the card's centre axis.
 */
export const SeriesHeroMatchup = styled.div<{ $hasPips: boolean; $hasRosters?: boolean }>`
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

  @container series-hero (width < ${SERIES_HERO_COMPACT_BELOW_PX}px) {
    column-gap: 12px;
  }
`

/*
 * The parts of the card that hug the centre axis are capped at their grid area (`max-width: 100%`),
 * since an item aligned to one end is otherwise as wide as its unbroken text, however little room
 * its column has.
 */

/** A side's name in a hero card's matchup, and anything that sits beside it toward the edge. */
export const SeriesHeroSide = styled.div<{ $half: SeriesHalf }>`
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

export const SeriesHeroSideName = styled(EllipsizedText)<{ $lost: boolean }>`
  ${headlineMedium};
  flex: 0 1 auto;
  min-width: 0;
  ${props => (props.$lost ? 'color: rgb(from var(--theme-on-surface) r g b / 0.64);' : '')}

  @container series-hero (width < ${SERIES_HERO_COMPACT_BELOW_PX}px) {
    ${titleMedium};
  }
`

/** A series' score in the centre of a hero card's matchup. */
export const SeriesHeroScore = styled(SeriesScore)<{ $size: SeriesHeroSize }>`
  ${headlineLarge};
  font-size: ${props => (props.$size === 'full' ? '88px' : '48px')};
  line-height: ${props => (props.$size === 'full' ? '88px' : '56px')};
  grid-area: score;
  gap: ${props => (props.$size === 'full' ? '16px' : '12px')};

  @container series-hero (width < ${SERIES_HERO_COMPACT_BELOW_PX}px) {
    ${headlineLarge};
    font-size: 48px;
    line-height: 52px;
  }
`

/** Places a side's pip track under its name, with its pips narrowing in a narrow card. */
const HeroPipPlacement = styled(SeriesPips)<{ $half: SeriesHalf }>`
  grid-area: ${props => (props.$half === 'start' ? 'pips1' : 'pips2')};
  margin-top: 8px;
  justify-self: ${props => (props.$half === 'start' ? 'end' : 'start')};

  @container series-hero (width < ${SERIES_HERO_COMPACT_BELOW_PX}px) {
    --sb-pip-width: 12px;
  }
`

/**
 * A side's progress toward the wins its series needs, under its name in a hero card's matchup, or
 * nothing when `format` has no such count (see `getSeriesPipCount`).
 */
export function SeriesHeroPips({
  format,
  side,
  wins,
  testId,
}: {
  format: Pick<LobbyBestOfJson, 'length' | 'playAll'>
  side: BestOfSideIndex
  wins: number
  testId?: string
}) {
  const winsNeeded = getSeriesPipCount(format)
  if (winsNeeded === undefined) {
    return null
  }
  return (
    <HeroPipPlacement
      $half={seriesHalfOf(side)}
      side={side}
      wins={wins}
      winsNeeded={winsNeeded}
      pipWidth={24}
      pipHeight={4}
      gap={4}
      testId={testId}
    />
  )
}

/** How big a result chip is drawn: the stock chip's size, or a larger one. */
export type ResultChipSize = 16 | 20

/**
 * A result chip laid out by the gap of the row it sits in, rather than its own margin. It is wide
 * enough for the widest one-letter label, so a column of chips keeps the names beside it lined up.
 */
const SizedResultChip = styled(PlayerResultChip)<{ $size: ResultChipSize }>`
  ${props =>
    props.$size === 20
      ? css`
          ${labelMedium};
        `
      : ''}
  min-width: ${props => props.$size}px;
  height: ${props => props.$size}px;
  margin: 0;
  font-weight: 700;
`

/** A result chip, read out by its full label. */
export function ResultMark({ result, size }: { result: ReconciledResult; size: ResultChipSize }) {
  const { t } = useTranslation()
  return (
    <SizedResultChip
      $size={size}
      $result={result}
      role='img'
      aria-label={getResultLabel(result, t)}>
      {getResultShortLabel(result, t)}
    </SizedResultChip>
  )
}

const StripTally = styled.span`
  ${labelMedium};
  margin-inline-end: 2px;

  color: var(--theme-on-surface-variant);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
`

/**
 * Someone's results as chips in the order played: all of them when they are few, else the won-lost
 * tally and the latest few (see `getSeriesResultStrip`). Renders as a fragment, to be laid out by
 * the flex row it is put in. With `showTally` off, a long strip is just its latest few chips, for
 * a place that shows the totals itself.
 */
export function ResultStrip({
  results,
  size,
  showTally = true,
}: {
  results: ReadonlyArray<SeriesStripResult>
  size: ResultChipSize
  showTally?: boolean
}) {
  const { t } = useTranslation()
  const strip = getSeriesResultStrip(results)
  const chips = (shown: ReadonlyArray<SeriesStripResult>) =>
    shown.map((result, i) => <ResultMark key={i} result={result} size={size} />)
  if (strip.kind === 'all') {
    return <>{chips(strip.results)}</>
  }
  return (
    <>
      {showTally ? (
        <StripTally>
          {t('lobbies.room.results.tally', {
            defaultValue: '{{wins}}-{{losses}}',
            wins: strip.wins,
            losses: strip.losses,
          })}
        </StripTally>
      ) : null}
      {chips(strip.recent)}
    </>
  )
}
