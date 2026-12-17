import { ReactNode, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { getErrorStack } from '../../common/errors'
import { AdminFundingGoalJson, isFundingGoalRunning } from '../../common/support/funding-goals'
import { openDialog } from '../dialogs/action-creators'
import { DialogType } from '../dialogs/dialog-type'
import { dateTimeFormat, useFormat, useFormatLocale } from '../i18n/locale-formats'
import { MaterialIcon } from '../icons/material/material-icon'
import logger from '../logging/logger'
import { FilledButton, IconButton } from '../material/button'
import { DestructiveMenuItem, MenuItem } from '../material/menu/item'
import { MenuList } from '../material/menu/menu'
import { Popover, usePopoverController, useRefAnchorPosition } from '../material/popover'
import { Tooltip } from '../material/tooltip'
import { useRefreshToken } from '../network/refresh-token'
import { LoadingDotsArea } from '../progress/dots'
import { useCurrentMinuteMs } from '../react/date-hooks'
import { useAppDispatch } from '../redux-hooks'
import { CenteredContentContainer } from '../styles/centered-container'
import {
  bodyLarge,
  bodyMedium,
  bodySmall,
  labelMedium,
  titleLarge,
  titleSmall,
} from '../styles/typography'
import { formatUsd } from '../support/support-amounts'
import { adminGetFundingGoals } from './funding-goal-action-creators'

type FundingGoalStatus = 'running' | 'scheduled' | 'ended'

function goalStatus(goal: AdminFundingGoalJson, now: number): FundingGoalStatus {
  if (goal.startsAt > now) {
    return 'scheduled'
  }
  return isFundingGoalRunning(goal, now) ? 'running' : 'ended'
}

const dayFormat = dateTimeFormat({ month: 'short', day: 'numeric' })
const dayWithYearFormat = dateTimeFormat({ month: 'short', day: 'numeric', year: 'numeric' })

const Root = styled.div`
  padding-block: 24px 48px;

  display: flex;
  flex-direction: column;
  gap: 16px;
`

const Header = styled.div`
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
`

const Title = styled.h1`
  ${titleLarge};
  margin: 0;
`

const LoadError = styled.div`
  ${bodyLarge};
  color: var(--theme-error);
`

const EmptyText = styled.div`
  ${bodyLarge};
  padding: 24px 16px;
  color: var(--theme-on-surface-variant);
`

const Note = styled.div`
  ${bodySmall};
  color: var(--theme-on-surface-variant);
`

const Table = styled.div`
  display: grid;
  grid-template-columns: minmax(160px, 1fr) auto auto auto 48px;
  align-items: center;

  border: 1px solid var(--theme-outline-variant);
  border-radius: 8px;
`

const HeaderRow = styled.div`
  ${labelMedium};
  display: contents;
  color: var(--theme-on-surface-variant);

  & > div {
    padding: 12px 16px;
  }
`

const Row = styled.div`
  ${bodyMedium};
  display: contents;

  & > div {
    min-height: 56px;
    padding: 8px 16px;

    display: flex;
    align-items: center;

    border-top: 1px solid var(--theme-outline-variant);
  }
`

const GoalTitle = styled.div`
  ${titleSmall};
  overflow-wrap: anywhere;
`

const NoWrap = styled.div`
  white-space: nowrap;
`

const Dim = styled.span`
  color: var(--theme-on-surface-variant);
`

const MenuCell = styled.div`
  justify-content: center;
  padding: 0 !important;
`

const StatusPill = styled.span<{ $status: FundingGoalStatus }>`
  ${labelMedium};
  height: 24px;
  padding: 0 10px;

  display: inline-flex;
  align-items: center;

  border-radius: 12px;
  white-space: nowrap;

  ${props =>
    props.$status === 'running'
      ? `
        background-color: rgb(from var(--theme-positive) r g b / 0.16);
        color: var(--theme-positive);
      `
      : `
        background-color: var(--theme-container-highest);
        color: var(--theme-on-surface-variant);
      `}
`

function GoalRuns({ goal, now }: { goal: AdminFundingGoalJson; now: number }) {
  const { t } = useTranslation()
  const shortFormat = useFormat(dayFormat)
  const yearFormat = useFormat(dayWithYearFormat)
  const thisYear = new Date(now).getFullYear()
  const formatDay = (ms: number) =>
    new Date(ms).getFullYear() === thisYear ? shortFormat.format(ms) : yearFormat.format(ms)

  if (goal.endsAt !== undefined) {
    return <>{`${formatDay(goal.startsAt)} – ${formatDay(goal.endsAt)}`}</>
  }
  return (
    <>
      {goal.startsAt > now
        ? t('admin.fundingGoals.list.from', 'From {{date}}', { date: formatDay(goal.startsAt) })
        : t('admin.fundingGoals.list.since', 'Since {{date}}', { date: formatDay(goal.startsAt) })}
    </>
  )
}

function GoalRaised({ goal, status }: { goal: AdminFundingGoalJson; status: FundingGoalStatus }) {
  const { t } = useTranslation()
  const locale = useFormatLocale()
  const usd = (cents: number) => formatUsd(cents, locale, { trimWholeDollars: true })

  if (goal.kind === 'monthly' && status === 'ended') {
    // A monthly goal's total is what monthly support adds up to now, which says nothing about a
    // goal that has ended
    return <Dim>—</Dim>
  }
  if (goal.targetCents === undefined) {
    return <>{usd(goal.raisedCents)}</>
  }
  return (
    <>
      {goal.kind === 'monthly'
        ? t('admin.fundingGoals.list.raisedOfMonthly', '{{raised}} of {{target}} a month', {
            raised: usd(goal.raisedCents),
            target: usd(goal.targetCents),
          })
        : t('admin.fundingGoals.list.raisedOf', '{{raised}} of {{target}}', {
            raised: usd(goal.raisedCents),
            target: usd(goal.targetCents),
          })}
    </>
  )
}

function GoalStatusPill({ status }: { status: FundingGoalStatus }) {
  const { t } = useTranslation()
  let label: string
  switch (status) {
    case 'running':
      label = t('admin.fundingGoals.status.running', 'Running')
      break
    case 'scheduled':
      label = t('admin.fundingGoals.status.scheduled', 'Scheduled')
      break
    case 'ended':
      label = t('admin.fundingGoals.status.ended', 'Ended')
      break
  }
  return <StatusPill $status={status}>{label}</StatusPill>
}

function GoalMenu({
  goal,
  status,
  onEdit,
  onEnd,
  onDelete,
}: {
  goal: AdminFundingGoalJson
  status: FundingGoalStatus
  onEdit: (goal: AdminFundingGoalJson) => void
  onEnd: (goal: AdminFundingGoalJson) => void
  onDelete: (goal: AdminFundingGoalJson) => void
}) {
  const { t } = useTranslation()
  const [anchorRef, anchorX, anchorY, refreshAnchorPos] = useRefAnchorPosition('right', 'top')
  const [menuOpen, openMenu, closeMenu] = usePopoverController({ refreshAnchorPos })
  const actionsLabel = t('admin.fundingGoals.list.actions', 'Goal actions')

  return (
    <>
      <Tooltip text={actionsLabel} position='left' tabIndex={-1}>
        <IconButton
          ref={anchorRef}
          icon={<MaterialIcon icon='more_vert' />}
          ariaLabel={actionsLabel}
          ariaHasPopup='menu'
          ariaExpanded={menuOpen}
          testName='funding-goal-menu'
          onClick={openMenu}
        />
      </Tooltip>
      <Popover
        open={menuOpen}
        onDismiss={closeMenu}
        anchorX={anchorX ?? 0}
        anchorY={anchorY ?? 0}
        originX='right'
        originY='top'>
        <MenuList>
          {status !== 'ended' ? (
            <MenuItem
              icon={<MaterialIcon icon='edit' />}
              text={t('common.actions.edit', 'Edit')}
              onClick={() => {
                closeMenu()
                onEdit(goal)
              }}
            />
          ) : null}
          {status === 'running' ? (
            <DestructiveMenuItem
              icon={<MaterialIcon icon='stop_circle' />}
              text={t('admin.fundingGoals.list.end', 'End goal')}
              onClick={() => {
                closeMenu()
                onEnd(goal)
              }}
            />
          ) : null}
          {goal.canDelete ? (
            <DestructiveMenuItem
              icon={<MaterialIcon icon='delete' />}
              text={t('common.actions.delete', 'Delete')}
              onClick={() => {
                closeMenu()
                onDelete(goal)
              }}
            />
          ) : null}
        </MenuList>
      </Popover>
    </>
  )
}

export interface FundingGoalsListProps {
  goals: ReadonlyArray<AdminFundingGoalJson>
  /** The current time in epoch milliseconds, which decides each goal's status. */
  now: number
  onEdit: (goal: AdminFundingGoalJson) => void
  onEnd: (goal: AdminFundingGoalJson) => void
  onDelete: (goal: AdminFundingGoalJson) => void
}

/** Every funding goal, one per row, with a menu of what can still be done with it. */
export function FundingGoalsList({ goals, now, onEdit, onEnd, onDelete }: FundingGoalsListProps) {
  const { t } = useTranslation()

  if (!goals.length) {
    return (
      <Table>
        <EmptyText style={{ gridColumn: '1 / -1' }}>
          {t('admin.fundingGoals.list.empty', 'No funding goals yet.')}
        </EmptyText>
      </Table>
    )
  }

  return (
    <Table>
      <HeaderRow>
        <div>{t('admin.fundingGoals.list.goal', 'Goal')}</div>
        <div>{t('admin.fundingGoals.list.runs', 'Runs')}</div>
        <div>{t('admin.fundingGoals.list.raised', 'Raised')}</div>
        <div>{t('admin.fundingGoals.list.status', 'Status')}</div>
        <div />
      </HeaderRow>
      {goals.map(goal => {
        const status = goalStatus(goal, now)
        return (
          <Row key={goal.id} data-funding-goal={goal.id}>
            <div>
              <GoalTitle>{goal.title}</GoalTitle>
            </div>
            <NoWrap>
              <GoalRuns goal={goal} now={now} />
            </NoWrap>
            <NoWrap>
              <GoalRaised goal={goal} status={status} />
            </NoWrap>
            <div>
              <GoalStatusPill status={status} />
            </div>
            <MenuCell>
              {status !== 'ended' || goal.canDelete ? (
                <GoalMenu
                  goal={goal}
                  status={status}
                  onEdit={onEdit}
                  onEnd={onEnd}
                  onDelete={onDelete}
                />
              ) : null}
            </MenuCell>
          </Row>
        )
      })}
    </Table>
  )
}

/**
 * The admin page for funding goals: start, schedule, edit, end and delete them, and see how much
 * each has raised.
 */
export function AdminFundingGoals() {
  const { t } = useTranslation()
  const dispatch = useAppDispatch()
  const minuteNow = useCurrentMinuteMs()
  const [goals, setGoals] = useState<AdminFundingGoalJson[]>()
  const [loadedAt, setLoadedAt] = useState(0)
  const [loadFailed, setLoadFailed] = useState(false)
  const [refreshToken, refresh] = useRefreshToken()

  useEffect(() => {
    const abortController = new AbortController()
    dispatch(
      adminGetFundingGoals({
        signal: abortController.signal,
        onSuccess: response => {
          setGoals(response.goals)
          setLoadedAt(Date.now())
          setLoadFailed(false)
        },
        onError: err => {
          logger.error(`Error loading funding goals: ${getErrorStack(err)}`)
          setLoadFailed(true)
        },
      }),
    )
    return () => abortController.abort()
  }, [dispatch, refreshToken])

  const onNew = () => {
    dispatch(openDialog({ type: DialogType.FundingGoalEdit, initData: { onSaved: refresh } }))
  }
  const onEdit = (goal: AdminFundingGoalJson) => {
    dispatch(openDialog({ type: DialogType.FundingGoalEdit, initData: { goal, onSaved: refresh } }))
  }
  const onEnd = (goal: AdminFundingGoalJson) => {
    dispatch(openDialog({ type: DialogType.FundingGoalEnd, initData: { goal, onEnded: refresh } }))
  }
  const onDelete = (goal: AdminFundingGoalJson) => {
    dispatch(
      openDialog({ type: DialogType.FundingGoalDelete, initData: { goal, onDeleted: refresh } }),
    )
  }

  // The minute clock lags real time by up to a minute, which would show a goal that was started a
  // moment ago as scheduled
  const now = Math.max(minuteNow, loadedAt)

  let content: ReactNode
  if (goals) {
    content = (
      <FundingGoalsList goals={goals} now={now} onEdit={onEdit} onEnd={onEnd} onDelete={onDelete} />
    )
  } else if (loadFailed) {
    content = (
      <LoadError>
        {t('admin.fundingGoals.loadError', 'The funding goals couldn’t be loaded. Try again.')}
      </LoadError>
    )
  } else {
    content = <LoadingDotsArea />
  }

  return (
    <CenteredContentContainer>
      <Root>
        <Header>
          <Title>{t('admin.fundingGoals.title', 'Funding goals')}</Title>
          <FilledButton
            label={t('admin.fundingGoals.new', 'New goal')}
            iconStart='add'
            onClick={onNew}
            testName='funding-goal-new'
          />
        </Header>
        {content}
        <Note>
          {t(
            'admin.fundingGoals.note',
            'One dated goal and the monthly goal can run at the same time. Payments, refunds and ' +
              'disputes are handled in the Stripe dashboard.',
          )}
        </Note>
      </Root>
    </CenteredContentContainer>
  )
}
