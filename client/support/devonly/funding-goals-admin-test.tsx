import { useState } from 'react'
import styled from 'styled-components'
import { AdminFundingGoalJson } from '../../../common/support/funding-goals'
import { FundingGoalsList } from '../../admin/funding-goals'
import { openDialog } from '../../dialogs/action-creators'
import { DialogType } from '../../dialogs/dialog-type'
import { OutlinedButton } from '../../material/button'
import { useAppDispatch } from '../../redux-hooks'
import { CenteredContentContainer } from '../../styles/centered-container'
import { titleMedium } from '../../styles/typography'

const DAY_MS = 24 * 60 * 60 * 1000
const NOW = Date.now()

const RUNNING_DATED: AdminFundingGoalJson = {
  id: 'dated-running',
  kind: 'dated',
  title: 'Two new server regions',
  description: 'Servers in São Paulo and Sydney, so more players get a fair connection.',
  targetCents: 100_000,
  startsAt: NOW - 15 * DAY_MS,
  endsAt: NOW + 11 * DAY_MS,
  raisedCents: 64_000,
  contributions: 41,
  ended: false,
  canDelete: false,
}

const RUNNING_MONTHLY: AdminFundingGoalJson = {
  id: 'monthly-running',
  kind: 'monthly',
  title: 'Monthly server costs',
  description: 'What it takes to keep the servers running each month.',
  targetCents: 5000,
  startsAt: NOW - 16 * DAY_MS,
  raisedCents: 3500,
  contributions: 4,
  ended: false,
  canDelete: true,
}

const GOALS: AdminFundingGoalJson[] = [
  {
    id: 'dated-scheduled',
    kind: 'dated',
    title: 'Tournament prize pool for the spring season',
    description: '',
    targetCents: 50_000,
    startsAt: NOW + 20 * DAY_MS,
    endsAt: NOW + 40 * DAY_MS,
    raisedCents: 0,
    contributions: 0,
    ended: false,
    canDelete: true,
  },
  RUNNING_MONTHLY,
  RUNNING_DATED,
  {
    id: 'dated-ended-no-target',
    kind: 'dated',
    title: 'Replay storage',
    description: '',
    startsAt: NOW - 60 * DAY_MS,
    endsAt: NOW - 20 * DAY_MS,
    raisedCents: 88_000,
    contributions: 57,
    ended: true,
    canDelete: false,
  },
  {
    id: 'dated-ended-started-by-mistake',
    kind: 'dated',
    title: 'Started by mistake',
    description: '',
    targetCents: 20_000,
    startsAt: NOW - 30 * DAY_MS,
    endsAt: NOW - 29 * DAY_MS,
    raisedCents: 0,
    contributions: 0,
    ended: true,
    canDelete: true,
  },
  {
    id: 'monthly-ended',
    kind: 'monthly',
    title: 'Monthly costs (old)',
    description: '',
    targetCents: 3000,
    startsAt: NOW - 400 * DAY_MS,
    endsAt: NOW - 17 * DAY_MS,
    raisedCents: 3500,
    contributions: 4,
    ended: true,
    canDelete: true,
  },
]

const Root = styled.div`
  padding-block: 24px;

  display: flex;
  flex-direction: column;
  gap: 16px;
`

const SectionTitle = styled.div`
  ${titleMedium};
`

const Buttons = styled.div`
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
`

/**
 * The admin funding goals list and its dialogs with made-up goals. Saving in the dialogs calls the
 * real server.
 */
export function FundingGoalsAdminTest() {
  const dispatch = useAppDispatch()
  const [empty, setEmpty] = useState(false)
  const onSaved = () => {}

  const openEdit = (goal?: AdminFundingGoalJson) =>
    dispatch(openDialog({ type: DialogType.FundingGoalEdit, initData: { goal, onSaved } }))
  const openEnd = (goal: AdminFundingGoalJson) =>
    dispatch(openDialog({ type: DialogType.FundingGoalEnd, initData: { goal, onEnded: onSaved } }))
  const openDelete = (goal: AdminFundingGoalJson) =>
    dispatch(
      openDialog({ type: DialogType.FundingGoalDelete, initData: { goal, onDeleted: onSaved } }),
    )

  return (
    <CenteredContentContainer>
      <Root>
        <SectionTitle>List</SectionTitle>
        <Buttons>
          <OutlinedButton
            label={empty ? 'Show goals' : 'Show empty'}
            onClick={() => setEmpty(!empty)}
          />
        </Buttons>
        <FundingGoalsList
          goals={empty ? [] : GOALS}
          now={NOW}
          onEdit={openEdit}
          onEnd={openEnd}
          onDelete={openDelete}
        />

        <SectionTitle>Dialogs</SectionTitle>
        <Buttons>
          <OutlinedButton label='New goal' onClick={() => openEdit()} />
          <OutlinedButton label='Edit running dated' onClick={() => openEdit(RUNNING_DATED)} />
          <OutlinedButton label='Edit running monthly' onClick={() => openEdit(RUNNING_MONTHLY)} />
          <OutlinedButton label='Edit scheduled' onClick={() => openEdit(GOALS[0])} />
          <OutlinedButton label='End dated' onClick={() => openEnd(RUNNING_DATED)} />
          <OutlinedButton label='End monthly' onClick={() => openEnd(RUNNING_MONTHLY)} />
          <OutlinedButton label='Delete scheduled' onClick={() => openDelete(GOALS[0])} />
          <OutlinedButton
            label='Delete running monthly'
            onClick={() => openDelete(RUNNING_MONTHLY)}
          />
        </Buttons>
      </Root>
    </CenteredContentContainer>
  )
}
