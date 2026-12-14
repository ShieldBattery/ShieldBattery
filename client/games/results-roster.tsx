import type { TFunction } from 'i18next'
import * as React from 'react'
import { useTranslation } from 'react-i18next'
import styled, { css } from 'styled-components'
import { ReadonlyDeep } from 'type-fest'
import { GameSource } from '../../common/games/configuration'
import { GameRecordJson } from '../../common/games/games'
import { getResultLabel, ReconciledResult } from '../../common/games/results'
import { getTeamNames, MapInfoJson } from '../../common/maps'
import {
  matchmakingDivisionToLabel,
  NUM_PLACEMENT_MATCHES,
  PublicMatchmakingRatingChangeJson,
} from '../../common/matchmaking'
import { SbUserId } from '../../common/users/sb-user-id'
import { Avatar } from '../avatars/avatar'
import ComputerAvatar from '../avatars/computer-avatar'
import { useOverflowingElement } from '../dom/overflowing-element'
import { useContextMenu } from '../dom/use-context-menu'
import { numberFormat, useFormat } from '../i18n/locale-formats'
import { RaceIcon } from '../lobbies/race-icon'
import { DivisionIcon } from '../matchmaking/rank-icon'
import { useButtonState } from '../material/button'
import { buttonReset } from '../material/button-reset'
import { Ripple } from '../material/ripple'
import { elevationPlus1 } from '../material/shadows'
import { Tooltip, TooltipContent } from '../material/tooltip'
import { useAppSelector } from '../redux-hooks'
import {
  bodyLarge,
  bodyMedium,
  labelLarge,
  labelMedium,
  singleLine,
  titleLarge,
  titleMedium,
  titleSmall,
} from '../styles/typography'
import { navigateToUserProfile } from '../users/action-creators'
import { ConnectedUserContextMenu } from '../users/user-context-menu'
import { GameFeedbackState } from './game-feedback'
import {
  GAME_FEEDBACK_PAIR_WIDTH,
  GameFeedbackPair,
  hasGameFeedbackPair,
} from './game-feedback-pair'
import { getDivisionsBeforeGame, useGameSeason } from './game-link-card'
import {
  getPlacementMatch,
  getRosterColumns,
  getRosterLayout,
  getRosterTeams,
  getTeamResult,
  hasRankBadgeColumn,
  RosterColumns,
  RosterLayout,
  RosterPlayer,
} from './results-roster-model'

/** The sizes of a row's leading icons in a table, and in a one on one's larger panels. */
const ICON_SIZES = {
  row: { badge: 32, race: 28, random: 16, randomIcon: 12, avatar: 32 },
  panel: { badge: 48, race: 40, random: 20, randomIcon: 16, avatar: 48 },
} as const

type IconSize = keyof typeof ICON_SIZES

/** The width of a Result column. */
const RESULT_WIDTH = 72
/** The width of a Points or MMR column: the number, then its change in a fixed-width track. */
const NUMBER_CELL_WIDTH = 100
const DELTA_WIDTH = 36
const NUMBER_DELTA_GAP = 6
const COLUMN_GAP = 12

/** The track list of a table row's cells, up to (and not including) the feedback pair. */
function getColumnTemplate(showBadges: boolean, columns: RosterColumns): string {
  const { badge, race, avatar } = ICON_SIZES.row
  return [
    showBadges ? `${badge}px` : undefined,
    `${race}px`,
    `${avatar}px`,
    'minmax(0, 1fr)',
    columns === 'result' ? `${RESULT_WIDTH}px` : undefined,
    columns === 'ranked' ? `${NUMBER_CELL_WIDTH}px ${NUMBER_CELL_WIDTH}px` : undefined,
  ]
    .filter(track => track !== undefined)
    .join(' ')
}

const RosterCard = styled.div`
  ${elevationPlus1};
  padding: 8px;

  border-radius: 4px;
  background-color: var(--theme-container-low);
`

const TableSection = styled.section`
  & + & {
    margin-top: 16px;
  }
`

const rowBase = css`
  padding-inline: 8px;
  display: flex;
  align-items: center;
  gap: ${COLUMN_GAP}px;
`

