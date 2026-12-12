import { useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { ladderPlayerToMatchmakingDivision } from '../../common/ladder/ladder'
import {
  getDivisionContext,
  MatchmakingDivision,
  matchmakingTypeToLabel,
  NUM_PLACEMENT_MATCHES,
} from '../../common/matchmaking'
import { MatchmakingResultNotification } from '../../common/notifications'
import { getGameResultsUrl } from '../games/action-creators'
import { OutlinedButton } from '../material/button'
import { push } from '../navigation/routing'
import { markNotificationsRead } from '../notifications/action-creators'
import { ActionableNotification } from '../notifications/notifications'
import { useCurrentMinuteMs } from '../react/date-hooks'
import { useAppDispatch, useAppSelector } from '../redux-hooks'
import { titleSmall } from '../styles/typography'
import { DivisionIcon } from './rank-icon'

const ResultIcon = styled(DivisionIcon)`
  width: 36px;
  height: 36px;
  flex-shrink: 0;
`

const Headline = styled.div`
  ${titleSmall};
`

const OUTCOME_COLORS: Record<MatchmakingResultNotification['outcome'], string> = {
  win: 'var(--theme-positive)',
  loss: 'var(--theme-negative)',
  disputed: 'var(--theme-amber)',
}

const Outcome = styled.span<{ $outcome: MatchmakingResultNotification['outcome'] }>`
  color: ${props => OUTCOME_COLORS[props.$outcome]};
`

export interface MatchmakingResultNotificationUiProps {
  ref?: React.Ref<HTMLDivElement>
  notificationId: string
  showDivider: boolean
  read: boolean
  notification: MatchmakingResultNotification
}

export function MatchmakingResultNotificationUi({
  ref,
  notificationId,
  showDivider,
  read,
  notification,
}: MatchmakingResultNotificationUiProps) {
  const { t } = useTranslation()
  const dispatch = useAppDispatch()
  const { gameId, matchmakingType, mapName, outcome, pointsChange } = notification

  const currentMinuteMs = useCurrentMinuteMs()
  const season = useAppSelector(s => s.selfRank.currentSeason)
  const selfRank = useAppSelector(s => s.selfRank.byType.get(matchmakingType))
  let division = MatchmakingDivision.Unrated
  if (season && selfRank && selfRank.lifetimeGames >= NUM_PLACEMENT_MATCHES) {
    division = ladderPlayerToMatchmakingDivision(
      selfRank,
      getDivisionContext(new Date(currentMinuteMs), season),
    )
  }

  let outcomeLabel: string
  if (outcome === 'win') {
    outcomeLabel = t('matchmaking.resultNotification.victory', 'Victory')
  } else if (outcome === 'loss') {
    outcomeLabel = t('matchmaking.resultNotification.defeat', 'Defeat')
  } else {
    outcomeLabel = t('matchmaking.resultNotification.disputed', 'Disputed')
  }

  return (
    <ActionableNotification
      ref={ref}
      showDivider={showDivider}
      read={read}
      icon={<ResultIcon division={division} size={36} />}
      text={
        <>
          <Headline>
            {t('matchmaking.resultNotification.modeOnMap', {
              defaultValue: '{{mode}} on {{map}}',
              mode: t('game.gameSource.ranked', {
                defaultValue: `Ranked {{matchmakingType}}`,
                matchmakingType: matchmakingTypeToLabel(matchmakingType, t),
              }),
              map: mapName,
            })}
          </Headline>
          <div>
            <Outcome $outcome={outcome}>{outcomeLabel}</Outcome>
            {pointsChange !== undefined ? (
              <>
                {' · '}
                {t('matchmaking.resultNotification.points', {
                  defaultValue_one: '{{delta}} point',
                  defaultValue_other: '{{delta}} points',
                  count: Math.abs(pointsChange),
                  delta: `${pointsChange < 0 ? '\u2212' : '+'}${Math.abs(pointsChange)}`,
                })}
              </>
            ) : null}
          </div>
        </>
      }
      actions={[
        <OutlinedButton
          key='view'
          label={t('common.actions.view', 'View')}
          onClick={() => {
            dispatch(markNotificationsRead([notificationId]))
            push(getGameResultsUrl(gameId))
          }}
        />,
      ]}
    />
  )
}
