import { useReducedMotion } from 'motion/react'
import * as m from 'motion/react-m'
import { useEffect, useEffectEvent, useState } from 'react'
import { useTranslation } from 'react-i18next'
import styled, { css } from 'styled-components'
import { getWinChance } from '../../common/matchmaking'
import { useIsDocumentVisible } from '../dom/document-visibility'
import { useOverflowingElement } from '../dom/overflowing-element'
import { listFormat, numberFormat, useFormat } from '../i18n/locale-formats'
import { Tooltip } from '../material/tooltip'
import { labelMedium, singleLine, titleMedium } from '../styles/typography'

/** Identifies a player in a set of stat bars. */
export type StatPlayerId = string | number

/**
 * Returns which player is singled out once `id`'s header entry (a chip or row) gains (`on`) or
 * loses a hover or focus, given that `current` was singled out by it before.
 */
export function updateStatHighlight<T extends StatPlayerId>(
  current: T | undefined,
  id: T,
  on: boolean,
): T | undefined {
  if (on) {
    return id
  }
  return current === id ? undefined : current
}

/** One stat, as a bar. */
export interface StatBarRow {
  /** Identifies the row among the others. */
  key: string
  label: string
  /** How a side's figure is made from its players' values. */
  combine: 'sum' | 'average'
  /**
   * Each player's value: `null` for a player whose numbers have no value for this stat, and no
   * entry for a player whose numbers aren't known (yet).
   */
  values: ReadonlyMap<StatPlayerId, number | null>
  /**
   * Ratings that split a two-sided bar by each side's chance to win (from the average of its
   * players' ratings), in place of the sides' figures. `null` for a player without a rating.
   */
  winChanceRatings?: ReadonlyMap<StatPlayerId, number | null>
}

/**
 * Returns the share of a two-sided bar that goes to its first side: the first side's chance to win
 * for a row with `winChanceRatings`, otherwise its share of the two figures. A side without a
 * figure (or rating) leaves the bar split down the middle, as does a 0 to 0.
 */
export function getStatBarSplit(
  row: Pick<StatBarRow, 'combine' | 'values' | 'winChanceRatings'>,
  sides: readonly [ReadonlyArray<StatPlayerId>, ReadonlyArray<StatPlayerId>],
): number {
  const [playersA, playersB] = sides
  if (row.winChanceRatings) {
    const ratings = { combine: 'average', values: row.winChanceRatings } as const
    const ratingA = getStatSideFigure(ratings, playersA)
    const ratingB = getStatSideFigure(ratings, playersB)
    return ratingA.kind === 'value' && ratingB.kind === 'value'
      ? getWinChance(ratingA.value, ratingB.value)
      : 0.5
  }

  const figureA = getStatSideFigure(row, playersA)
  const figureB = getStatSideFigure(row, playersB)
  if (figureA.kind !== 'value' || figureB.kind !== 'value') {
    return 0.5
  }
  const total = figureA.value + figureB.value
  return total > 0 ? figureA.value / total : 0.5
}

interface StatBarsCommonProps {
  rows: ReadonlyArray<StatBarRow>
  /** A player whose own values the bars single out, in place of their side's figures. */
  highlightedPlayer?: StatPlayerId
  /**
   * Whether the bars have already filled once. Until they have, they start out empty and fill when
   * they first show (once the window is in view), unless the user prefers reduced motion. A side
   * whose values arrive later fills when they do.
   */
  revealPlayed: boolean
  /** Called when the bars start filling, or show filled straight away. */
  onRevealPlayed: () => void
  className?: string
}

/**
 * Two sides compared stat by stat: each bar is split between the sides by their figures, with each
 * side's figure at its end of the bar.
 */
export interface TwoSidedStatBarsProps extends StatBarsCommonProps {
  variant: 'twoSided'
  /** The players on each side. The first side's end is the start of the bar. */
  sides: readonly [ReadonlyArray<StatPlayerId>, ReadonlyArray<StatPlayerId>]
}

/**
 * Every player for themselves: each bar is split into a segment per player, with the viewer's (or
 * the highlighted player's) value beside it.
 */
export interface FreeForAllStatBarsProps extends StatBarsCommonProps {
  variant: 'freeForAll'
  /** The players, in the order their segments go along the bar. */
  players: ReadonlyArray<{ id: StatPlayerId; name: string }>
  /** The player viewing the bars, whose segment and value stand out. */
  viewer?: StatPlayerId
}