const cellGrid = css`
  min-width: 0;
  flex: 1 1 auto;

  display: grid;
  grid-template-columns: var(--sb-roster-columns);
  column-gap: ${COLUMN_GAP}px;
  align-items: center;
`

const HeaderRow = styled.div`
  ${rowBase};
  height: 40px;
`

const HeaderCells = styled.div`
  ${cellGrid};
`

const TeamTitle = styled.div`
  ${titleSmall};
  min-width: 0;

  display: flex;
  align-items: center;
  gap: 8px;

  color: var(--theme-on-surface);
`

const TeamName = styled.span`
  ${singleLine};
  min-width: 0;
`

const TitleSeparator = styled.span`
  color: var(--theme-outline);
`

const ColumnHeader = styled.div<{ $numeric?: boolean }>`
  ${labelMedium};
  ${singleLine};
  /* Lines up with the end of the numbers below it, before their changes */
  padding-inline-end: ${props => (props.$numeric ? `${DELTA_WIDTH + NUMBER_DELTA_GAP}px` : '0')};

  color: var(--theme-on-surface-variant);
  text-align: ${props => (props.$numeric ? 'end' : 'start')};
`

const PairSlot = styled.div`
  width: ${GAME_FEEDBACK_PAIR_WIDTH}px;
  flex-shrink: 0;

  display: flex;
  justify-content: flex-end;
`

const RowRoot = styled.div<{ $self: boolean }>`
  ${rowBase};
  --sb-roster-row-background: ${props =>
    props.$self ? 'var(--theme-container-highest)' : 'var(--theme-container-low)'};

  position: relative;
  height: 48px;

  border-top: 1px solid rgb(from var(--theme-outline-variant) r g b / 0.5);
  background-color: var(--sb-roster-row-background);
`

const RowCells = styled.button`
  ${buttonReset};
  ${cellGrid};
  height: 100%;

  color: inherit;
  text-align: start;

  &:disabled {
    cursor: default;
  }
`

const RaceSlot = styled.div<{ $size: IconSize }>`
  position: relative;
  width: ${props => ICON_SIZES[props.$size].race}px;
  height: ${props => ICON_SIZES[props.$size].race}px;
  flex-shrink: 0;
`

const StyledRaceIcon = styled(RaceIcon)`
  width: 100%;
  height: 100%;
`

const RandomPick = styled.div<{ $size: IconSize }>`
  position: absolute;
  right: -5px;
  bottom: -5px;
  width: ${props => ICON_SIZES[props.$size].random}px;
  height: ${props => ICON_SIZES[props.$size].random}px;

  display: grid;
  place-items: center;

  border-radius: 4px;
  background-color: var(--sb-roster-row-background);
`

const RandomPickIcon = styled(RaceIcon)<{ $size: IconSize }>`
  width: ${props => ICON_SIZES[props.$size].randomIcon}px;
  height: ${props => ICON_SIZES[props.$size].randomIcon}px;
`

/** A player's race, with a small Random marker when they picked Random and were assigned it. */
function PlayerRace({ player, size }: { player: RosterPlayer; size: IconSize }) {
  return (
    <RaceSlot $size={size}>
      <StyledRaceIcon race={player.race} />
      {player.pickedRandom ? (
        <RandomPick $size={size}>
          <RandomPickIcon race='r' $size={size} />
        </RandomPick>
      ) : null}
    </RaceSlot>
  )
}

const BadgeTooltip = styled(Tooltip)`
  flex-shrink: 0;
`

const BadgePlaceholder = styled.div<{ $size: number }>`
  width: ${props => props.$size}px;
  height: ${props => props.$size}px;
  flex-shrink: 0;
`

const SizedDivisionIcon = styled(DivisionIcon)<{ $size: number }>`
  width: ${props => props.$size}px;
  height: ${props => props.$size}px;
`

