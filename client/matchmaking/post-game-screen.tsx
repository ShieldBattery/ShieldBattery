import { TFunction } from 'i18next'
import React, { useState } from 'react'
import { useTranslation } from 'react-i18next'
import styled, { css } from 'styled-components'
import { ReadonlyDeep } from 'type-fest'
import { getGameDurationString } from '../../common/games/games'
import { matchmakingTypeToLabel } from '../../common/matchmaking'
import { SbUserId } from '../../common/users/sb-user-id'
import { useOverflowingElement } from '../dom/overflowing-element'
import { CommendIcon } from '../games/commend-icon'
import { commendBlockedText, GameFeedbackState, GivenGameFeedback } from '../games/game-feedback'
import { GameStat, getGameStatLabel } from '../games/game-stats'
import { StatBarRow, StatBars } from '../games/stat-bars'
import { shortTimestamp } from '../i18n/date-formats'
import { numberFormat, useFormat } from '../i18n/locale-formats'
import { MaterialIcon } from '../icons/material/material-icon'
import SearchAgainIcon from '../icons/shieldbattery/ic_satellite_dish_black_36px.svg?react'
import { RaceIcon } from '../lobbies/race-icon'
import { FilledButton, OutlinedButton } from '../material/button'
import { LabeledCloseButton } from '../material/labeled-close-button'
import { SegmentedButtonGroup } from '../material/segmented-button'
import { Tooltip } from '../material/tooltip'
import { getRaceColor } from '../styles/colors'
import { styledWithAttrs } from '../styles/styled-with-attrs'
import {
  bodyMedium,
  displayLarge,
  displayMedium,
  labelMedium,
  labelSmall,
  singleLine,
  titleLarge,
  titleMedium,
  titleSmall,
} from '../styles/typography'
import { ElapsedTime } from './elapsed-time'
import { PostGamePlayer, PostGameState } from './post-game-atoms'
import { PostGameStandingStrip, SHORT_WINDOW_QUERY } from './post-game-standing'
import { PostGameStatRow, PostGameStats } from './post-game-stats'
import { getPostGameSides, PostGameOutcome, PostGameStanding } from './post-game-view'
import { DivisionIcon } from './rank-icon'

/** Where a search started from the screen stands. */
export type PostGameSearchStatus =
  | { kind: 'idle' }
  | { kind: 'searching'; startTime?: number }
  | { kind: 'found'; accepted: boolean }

export interface PostGameScreenProps {
  postGame: ReadonlyDeep<PostGameState>
  outcome: PostGameOutcome
  standing: PostGameStanding
  /** The game's length to show, if known. */
  gameLengthMs?: number
  /** What a disputed game's results changed. */
  disputeNotice?: string
  canRequestReview: boolean
  isRequestingReview: boolean
  /**
   * Whether the game's replay file has been saved, so it can be watched. Until then, the screen
   * shows it as still saving, unless the game process didn't exit normally.
   */
  hasReplay: boolean
  feedback: GameFeedbackState
  /** The players' numbers from the game to show. */
  stats: PostGameStats
  /**
   * A player whose numbers the stat bars single out while no player is hovered or focused. Players
   * are otherwise singled out by hovering or focusing their row.
   */
  pinnedHighlightId?: SbUserId
  searchStatus: PostGameSearchStatus
  /** The modes Search again queues for, as a caption. */
  searchCaption: string
  /** Whether the ready-up request for a found match is in flight. */
  readyUpInProgress?: boolean
  onClose: () => void
  onSearchAgain: () => void
  onCancelSearch: () => void
  onReadyUp: () => void
  onWatchReplay: () => void
  onFullDetails: () => void
  onReport: (userId: SbUserId) => void
  onRequestReview: () => void
  onReportBug: () => void
  onRevealPlayed: () => void
  onStatsRevealPlayed: () => void
}

/**
 * The width of a 1v1's card, which gives each side of its header room for a color swatch, rank
 * badge, race icon and feedback slot around the player's name.
 */
const ONE_VS_ONE_CARD_WIDTH = 792

const Root = styled.div`
  position: absolute;
  inset: 0;
  overflow: hidden;

  display: flex;
  align-items: center;
  justify-content: center;

  background-color: var(--theme-surface);
`

const Backdrop = styled.div`
  position: absolute;
  inset: 0;

  background-position: center;
  background-size: cover;

  &::after {
    content: '';
    position: absolute;
    inset: 0;
    background: radial-gradient(
      ellipse at center,
      rgb(16 21 30) 0%,
      rgb(16 21 30 / 0.8) 45%,
      rgb(16 21 30 / 0.35) 75%,
      transparent 100%
    );
  }
`