export type StatBarsProps = TwoSidedStatBarsProps | FreeForAllStatBarsProps

/**
 * A side's figure for one stat:
 *
 * - `pending`: none of the side's players' numbers are known yet
 * - `none`: their numbers are known, but none has a value for the stat
 * - `value`: the side's figure, and the sum of its players' values (which each player's share is
 *   measured against)
 */
export type StatSideFigure =
  | { kind: 'pending' }
  | { kind: 'none' }
  | { kind: 'value'; value: number; sum: number }

/** Works out the figure of the side made up of `players` for `row`. */
export function getStatSideFigure(
  row: Pick<StatBarRow, 'combine' | 'values'>,
  players: ReadonlyArray<StatPlayerId>,
): StatSideFigure {
  let known = false
  let sum = 0
  let count = 0
  for (const player of players) {
    if (!row.values.has(player)) {
      continue
    }
    known = true
    const value = row.values.get(player)
    if (value !== null && value !== undefined) {
      sum += value
      count += 1
    }
  }

  if (!count) {
    return known ? { kind: 'none' } : { kind: 'pending' }
  }
  return { kind: 'value', value: row.combine === 'average' ? sum / count : sum, sum }
}

const wholeNumberFormat = numberFormat({ maximumFractionDigits: 0 })
const unitListFormat = listFormat({ type: 'unit', style: 'short' })

const NO_VALUE = '—'

/** How long a bar takes to fill. */
const FILL_SECONDS = 0.6

// Fills reveal outwards-in from their side's end of the bar
const CLIP_OPEN = 'inset(0% 0% 0% 0%)'
const CLIP_CLOSED_START = 'inset(0% 100% 0% 0%)'
const CLIP_CLOSED_END = 'inset(0% 0% 0% 100%)'

/** The first side's fill, and its lit share. */
const SIDE_A_COLOR = 'var(--color-blue40)'
const SIDE_A_SHARE_COLOR = 'var(--color-blue50)'
/** The second side's fill, and its lit share: deep enough for white numbers on both. */
const SIDE_B_COLOR = '#6e4700'
const SIDE_B_SHARE_COLOR = '#9c6500'

/** How the bars fill. */
interface Reveal {
  /**
   * Whether the bars start out empty and fill when they first show, rather than show filled
   * straight away.
   */
  fillOnShow: boolean
  /** Whether the bars may show their values yet: bars that fill on show wait for the window. */
  ready: boolean
  reducedMotion: boolean
}

/**
 * Works out how the bars fill. Bars that fill when they first show wait for the window to be in
 * view. Calls `onRevealPlayed` once they're ready.
 */
function useReveal(revealPlayed: boolean, onRevealPlayed: () => void): Reveal {
  const reducedMotion = !!useReducedMotion()
  const pageVisible = useIsDocumentVisible()
  const [fillOnShow] = useState(() => !revealPlayed && !reducedMotion)
  const [ready, setReady] = useState(!fillOnShow)
  if (!ready && pageVisible) {
    setReady(true)
  }

  const markPlayed = useEffectEvent(onRevealPlayed)
  useEffect(() => {
    if (ready) {
      markPlayed()
    }
  }, [ready])

  return { fillOnShow, ready, reducedMotion }
}

function fillTransition(reducedMotion: boolean) {
  return { duration: reducedMotion ? 0 : FILL_SECONDS, ease: 'easeOut' } as const
}

const BarsRoot = styled.div`
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: var(--sb-stat-bars-gap, 10px);
`

const Bar = styled.div`
  position: relative;
  height: var(--sb-stat-bar-height, 36px);
  display: flex;
  gap: 2px;

  border-radius: 4px;
  overflow: hidden;
`

const sideSlot = css`
  position: relative;
  height: 100%;
  min-width: max-content;
  overflow: hidden;

  display: flex;
  align-items: center;

  background-color: var(--theme-grey-blue-container);
`

const SlotA = styled(m.div)`
  ${sideSlot};
  flex: 0 1 auto;
  justify-content: flex-start;
`

const SlotB = styled.div`
  ${sideSlot};
  flex: 1 1 0;
  justify-content: flex-end;
`

const SideColor = styled(m.div)<{ $side: 'a' | 'b' }>`
  position: absolute;
  inset: 0;
  background-color: ${props => (props.$side === 'a' ? SIDE_A_COLOR : SIDE_B_COLOR)};
`