/** The division a player was in going into the game, or an empty slot of the same size. */
function PlayerBadge({ player, size }: { player: RosterPlayer; size: IconSize }) {
  const { t } = useTranslation()
  const pixels = ICON_SIZES[size].badge
  if (player.division === undefined) {
    return <BadgePlaceholder $size={pixels} />
  }
  return (
    <BadgeTooltip
      text={matchmakingDivisionToLabel(player.division, t)}
      position='top'
      tabIndex={-1}>
      <SizedDivisionIcon division={player.division} size={pixels} $size={pixels} />
    </BadgeTooltip>
  )
}

const RowAvatar = styled(Avatar)<{ $size: number }>`
  width: ${props => props.$size}px;
  height: ${props => props.$size}px;
  flex-shrink: 0;
`

const RowComputerAvatar = styled(ComputerAvatar)<{ $size: number }>`
  width: ${props => props.$size}px;
  height: ${props => props.$size}px;
  flex-shrink: 0;
  color: var(--theme-on-surface-variant);
`

function PlayerAvatar({ player, size }: { player: RosterPlayer; size: IconSize }) {
  const pixels = ICON_SIZES[size].avatar
  return player.userId === undefined ? (
    <RowComputerAvatar size={pixels} $size={pixels} />
  ) : (
    <RowAvatar user={player.name} image={player.avatarUrl} $size={pixels} />
  )
}

const NameTooltip = styled(Tooltip)`
  min-width: 0;
`

const NameText = styled.div<{ $large: boolean; $computer: boolean }>`
  ${props => (props.$large ? titleLarge : titleMedium)};
  ${singleLine};
  min-width: 0;

  color: ${props =>
    props.$computer ? 'var(--theme-on-surface-variant)' : 'var(--theme-on-surface)'};
`

/** A player's name, with the whole of it in a tooltip when it's cut off. */
function PlayerName({ player, large }: { player: RosterPlayer; large: boolean }) {
  const { t } = useTranslation()
  const [nameRef, isNameOverflowing] = useOverflowingElement<HTMLDivElement>()
  const isComputer = player.userId === undefined
  const name = isComputer ? t('game.playerName.computer', 'Computer') : player.name
  return (
    <NameTooltip text={name} position='top' disabled={!isNameOverflowing} tabIndex={-1}>
      <NameText ref={nameRef} $large={large} $computer={isComputer}>
        {name}
      </NameText>
    </NameTooltip>
  )
}

function getResultColor(result: ReconciledResult | undefined): string {
  switch (result) {
    case 'win':
      return 'var(--theme-positive)'
    case 'loss':
      return 'var(--theme-negative)'
    case 'draw':
      return 'var(--theme-on-surface)'
    default:
      return 'var(--theme-on-surface-variant)'
  }
}

const ResultText = styled.span<{ $result: ReconciledResult | undefined; $large: boolean }>`
  ${props => (props.$large ? titleMedium : labelLarge)};
  ${singleLine};
  color: ${props => getResultColor(props.$result)};
`

const TeamResultText = styled.span<{ $result: ReconciledResult }>`
  ${singleLine};
  flex-shrink: 0;
  color: ${props => getResultColor(props.$result)};
`

/** A player's result, or a dash when it has none. */
function PlayerResultText({
  result,
  large = false,
}: {
  result: ReconciledResult | undefined
  large?: boolean
}) {
  const { t } = useTranslation()
  return (
    <ResultText $result={result} $large={large}>
      {result === undefined || result === 'unknown' ? '—' : getResultLabel(result, t)}
    </ResultText>
  )
}

/** Returns the label for a team's shared result in its table's header. */
function getTeamResultLabel(result: Exclude<ReconciledResult, 'unknown'>, t: TFunction): string {
  switch (result) {
    case 'win':
      return t('matchmaking.postGame.outcome.victory', 'Victory')
    case 'loss':
      return t('matchmaking.postGame.outcome.defeat', 'Defeat')
    case 'draw':
      return t('matchmaking.postGame.outcome.draw', 'Draw')
    default:
      return result satisfies never
  }
}

const NumberCellRoot = styled.div<{ $align: 'start' | 'end' }>`
  min-width: 0;
  display: flex;
  align-items: baseline;
  justify-content: ${props => (props.$align === 'start' ? 'flex-start' : 'flex-end')};
  gap: ${NUMBER_DELTA_GAP}px;
`

