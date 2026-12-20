import { useTranslation } from 'react-i18next'
import {
  RestrictionKind,
  RestrictionReason,
  restrictionReasonToLabel,
} from '../../common/users/restrictions'
import { openDialog } from '../dialogs/action-creators'
import { DialogType } from '../dialogs/dialog-type'
import { navigateToGameResults } from '../games/action-creators'
import { longTimestamp } from '../i18n/date-formats'
import { useFormat } from '../i18n/locale-formats'
import { MaterialIcon } from '../icons/material/material-icon'
import { TextButton } from '../material/button'
import { ActionableNotification, NotificationDetail } from '../notifications/notifications'
import { useAppDispatch } from '../redux-hooks'
import { styledWithAttrs } from '../styles/styled-with-attrs'

const ColoredIcon = styledWithAttrs(MaterialIcon, { size: 36 })`
  flex-shrink: 0;
  color: var(--theme-negative);
`

export interface UserRestrictedNotificationUiProps {
  ref?: React.Ref<HTMLDivElement>
  showDivider: boolean
  read: boolean
  kind: RestrictionKind
  endTime: number
  reason?: RestrictionReason
  gameId?: string
}

function kindToIcon(kind: RestrictionKind): string {
  switch (kind) {
    case RestrictionKind.Chat:
      return 'comments_disabled'
    case RestrictionKind.Reporting:
      return 'flag'
    case RestrictionKind.Matchmaking:
      return 'block'
    case RestrictionKind.AvatarUpload:
      return 'no_accounts'
    case RestrictionKind.MapPublishing:
      return 'public_off'
    default:
      return kind satisfies never
  }
}

export function UserRestrictedNotificationUi({
  ref,
  showDivider,
  read,
  kind,
  endTime,
  reason,
  gameId,
}: UserRestrictedNotificationUiProps) {
  const { t } = useTranslation()
  const dispatch = useAppDispatch()
  const longTimestampFormat = useFormat(longTimestamp)

  const reasonLabel = reason !== undefined ? restrictionReasonToLabel(reason, t) : undefined
  const endText = longTimestampFormat.format(endTime)

  let intro: string
  switch (kind) {
    case RestrictionKind.Chat:
      intro = t(
        'auth.restriction.chat.notification',
        'Your account has been restricted from sending chat messages.',
      )
      break
    case RestrictionKind.Reporting:
      intro = t(
        'auth.restriction.reporting.notification',
        'Your account has been restricted from reporting players.',
      )
      break
    case RestrictionKind.Matchmaking:
      intro = t(
        'auth.restriction.matchmaking.notification',
        'Your account has been restricted from matchmaking.',
      )
      break
    case RestrictionKind.AvatarUpload:
      intro = t(
        'auth.restriction.avatarUpload.notification',
        'Your account has been restricted from uploading avatars.',
      )
      break
    case RestrictionKind.MapPublishing:
      intro = t(
        'auth.restriction.publishing.notification',
        'Your account has been restricted from publishing maps and scenarios.',
      )
      break
    default:
      kind satisfies never
      return null
  }

  return (
    <ActionableNotification
      ref={ref}
      showDivider={showDivider}
      read={read}
      icon={<ColoredIcon icon={kindToIcon(kind)} />}
      text={
        <>
          <div>{intro}</div>
          {reasonLabel !== undefined ? (
            <NotificationDetail label={t('auth.restriction.reasonLabel', 'Reason:')}>
              {reasonLabel}
            </NotificationDetail>
          ) : null}
          <NotificationDetail label={t('auth.restriction.endsOn', 'This restriction will end on:')}>
            {endText}
          </NotificationDetail>
        </>
      }
      actions={[
        <TextButton
          key='rules'
          label={t('auth.restriction.viewRules', 'View rules')}
          onClick={() => dispatch(openDialog({ type: DialogType.Rules }))}
        />,
        ...(gameId !== undefined
          ? [
              <TextButton
                key='game'
                label={t('auth.restriction.viewGame', 'View game')}
                onClick={() => navigateToGameResults(gameId)}
              />,
            ]
          : []),
      ]}
    />
  )
}