const Share = styled.div<{ $side: 'a' | 'b'; $lit: boolean }>`
  position: absolute;
  top: 0;
  bottom: 0;
  ${props => (props.$side === 'a' ? 'left: 0;' : 'right: 0;')}

  background-color: ${props => (props.$side === 'a' ? SIDE_A_SHARE_COLOR : SIDE_B_SHARE_COLOR)};
  opacity: ${props => (props.$lit ? 1 : 0)};
  transition: opacity 150ms;
`

/** How a side's number is set, shared with the spacers that reserve room for it. */
const sideNumberType = css`
  ${titleMedium};
  font-size: var(--sb-stat-bar-number-size, 18px);
  font-feature-settings: 'tnum' on;
  white-space: nowrap;
`

const SideNumber = styled(m.span)`
  ${sideNumberType};
  position: relative;
  padding-inline: var(--sb-stat-bar-inset, 12px);

  color: var(--theme-on-surface);
`

const SideNumberText = styled.span<{ $trailing: boolean }>`
  opacity: ${props => (props.$trailing ? 0.7 : 1)};
`

/**
 * Lays the label out between the sides' numbers. The side columns are the same width (each is as
 * wide as the wider of the two numbers, plus its spacing), so the label stays centred on the bar
 * and takes only the room between the numbers.
 */
const BarLabelLayer = styled.div`
  position: absolute;
  inset: 0;

  display: grid;
  grid-template-columns: minmax(max-content, 1fr) minmax(0, auto) minmax(max-content, 1fr);
  align-items: center;
  pointer-events: none;
`

/** Takes up the room a side's number needs, without showing anything. */
const NumberSpacer = styled.span<{ $side: 'a' | 'b' }>`
  ${sideNumberType};
  display: grid;
  justify-items: ${props => (props.$side === 'a' ? 'start' : 'end')};
  ${props =>
    props.$side === 'a'
      ? 'padding-left: var(--sb-stat-bar-inset, 12px); padding-right: 4px;'
      : 'padding-right: var(--sb-stat-bar-inset, 12px); padding-left: 4px;'}

  visibility: hidden;

  & > * {
    grid-area: 1 / 1;
  }
`

const BarLabelTooltip = styled(Tooltip)`
  display: block;
  min-width: 0;
`

const BarLabelText = styled.span`
  ${labelMedium};
  ${singleLine};
  display: block;

  color: var(--theme-on-surface);
  text-align: center;
  pointer-events: auto;
`

function BarLabel({ label, textA, textB }: { label: string; textA?: string; textB?: string }) {
  const [labelRef, isLabelOverflowing] = useOverflowingElement<HTMLSpanElement>()
  const spacerTexts = (
    <>
      <span>{textA}</span>
      <span>{textB}</span>
    </>
  )
  return (
    <BarLabelLayer>
      <NumberSpacer $side='a' aria-hidden>
        {spacerTexts}
      </NumberSpacer>
      <BarLabelTooltip
        text={label}
        position='top'
        disabled={!isLabelOverflowing}
        tabIndex={isLabelOverflowing ? 0 : -1}>
        <BarLabelText ref={labelRef}>{label}</BarLabelText>
      </BarLabelTooltip>
      <NumberSpacer $side='b' aria-hidden>
        {spacerTexts}
      </NumberSpacer>
    </BarLabelLayer>
  )
}

interface SideView {
  figure: StatSideFigure
  /** The number at the side's end of the bar, if any. */
  text?: string
  /** Whether the side's figure is the smaller one, which is shown a little dimmer. */
  trailing: boolean
}

function getSideView(
  row: StatBarRow,
  players: ReadonlyArray<StatPlayerId>,
  figure: StatSideFigure,
  other: StatSideFigure,
  highlightedPlayer: StatPlayerId | undefined,
  format: (value: number) => string,
): SideView {
  if (figure.kind === 'pending') {
    return { figure, trailing: false }
  }
  if (highlightedPlayer !== undefined && players.includes(highlightedPlayer)) {
    const value = row.values.get(highlightedPlayer)
    return {
      figure,
      text: value !== null && value !== undefined ? format(value) : NO_VALUE,
      trailing: false,
    }
  }
  if (figure.kind === 'none') {
    return { figure, text: NO_VALUE, trailing: false }
  }
  return {
    figure,
    text: format(figure.value),
    trailing: other.kind === 'value' && Math.round(figure.value) < Math.round(other.value),
  }
}