const NumberText = styled.span<{ $large: boolean }>`
  ${props => (props.$large ? titleMedium : bodyLarge)};
  font-feature-settings: 'tnum' on;
  white-space: nowrap;
  color: var(--theme-on-surface);
`

const DeltaText = styled.span<{ $sign: number }>`
  ${bodyMedium};
  min-width: ${DELTA_WIDTH}px;
  font-feature-settings: 'tnum' on;
  white-space: nowrap;

  color: ${props => {
    if (props.$sign > 0) {
      return 'var(--theme-positive)'
    } else if (props.$sign < 0) {
      return 'var(--theme-negative)'
    } else {
      return 'var(--theme-on-surface-variant)'
    }
  }};
`

const signedNumberFormat = numberFormat({ signDisplay: 'always', maximumFractionDigits: 0 })
const plainNumberFormat = numberFormat({ maximumFractionDigits: 0 })

/** A number with its change after it, the change colored by its sign. */
function NumberWithDelta({
  value,
  delta,
  large,
}: {
  value: number
  delta: number
  large: boolean
}) {
  const format = useFormat(plainNumberFormat)
  const signedFormat = useFormat(signedNumberFormat)
  const roundDelta = Math.round(delta)
  return (
    <>
      <NumberText $large={large}>{format.format(Math.round(value))}</NumberText>
      <DeltaText $sign={Math.sign(roundDelta)}>{signedFormat.format(roundDelta)}</DeltaText>
    </>
  )
}

/** Tooltip content on the inverse surface, with positive and negative colors readable on it. */
const InverseColorTooltipContent = styled(TooltipContent)`
  --theme-positive: var(--theme-positive-invert);
  --theme-negative: var(--theme-negative-invert);
`

const PointsBreakdown = styled.div`
  display: grid;
  grid-template-columns: auto auto;
  column-gap: 12px;

  & > :nth-child(even) {
    text-align: end;
  }
`

const BreakdownDelta = styled.span<{ $sign: number }>`
  color: ${props => {
    if (props.$sign > 0) {
      return 'var(--theme-positive)'
    } else if (props.$sign < 0) {
      return 'var(--theme-negative)'
    } else {
      return 'inherit'
    }
  }};
`

const PointsTooltip = styled(Tooltip)`
  min-width: 0;
`

/** A player's points after the game and their change, with the change's parts in a tooltip. */
function PointsCell({
  change,
  align,
  large,
}: {
  change: ReadonlyDeep<PublicMatchmakingRatingChangeJson>
  align: 'start' | 'end'
  large: boolean
}) {
  const { t } = useTranslation()
  const signedFormat = useFormat(signedNumberFormat)
  const base = Math.round(change.pointsChange - change.bonusUsedChange)
  const bonus = Math.round(change.bonusUsedChange)
  return (
    <PointsTooltip
      text={
        <PointsBreakdown>
          <span>{t('gameDetails.summary.pointsBase', 'Base')}:</span>
          <BreakdownDelta $sign={Math.sign(base)}>{signedFormat.format(base)}</BreakdownDelta>
          <span>{t('gameDetails.summary.pointsBonus', 'Bonus')}:</span>
          <BreakdownDelta $sign={Math.sign(bonus)}>{signedFormat.format(bonus)}</BreakdownDelta>
        </PointsBreakdown>
      }
      ContentComponent={InverseColorTooltipContent}
      position='bottom'
      tabIndex={-1}>
      <NumberCellRoot $align={align}>
        <NumberWithDelta value={change.points} delta={change.pointsChange} large={large} />
      </NumberCellRoot>
    </PointsTooltip>
  )
}

const PlacementTooltip = styled(Tooltip)`
  width: ${NUMBER_CELL_WIDTH}px;
  max-width: 100%;
`

const PlacementPips = styled.div`
  width: 100%;
  display: grid;
  grid-template-columns: repeat(${NUM_PLACEMENT_MATCHES}, minmax(0, 1fr));
  gap: 4px;
`