/**
 * The window width at or below which a team game's card gives its rosters more room: the stat bars
 * narrow and the card comes closer to the window's edges, so each roster row fits a 16-character
 * name between the color swatch, rank badge and race icon and the feedback pair. Rows are larger
 * in windows that aren't short, so those need more width.
 */
const NARROW_WINDOW_QUERY =
  '@media (max-width: 1250px), (max-width: 1320px) and (min-height: 801px)'

const Column = styled.div`
  position: relative;
  width: 100%;
  max-height: 100%;
  padding: 16px 24px;

  ${NARROW_WINDOW_QUERY} {
    padding-inline: 16px;
  }

  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 20px;

  ${SHORT_WINDOW_QUERY} {
    padding-block: 12px;
    gap: 12px;
  }
`

const CloseButton = styled(LabeledCloseButton)`
  position: absolute;
  top: 16px;
  right: 16px;
`

const Header = styled.div`
  max-width: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
`

const Eyebrow = styled.div`
  ${labelMedium};
  color: var(--theme-amber);
  letter-spacing: 1.6px;
  text-transform: uppercase;
`

const Outcome = styled.div<{ $outcome: PostGameOutcome }>`
  ${displayLarge};
  text-transform: uppercase;
  text-align: center;

  ${props => {
    switch (props.$outcome) {
      case 'victory':
      case 'defeat':
        return css`
          font-size: 92px;
          line-height: 92px;
          letter-spacing: 7px;
          color: ${
            props.$outcome === 'victory' ? 'var(--theme-positive)' : 'var(--theme-negative)'
          };
          text-shadow: 0 2px 4px rgb(0 0 0 / 0.6);

          ${SHORT_WINDOW_QUERY} {
            font-size: 59px;
            line-height: 60px;
          }
        `
      default:
        return css`
          line-height: 60px;
          letter-spacing: 4.5px;
          color: var(--theme-on-surface-variant);

          ${SHORT_WINDOW_QUERY} {
            ${displayMedium};
            letter-spacing: 5.6px;
          }
        `
    }
  }}
`

const MatchLine = styled.div`
  ${bodyMedium};
  max-width: 100%;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  justify-content: center;
  column-gap: 8px;

  color: var(--theme-on-surface-variant);
`

const MatchLinePlayer = styled.span`
  display: inline-flex;
  align-items: center;
  gap: 4px;
`

const MatchLineRaceIcon = styled(RaceIcon)`
  width: 20px;
  height: 20px;
`

const MapName = styled.span`
  ${titleSmall};
  color: var(--theme-on-surface);
`

const Card = styled.div<{ $width: number }>`
  width: min(${props => props.$width}px, 100%);
  padding: 24px;

  display: flex;
  flex-direction: column;
  gap: 20px;

  background-color: rgb(from var(--theme-container-high) r g b / 0.92);
  border-radius: 8px;

  ${SHORT_WINDOW_QUERY} {
    padding: 16px 24px;
    gap: 12px;
  }
`

const VersusHead = styled.div`
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
  align-items: center;
  column-gap: 16px;
`

const VersusLabel = styled.div`
  ${labelMedium};
  letter-spacing: 1.6px;
  text-transform: uppercase;
  color: var(--theme-on-surface-variant);
`

/** Tightens the stat bars in short windows. */
const shortWindowStatBars = css`
  ${SHORT_WINDOW_QUERY} {
    --sb-stat-bar-height: 28px;
    --sb-stat-bars-gap: 6px;
    --sb-stat-bar-number-size: 16px;
    --sb-stat-bar-inset: 10px;
  }
`

