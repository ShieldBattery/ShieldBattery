import { useTranslation } from 'react-i18next'
import styled, { css } from 'styled-components'
import { LadderPlayer } from '../../common/ladder/ladder'
import {
  DivisionContext,
  isSoloType,
  MatchmakingDivision,
  matchmakingDivisionToLabel,
  MatchmakingType,
  pointsToMatchmakingDivision,
} from '../../common/matchmaking'
import { makePublicAssetUrl } from '../network/server-url'
import { sofiaSans } from '../styles/typography'

export interface RankIconProps {
  points: number
  divisionContext: Readonly<DivisionContext>
  matchmakingType: MatchmakingType
  className?: string
  /** The pixel size the icon will be displayed at. Defaults to 88px. */
  size?: number
  /** The player's ladder rank. Only affects the Champion division. */
  rank?: number
  /** Whether a Champion's rank number is drawn over the badge. Defaults to true. */
  showRankNumber?: boolean
}

export type ChampionTier = 'top100' | 'top50' | 'top10' | '3' | '2' | '1'

/** Returns the Champion art tier for a ladder rank, or undefined if the rank has none. */
export function getChampionTier(rank: number | undefined): ChampionTier | undefined {
  if (rank === undefined || !Number.isFinite(rank) || rank < 1) {
    return undefined
  } else if (rank <= 3) {
    return String(rank) as ChampionTier
  } else if (rank <= 10) {
    return 'top10'
  } else if (rank <= 50) {
    return 'top50'
  } else if (rank <= 100) {
    return 'top100'
  }
  return undefined
}

/** Whether the tier art for a rank visibly extends past the badge's box. */
export function championArtOverflows(rank: number | undefined): boolean {
  const tier = getChampionTier(rank)
  return tier !== undefined && tier !== 'top100'
}

/** Smallest badge size at which the larger tier art is used instead of the plain badge. */
const TIER_ART_MIN_SIZE = 40

// The tier art is drawn on a 512px viewBox where the plain badge is 352px, centred.
const TIER_ART_SCALE = 512 / 352

const Container = styled.div`
  position: relative;
  width: 88px;
  height: 88px;
  container-type: inline-size;
`

const StyledImage = styled.img`
  width: 100%;
  height: auto;
`

const TierImage = styled.img`
  position: absolute;
  top: 50%;
  left: 50%;
  width: ${TIER_ART_SCALE * 100}%;
  max-width: none;
  height: auto;
  transform: translate(-50%, -50%);
  pointer-events: none;
`

function getPlateFontSize(digits: number, topRank: boolean): string {
  if (topRank) {
    return '20.5cqw'
  } else if (digits >= 4) {
    return '12.8cqw'
  } else if (digits === 3) {
    return '16cqw'
  }
  return '17.5cqw'
}

// Colors are the Champion art's own palette. The number's `top` sits on the wide body of the
// art's shield-shaped plate rather than the center of its bounding box, because the plate has a
// narrow neck. The sizes are fractions of the badge width (cqw) so the number follows CSS resizing.
const RankNumber = styled.span<{ $digits: number; $topRank: boolean }>`
  position: absolute;
  top: 83.4%;
  left: 50%;
  transform: translate(-50%, -50%);
  ${sofiaSans};
  font-weight: 700;
  font-size: ${props => getPlateFontSize(props.$digits, props.$topRank)};
  line-height: 1;
  white-space: nowrap;
  letter-spacing: ${props => (props.$digits >= 4 ? '-0.01em' : '0')};
  text-align: center;
  pointer-events: none;
  color: #ffe9c4;
  text-shadow: 0 1px 0 rgb(84 18 4 / 0.9);

  ${props => (props.$topRank ? 'top: 83.7%;' : '')}

  @container (width < 80px) {
    top: 82%;
    ${props =>
      props.$topRank
        ? css`
            font-size: max(13px, 22cqw);
            height: max(16px, 28cqw);
            min-width: max(19px, 34cqw);
          `
        : css`
            font-size: max(11px, 19cqw);
            height: max(14px, 25cqw);
            min-width: max(17px, 30cqw);
          `}
    padding: 0 4px;
    box-sizing: border-box;
    display: flex;
    align-items: center;
    justify-content: center;
    background: linear-gradient(180deg, #cf4c1d 0%, #8c1e10 100%);
    border: 1px solid #f0b272;
    border-radius: 4px;
    box-shadow: 0 1px 2px rgb(0 0 0 / 0.5);
  }

  @container (width < 36px) {
    display: none;
  }
`

