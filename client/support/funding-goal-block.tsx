import { useAtomValue } from 'jotai'
import { ReactElement, ReactNode } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import styled, { css } from 'styled-components'
import { FundingGoalJson } from '../../common/support/funding-goals'
import { monthDay } from '../i18n/date-formats'
import { useFormat, useFormatLocale } from '../i18n/locale-formats'
import { standardEasing } from '../material/curve-constants'
import { useCurrentMinuteMs } from '../react/date-hooks'
import {
  bodyLarge,
  bodyMedium,
  headlineLarge,
  labelLarge,
  labelMedium,
  titleSmall,
} from '../styles/typography'
import {
  formatGoalUsd,
  getFundingGoalBarFill,
  getFundingGoalTimeLeft,
  ShownFundingGoal,
} from './funding-goal-display'
import { fundingGoalsClockMsAtom } from './funding-goals-atoms'
import { SmallOutlinedButton } from './support-card-parts'

/**
 * Returns the current time for showing a goal: the shared minute clock, but never behind the time
 * the shown goal was picked for, so a goal that just ended by the clock never reads as running.
 */
export function useFundingGoalNow(): number {
  const minuteNow = useCurrentMinuteMs()
  const clockMs = useAtomValue(fundingGoalsClockMsAtom)
  return Math.max(minuteNow, clockMs)
}

/** Keeps a goal's title and number legible where they sit over the map's dots. */
const overMapShadow = css`
  text-shadow:
    0 1px 8px var(--theme-surface),
    0 0 2px var(--theme-surface);
`

const BarTrack = styled.div<{ $height: number }>`
  height: ${props => props.$height}px;
  display: flex;
  overflow: hidden;

  border-radius: ${props => props.$height / 2}px;
  background-color: rgb(from var(--theme-on-surface-variant) r g b / 0.14);
`

const BarFill = styled.div<{ $ended: boolean }>`
  height: 100%;
  flex-shrink: 0;
  background-color: ${props =>
    props.$ended ? 'var(--theme-on-surface-variant)' : 'var(--theme-amber)'};
  transition: width 600ms ${standardEasing};
`

const BarFromYou = styled.div`
  height: 100%;
  flex-shrink: 0;
  background-color: var(--color-amber95);
  /* A thin divider between the user's part and everyone else's. */
  box-shadow: inset 2px 0 0 var(--theme-surface);
  transition: width 600ms ${standardEasing};
`

/** A goal's progress toward its target, with the user's own part at the end of the fill. */
export function FundingGoalBar({
  goal,
  targetCents,
  ended,
  fromYouCents,
  height,
  className,
}: {
  goal: FundingGoalJson
  targetCents: number
  ended: boolean
  fromYouCents?: number
  height: number
  className?: string
}) {
  const fill = getFundingGoalBarFill(goal.raisedCents, targetCents, fromYouCents)
  return (
    <BarTrack $height={height} className={className}>
      <BarFill $ended={ended} style={{ width: `${fill.others * 100}%` }} />
      {fill.fromYou > 0 ? <BarFromYou style={{ width: `${fill.fromYou * 100}%` }} /> : null}
    </BarTrack>
  )
}

/** "of $1,000", "of $50 a month" or "raised", the words after a goal's raised amount. */
export function useGoalTargetText(goal: FundingGoalJson): string {
  const { t } = useTranslation()
  const locale = useFormatLocale()
  if (goal.targetCents === undefined) {
    return t('support.goal.raised', 'raised')
  }
  const target = formatGoalUsd(goal.targetCents, locale)
  return goal.kind === 'monthly'
    ? t('support.goal.ofMonthlyTarget', { defaultValue: 'of {{target}} a month', target })
    : t('support.goal.ofTarget', { defaultValue: 'of {{target}}', target })
}

/** "Funding goal" or "Monthly goal". */
export function useGoalKicker(goal: FundingGoalJson): string {
  const { t } = useTranslation()
  return goal.kind === 'monthly'
    ? t('support.goal.monthlyKicker', 'Monthly goal')
    : t('support.goal.datedKicker', 'Funding goal')
}

/**
 * How long a goal has left ("12 days left"), or when it ended. Renders nothing for a running goal
 * without an end. `number` wraps the count.
 */
export function GoalTimeText({
  goal,
  ended,
  now,
  number,
}: {
  goal: FundingGoalJson
  ended: boolean
  now: number
  number: ReactElement
}) {
  const { t } = useTranslation()
  const dateFormat = useFormat(monthDay)

  if (goal.endsAt === undefined) {
    return null
  }
  if (ended) {
    return (
      <>
        {t('support.goal.endedOn', {
          defaultValue: 'Ended {{date}}',
          date: dateFormat.format(goal.endsAt),
        })}
      </>
    )
  }

  const timeLeft = getFundingGoalTimeLeft(goal.endsAt, now)
  if (!timeLeft) {
    return null
  }
  return timeLeft.unit === 'hours' ? (
    <Trans
      t={t}
      i18nKey='support.goal.hoursLeft'
      count={timeLeft.count}
      components={{ number }}
      tOptions={{
        defaultValue_one: '<number>{{count}}</number> hour left',
        defaultValue_other: '<number>{{count}}</number> hours left',
      }}
    />
  ) : (
    <Trans
      t={t}
      i18nKey='support.goal.daysLeft'
      count={timeLeft.count}
      components={{ number }}
      tOptions={{
        defaultValue_one: '<number>{{count}}</number> day left',
        defaultValue_other: '<number>{{count}}</number> days left',
      }}
    />
  )
}

const Root = styled.div`
  display: flex;
  flex-direction: column;
  gap: 10px;
`