const PlayerRowRoot = styled.div<{
  $mirrored: boolean
  $self: boolean
  $large: boolean
  $flanking: boolean
  $highlighted: boolean
}>`
  ${props => (props.$large ? titleLarge : titleMedium)};
  position: relative;
  min-width: 0;
  height: ${props => (props.$large ? '40px' : '44px')};
  padding-inline: ${props => (props.$large ? '0' : '8px')};

  display: flex;
  flex-direction: ${props => (props.$mirrored ? 'row-reverse' : 'row')};
  align-items: center;
  gap: 8px;

  border-radius: 4px;
  background-color: ${props =>
    props.$self && !props.$large ? 'var(--theme-container-highest)' : 'transparent'};

  &::after {
    content: '';
    position: absolute;
    inset: 0;

    border-radius: inherit;
    background-color: var(--theme-on-surface);
    opacity: ${props => (props.$highlighted ? 0.08 : 0)};
    pointer-events: none;
    transition: opacity 150ms;
  }

  &:focus-visible {
    outline: 2px solid var(--theme-primary);
    outline-offset: -2px;
  }

  /* A team row's feedback slot (its last child) sits at the row's inner end, away from the name */
  ${props =>
    props.$large
      ? ''
      : css`
          & > :last-child {
            margin-${props.$mirrored ? 'right' : 'left'}: auto;
          }
        `}

  ${props =>
    props.$flanking
      ? css`
          ${NARROW_WINDOW_QUERY} {
            gap: 6px;
          }
        `
      : ''}

  ${SHORT_WINDOW_QUERY} {
    height: 32px;
    ${props => {
      if (props.$large) {
        return css`
          font-size: 22px;
          line-height: 28px;
        `
      } else if (props.$flanking) {
        return titleSmall
      } else {
        return ''
      }
    }}
  }
`

const PlayerBadge = styled(DivisionIcon)`
  width: 1.4em;
  height: 1.4em;
  flex-shrink: 0;
`

/** A swatch of a player's unit colour, scaled with the row's font size. */
const PlayerColorSwatch = styled.div<{ $mirrored: boolean }>`
  width: round(0.7em, 1px);
  height: round(0.7em, 1px);
  flex-shrink: 0;
  margin-${props => (props.$mirrored ? 'left' : 'right')}: round(0.4em, 1px);

  border-radius: 2px;
  background-color: var(--sb-player-color);
  outline: 1px solid rgb(255 255 255 / 0.24);
  outline-offset: -1px;
`

const PlayerRace = styled(RaceIcon)`
  width: 1.2em;
  height: 1.2em;
  flex-shrink: 0;
`

const PlayerNameTooltip = styled(Tooltip)`
  min-width: 0;
`

const PlayerName = styled.div`
  ${singleLine};
  min-width: 0;
`

/**
 * Holds the feedback pair (or the "You" chip), so every row's name ends in the same place whether
 * it has one. `$align` is which end of the slot its content sits at.
 */
const FeedbackSlot = styled.div<{ $align: 'start' | 'end' }>`
  width: 86px;
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: ${props => (props.$align === 'start' ? 'flex-start' : 'flex-end')};

  ${SHORT_WINDOW_QUERY} {
    width: 80px;
  }
`

const SelfChip = styled.span`
  ${labelSmall};
  padding: 0 6px;

  border-radius: 4px;
  background-color: var(--theme-grey-blue-container);
  color: var(--theme-on-surface-variant);
`

const StyledFeedbackGroup = styled(SegmentedButtonGroup)`
  --sb-segment-group-background: transparent;
  --sb-segment-group-border-color: var(--theme-outline);
  --sb-segment-height: 36px;

  ${SHORT_WINDOW_QUERY} {
    --sb-segment-height: 26px;

    & button {
      min-width: 36px;
      padding-inline: 0;
    }

    & button > :first-child {
      width: 18px;
      height: 18px;
      font-size: 18px;
    }
  }
`

const FilledFlagIcon = styledWithAttrs(MaterialIcon, { icon: 'flag', size: 20 })``

const TeamColumns = styled.div`
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  column-gap: 32px;
`

const TeamSide = styled.div`
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
`

const OneVsOneBody = styled.div`
  display: flex;
  flex-direction: column;
  gap: 12px;

  ${SHORT_WINDOW_QUERY} {
    gap: 8px;
  }

  ${shortWindowStatBars};
`

/**
 * A team game's players flanking the stats between them: the user's team on the left, the other
 * team mirrored on the right. The rosters' rows and the stats' rows share one rhythm, so each
 * roster row sits level with a bar.
 */
const Flanked = styled.div`
  display: grid;
  grid-template-columns: minmax(0, 1fr) 456px minmax(0, 1fr);
  align-items: start;
  column-gap: 20px;

  ${NARROW_WINDOW_QUERY} {
    grid-template-columns: minmax(0, 1fr) 268px minmax(0, 1fr);
    column-gap: 8px;

    /* Narrow bars have no room for the larger numbers, whatever the window's height */
    --sb-stat-bar-number-size: 16px;
    --sb-stat-bar-inset: 10px;
  }

  ${shortWindowStatBars};
`