export function RankIcon({
  points,
  divisionContext,
  matchmakingType,
  className,
  size = 88,
  rank,
  showRankNumber,
}: RankIconProps) {
  const division = pointsToMatchmakingDivision(isSoloType(matchmakingType), points, divisionContext)
  return (
    <DivisionIcon
      className={className}
      size={size}
      division={division}
      rank={rank}
      showRankNumber={showRankNumber}
    />
  )
}

export interface UnratedIconProps {
  className?: string
  /** The pixel size the icon will be displayed at. Defaults to 88px. */
  size?: number
}

export function UnratedIcon({ className, size = 88 }: UnratedIconProps) {
  return <DivisionIcon className={className} size={size} division={MatchmakingDivision.Unrated} />
}

export interface DivisionIconProps {
  division: MatchmakingDivision
  className?: string
  /** The pixel size the icon will be displayed at. Defaults to 88px. */
  size?: number
  /**
   * The player's ladder rank in the mode. Only has an effect for the Champion division with a rank
   * of at least 1.
   */
  rank?: number
  /** Whether a ranked Champion's number is drawn over the badge. Defaults to true. */
  showRankNumber?: boolean
}

export function DivisionIcon({
  className,
  division,
  size,
  rank,
  showRankNumber = true,
}: DivisionIconProps) {
  const { t } = useTranslation()
  const encodedDivision = encodeURIComponent(division)
  const svgUrl = makePublicAssetUrl(`images/ranks/${encodedDivision}.svg`)
  const srcSet = `
    ${makePublicAssetUrl(`/images/ranks/${encodedDivision}-22px.png`)} 22w,
    ${makePublicAssetUrl(`/images/ranks/${encodedDivision}-44px.png`)} 44w,
    ${makePublicAssetUrl(`/images/ranks/${encodedDivision}-88px.png`)} 88w,
    ${svgUrl} 176w
  `
  const divisionLabel = matchmakingDivisionToLabel(division, t)

  const hasRank = division === MatchmakingDivision.Champion && rank !== undefined && rank >= 1
  const tier = hasRank ? getChampionTier(rank) : undefined

  return (
    <Container className={className}>
      {tier !== undefined && (size ?? 88) >= TIER_ART_MIN_SIZE ? (
        <TierImage
          src={makePublicAssetUrl(`images/ranks/champion-${tier}.svg`)}
          alt={divisionLabel}
          draggable='false'
        />
      ) : (
        <StyledImage
          src={svgUrl}
          srcSet={srcSet}
          sizes={`${size}px`}
          alt={divisionLabel}
          draggable='false'
        />
      )}
      {hasRank && showRankNumber ? (
        <RankNumber $digits={String(rank).length} $topRank={rank <= 3}>
          {rank}
        </RankNumber>
      ) : null}
    </Container>
  )
}

export interface LadderPlayerIconProps {
  player: Readonly<LadderPlayer>
  divisionContext: Readonly<DivisionContext>
  className?: string
  /** The pixel size the icon will be displayed at. Defaults to 88px. */
  size?: number
  /** Whether a ranked Champion's number is drawn over the badge. Defaults to true. */
  showRankNumber?: boolean
}

export function LadderPlayerIcon({
  player,
  divisionContext,
  className,
  size,
  showRankNumber,
}: LadderPlayerIconProps) {
  if (player.wins + player.losses === 0) {
    return <UnratedIcon className={className} size={size} />
  } else {
    return (
      <RankIcon
        points={player.points}
        divisionContext={divisionContext}
        matchmakingType={player.matchmakingType}
        className={className}
        size={size}
        rank={player.rank}
        showRankNumber={showRankNumber}
      />
    )
  }
}