const PlacementPip = styled.div<{ $filled: boolean }>`
  height: 8px;
  border-radius: 4px;
  background-color: ${props =>
    props.$filled ? 'var(--theme-amber)' : 'var(--theme-grey-blue-container)'};
`

/**
 * A player's MMR after the game and its change, or for a player still in placement matches (who
 * has no MMR yet) a pip per placement match with those played so far filled.
 */
function MmrCell({
  change,
  align,
  large,
}: {
  change: ReadonlyDeep<PublicMatchmakingRatingChangeJson>
  align: 'start' | 'end'
  large: boolean
}) {
  const { t } = useTranslation()
  const placementMatch = getPlacementMatch(change)
  if (placementMatch !== undefined) {
    const label = t('matchmaking.postGame.placementMatch', {
      defaultValue: 'Placement match {{match}} of {{total}}',
      match: placementMatch,
      total: NUM_PLACEMENT_MATCHES,
    })
    return (
      <NumberCellRoot $align={align}>
        <PlacementTooltip text={label} position='bottom' tabIndex={-1}>
          <PlacementPips role='img' aria-label={label}>
            {Array.from({ length: NUM_PLACEMENT_MATCHES }, (_, i) => (
              <PlacementPip key={i} $filled={i < placementMatch} />
            ))}
          </PlacementPips>
        </PlacementTooltip>
      </NumberCellRoot>
    )
  }

  return (
    <NumberCellRoot $align={align}>
      <NumberWithDelta value={change.rating} delta={change.ratingChange} large={large} />
    </NumberCellRoot>
  )
}

/**
 * Hover and press handling shared by a table row and a one on one's panel: the whole of it lights up
 * (the feedback pair included), while only its cells open the player's profile.
 */
function usePlayerTarget(player: RosterPlayer, onOpenProfile: (player: RosterPlayer) => void) {
  const [buttonProps, rippleRef] = useButtonState({
    disabled: player.userId === undefined,
    onClick: () => onOpenProfile(player),
  })
  const { onMouseEnter, onMouseLeave, ...cellProps } = buttonProps
  const { onContextMenu, contextMenuPopoverProps } = useContextMenu()
  return {
    rootProps: {
      onMouseEnter,
      onMouseLeave,
      onContextMenu: player.userId !== undefined ? onContextMenu : undefined,
    },
    cellProps,
    rippleRef,
    contextMenu:
      player.userId !== undefined ? (
        <ConnectedUserContextMenu userId={player.userId} popoverProps={contextMenuPopoverProps} />
      ) : null,
  }
}

interface RosterRowSharedProps {
  showBadges: boolean
  columns: RosterColumns
  /** Whether the row keeps room for a feedback pair, whether or not it has one. */
  reservePair: boolean
  isSelf: boolean
  feedback: GameFeedbackState
  onReport: (userId: SbUserId) => void
  onOpenProfile: (player: RosterPlayer) => void
}

function RosterRow({
  player,
  showBadges,
  columns,
  reservePair,
  isSelf,
  feedback,
  onReport,
  onOpenProfile,
}: RosterRowSharedProps & { player: RosterPlayer }) {
  const { rootProps, cellProps, rippleRef, contextMenu } = usePlayerTarget(player, onOpenProfile)
  return (
    <>
      {contextMenu}
      <RowRoot $self={isSelf} {...rootProps} data-testid='results-roster-row'>
        <Ripple ref={rippleRef} />
        <RowCells type='button' {...cellProps}>
          {showBadges ? <PlayerBadge player={player} size='row' /> : null}
          <PlayerRace player={player} size='row' />
          <PlayerAvatar player={player} size='row' />
          <PlayerName player={player} large={false} />
          {columns === 'result' ? <PlayerResultText result={player.result} /> : null}
          {columns === 'ranked' ? (
            <>
              {player.ratingChange ? (
                <PointsCell change={player.ratingChange} align='end' large={false} />
              ) : (
                <div />
              )}
              {player.ratingChange ? (
                <MmrCell change={player.ratingChange} align='end' large={false} />
              ) : (
                <div />
              )}
            </>
          ) : null}
        </RowCells>
        {reservePair ? (
          <PairSlot>
            {player.userId !== undefined && !isSelf ? (
              <GameFeedbackPair
                userId={player.userId}
                name={player.name}
                feedback={feedback}
                onReport={onReport}
                testNamePrefix='results-roster'
              />
            ) : null}
          </PairSlot>
        ) : null}
      </RowRoot>
    </>
  )
}