const FlankingSide = styled.div`
  min-width: 0;
  /** Puts the first row level with the first stats row, under the stats' title. */
  padding-top: 34px;

  display: flex;
  flex-direction: column;
  gap: 2px;

  ${SHORT_WINDOW_QUERY} {
    padding-top: 26px;
  }
`

const FlankedMiddle = styled.div`
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: var(--sb-stat-bars-gap, 10px);
`

const statsTitle = css`
  ${labelMedium};
  display: flex;
  align-items: center;
  justify-content: center;

  letter-spacing: 1.6px;
  text-transform: uppercase;
  color: var(--theme-on-surface-variant);
`

const TeamTotalsTitle = styled.div`
  ${statsTitle};
  height: 32px;
  /** Centres each bar on the roster row beside it. */
  margin-bottom: -4px;

  ${SHORT_WINDOW_QUERY} {
    height: 24px;
    margin-bottom: -2px;
  }
`

const OwnStatsRoot = styled.div`
  padding: 12px 16px;
  display: flex;
  flex-direction: column;

  border-radius: 8px;
  background-color: var(--theme-container-low);

  ${SHORT_WINDOW_QUERY} {
    padding: 8px 12px;
  }
`

const OwnStatsTitle = styled.div`
  ${statsTitle};
  height: 24px;
  /** Centres each row on the roster row beside it. */
  margin-bottom: -3px;

  ${SHORT_WINDOW_QUERY} {
    height: 20px;
  }
`

const OwnStatsRow = styled.div`
  height: 46px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;

  & + & {
    border-top: 1px solid rgb(from var(--theme-outline-variant) r g b / 0.5);
  }

  ${SHORT_WINDOW_QUERY} {
    height: 34px;
  }
`

const OwnStatsLabel = styled.span`
  ${bodyMedium};
  ${singleLine};
  min-width: 0;
  color: var(--theme-on-surface-variant);
`

const OwnStatsValue = styled.span`
  ${titleMedium};
  font-feature-settings: 'tnum' on;
  white-space: nowrap;

  ${SHORT_WINDOW_QUERY} {
    ${titleSmall};
  }
`

const NoResultBody = styled.div`
  display: flex;
  flex-direction: column;
  align-items: flex-start;
`

const Actions = styled.div<{ $width: number }>`
  width: min(${props => props.$width}px, 100%);
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto auto;
  align-items: start;
  column-gap: 12px;
`

const SearchColumn = styled.div`
  min-width: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
`

const actionHeight = css`
  min-height: 48px;
`

const SearchButton = styled(FilledButton)`
  ${actionHeight};
  width: 100%;
`

const SecondaryButton = styled(OutlinedButton)`
  ${actionHeight};
`

const WatchButton = styled(SecondaryButton)`
  min-width: 176px;
`

const SearchCaption = styled.div<{ $hidden?: boolean }>`
  ${labelMedium};
  ${singleLine};
  max-width: 100%;
  min-height: 1lh;
  color: var(--theme-on-surface-variant);
  visibility: ${props => (props.$hidden ? 'hidden' : 'visible')};
`

const SearchStatusRoot = styled.div`
  ${actionHeight};
  width: 100%;
  padding-inline: 16px 8px;

  display: flex;
  align-items: center;
  gap: 10px;

  border-radius: 6px;
  background-color: var(--theme-primary-container);
  color: var(--theme-on-primary-container);
`

const SearchStatusTextTooltip = styled(Tooltip)`
  min-width: 0;
  flex-grow: 1;
`

const SearchStatusText = styled.div`
  ${titleSmall};
  ${singleLine};
  min-width: 0;
`

const SearchElapsed = styled(ElapsedTime)`
  ${titleSmall};
  flex-shrink: 0;
  color: var(--theme-on-surface-variant);
  font-feature-settings: 'tnum' on;
`

const SearchCancelButton = styled(OutlinedButton)`
  flex-shrink: 0;
  min-width: 0;
  min-height: 32px;
  padding-inline: 16px;

  border-color: var(--theme-on-surface-variant);
  color: var(--theme-on-primary-container);
`

const SizedSearchAgainIcon = styled(SearchAgainIcon)`
  width: 20px;
  height: auto;
`

