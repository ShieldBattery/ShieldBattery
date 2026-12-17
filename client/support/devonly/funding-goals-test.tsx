import { useState } from 'react'
import styled from 'styled-components'
import { FundingGoalJson } from '../../../common/support/funding-goals'
import { GetSupportStatusResponse } from '../../../common/support/support'
import { SelfUserJson } from '../../../common/users/sb-user'
import { makeSbUserId } from '../../../common/users/sb-user-id'
import { useSelfUser } from '../../auth/auth-utils'
import { HomeSupportCardView } from '../../home/home-support-card'
import { CenteredContentContainer } from '../../styles/centered-container'
import { labelMedium, titleMedium } from '../../styles/typography'
import { FundingGoalBlock } from '../funding-goal-block'
import { ShownFundingGoal } from '../funding-goal-display'
import { SupportCard } from '../support-card'

const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS
const NOW = Date.now()

const DATED: FundingGoalJson = {
  id: 'dated-goal',
  kind: 'dated',
  title: 'Servers in South Africa',
  description:
    'A game server in Johannesburg, so players in southern Africa stop routing through Europe.',
  targetCents: 100_000,
  startsAt: NOW - 18 * DAY_MS,
  endsAt: NOW + 12 * DAY_MS - HOUR_MS,
  raisedCents: 64_000,
  contributions: 38,
  ended: false,
}

const MONTHLY: FundingGoalJson = {
  id: 'monthly-goal',
  kind: 'monthly',
  title: 'Game servers in more parts of the world',
  description: '',
  targetCents: 5000,
  startsAt: NOW - 90 * DAY_MS,
  raisedCents: 3000,
  contributions: 6,
  ended: false,
}

const LONG_DATED: FundingGoalJson = {
  ...DATED,
  id: 'long-goal',
  title: 'A dedicated server for the Korean community with room for the weekly ladder events too',
  description:
    'This goal pays for a year of a dedicated game server in Seoul.\n\n' +
    'It covers the machine itself, the bandwidth for every game played on it, and a spare for ' +
    'when it needs maintenance, so the Korean community and everyone who plays against it gets ' +
    'lower latency and fewer dropped games.\n' +
    'Anything left over goes to the next region on the list.',
}

const STATES: ReadonlyArray<[label: string, shown: ShownFundingGoal, fromYouCents?: number]> = [
  ['Dated: target and end', { goal: DATED, ended: false }],
  [
    'Dated: no target, last day',
    {
      goal: {
        ...DATED,
        title: 'ShieldBattery Winter Cup prize pool',
        description: 'Everything raised goes to the prize pool of the Winter Cup.',
        targetCents: undefined,
        endsAt: NOW + 5 * HOUR_MS + 10 * 60 * 1000,
        raisedCents: 41_000,
        contributions: 22,
      },
      ended: false,
    },
  ],
  [
    'Dated: past the target (Reached)',
    {
      goal: { ...DATED, endsAt: NOW + 3 * DAY_MS, raisedCents: 124_000, contributions: 71 },
      ended: false,
    },
  ],
  [
    'Dated: ended',
    {
      goal: {
        ...DATED,
        endsAt: NOW - 2 * DAY_MS,
        raisedCents: 131_000,
        contributions: 75,
        ended: true,
      },
      ended: true,
    },
  ],
  ['Monthly', { goal: MONTHLY, ended: false }],
  [
    'Dated: one contribution, no end',
    { goal: { ...DATED, endsAt: undefined, raisedCents: 500, contributions: 1 }, ended: false },
  ],
  [
    'From you: dated',
    { goal: { ...DATED, raisedCents: 66_500, contributions: 39 }, ended: false },
    2500,
  ],
  ['From you: dated, total not caught up yet', { goal: DATED, ended: false }, 2500],
  [
    'From you: monthly',
    { goal: { ...MONTHLY, raisedCents: 4500, contributions: 7 }, ended: false },
    1500,
  ],
  ['Long title and description', { goal: LONG_DATED, ended: false }],
]

/** Stands in for the logged in user when nobody is, the same as the support card page does. */
const STAND_IN_USER: SelfUserJson = {
  id: makeSbUserId(1),
  name: 'nightfall',
  created: NOW,
  loginName: 'nightfall',
  email: 'nightfall@example.com',
  emailVerified: true,
  acceptedPrivacyVersion: 0,
  acceptedTermsVersion: 0,
  acceptedUsePolicyVersion: 0,
  acceptedRulesVersion: 0,
  nameChangeTokens: 0,
}

const ENABLED_STATUS: GetSupportStatusResponse = {
  enabled: true,
  publishableKey: 'pk_test_devonly',
  payments: [],
}

const Root = styled(CenteredContentContainer)`
  padding-block: 24px 48px;
`

const SectionTitle = styled.div`
  ${titleMedium};
  margin: 40px 0 16px;

  &:first-child {
    margin-top: 0;
  }
`