/** One team's table, or the single table of a game without teams. */
function RosterTable({
  title,
  teamResult,
  players,
  selfId,
  ...rowProps
}: Omit<RosterRowSharedProps, 'isSelf'> & {
  title: string
  teamResult: Exclude<ReconciledResult, 'unknown'> | undefined
  players: ReadonlyArray<RosterPlayer>
  selfId: SbUserId | undefined
}) {
  const { t } = useTranslation()
  const { showBadges, columns, reservePair } = rowProps
  const leadingColumns = showBadges ? 4 : 3
  return (
    <TableSection aria-label={title}>
      <HeaderRow>
        <HeaderCells>
          <TeamTitle style={{ gridColumn: `1 / span ${leadingColumns}` }}>
            <TeamName>{title}</TeamName>
            {teamResult ? (
              <>
                <TitleSeparator aria-hidden={true}>·</TitleSeparator>
                <TeamResultText $result={teamResult}>
                  {getTeamResultLabel(teamResult, t)}
                </TeamResultText>
              </>
            ) : null}
          </TeamTitle>
          {columns === 'result' ? (
            <ColumnHeader>{t('gameDetails.roster.result', 'Result')}</ColumnHeader>
          ) : null}
          {columns === 'ranked' ? (
            <>
              <ColumnHeader $numeric={true}>
                {t('gameDetails.roster.points', 'Points')}
              </ColumnHeader>
              <ColumnHeader $numeric={true}>{t('gameDetails.summary.mmr', 'MMR')}</ColumnHeader>
            </>
          ) : null}
        </HeaderCells>
        {reservePair ? <PairSlot /> : null}
      </HeaderRow>
      {players.map(player => (
        <RosterRow
          key={player.key}
          player={player}
          isSelf={player.userId !== undefined && player.userId === selfId}
          {...rowProps}
        />
      ))}
    </TableSection>
  )
}

const VersusRoot = styled.div`
  display: flex;
  flex-direction: column;
`

const PanelRoot = styled.div<{ $self: boolean }>`
  --sb-roster-row-background: ${props =>
    props.$self ? 'var(--theme-container-highest)' : 'var(--theme-container-low)'};

  position: relative;
  padding: 16px;

  display: flex;
  align-items: flex-start;
  gap: 12px;

  border-radius: 4px;
  background-color: var(--sb-roster-row-background);
`

const PanelCells = styled.button`
  ${buttonReset};
  min-width: 0;
  flex: 1 1 auto;

  display: flex;
  flex-direction: column;
  gap: 16px;

  color: inherit;
  text-align: start;

  &:disabled {
    cursor: default;
  }
`

const PanelHead = styled.div`
  min-width: 0;
  height: 48px;

  display: flex;
  align-items: center;
  gap: 12px;
`

const PanelStats = styled.div<{ $ranked: boolean }>`
  display: grid;
  grid-template-columns: ${props =>
    props.$ranked ? 'minmax(64px, auto) minmax(128px, auto) minmax(0, 1fr)' : 'auto'};
  column-gap: 16px;
  align-items: baseline;
`

const StatLabel = styled.div`
  ${labelMedium};
  ${singleLine};
  color: var(--theme-on-surface-variant);
`

const PanelPairSlot = styled.div`
  height: 48px;
  flex-shrink: 0;
  display: flex;
  align-items: center;
`

const VersusDivider = styled.div`
  ${labelMedium};
  height: 24px;
  padding-inline: 16px;

  display: flex;
  align-items: center;
  gap: 12px;

  color: var(--theme-outline);

  &::before,
  &::after {
    content: '';
    height: 1px;
    flex: 1 1 0;
    background-color: var(--theme-outline-variant);
  }
`