const Label = styled.div`
  ${labelLarge};
  ${overMapShadow};
  display: flex;
  align-items: baseline;
  column-gap: 8px;
  color: var(--theme-on-surface-variant);

  @container (width < 480px) {
    flex-direction: column;
    row-gap: 2px;
  }
`

const Kicker = styled.span`
  ${titleSmall};
  flex-shrink: 0;
  color: var(--theme-on-surface);
`

const Title = styled.span`
  min-width: 0;
  overflow-wrap: anywhere;
`

const NumberRow = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  column-gap: 10px;
`

const Raised = styled.span`
  ${headlineLarge};
  ${overMapShadow};
  font-size: 44px;
  line-height: 48px;
  letter-spacing: -0.5px;
  color: var(--theme-on-surface);

  @container (width < 720px) {
    font-size: 36px;
    line-height: 40px;
  }
`

const TargetText = styled.span`
  ${bodyLarge};
  ${overMapShadow};
  font-size: 18px;
  color: var(--theme-on-surface-variant);
`

const FromYou = styled.span`
  ${bodyLarge};
  margin-left: 4px;
  font-weight: 600;
  line-height: 20px;
  color: var(--theme-amber);
`

const MetaRow = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  column-gap: 16px;
  row-gap: 8px;
`

const Meta = styled.div`
  ${bodyMedium};
  display: flex;
  flex-wrap: wrap;
  column-gap: 20px;
  row-gap: 4px;
  color: var(--theme-on-surface-variant);

  & > span {
    white-space: nowrap;
  }
`

const MetaNumber = styled.span`
  font-weight: 600;
  color: var(--theme-on-surface);
`

const Reached = styled.span`
  font-weight: 600;
  color: var(--theme-amber);
`

const EndedPill = styled.span`
  ${labelMedium};
  height: 20px;
  padding: 0 8px;
  flex-shrink: 0;

  display: inline-flex;
  align-items: center;

  border-radius: 4px;
  background-color: var(--theme-grey-blue-container);
  color: var(--theme-on-surface-variant);
`

const Description = styled.p`
  ${bodyMedium};
  max-width: 540px;
  margin: 2px 0 0;
  color: var(--theme-on-surface-variant);
  white-space: pre-line;
  overflow-wrap: anywhere;
`

export interface FundingGoalBlockProps {
  shown: ShownFundingGoal
  /** The current time in epoch milliseconds, for how long the goal has left. */
  now: number
  /** How much the user just gave toward the goal, shown as their part of it. */
  fromYouCents?: number
  /** Called when the user wants their next payment to go toward the goal. */
  onSupportGoal?: () => void
  className?: string
}

/**
 * The Support page's funding goal: what it's for, how much it has raised and how long it has left,
 * and a way to make a payment toward it. The block's text sizes adapt to the nearest size container.
 */
export function FundingGoalBlock({
  shown: { goal, ended },
  now,
  fromYouCents,
  onSupportGoal,
  className,
}: FundingGoalBlockProps) {
  const { t } = useTranslation()
  const locale = useFormatLocale()
  const kicker = useGoalKicker(goal)
  const targetText = useGoalTargetText(goal)

  const reached = !ended && goal.targetCents !== undefined && goal.raisedCents >= goal.targetCents
  const contributions =
    goal.kind === 'monthly' ? (
      <Trans
        t={t}
        i18nKey='support.goal.monthlySupporters'
        count={goal.contributions}
        components={{ number: <MetaNumber /> }}
        tOptions={{
          defaultValue_one: '<number>{{count}}</number> monthly supporter',
          defaultValue_other: '<number>{{count}}</number> monthly supporters',
        }}
      />
    ) : (
      <Trans
        t={t}
        i18nKey='support.goal.contributions'
        count={goal.contributions}
        components={{ number: <MetaNumber /> }}
        tOptions={{
          defaultValue_one: '<number>{{count}}</number> contribution',
          defaultValue_other: '<number>{{count}}</number> contributions',
        }}
      />
    )

  let action: ReactNode = null
  if (goal.kind === 'dated') {
    action = ended ? (
      <EndedPill>{t('support.goal.ended', 'Ended')}</EndedPill>
    ) : (
      <SmallOutlinedButton
        label={t('support.goal.supportThisGoal', 'Support this goal')}
        onClick={onSupportGoal}
        testName='support-this-goal'
      />
    )
  }

  return (
    <Root className={className} data-testid='funding-goal'>
      <Label>
        <Kicker>{kicker}</Kicker>
        <Title>{goal.title}</Title>
      </Label>
      <NumberRow>
        <Raised>{formatGoalUsd(goal.raisedCents, locale)}</Raised>
        <TargetText>{targetText}</TargetText>
        {fromYouCents ? (
          <FromYou>
            {t('support.goal.fromYou', {
              defaultValue: '+{{amount}} from you',
              amount: formatGoalUsd(fromYouCents, locale),
            })}
          </FromYou>
        ) : null}
      </NumberRow>
      {goal.targetCents !== undefined ? (
        <FundingGoalBar
          goal={goal}
          targetCents={goal.targetCents}
          ended={ended}
          fromYouCents={fromYouCents}
          height={12}
        />
      ) : null}
      <MetaRow>
        <Meta>
          <span>{contributions}</span>
          {goal.endsAt !== undefined ? (
            <span>
              <GoalTimeText goal={goal} ended={ended} now={now} number={<MetaNumber />} />
            </span>
          ) : null}
          {reached ? <Reached>{t('support.goal.reached', 'Reached')}</Reached> : null}
        </Meta>
        {action}
      </MetaRow>
      {goal.description ? <Description>{goal.description}</Description> : null}
    </Root>
  )
}