/** Returns `player`'s share of their side's sum for `row`, from 0 to 1. */
function getPlayerShare(row: StatBarRow, figure: StatSideFigure, player: StatPlayerId) {
  const value = row.values.get(player)
  if (figure.kind !== 'value' || figure.sum <= 0 || value === null || value === undefined) {
    return 0
  }
  return value / figure.sum
}

function SideFill({
  side,
  row,
  players,
  view,
  highlightedPlayer,
  reveal,
}: {
  side: 'a' | 'b'
  row: StatBarRow
  players: ReadonlyArray<StatPlayerId>
  view: SideView
  highlightedPlayer: StatPlayerId | undefined
  reveal: Reveal
}) {
  const filled = reveal.ready && view.figure.kind === 'value'
  const closed = side === 'a' ? CLIP_CLOSED_START : CLIP_CLOSED_END
  const transition = fillTransition(reveal.reducedMotion)
  return (
    <>
      <SideColor
        $side={side}
        initial={reveal.fillOnShow ? { clipPath: closed } : false}
        animate={{ clipPath: filled ? CLIP_OPEN : closed }}
        transition={transition}>
        {players.map(player => {
          const share = getPlayerShare(row, view.figure, player)
          return (
            <Share
              key={player}
              $side={side}
              $lit={player === highlightedPlayer && share > 0}
              style={{ width: `${share * 100}%` }}
            />
          )
        })}
      </SideColor>
      <SideNumber
        initial={reveal.fillOnShow ? { opacity: 0 } : false}
        animate={{ opacity: reveal.ready && view.text !== undefined ? 1 : 0 }}
        transition={transition}
        data-testid={`stat-bar-number-${side}`}>
        <SideNumberText $trailing={view.trailing}>{view.text ?? ''}</SideNumberText>
      </SideNumber>
    </>
  )
}

function TwoSidedBar({
  row,
  sides,
  highlightedPlayer,
  reveal,
}: {
  row: StatBarRow
  sides: TwoSidedStatBarsProps['sides']
  highlightedPlayer: StatPlayerId | undefined
  reveal: Reveal
}) {
  const { t } = useTranslation()
  const numbers = useFormat(wholeNumberFormat)
  const format = (value: number) => numbers.format(value)

  const [playersA, playersB] = sides
  const figureA = getStatSideFigure(row, playersA)
  const figureB = getStatSideFigure(row, playersB)
  const viewA = getSideView(row, playersA, figureA, figureB, highlightedPlayer, format)
  const viewB = getSideView(row, playersB, figureB, figureA, highlightedPlayer, format)

  const fractionA = getStatBarSplit(row, sides)

  const figureText = (figure: StatSideFigure) =>
    figure.kind === 'value' ? format(figure.value) : NO_VALUE

  return (
    <Bar
      role='img'
      aria-label={t('game.stats.comparison', {
        defaultValue: '{{stat}}: {{first}} to {{second}}',
        stat: row.label,
        first: figureText(figureA),
        second: figureText(figureB),
      })}>
      <SlotA
        initial={false}
        animate={{ width: `${fractionA * 100}%` }}
        transition={fillTransition(reveal.reducedMotion)}>
        <SideFill
          side='a'
          row={row}
          players={playersA}
          view={viewA}
          highlightedPlayer={highlightedPlayer}
          reveal={reveal}
        />
      </SlotA>
      <SlotB>
        <SideFill
          side='b'
          row={row}
          players={playersB}
          view={viewB}
          highlightedPlayer={highlightedPlayer}
          reveal={reveal}
        />
      </SlotB>
      <BarLabel label={row.label} textA={viewA.text} textB={viewB.text} />
    </Bar>
  )
}

const FfaRows = styled.div`
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 12px;
`

const FfaRow = styled.div`
  display: grid;
  grid-template-columns: 128px minmax(0, 1fr) 64px;
  align-items: center;
  column-gap: 16px;
`

const FfaLabel = styled.span`
  ${labelMedium};
  ${singleLine};
  color: var(--theme-on-surface-variant);
`

const FfaBar = styled(m.div)`
  min-width: 0;
  height: 24px;
  display: flex;
  gap: 2px;
`

