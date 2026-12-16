import { useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { useFormatLocale } from '../i18n/locale-formats'
import { EllipsizedText } from '../material/ellipsized-text'
import { elevationPlus1 } from '../material/shadows'
import { push } from '../navigation/routing'
import { ContainerLevel, containerStyles } from '../styles/colors'
import { bodyMedium, bodySmall, headlineMedium, titleSmall } from '../styles/typography'
import {
  FundingGoalBar,
  GoalTimeText,
  useFundingGoalNow,
  useGoalKicker,
  useGoalTargetText,
} from '../support/funding-goal-block'
import { formatGoalUsd, ShownFundingGoal } from '../support/funding-goal-display'
import { useFundingGoals } from '../support/funding-goals-atoms'
import { ServerRegionMap } from '../support/server-region-map'
import { SmallOutlinedButton } from '../support/support-card-parts'

const Root = styled.div`
  ${elevationPlus1};
  ${containerStyles(ContainerLevel.Low)};
  padding: 20px;

  display: flex;
  flex-direction: column;
  gap: 10px;

  border-radius: 8px;
`

const Header = styled.div`
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
`

const Title = styled.div`
  ${titleSmall};
`

const MiniMap = styled(ServerRegionMap)`
  margin-block: 4px;
`

const NumberRow = styled.div`
  position: relative;
  /* Sits over the bottom of the map, which fades out there. A percentage of the card's width keeps
   * the overlap the same share of the map's height at any card width. */
  margin-top: -15%;

  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  column-gap: 10px;

  text-shadow: 0 1px 8px var(--theme-container-low);
`

const Raised = styled.span`
  ${headlineMedium};
  font-size: 32px;
  color: var(--theme-on-surface);
`

const TargetText = styled.span`
  ${bodyMedium};
  color: var(--theme-on-surface-variant);
`

const GoalLine = styled.div`
  ${bodySmall};
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 16px;
  color: var(--theme-on-surface-variant);
`

const GoalName = styled(EllipsizedText)`
  flex: 1 1 auto;
  min-width: 0;
`

const TimeText = styled.span`
  flex-shrink: 0;
  white-space: nowrap;
`

function HomeGoal({ shown: { goal, ended }, now }: { shown: ShownFundingGoal; now: number }) {
  const locale = useFormatLocale()
  const kicker = useGoalKicker(goal)
  const targetText = useGoalTargetText(goal)

  return (
    <>
      <NumberRow>
        <Raised>{formatGoalUsd(goal.raisedCents, locale)}</Raised>
        <TargetText>{targetText}</TargetText>
      </NumberRow>
      {goal.targetCents !== undefined ? (
        <FundingGoalBar goal={goal} targetCents={goal.targetCents} ended={ended} height={8} />
      ) : null}
      <GoalLine>
        <GoalName text={`${kicker} · ${goal.title}`} position='bottom' />
        <TimeText>
          <GoalTimeText goal={goal} ended={ended} now={now} number={<span />} />
        </TimeText>
      </GoalLine>
    </>
  )
}

export interface HomeSupportCardViewProps {
  /** The funding goal to show under the map, if any. */
  shown?: ShownFundingGoal
  /** The current time in epoch milliseconds, for how long the goal has left. */
  now: number
  className?: string
}

/** The home page's card leading to the Support page, with the running funding goal if there is one. */
export function HomeSupportCardView({ shown, now, className }: HomeSupportCardViewProps) {
  const { t } = useTranslation()
  return (
    <Root className={className} data-testid='home-support-card'>
      <Header>
        <Title>{t('home.supportTitle', 'Support the project')}</Title>
        <SmallOutlinedButton
          label={t('home.supportButton', 'Support')}
          onClick={() => push('/support')}
        />
      </Header>
      <MiniMap showLegend={false} />
      {shown ? <HomeGoal shown={shown} now={now} /> : null}
    </Root>
  )
}

/** `HomeSupportCardView` showing the live funding goal. */
export function HomeSupportCard({ className }: { className?: string }) {
  const shown = useFundingGoals()
  const now = useFundingGoalNow()
  return <HomeSupportCardView shown={shown} now={now} className={className} />
}
