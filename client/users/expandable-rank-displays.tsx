import * as React from 'react'
import { useTranslation } from 'react-i18next'
import styled from 'styled-components'
import {
  DEFAULT_PROFILE_RANKS_SHOWN,
  getRankedTypesByActivity,
  LadderPlayer,
} from '../../common/ladder/ladder'
import { MatchmakingType } from '../../common/matchmaking'
import { TextButton } from '../material/button'

const Root = styled.div`
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 8px;
`

const Cards = styled.div`
  display: flex;
  align-items: flex-start;
  flex-wrap: wrap;
  gap: 8px;
`

export interface ExpandableRankDisplaysProps {
  ladder: Partial<Record<MatchmakingType, LadderPlayer>>
  /** Renders a single rank card for the given mode. */
  children: (matchmakingType: MatchmakingType, ladderPlayer: LadderPlayer) => React.ReactNode
  className?: string
  /**
   * Called when the user wants to see the ranks beyond the default cap. When provided, a "View all
   * N ranks" button calls this (e.g. to send the user to a page that lists every mode).
   */
  onShowMore?: () => void
  /**
   * Shows only the most-active modes, with no control for the rest. For containers that can't send
   * the user anywhere to see the full list. Takes precedence over `onShowMore`.
   */
  capped?: boolean
}

/**
 * Renders a user's per-mode rank cards, showing only their most-active modes, with an optional
 * button (`onShowMore`) for seeing the rest elsewhere. The caller supplies how each card is rendered
 * via `children`.
 */
export function ExpandableRankDisplays({
  ladder,
  children,
  className,
  onShowMore,
  capped = false,
}: ExpandableRankDisplaysProps) {
  const { t } = useTranslation()

  const rankedTypes = getRankedTypesByActivity(ladder)
  const shownTypes = rankedTypes.slice(0, DEFAULT_PROFILE_RANKS_SHOWN)

  return (
    <Root className={className}>
      <Cards>
        {shownTypes.map(matchmakingType => (
          <React.Fragment key={matchmakingType}>
            {children(matchmakingType, ladder[matchmakingType]!)}
          </React.Fragment>
        ))}
      </Cards>
      {!capped && onShowMore && rankedTypes.length > DEFAULT_PROFILE_RANKS_SHOWN ? (
        <TextButton
          label={t('users.profile.viewAllRanks', 'View all {{total}} ranks', {
            total: rankedTypes.length,
          })}
          onClick={onShowMore}
        />
      ) : null}
    </Root>
  )
}
