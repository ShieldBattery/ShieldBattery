import { useLayoutEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import styled, { css } from 'styled-components'
import {
  DivisionContext,
  matchmakingDivisionToLabel,
  matchmakingTypeToLabel,
} from '../../common/matchmaking'
import { RaceChar } from '../../common/races'
import { urlPath } from '../../common/urls'
import { SbUser } from '../../common/users/sb-user'
import { observeResize } from '../dom/dimension-hooks'
import { useFormat } from '../i18n/locale-formats'
import { LadderPlayerIcon } from '../matchmaking/rank-icon'
import { Tooltip } from '../material/tooltip'
import { getRaceTheme } from '../styles/colors'
import {
  bodyLarge,
  bodyMedium,
  bodySmall,
  labelMedium,
  singleLine,
  sofiaSans,
} from '../styles/typography'
import { useFittedFontSize } from './fitted-name'
import { ladderFigureFormat } from './ladder-figure-format'
import { PROFILE_MOBILE_INSET, PROFILE_WIDE_INSET } from './profile-layout'
import {
  fitLaddersToSlots,
  getLadderSlotCount,
  hasLadderRank,
  isInPlacements,
  LADDER_COLUMN_GAP,
  LADDER_COLUMN_WIDTH,
  ProfileLadder,
} from './profile-ranks'
import { ProfileRecord } from './profile-record'
import { ProfileSectionLink } from './profile-section-header'
import { UserProfileSubPage } from './user-profile-sub-page'

/** The type sizes of one ladder's text stack, which differ between the row's layouts. */
interface LadderTextSizes {
  divisionSize: number
  /** The smallest size the division name shrinks to when it is wider than its column. */
  divisionMinSize: number
  divisionLine: number
  pointsSize: number
  pointsLine: number
  /** Sets the rank, record and rating lines at 13px instead of 14px. */
  small: boolean
  centered: boolean
}

const WIDE_SIZES: LadderTextSizes = {
  divisionSize: 30,
  divisionMinSize: 22,
  divisionLine: 34,
  pointsSize: 22,
  pointsLine: 28,
  small: false,
  centered: true,
}
const WIDE_SINGLE_SIZES: LadderTextSizes = {
  divisionSize: 40,
  // The text beside a single disc is as wide as it needs to be, so the name never shrinks.
  divisionMinSize: 40,
  divisionLine: 44,
  pointsSize: 28,
  pointsLine: 32,
  small: false,
  centered: false,
}
const MOBILE_SIZES: LadderTextSizes = {
  divisionSize: 22,
  divisionMinSize: 16,
  divisionLine: 26,
  pointsSize: 18,
  pointsLine: 24,
  small: true,
  centered: true,
}
const MOBILE_SINGLE_SIZES: LadderTextSizes = {
  divisionSize: 28,
  divisionMinSize: 28,
  divisionLine: 32,
  pointsSize: 20,
  pointsLine: 26,
  small: true,
  centered: false,
}

const Disc = styled.div<{ $size?: number }>`
  width: ${props => (props.$size ? `${props.$size}px` : '100%')};
  aspect-ratio: 1;
  flex-shrink: 0;

  display: flex;
  align-items: center;
  justify-content: center;

  background-color: var(--theme-container-highest);
  border: 1px solid var(--theme-outline-variant);
  border-radius: 50%;
`

const Badge = styled(LadderPlayerIcon)<{ $size: number }>`
  width: ${props => props.$size}px;
  height: ${props => props.$size}px;
  flex-shrink: 0;
`

/** The wide layout's row of ladder columns. Its top overlaps the bottom of the hero. */
const WideRow = styled.div`
  position: relative;
  margin-top: -76px;
  padding-inline: ${PROFILE_WIDE_INSET};

  display: flex;
  align-items: flex-start;
  gap: ${LADDER_COLUMN_GAP}px;

  & > [data-hidden='true'] {
    display: none;
  }
`

const WideColumn = styled.div`
  width: ${LADDER_COLUMN_WIDTH}px;
  flex-shrink: 0;
`

const WideColumnText = styled.div`
  margin-top: 16px;
`

const AllLaddersSlot = styled.div`
  width: ${LADDER_COLUMN_WIDTH}px;
  height: ${LADDER_COLUMN_WIDTH}px;
  flex-shrink: 0;

  display: flex;
  align-items: center;
  justify-content: center;
`

const SingleRow = styled.div<{ $mobile: boolean }>`
  position: relative;
  margin-top: ${props => (props.$mobile ? -60 : -92)}px;
  padding-inline: ${props => (props.$mobile ? PROFILE_MOBILE_INSET : PROFILE_WIDE_INSET)};

  display: flex;
  align-items: flex-start;
  gap: ${props => (props.$mobile ? 16 : 32)}px;
`

/** Starts the text just below the hero's bottom edge, beside the disc that straddles it. */
const SingleText = styled.div<{ $mobile: boolean }>`
  min-width: 0;
  padding-top: ${props => (props.$mobile ? 68 : 108)}px;
`

/**
 * The widest a column of the narrow layout's grid gets, so its disc (which fills the column) stays
 * in proportion to its fixed-size badge on windows wider than a phone.
 */
const MOBILE_COLUMN_MAX_WIDTH = 120

const MobileRow = styled.div`
  position: relative;
  margin-top: -48px;
  padding-inline: ${PROFILE_MOBILE_INSET};

  display: grid;
  grid-template-columns: repeat(3, minmax(0, ${MOBILE_COLUMN_MAX_WIDTH}px));
  gap: 28px 16px;
`

const MobileColumn = styled.div`
  min-width: 0;
`

const MobileColumnText = styled.div`
  margin-top: 12px;
`

export interface ProfileRanksRowProps {
  user: SbUser
  /** The ladders to show, in order. Must not be empty. */
  ladders: ReadonlyArray<ProfileLadder>
  /** The player's main race, which tints the ladder labels. */
  race: RaceChar | undefined
  divisionContext: Readonly<DivisionContext>
  /** Uses the narrow (mobile web) layout. */
  mobile: boolean
}

/**
 * The ladders a player is ranked on this season, as rank discs that overlap the bottom of the
 * profile hero. Must directly follow the hero, which leaves room for the row in its bottom padding.
 */
export function ProfileRanksRow({
  user,
  ladders,
  race,
  divisionContext,
  mobile,
}: ProfileRanksRowProps) {
  if (ladders.length === 1) {
    const ladder = ladders[0]
    return (
      <SingleRow $mobile={mobile}>
        <Disc $size={mobile ? 120 : 184}>
          <Badge
            player={ladder.player}
            divisionContext={divisionContext}
            size={mobile ? 94 : 144}
            $size={mobile ? 94 : 144}
          />
        </Disc>
        <SingleText $mobile={mobile}>
          <LadderText
            ladder={ladder}
            race={race}
            sizes={mobile ? MOBILE_SINGLE_SIZES : WIDE_SINGLE_SIZES}
          />
        </SingleText>
      </SingleRow>
    )
  }

  if (mobile) {
    return (
      <MobileRow>
        {ladders.map(ladder => (
          <MobileColumn key={ladder.matchmakingType}>
            <Disc>
              <Badge
                player={ladder.player}
                divisionContext={divisionContext}
                size={84}
                $size={84}
              />
            </Disc>
            <MobileColumnText>
              <LadderText ladder={ladder} race={race} sizes={MOBILE_SIZES} />
            </MobileColumnText>
          </MobileColumn>
        ))}
      </MobileRow>
    )
  }

  return (
    <WideRanksRow user={user} ladders={ladders} race={race} divisionContext={divisionContext} />
  )
}

function WideRanksRow({
  user,
  ladders,
  race,
  divisionContext,
}: Omit<ProfileRanksRowProps, 'mobile'>) {
  const { t } = useTranslation()
  const rowRef = useRef<HTMLDivElement>(null)

  // Every column is rendered, and the ones that don't fit on the row's line are hidden here, before
  // the row is painted, so a row with more ladders than fit never shows them overflowing.
  useLayoutEffect(() => {
    const row = rowRef.current
    if (!row) {
      return () => {}
    }

    const update = () => {
      const style = getComputedStyle(row)
      const contentWidth =
        row.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
      const { shown, hasMore } = fitLaddersToSlots(ladders, getLadderSlotCount(contentWidth))
      for (const child of row.children) {
        const elem = child as HTMLElement
        const index = elem.dataset.ladderIndex
        const hidden = index !== undefined ? Number(index) >= shown.length : !hasMore
        elem.dataset.hidden = hidden ? 'true' : 'false'
      }
    }
    update()
    return observeResize(row, update)
  }, [ladders])

  return (
    <WideRow ref={rowRef}>
      {ladders.map((ladder, i) => (
        <WideColumn key={ladder.matchmakingType} data-ladder-index={i}>
          <Disc $size={LADDER_COLUMN_WIDTH}>
            <Badge
              player={ladder.player}
              divisionContext={divisionContext}
              size={119}
              $size={119}
            />
          </Disc>
          <WideColumnText>
            <LadderText ladder={ladder} race={race} sizes={WIDE_SIZES} />
          </WideColumnText>
        </WideColumn>
      ))}
      <AllLaddersSlot>
        <ProfileSectionLink
          label={t('users.profile.ranks.allLadders', 'All ladders')}
          href={urlPath`/users/${user.id}/${user.name}/${UserProfileSubPage.Stats}`}
        />
      </AllLaddersSlot>
    </WideRow>
  )
}

const TextStack = styled.div<{ $centered: boolean }>`
  text-align: ${props => (props.$centered ? 'center' : 'start')};
`

const LadderLabel = styled.div<{ $race: RaceChar | undefined }>`
  ${labelMedium};
  ${singleLine};
  color: ${props => getRaceTheme(props.$race).light};
`

const DivisionNameRoot = styled.div<{ $line: number }>`
  ${sofiaSans};
  font-weight: 700;
  line-height: ${props => props.$line}px;
  letter-spacing: -0.3px;
  color: var(--theme-on-surface);
  white-space: nowrap;
`

const DivisionNameText = styled.span`
  display: inline-block;
`

/**
 * The division name on one line, shrunk (down to `minSize`) when it is wider than its column, as
 * some languages' names are on the narrow layout.
 */
function DivisionName({
  label,
  size,
  minSize,
  line,
}: {
  label: string
  size: number
  minSize: number
  line: number
}) {
  const rootRef = useRef<HTMLDivElement>(null)
  const textRef = useRef<HTMLSpanElement>(null)
  useFittedFontSize(rootRef, textRef, label, size, minSize)

  return (
    <DivisionNameRoot ref={rootRef} $line={line}>
      <DivisionNameText ref={textRef} style={{ fontSize: size }}>
        {label}
      </DivisionNameText>
    </DivisionNameRoot>
  )
}

const Points = styled.div<{ $centered: boolean }>`
  margin-top: 2px;

  display: flex;
  align-items: baseline;
  justify-content: ${props => (props.$centered ? 'center' : 'flex-start')};
  gap: 5px;

  white-space: nowrap;
`

const PointsValue = styled.span<{ $size: number; $line: number }>`
  ${sofiaSans};
  font-size: ${props => props.$size}px;
  font-weight: 700;
  line-height: ${props => props.$line}px;
  color: var(--theme-on-surface);
  font-variant-numeric: tabular-nums;
`

const PointsLabel = styled.span`
  ${bodySmall};
  color: var(--color-grey-blue80);
`

const smallLine = css`
  font-size: 13px;
  line-height: 18px;
`

const RankRecordLine = styled.div<{ $small: boolean }>`
  ${bodyMedium};
  ${props => (props.$small ? smallLine : '')};
  margin-top: 4px;
  color: var(--theme-on-surface-variant);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;

  /* Set while the line is too wide for its column: rank and record each get a line, no dot. */
  &[data-stacked='true'] {
    white-space: normal;

    & > [data-part] {
      display: block;
    }

    & > [data-part='dot'] {
      display: none;
    }
  }
`

const RankValue = styled.span`
  font-weight: 600;
  color: var(--theme-on-surface);
`

const RatingLine = styled.div<{ $small: boolean }>`
  ${bodyMedium};
  ${props => (props.$small ? smallLine : '')};
  color: var(--color-grey-blue80);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
`

const PlacementsRating = styled(Tooltip)`
  display: inline-block;
`

/**
 * One ladder's text, heaviest first: the ladder, the division, points (the primary figure), rank and
 * record, and rating (the quietest line).
 */
function LadderText({
  ladder,
  race,
  sizes,
}: {
  ladder: ProfileLadder
  race: RaceChar | undefined
  sizes: LadderTextSizes
}) {
  const { t } = useTranslation()
  const figure = useFormat(ladderFigureFormat)
  const { player } = ladder
  const points = Math.round(player.points)

  const ratingText = t('users.profile.ranks.rating', {
    defaultValue: '{{rating}} rating',
    rating: isInPlacements(player) ? '\u2014' : figure.format(player.rating),
  })

  return (
    <TextStack $centered={sizes.centered}>
      <LadderLabel $race={race}>{matchmakingTypeToLabel(ladder.matchmakingType, t)}</LadderLabel>
      <DivisionName
        label={matchmakingDivisionToLabel(ladder.division, t)}
        size={sizes.divisionSize}
        minSize={sizes.divisionMinSize}
        line={sizes.divisionLine}
      />
      <Points $centered={sizes.centered}>
        <PointsValue $size={sizes.pointsSize} $line={sizes.pointsLine}>
          {figure.format(points)}
        </PointsValue>
        <PointsLabel>
          {t('users.profile.ranks.points', {
            defaultValue_one: 'point',
            defaultValue: 'points',
            count: points,
          })}
        </PointsLabel>
      </Points>
      <RankAndRecord ladder={ladder} small={sizes.small} />
      <RatingLine $small={sizes.small}>
        {isInPlacements(player) ? (
          <PlacementsRating
            text={t(
              'users.profile.stats.ratingInPlacements',
              'Rating is hidden during placement matches.',
            )}
            position='bottom'>
            {ratingText}
          </PlacementsRating>
        ) : (
          ratingText
        )}
      </RatingLine>
    </TextStack>
  )
}

/**
 * `#rank · wins–losses` on one line, or rank and record on a line each when that is wider than the
 * column. The rank is left out for a player who isn't on the ladder's ranking.
 */
function RankAndRecord({ ladder, small }: { ladder: ProfileLadder; small: boolean }) {
  const figure = useFormat(ladderFigureFormat)
  const lineRef = useRef<HTMLDivElement>(null)
  const { player } = ladder
  const showRank = hasLadderRank(player)

  useLayoutEffect(() => {
    const line = lineRef.current
    if (!line || !showRank) {
      return () => {}
    }

    const update = () => {
      line.dataset.stacked = 'false'
      line.dataset.stacked = line.scrollWidth > line.clientWidth ? 'true' : 'false'
    }
    update()
    const stopObservingResize = observeResize(line, update)
    // The web font changes the line's width when it arrives, which the column's size can't tell us
    // about.
    let cancelled = false
    document.fonts.ready
      .then(() => {
        if (!cancelled) {
          update()
        }
      })
      .catch(() => {})

    return () => {
      cancelled = true
      stopObservingResize()
    }
  }, [showRank, player.rank, player.wins, player.losses])

  return (
    <RankRecordLine ref={lineRef} $small={small}>
      {showRank ? (
        <>
          <RankValue data-part='rank'>#{figure.format(player.rank)}</RankValue>
          <span data-part='dot'> · </span>
        </>
      ) : null}
      <span data-part='record'>
        <ProfileRecord wins={player.wins} losses={player.losses} variant='inline' />
      </span>
    </RankRecordLine>
  )
}

const NoRanksRoot = styled.div<{ $mobile: boolean }>`
  margin-top: ${props => (props.$mobile ? 20 : 28)}px;
  padding-inline: ${props => (props.$mobile ? PROFILE_MOBILE_INSET : PROFILE_WIDE_INSET)};

  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 12px;
`

const NoRanksText = styled.span`
  ${bodyLarge};
  color: var(--theme-on-surface-variant);
`

/**
 * Takes the place of the ranks row for a player who has played games but has no ladder to show
 * this season.
 */
export function ProfileNoRanks({
  user,
  seasonName,
  mobile,
}: {
  user: SbUser
  seasonName: string
  mobile: boolean
}) {
  const { t } = useTranslation()

  return (
    <NoRanksRoot $mobile={mobile}>
      <NoRanksText>
        {t('users.profile.ranks.noRankedGames', {
          defaultValue: 'No ranked games in {{season}}',
          season: seasonName,
        })}
      </NoRanksText>
      <ProfileSectionLink
        label={t('users.profile.ranks.pastSeasons', 'Past seasons')}
        href={urlPath`/users/${user.id}/${user.name}/${UserProfileSubPage.Seasons}`}
      />
    </NoRanksRoot>
  )
}