/** One side of a one on one: the player, with their numbers labeled under their name. */
function VersusPanel({
  player,
  showBadges,
  columns,
  isSelf,
  feedback,
  onReport,
  onOpenProfile,
}: Omit<RosterRowSharedProps, 'reservePair'> & { player: RosterPlayer }) {
  const { t } = useTranslation()
  const { rootProps, cellProps, rippleRef, contextMenu } = usePlayerTarget(player, onOpenProfile)
  const change = player.ratingChange
  return (
    <>
      {contextMenu}
      <PanelRoot $self={isSelf} {...rootProps} data-testid='results-roster-panel'>
        <Ripple ref={rippleRef} />
        <PanelCells type='button' {...cellProps}>
          <PanelHead>
            {showBadges ? <PlayerBadge player={player} size='panel' /> : null}
            <PlayerRace player={player} size='panel' />
            <PlayerAvatar player={player} size='panel' />
            <PlayerName player={player} large={true} />
          </PanelHead>
          {columns !== 'none' ? (
            <PanelStats $ranked={columns === 'ranked'}>
              <StatLabel>{t('gameDetails.roster.result', 'Result')}</StatLabel>
              {columns === 'ranked' ? (
                <>
                  <StatLabel>{t('gameDetails.roster.points', 'Points')}</StatLabel>
                  <StatLabel>{t('gameDetails.summary.mmr', 'MMR')}</StatLabel>
                </>
              ) : null}
              <PlayerResultText result={player.result} large={true} />
              {columns === 'ranked' ? (
                <>
                  {change ? <PointsCell change={change} align='start' large={true} /> : <div />}
                  {change ? <MmrCell change={change} align='start' large={true} /> : <div />}
                </>
              ) : null}
            </PanelStats>
          ) : null}
        </PanelCells>
        {player.userId !== undefined && !isSelf ? (
          <PanelPairSlot>
            <GameFeedbackPair
              userId={player.userId}
              name={player.name}
              feedback={feedback}
              onReport={onReport}
              testNamePrefix='results-roster'
            />
          </PanelPairSlot>
        ) : null}
      </PanelRoot>
    </>
  )
}

/** A team in a roster: its name, and its players in the order they're listed. */
export interface RosterTeam {
  name: string
  players: ReadonlyArray<RosterPlayer>
}

export interface ResultsRosterProps {
  layout: RosterLayout
  /**
   * The game's teams. A one on one lays out its two players however they're split among these;
   * a game without teams passes a single one, headed "Players".
   */
  teams: ReadonlyArray<RosterTeam>
  columns: RosterColumns
  /** Whether the players' rank badges have a column (see `hasRankBadgeColumn`). */
  showBadges: boolean
  /** The current user, whose own row is tinted and never has a feedback pair. */
  selfId: SbUserId | undefined
  feedback: GameFeedbackState
  /** Opens the report dialog for `userId`. */
  onReport: (userId: SbUserId) => void
  /** Opens a player's profile. Only called for human players. */
  onOpenProfile: (player: RosterPlayer) => void
}

/**
 * The players of a game on its results page: a table per team (with the team's result in its
 * header), a single table for a game without teams, or two panels with "vs" between them for a one
 * on one. Rows open the player's profile and have the user context menu; other players the current
 * user can commend or report (or already did) get a Commend / Report pair.
 */