const Grid = styled.div<{ $columnWidth: number }>`
  display: grid;
  grid-template-columns: repeat(auto-fill, ${props => props.$columnWidth}px);
  gap: 32px 40px;
  align-items: start;
`

const Cell = styled.div`
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
`

/** Lets the goal block size its text to its cell, as it does to the page. */
const SizedCell = styled(Cell)<{ $width?: number }>`
  ${props => (props.$width ? `width: ${props.$width}px;` : '')}
  container-type: inline-size;
`

const CellLabel = styled.div`
  ${labelMedium};
  color: var(--theme-on-surface-variant);
`

const Pair = styled.div`
  display: grid;
  grid-template-columns: minmax(0, 560px) 400px;
  gap: 48px;
  align-items: start;
`

function TagAndCard() {
  const selfUser = useSelfUser()
  const [towardGoalId, setTowardGoalId] = useState<string>()
  const goal = LONG_DATED

  return (
    <Pair>
      <SizedCell>
        <CellLabel>Support this goal → tag in the card (long title truncates)</CellLabel>
        <FundingGoalBlock
          shown={{ goal, ended: false }}
          now={NOW}
          onSupportGoal={() => setTowardGoalId(goal.id)}
        />
      </SizedCell>
      <Cell>
        <CellLabel>Card</CellLabel>
        <SupportCard
          selfUser={selfUser ?? STAND_IN_USER}
          statusLoad={{ type: 'loaded', status: ENABLED_STATUS }}
          onStatusLoaded={() => {}}
          onRefreshStatus={() => {}}
          towardGoal={towardGoalId === goal.id ? goal : undefined}
          onTowardGoalRemoved={() => setTowardGoalId(undefined)}
          preview={true}
        />
      </Cell>
    </Pair>
  )
}

export function FundingGoalsTest() {
  return (
    <Root>
      <SectionTitle>Support page goal block</SectionTitle>
      <Grid $columnWidth={560}>
        {STATES.map(([label, shown, fromYouCents]) => (
          <SizedCell key={label}>
            <CellLabel>{label}</CellLabel>
            <FundingGoalBlock shown={shown} now={NOW} fromYouCents={fromYouCents} />
          </SizedCell>
        ))}
      </Grid>

      <SectionTitle>Goal tag</SectionTitle>
      <TagAndCard />
      <Grid $columnWidth={400}>
        <Cell>
          <CellLabel>Checkout toward a goal</CellLabel>
          <SupportCard
            selfUser={STAND_IN_USER}
            statusLoad={{ type: 'loaded', status: ENABLED_STATUS }}
            onStatusLoaded={() => {}}
            onRefreshStatus={() => {}}
            towardGoal={DATED}
            initialStep={{
              type: 'checkout',
              kind: 'oneTime',
              amountCents: 2500,
              towardGoal: { id: DATED.id, title: DATED.title },
            }}
            preview={true}
          />
        </Cell>
        <Cell>
          <CellLabel>Checkout toward a goal, paying</CellLabel>
          <SupportCard
            selfUser={STAND_IN_USER}
            statusLoad={{ type: 'loaded', status: ENABLED_STATUS }}
            onStatusLoaded={() => {}}
            onRefreshStatus={() => {}}
            towardGoal={DATED}
            initialStep={{
              type: 'checkout',
              kind: 'oneTime',
              amountCents: 2500,
              towardGoal: { id: DATED.id, title: DATED.title },
              paying: true,
            }}
            preview={true}
          />
        </Cell>
        <Cell>
          <CellLabel>Logged out (web)</CellLabel>
          <SupportCard
            onStatusLoaded={() => {}}
            onRefreshStatus={() => {}}
            towardGoal={DATED}
            preview={true}
          />
        </Cell>
      </Grid>

      <SectionTitle>Phone width (390px)</SectionTitle>
      <Grid $columnWidth={358}>
        <SizedCell $width={358}>
          <CellLabel>Dated: target and end</CellLabel>
          <FundingGoalBlock shown={STATES[0][1]} now={NOW} />
        </SizedCell>
        <SizedCell $width={358}>
          <CellLabel>Long title, from you</CellLabel>
          <FundingGoalBlock
            shown={{ goal: LONG_DATED, ended: false }}
            now={NOW}
            fromYouCents={2500}
          />
        </SizedCell>
        <SizedCell $width={358}>
          <CellLabel>Ended</CellLabel>
          <FundingGoalBlock shown={STATES[3][1]} now={NOW} />
        </SizedCell>
      </Grid>

      <SectionTitle>Home card</SectionTitle>
      <Grid $columnWidth={413}>
        {[...STATES.slice(0, 5), STATES[9]].map(([label, shown]) => (
          <Cell key={label}>
            <CellLabel>{label}</CellLabel>
            <HomeSupportCardView shown={shown} now={NOW} />
          </Cell>
        ))}
        <Cell>
          <CellLabel>No goal</CellLabel>
          <HomeSupportCardView now={NOW} />
        </Cell>
      </Grid>
    </Root>
  )
}