function OutcomeHeadline({ outcome }: { outcome: PostGameOutcome }) {
  const { t } = useTranslation()
  let text: string
  switch (outcome) {
    case 'victory':
      text = t('matchmaking.postGame.outcome.victory', 'Victory')
      break
    case 'defeat':
      text = t('matchmaking.postGame.outcome.defeat', 'Defeat')
      break
    case 'draw':
      text = t('matchmaking.postGame.outcome.draw', 'Draw')
      break
    case 'inProgress':
      text = t('matchmaking.postGame.outcome.inProgress', 'In progress')
      break
    case 'disputed':
      text = t('matchmaking.postGame.outcome.disputed', 'Disputed')
      break
    case 'noResult':
      text = t('matchmaking.postGame.outcome.noResult', 'No result')
      break
    default:
      text = outcome satisfies never
  }
  return <Outcome $outcome={outcome}>{text}</Outcome>
}

function MatchLineSide({
  players,
  showNames,
}: {
  players: ReadonlyArray<ReadonlyDeep<PostGamePlayer>>
  showNames: boolean
}) {
  return (
    <MatchLinePlayer>
      {players.map(p =>
        showNames ? (
          <MatchLinePlayer key={p.userId} style={{ color: getRaceColor(p.race) }}>
            <MatchLineRaceIcon race={p.race} />
            {p.name}
          </MatchLinePlayer>
        ) : (
          <MatchLineRaceIcon key={p.userId} race={p.race} ariaLabel={p.name} />
        ),
      )}
    </MatchLinePlayer>
  )
}

function FeedbackPair({
  player,
  align,
  feedback,
  onReport,
}: {
  player: ReadonlyDeep<PostGamePlayer>
  align: 'start' | 'end'
  feedback: GameFeedbackState
  onReport: (userId: SbUserId) => void
}) {
  const { t } = useTranslation()
  const shortTimestampFormat = useFormat(shortTimestamp)
  const given = feedback.givenFeedback(player.userId)
  const isCandidate = feedback.candidates.includes(player.userId)
  if (!given && !isCandidate) {
    return <FeedbackSlot $align={align} />
  }

  const commendBlocked = given
    ? undefined
    : commendBlockedText(
        feedback.commendAvailability(player.userId),
        player.name,
        t,
        shortTimestampFormat,
      )

  return (
    <FeedbackSlot $align={align}>
      <StyledFeedbackGroup<GivenGameFeedback | undefined>
        ariaLabel={t('matchmaking.postGame.feedbackFor', {
          defaultValue: 'Feedback for {{user}}',
          user: player.name,
        })}
        value={given}
        onChange={value => {
          if (value === 'commend') {
            feedback.commend(player.userId, player.name)
          } else if (value === 'report') {
            onReport(player.userId)
          }
        }}
        segments={[
          {
            value: 'commend',
            label: t('gameCommend.action', 'Commend'),
            icon: <CommendIcon size={20} />,
            iconOnly: true,
            color: 'var(--theme-amber)',
            tooltip: commendBlocked,
            disabled: !!given || !!commendBlocked,
            testName: 'post-game-commend',
          },
          {
            value: 'report',
            label: t('gameReport.action', 'Report'),
            icon: <FilledFlagIcon />,
            iconOnly: true,
            color: 'var(--theme-negative)',
            disabled: !!given,
            testName: 'post-game-report',
          },
        ]}
      />
    </FeedbackSlot>
  )
}

/** Lets a row single out its player's numbers while it's hovered or has focus. */
interface RowHighlighting {
  highlighted: boolean
  onHoverChange: (hovered: boolean) => void
  onFocusChange: (focused: boolean) => void
}

/**
 * Returns which player is singled out once `userId`'s row gains (`on`) or loses a hover or focus,
 * given that `current` was singled out by it before.
 */
function updateRowHighlight(
  current: SbUserId | undefined,
  userId: SbUserId,
  on: boolean,
): SbUserId | undefined {
  if (on) {
    return userId
  }
  return current === userId ? undefined : current
}