export function ResultsRoster({
  layout,
  teams,
  columns,
  showBadges,
  selfId,
  feedback,
  onReport,
  onOpenProfile,
}: ResultsRosterProps) {
  const { t } = useTranslation()
  const players = teams.flatMap(team => team.players)

  if (layout === 'oneVsOne') {
    // The current user's own side comes first
    const sides = players.toSorted(
      (a, b) => Number(b.userId === selfId) - Number(a.userId === selfId),
    )
    return (
      <RosterCard>
        <VersusRoot>
          {sides.map((player, i) => (
            <React.Fragment key={player.key}>
              {i > 0 ? <VersusDivider>{t('gameDetails.roster.versus', 'vs')}</VersusDivider> : null}
              <VersusPanel
                player={player}
                showBadges={showBadges}
                columns={columns}
                isSelf={player.userId !== undefined && player.userId === selfId}
                feedback={feedback}
                onReport={onReport}
                onOpenProfile={onOpenProfile}
              />
            </React.Fragment>
          ))}
        </VersusRoot>
      </RosterCard>
    )
  }

  const reservePair = players.some(
    p => p.userId !== undefined && p.userId !== selfId && hasGameFeedbackPair(feedback, p.userId),
  )
  const rowProps = { showBadges, columns, reservePair, feedback, onReport, onOpenProfile, selfId }
  return (
    <RosterCard
      style={
        { '--sb-roster-columns': getColumnTemplate(showBadges, columns) } as React.CSSProperties
      }>
      {layout === 'players' ? (
        <RosterTable
          title={t('gameDetails.roster.players', 'Players')}
          teamResult={undefined}
          players={players}
          {...rowProps}
        />
      ) : (
        teams.map((team, i) =>
          team.players.length > 0 ? (
            <RosterTable
              key={i}
              title={team.name}
              teamResult={
                columns !== 'none'
                  ? getTeamResult(
                      team.players.filter(p => p.userId !== undefined).map(p => p.result),
                    )
                  : undefined
              }
              players={team.players}
              {...rowProps}
            />
          ) : null,
        )
      )}
    </RosterCard>
  )
}

/** Returns the names of a game's teams, as its type and map name them. */
function getRosterTeamNames(
  game: ReadonlyDeep<GameRecordJson>,
  map: ReadonlyDeep<MapInfoJson> | undefined,
  t: TFunction,
): string[] {
  const numberedName = (i: number) =>
    t('game.teamName.number', { defaultValue: 'Team {{teamNumber}}', teamNumber: i + 1 })
  if (game.config.gameSource === GameSource.Matchmaking || !map) {
    return game.config.teams.map((_, i) => numberedName(i))
  }

  const names = getTeamNames(
    {
      gameType: game.config.gameType,
      gameSubType: game.config.gameSubType,
      umsForces: map.mapData.umsForces,
    },
    t,
  )
  return game.config.teams.map((_, i) => names[i] ?? numberedName(i))
}

/**
 * The {@link ResultsRoster} for a game, from the store. Rank badges show up once the seasons they
 * depend on load, in a column that is there as soon as the game's rating changes are, so nothing
 * waits on them.
 */
export function ConnectedResultsRoster({
  gameId,
  game,
  map,
  masked,
  selfId,
  feedback,
  onReport,
}: {
  gameId: string
  game: ReadonlyDeep<GameRecordJson>
  map: ReadonlyDeep<MapInfoJson> | undefined
  /** Hides the outcome and everything derived from it. */
  masked: boolean
  selfId: SbUserId | undefined
  feedback: GameFeedbackState
  onReport: (userId: SbUserId) => void
}) {
  const { t } = useTranslation()
  const usersById = useAppSelector(s => s.users.byId)
  const ratingChanges = useAppSelector(s => s.games.mmrChangesById.get(gameId))
  const { season } = useGameSeason(game)

  const layout = getRosterLayout(game.config)
  const teamNames = getRosterTeamNames(game, map, t)
  const teams = getRosterTeams(game, {
    getUser: userId => {
      const user = usersById.get(userId)
      return user ? { name: user.name, avatarUrl: user.avatarUrl } : undefined
    },
    ratingChanges,
    divisions: getDivisionsBeforeGame(game, season, ratingChanges),
  }).map((players, i) => ({ name: teamNames[i], players }))

  return (
    <ResultsRoster
      layout={layout}
      teams={teams}
      columns={getRosterColumns(game, masked)}
      showBadges={hasRankBadgeColumn(game, ratingChanges)}
      selfId={selfId}
      feedback={feedback}
      onReport={onReport}
      onOpenProfile={player => {
        if (player.userId !== undefined) {
          navigateToUserProfile(player.userId, player.name)
        }
      }}
    />
  )
}
