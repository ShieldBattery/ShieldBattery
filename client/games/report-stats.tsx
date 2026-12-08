import styled, { css } from 'styled-components'
import { Link } from 'wouter'
import { Tooltip } from '../material/tooltip'
import { ContainerLevel, containerStyles } from '../styles/colors'
import { labelMedium, titleMedium } from '../styles/typography'

/** How a set of a user's game reports were resolved. */
export interface GameReportUserStats {
  total: number
  actioned: number
  dismissed: number
  abusive: number
  duplicate: number
  pending: number
}

const StatsGrid = styled.div<{ $columns: number }>`
  display: grid;
  grid-template-columns: repeat(${props => props.$columns}, minmax(0, 1fr));
  gap: 8px;
`

const statTileStyles = css`
  ${containerStyles(ContainerLevel.Normal)};

  padding: 8px 4px;

  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 2px;

  border-radius: 4px;
`

const StatTile = styled.div`
  ${statTileStyles};
`

const StatLinkTooltip = styled(Tooltip)`
  display: flex;
  flex-direction: column;
`

const StatLinkTile = styled(Link)`
  ${statTileStyles};

  &:link,
  &:visited {
    text-decoration: none;
  }

  &:hover,
  &:focus-visible {
    background-color: rgb(from var(--theme-on-surface) r g b / 0.08);
    text-decoration: none;
  }
`

const StatValue = styled.div<{ $color: string }>`
  ${titleMedium};
  color: ${props => props.$color};
  font-variant-numeric: tabular-nums;
`

const StatLabel = styled.div`
  ${labelMedium};
  color: var(--theme-on-surface-variant);
`

function Stat({
  label,
  value,
  accent,
  href,
}: {
  label: string
  value: number
  /** Tint applied when the value is nonzero, for stats that are a signal for this user. */
  accent?: 'negative' | 'amber'
  /** Where the tile links to, if anywhere. */
  href?: string
}) {
  let color = 'var(--theme-on-surface)'
  if (value === 0) {
    color = 'var(--theme-on-surface-variant)'
  } else if (accent === 'negative') {
    color = 'var(--theme-negative)'
  } else if (accent === 'amber') {
    color = 'var(--theme-amber)'
  }

  const content = (
    <>
      <StatValue $color={color}>{value}</StatValue>
      <StatLabel>{label}</StatLabel>
    </>
  )

  return href ? (
    <StatLinkTooltip text='View these reports' position='top' tabIndex={-1}>
      <StatLinkTile href={href}>{content}</StatLinkTile>
    </StatLinkTooltip>
  ) : (
    <StatTile>{content}</StatTile>
  )
}

/**
 * Tiles with how a set of a user's game reports were resolved: the total, then each resolution.
 */
export function ReportResolutionStats({
  stats,
  highlight,
  columns,
  totalHref,
  className,
}: {
  stats: GameReportUserStats
  /**
   * The credibility signal for this user: actioned reports against a reported player, or abusive
   * reports from a reporter. Tinted when nonzero.
   */
  highlight: 'actioned' | 'abusive'
  /** How many tiles go on each row. */
  columns: 3 | 6
  /** Where the Total tile links to, if anywhere. */
  totalHref?: string
  className?: string
}) {
  return (
    <StatsGrid $columns={columns} className={className}>
      <Stat label='Total' value={stats.total} href={totalHref} />
      <Stat label='Pending' value={stats.pending} />
      <Stat
        label='Actioned'
        value={stats.actioned}
        accent={highlight === 'actioned' ? 'negative' : undefined}
      />
      <Stat label='Dismissed' value={stats.dismissed} />
      <Stat
        label='Abusive'
        value={stats.abusive}
        accent={highlight === 'abusive' ? 'amber' : undefined}
      />
      <Stat label='Duplicate' value={stats.duplicate} />
    </StatsGrid>
  )
}