function PlayerRow({
  player,
  color,
  isSelf,
  mirrored,
  large,
  flanking = false,
  highlighting,
  feedback,
  onReport,
}: {
  player: ReadonlyDeep<PostGamePlayer>
  /** The player's unit colour in the local game as `#rrggbb`, if the game reported one. */
  color?: string
  isSelf: boolean
  mirrored: boolean
  large: boolean
  /** Whether the row is in a roster beside the stats. */
  flanking?: boolean
  highlighting?: RowHighlighting
  feedback: GameFeedbackState
  onReport: (userId: SbUserId) => void
}) {
  const { t } = useTranslation()
  const [nameRef, isNameOverflowing] = useOverflowingElement<HTMLDivElement>()
  // A team row's feedback slot is at the row's inner end, so the pair sits flush against it. A
  // 1v1 header's slot is right beside the name instead, on the side the content is packed to.
  const slotAlign = large === mirrored ? 'end' : 'start'
  return (
    <PlayerRowRoot
      $mirrored={mirrored}
      $self={isSelf}
      $large={large}
      $flanking={flanking}
      $highlighted={!!highlighting?.highlighted}
      data-testid='post-game-player-row'
      tabIndex={highlighting ? 0 : undefined}
      onPointerEnter={highlighting ? () => highlighting.onHoverChange(true) : undefined}
      onPointerLeave={highlighting ? () => highlighting.onHoverChange(false) : undefined}
      onFocus={highlighting ? () => highlighting.onFocusChange(true) : undefined}
      onBlur={
        highlighting
          ? event => {
              if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                highlighting.onFocusChange(false)
              }
            }
          : undefined
      }>
      {color ? (
        <PlayerColorSwatch
          $mirrored={mirrored}
          aria-hidden={true}
          data-testid='post-game-player-color'
          style={{ '--sb-player-color': color } as React.CSSProperties}
        />
      ) : null}
      {player.division ? <PlayerBadge division={player.division} size={44} /> : null}
      <PlayerRace race={player.race} />
      <PlayerNameTooltip
        text={player.name}
        position='top'
        disabled={!isNameOverflowing}
        tabIndex={isNameOverflowing ? 0 : -1}>
        <PlayerName ref={nameRef}>{player.name}</PlayerName>
      </PlayerNameTooltip>
      {isSelf ? (
        <FeedbackSlot $align={slotAlign}>
          {large ? <SelfChip>{t('matchmaking.postGame.you', 'You')}</SelfChip> : null}
        </FeedbackSlot>
      ) : (
        <FeedbackPair player={player} align={slotAlign} feedback={feedback} onReport={onReport} />
      )}
    </PlayerRowRoot>
  )
}

const ownStatsNumberFormat = numberFormat({ maximumFractionDigits: 0 })

const OWN_STATS: ReadonlyArray<Exclude<GameStat, 'mmr'>> = [
  'unitsProduced',
  'unitsKilled',
  'unitsLost',
  'mineralsGathered',
  'gasGathered',
  'apm',
]

/** The user's own numbers, while their team plays on without them. */
function OwnStats({ stats }: { stats: Extract<PostGameStats, { kind: 'own' }>['stats'] }) {
  const { t } = useTranslation()
  const format = useFormat(ownStatsNumberFormat)
  return (
    <OwnStatsRoot data-testid='post-game-own-stats'>
      <OwnStatsTitle>{t('matchmaking.postGame.yourStats', 'Your stats')}</OwnStatsTitle>
      {OWN_STATS.map(stat => {
        const value = stats[stat]
        return (
          <OwnStatsRow key={stat}>
            <OwnStatsLabel>{getGameStatLabel(stat, t)}</OwnStatsLabel>
            <OwnStatsValue>{value !== null ? format.format(value) : '—'}</OwnStatsValue>
          </OwnStatsRow>
        )
      })}
    </OwnStatsRoot>
  )
}

function toStatBarRows(rows: ReadonlyArray<PostGameStatRow>, t: TFunction): StatBarRow[] {
  return rows.map(row => ({
    key: row.stat,
    label: getGameStatLabel(row.stat, t, row.average),
    combine: row.average ? 'average' : 'sum',
    values: row.values,
  }))
}

function SearchStatus({
  status,
  readyUpInProgress,
  onCancelSearch,
  onReadyUp,
}: {
  status: Exclude<PostGameSearchStatus, { kind: 'idle' }>
  readyUpInProgress: boolean
  onCancelSearch: () => void
  onReadyUp: () => void
}) {
  const { t } = useTranslation()
  const [textRef, isTextOverflowing] = useOverflowingElement<HTMLDivElement>()
  if (status.kind === 'found') {
    return (
      <SearchStatusRoot>
        <SearchStatusText>
          {status.accepted
            ? t('gameplayActivity.matchmaking.waitingForPlayers', 'Waiting for other players…')
            : t('gameplayActivity.matchmaking.matchFound', 'Match found!')}
        </SearchStatusText>
        {status.accepted ? null : (
          <FilledButton
            label={t('matchmaking.acceptMatch.readyUp', 'Ready up')}
            disabled={readyUpInProgress}
            onClick={onReadyUp}
          />
        )}
      </SearchStatusRoot>
    )
  }

  const searchingText = t('gameplayActivity.matchmaking.searching', 'Searching for a match…')
  return (
    <SearchStatusRoot data-testid='post-game-search-status'>
      <SizedSearchAgainIcon />
      <SearchStatusTextTooltip
        text={searchingText}
        position='top'
        disabled={!isTextOverflowing}
        tabIndex={isTextOverflowing ? 0 : -1}>
        <SearchStatusText ref={textRef}>{searchingText}</SearchStatusText>
      </SearchStatusTextTooltip>
      {status.startTime !== undefined ? <SearchElapsed startTimeMs={status.startTime} /> : null}
      <SearchCancelButton label={t('common.actions.cancel', 'Cancel')} onClick={onCancelSearch} />
    </SearchStatusRoot>
  )
}