const FfaSegment = styled.div<{ $viewer: boolean; $highlighted: boolean }>`
  min-width: 2px;
  flex-shrink: 1;
  flex-basis: 0;

  background-color: ${props => {
    if (props.$viewer) {
      return props.$highlighted ? 'var(--color-blue80)' : 'var(--color-blue60)'
    }
    return props.$highlighted ? 'var(--color-grey-blue80)' : 'var(--color-grey-blue50)'
  }};
  transition: background-color 150ms;

  &:first-child {
    border-radius: 4px 0 0 4px;
  }

  &:last-child {
    border-radius: 0 4px 4px 0;
  }
`

const FfaValue = styled(m.span)<{ $viewer: boolean }>`
  ${titleMedium};
  justify-self: end;

  font-feature-settings: 'tnum' on;
  white-space: nowrap;
  color: ${props => (props.$viewer ? 'var(--color-blue80)' : 'var(--theme-on-surface)')};
`

function FreeForAllBar({
  row,
  players,
  viewer,
  highlightedPlayer,
  reveal,
}: {
  row: StatBarRow
  players: FreeForAllStatBarsProps['players']
  viewer: StatPlayerId | undefined
  highlightedPlayer: StatPlayerId | undefined
  reveal: Reveal
}) {
  const { t } = useTranslation()
  const numbers = useFormat(wholeNumberFormat)
  const list = useFormat(unitListFormat)
  const format = (value: number | null | undefined) =>
    value !== null && value !== undefined ? numbers.format(value) : NO_VALUE

  const total = players.reduce((sum, p) => sum + (row.values.get(p.id) ?? 0), 0)
  const isKnown = players.some(p => row.values.has(p.id))
  const shownPlayer = players.some(p => p.id === highlightedPlayer) ? highlightedPlayer : viewer
  const transition = fillTransition(reveal.reducedMotion)

  return (
    <FfaRow>
      <FfaLabel>{row.label}</FfaLabel>
      <FfaBar
        role='img'
        aria-label={t('game.stats.byPlayer', {
          defaultValue: '{{stat}}: {{values}}',
          stat: row.label,
          values: list.format(players.map(p => `${p.name} ${format(row.values.get(p.id))}`)),
        })}
        initial={reveal.fillOnShow ? { clipPath: CLIP_CLOSED_START } : false}
        animate={{ clipPath: reveal.ready && isKnown ? CLIP_OPEN : CLIP_CLOSED_START }}
        transition={transition}>
        {players.map(p => (
          <FfaSegment
            key={p.id}
            $viewer={p.id === viewer}
            $highlighted={p.id === highlightedPlayer}
            // Without any values to split it by, the bar is split evenly
            style={{ flexGrow: total > 0 ? (row.values.get(p.id) ?? 0) : 1 }}
          />
        ))}
      </FfaBar>
      {shownPlayer !== undefined && isKnown ? (
        <FfaValue
          $viewer={shownPlayer === viewer}
          initial={reveal.fillOnShow ? { opacity: 0 } : false}
          animate={{ opacity: reveal.ready ? 1 : 0 }}
          transition={transition}>
          {format(row.values.get(shownPlayer))}
        </FfaValue>
      ) : (
        <span />
      )}
    </FfaRow>
  )
}

/**
 * Bars that compare players' numbers from a game, a bar per stat. The sizing of two-sided bars can
 * be tightened by setting `--sb-stat-bar-height`, `--sb-stat-bars-gap` (the space between bars),
 * `--sb-stat-bar-number-size` and `--sb-stat-bar-inset` (the space between a number and its end of
 * the bar).
 */
export function StatBars(props: StatBarsProps) {
  const { rows, highlightedPlayer, revealPlayed, onRevealPlayed, className } = props
  const reveal = useReveal(revealPlayed, onRevealPlayed)

  if (props.variant === 'freeForAll') {
    return (
      <FfaRows className={className}>
        {rows.map(row => (
          <FreeForAllBar
            key={row.key}
            row={row}
            players={props.players}
            viewer={props.viewer}
            highlightedPlayer={highlightedPlayer}
            reveal={reveal}
          />
        ))}
      </FfaRows>
    )
  }

  return (
    <BarsRoot className={className}>
      {rows.map(row => (
        <TwoSidedBar
          key={row.key}
          row={row}
          sides={props.sides}
          highlightedPlayer={highlightedPlayer}
          reveal={reveal}
        />
      ))}
    </BarsRoot>
  )
}
