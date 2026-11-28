import { TFunction } from 'i18next'
import { useTranslation } from 'react-i18next'
import { assertUnreachable } from '../../common/assert-unreachable'
import { BattleNetLaunchFailure } from '../../common/games/battle-net-launch'
import { MaterialIcon } from '../icons/material/material-icon'
import { ActionlessNotification } from '../notifications/notifications'
import { styledWithAttrs } from '../styles/styled-with-attrs'

const WarningIcon = styledWithAttrs(MaterialIcon, { size: 36, icon: 'warning' })`
  flex-shrink: 0;
  color: var(--theme-amber);
`

function failureText(t: TFunction, reason: BattleNetLaunchFailure): string {
  switch (reason) {
    case 'notFound':
      return t(
        'activeGame.battleNetLaunchFailed.notFound',
        "Your game launched without Battle.net because the Battle.net app wasn't found. " +
          'Choose where it is in the StarCraft game settings.',
      )
    case 'starcraftRunning':
      return t(
        'activeGame.battleNetLaunchFailed.starcraftRunning',
        "Your game launched without Battle.net because another copy of StarCraft couldn't be " +
          'closed. Close it and try again.',
      )
    case 'timedOut':
      return t(
        'activeGame.battleNetLaunchFailed.timedOut',
        "Your game launched without Battle.net because Battle.net didn't start it in time. " +
          'Make sure Battle.net is signed in and up to date.',
      )
    case 'failed':
      return t(
        'activeGame.battleNetLaunchFailed.failed',
        "Your game launched without Battle.net because Battle.net couldn't be started.",
      )
    default:
      return assertUnreachable(reason)
  }
}

export interface BattleNetLaunchFailedNotificationUiProps {
  ref?: React.Ref<HTMLDivElement>
  showDivider: boolean
  read: boolean
  reason: BattleNetLaunchFailure
}

export function BattleNetLaunchFailedNotificationUi({
  ref,
  showDivider,
  read,
  reason,
}: BattleNetLaunchFailedNotificationUiProps) {
  const { t } = useTranslation()

  return (
    <ActionlessNotification
      ref={ref}
      showDivider={showDivider}
      read={read}
      icon={<WarningIcon />}
      text={failureText(t, reason)}
    />
  )
}