/**
 * The screen shown over the whole app after a matchmaking game: how it went, what it did to the
 * user's standing, the other players (to commend or report), and what to do next.
 */
export function PostGameScreen({
  postGame,
  outcome,
  standing,
  gameLengthMs,
  disputeNotice,
  canRequestReview,
  isRequestingReview,
  hasReplay,
  feedback,
  searchStatus,
  searchCaption,
  readyUpInProgress = false,
  onClose,
  onSearchAgain,
  onCancelSearch,
  onReadyUp,
  onWatchReplay,
  onFullDetails,
  onReport,
  onRequestReview,
  onReportBug,
  onRevealPlayed,
  onStatsRevealPlayed,
  stats,
  pinnedHighlightId,
}: PostGameScreenProps) {
  const { t } = useTranslation()
  const [hoveredId, setHoveredId] = useState<SbUserId>()
  const [focusedId, setFocusedId] = useState<SbUserId>()
  const [ownSide, otherSide] = getPostGameSides(postGame)
  const isOneVsOne = ownSide.length === 1 && otherSide.length === 1
  const isNoResult = outcome === 'noResult'
  const showReplayButton = !isNoResult && (hasReplay || postGame.exitedNormally)
  const isFlanked = !isOneVsOne && stats.kind !== 'none'
  let cardWidth = isOneVsOne ? ONE_VS_ONE_CARD_WIDTH : 960
  if (isFlanked) {
    cardWidth = 1280
  }
  // The actions keep a 1v1's width under a team game's wider card
  let actionsWidth = ONE_VS_ONE_CARD_WIDTH
  if (isNoResult) {
    cardWidth = 560
    actionsWidth = 560
  }

  let lengthText: string | undefined
  if (gameLengthMs !== undefined) {
    const length = getGameDurationString(gameLengthMs)
    lengthText =
      outcome === 'inProgress'
        ? t('matchmaking.postGame.leftAt', { defaultValue: 'Left at {{time}}', time: length })
        : length
  }

  const highlightedId = hoveredId ?? focusedId ?? pinnedHighlightId
  const canHighlight = isFlanked && stats.kind === 'compare'

  const renderRow = (player: ReadonlyDeep<PostGamePlayer>, mirrored: boolean) => (
    <PlayerRow
      key={player.userId}
      player={player}
      color={postGame.localResult?.playerColors[String(player.userId)]}
      isSelf={player.userId === postGame.selfId}
      mirrored={mirrored}
      large={isOneVsOne}
      flanking={isFlanked}
      highlighting={
        canHighlight
          ? {
              highlighted: player.userId === highlightedId,
              onHoverChange: hovered =>
                setHoveredId(id => updateRowHighlight(id, player.userId, hovered)),
              onFocusChange: focused =>
                setFocusedId(id => updateRowHighlight(id, player.userId, focused)),
            }
          : undefined
      }
      feedback={feedback}
      onReport={onReport}
    />
  )

  const statBars =
    stats.kind === 'compare' ? (
      <StatBars
        variant='twoSided'
        sides={[ownSide.map(p => p.userId), otherSide.map(p => p.userId)]}
        rows={toStatBarRows(stats.rows, t)}
        highlightedPlayer={canHighlight ? highlightedId : undefined}
        revealPlayed={postGame.statsRevealPlayed}
        onRevealPlayed={onStatsRevealPlayed}
      />
    ) : undefined

  let players: React.ReactNode
  if (isOneVsOne) {
    const versusHead = (
      <VersusHead>
        {renderRow(ownSide[0], false)}
        <VersusLabel>{t('matchmaking.postGame.versus', 'vs')}</VersusLabel>
        {renderRow(otherSide[0], true)}
      </VersusHead>
    )
    players = statBars ? (
      <OneVsOneBody>
        {versusHead}
        {statBars}
      </OneVsOneBody>
    ) : (
      versusHead
    )
  } else if (isFlanked) {
    players = (
      <Flanked>
        <FlankingSide>{ownSide.map(p => renderRow(p, false))}</FlankingSide>
        {stats.kind === 'own' ? (
          <OwnStats stats={stats.stats} />
        ) : (
          <FlankedMiddle>
            <TeamTotalsTitle>{t('matchmaking.postGame.teamTotals', 'Team totals')}</TeamTotalsTitle>
            {statBars}
          </FlankedMiddle>
        )}
        <FlankingSide>{otherSide.map(p => renderRow(p, true))}</FlankingSide>
      </Flanked>
    )
  } else {
    players = (
      <TeamColumns>
        <TeamSide>{ownSide.map(p => renderRow(p, false))}</TeamSide>
        <TeamSide>{otherSide.map(p => renderRow(p, true))}</TeamSide>
      </TeamColumns>
    )
  }

  return (
    <Root data-testid='post-game-screen'>
      <Backdrop
        style={
          postGame.mapImageUrl ? { backgroundImage: `url(${postGame.mapImageUrl})` } : undefined
        }
      />
      <Column>
        <Header>
          <Eyebrow>
            {t('matchmaking.postGame.mode', {
              defaultValue: 'Ranked {{mode}}',
              mode: matchmakingTypeToLabel(postGame.matchmakingType, t),
            })}
          </Eyebrow>
          <OutcomeHeadline outcome={outcome} />
          <MatchLine>
            <MatchLineSide players={ownSide} showNames={isOneVsOne} />
            <span>{t('matchmaking.postGame.versus', 'vs')}</span>
            <MatchLineSide players={otherSide} showNames={isOneVsOne} />
            {postGame.mapName ? (
              <>
                <span aria-hidden={true}>·</span>
                <MapName>{postGame.mapName}</MapName>
              </>
            ) : null}
            {lengthText && !isNoResult ? (
              <>
                <span aria-hidden={true}>·</span>
                <span>{lengthText}</span>
              </>
            ) : null}
          </MatchLine>
        </Header>

        <Card $width={cardWidth}>
          {isNoResult ? (
            <NoResultBody>
              <OutlinedButton
                label={t('navigation.leftNav.reportBug', 'Report a bug')}
                onClick={onReportBug}
              />
            </NoResultBody>
          ) : (
            <>
              {players}
              <PostGameStandingStrip
                standing={standing}
                disputeNotice={disputeNotice}
                disputeAction={
                  canRequestReview ? (
                    <OutlinedButton
                      label={t('gameDetails.buttonRequestReview', 'Request review')}
                      iconStart='gavel'
                      disabled={isRequestingReview}
                      onClick={onRequestReview}
                    />
                  ) : undefined
                }
                revealPlayed={postGame.revealPlayed}
                onRevealPlayed={onRevealPlayed}
              />
            </>
          )}
        </Card>

        <Actions $width={actionsWidth}>
          <SearchColumn>
            {searchStatus.kind === 'idle' ? (
              <SearchButton
                label={t('matchmaking.postGame.searchAgain', 'Search again')}
                iconStart={<SizedSearchAgainIcon />}
                onClick={onSearchAgain}
                testName='post-game-search-again'
              />
            ) : (
              <SearchStatus
                status={searchStatus}
                readyUpInProgress={readyUpInProgress}
                onCancelSearch={onCancelSearch}
                onReadyUp={onReadyUp}
              />
            )}
            <SearchCaption
              $hidden={searchStatus.kind !== 'idle'}
              aria-hidden={searchStatus.kind !== 'idle'}>
              {searchCaption}
            </SearchCaption>
          </SearchColumn>
          {showReplayButton ? (
            <WatchButton
              label={
                hasReplay
                  ? t('matchmaking.postGame.watchReplay', 'Watch replay')
                  : t('matchmaking.postGame.savingReplay', 'Saving replay…')
              }
              iconStart='videocam'
              disabled={!hasReplay}
              onClick={onWatchReplay}
            />
          ) : null}
          <SecondaryButton
            label={t('matchmaking.postGame.fullDetails', 'Full details')}
            iconEnd='arrow_forward'
            onClick={onFullDetails}
            testName='post-game-full-details'
          />
        </Actions>
      </Column>

      <CloseButton
        label={t('common.actions.close', 'Close')}
        onClick={onClose}
        filled={true}
        testName='post-game-close'
      />
    </Root>
  )
}
