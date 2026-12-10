import { useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { LadderPlayer } from '../../common/ladder/ladder'
import {
  DivisionContext,
  isSoloType,
  MatchmakingDivision,
  matchmakingDivisionToLabel,
  MatchmakingType,
  pointsToMatchmakingDivision,
} from '../../common/matchmaking'
import { Tooltip } from '../material/tooltip'
import { makePublicAssetUrl } from '../network/server-url'

export interface RankIconProps {
  points: number
  divisionContext: Readonly<DivisionContext>
  matchmakingType: MatchmakingType
  className?: string
  /** The pixel size the icon will be displayed at. Defaults to 88px. */
  size?: number
}

const Container = styled.div`
  position: relative;
  width: 88px;
  height: 88px;
`

const StyledImage = styled.img`
  width: 100%;
  height: auto;
`

export function RankIcon({
  points,
  divisionContext,
  matchmakingType,
  className,
  size = 88,
}: RankIconProps) {
  const division = pointsToMatchmakingDivision(isSoloType(matchmakingType), points, divisionContext)
  return <DivisionIcon className={className} size={size} division={division} />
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
}

export function DivisionIcon({ className, division, size }: DivisionIconProps) {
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

  return (
    <Container className={className}>
      <StyledImage
        src={svgUrl}
        srcSet={srcSet}
        sizes={`${size}px`}
        alt={divisionLabel}
        draggable='false'
      />
    </Container>
  )
}

const FixedSizeDivisionIcon = styled(DivisionIcon)<{ $size: number }>`
  flex-shrink: 0;
  width: ${props => props.$size}px;
  height: ${props => props.$size}px;
`

const FixedSizeTooltip = styled(Tooltip)`
  flex-shrink: 0;
`

export interface DivisionIconWithTooltipProps {
  division: MatchmakingDivision
  /** The pixel size the icon is displayed at. */
  size: number
  className?: string
}

/**
 * A division icon, labeled with the division's name in a tooltip, for inline use beside a player's
 * race or name. The tooltip trigger is kept out of the tab order since these sit in lists whose
 * rows are the interactive elements.
 */
export function DivisionIconWithTooltip({
  division,
  size,
  className,
}: DivisionIconWithTooltipProps) {
  const { t } = useTranslation()
  return (
    <FixedSizeTooltip
      className={className}
      text={matchmakingDivisionToLabel(division, t)}
      position='top'
      tabIndex={-1}>
      <FixedSizeDivisionIcon division={division} size={size} $size={size} />
    </FixedSizeTooltip>
  )
}

const DivisionIconSpacerRoot = styled.div<{ $size: number }>`
  flex-shrink: 0;
  width: ${props => props.$size}px;
  height: ${props => props.$size}px;
`

/**
 * An empty box the size of a {@link DivisionIconWithTooltip}, for rows without a division in a list
 * where other rows have one, so the content after it stays aligned.
 */
export function DivisionIconSpacer({ size, className }: { size: number; className?: string }) {
  return <DivisionIconSpacerRoot className={className} $size={size} aria-hidden={true} />
}

export interface PlayerDivisionIconProps {
  /** The player's division, if known. */
  division: MatchmakingDivision | undefined
  /** The pixel size the icon is displayed at. */
  size: number
  /**
   * Whether to leave an empty space where the icon would be when there is no division. Set it
   * when other players in the same list have one, so what follows stays aligned.
   */
  reserveSpace: boolean
  className?: string
}

/**
 * A player's division icon with its tooltip (see {@link DivisionIconWithTooltip}), an empty space
 * in its place (see {@link DivisionIconSpacer}) for a player without one in a list where others
 * have one, or nothing.
 */
export function PlayerDivisionIcon({
  division,
  size,
  reserveSpace,
  className,
}: PlayerDivisionIconProps) {
  if (division !== undefined) {
    return <DivisionIconWithTooltip className={className} division={division} size={size} />
  }
  return reserveSpace ? <DivisionIconSpacer className={className} size={size} /> : null
}

export interface LadderPlayerIconProps {
  player: Readonly<LadderPlayer>
  divisionContext: Readonly<DivisionContext>
  className?: string
  /** The pixel size the icon will be displayed at. Defaults to 88px. */
  size?: number
}

export function LadderPlayerIcon({
  player,
  divisionContext,
  className,
  size,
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
      />
    )
  }
}
