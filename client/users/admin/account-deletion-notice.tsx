import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { getErrorStack } from '../../../common/errors'
import { AccountDeletionJson } from '../../../common/users/account-deletion'
import { SbUserId } from '../../../common/users/sb-user-id'
import { longTimestamp } from '../../i18n/date-formats'
import { useFormat } from '../../i18n/locale-formats'
import { MaterialIcon } from '../../icons/material/material-icon'
import logger from '../../logging/logger'
import { useAppDispatch } from '../../redux-hooks'
import { bodyMedium, titleSmall } from '../../styles/typography'
import { adminGetAccountDeletion } from '../action-creators'

/**
 * Loads the deletion of an account, if it has one. Undefined while loading, when the account has no
 * deletion, and when the request failed.
 */
function useAccountDeletion(userId: SbUserId, enabled: boolean): AccountDeletionJson | undefined {
  const dispatch = useAppDispatch()
  const [loaded, setLoaded] = useState<{ userId: SbUserId; deletion?: AccountDeletionJson }>()

  useEffect(() => {
    if (!enabled) {
      return undefined
    }

    const controller = new AbortController()
    dispatch(
      adminGetAccountDeletion(userId, {
        signal: controller.signal,
        onStart: () => setLoaded(undefined),
        onSuccess: response => setLoaded({ userId, deletion: response.deletion }),
        onError: err => {
          logger.error(`Error loading the account deletion: ${getErrorStack(err)}`)
          setLoaded(undefined)
        },
      }),
    )

    return () => controller.abort()
  }, [dispatch, userId, enabled])

  return loaded?.userId === userId ? loaded.deletion : undefined
}

const NoticeRoot = styled.div<{ $deleted: boolean }>`
  width: 100%;
  margin-bottom: 24px;
  padding: 16px;

  display: flex;
  flex-direction: row;
  gap: 16px;

  border: 1px solid ${props => (props.$deleted ? 'var(--theme-error)' : 'var(--theme-amber)')};
  border-radius: 8px;
  background-color: var(--theme-container-low);
  color: var(--theme-on-surface);

  & > svg,
  & > span {
    flex-shrink: 0;
    color: ${props => (props.$deleted ? 'var(--theme-error)' : 'var(--theme-amber)')};
  }
`

const NoticeText = styled.div`
  ${bodyMedium};
  min-width: 0;

  display: flex;
  flex-direction: column;
  gap: 4px;
`

const NoticeTitle = styled.div`
  ${titleSmall};
`

/**
 * Tells staff that the viewed account is scheduled for deletion or has been deleted. Renders
 * nothing for any other account.
 */
export function AccountDeletionNotice({
  userId,
  enabled,
}: {
  userId: SbUserId
  /** Whether the current user is allowed to see the deletion. */
  enabled: boolean
}) {
  const { t } = useTranslation()
  const dateFormat = useFormat(longTimestamp)
  const deletion = useAccountDeletion(userId, enabled)

  if (!deletion) {
    return null
  }

  const format = (ms: number) => dateFormat.format(new Date(ms))

  if (deletion.finalizedAt === undefined) {
    return (
      <NoticeRoot $deleted={false} data-testid='account-deletion-notice'>
        <MaterialIcon icon='schedule' size={20} />
        <NoticeText>
          <NoticeTitle>
            {t('users.admin.accountDeletion.pending.title', 'Scheduled for deletion')}
          </NoticeTitle>
          <div>
            {t(
              'users.admin.accountDeletion.pending.body',
              'This account is scheduled for deletion on {{scheduledFor}}. Its owner requested the ' +
                'deletion on {{requestedAt}}. If the owner logs in before then, the deletion is ' +
                'canceled.',
              {
                scheduledFor: format(deletion.scheduledFor),
                requestedAt: format(deletion.requestedAt),
              },
            )}
          </div>
        </NoticeText>
      </NoticeRoot>
    )
  }

  return (
    <NoticeRoot $deleted={true} data-testid='account-deletion-notice'>
      <MaterialIcon icon='person_off' size={20} />
      <NoticeText>
        <NoticeTitle>
          {t('users.admin.accountDeletion.deleted.title', 'Deleted account')}
        </NoticeTitle>
        <div>
          {t(
            'users.admin.accountDeletion.deleted.body',
            'This account was deleted on {{finalizedAt}}. Its display name, email and password ' +
              'were replaced, and nobody can log in to it.',
            { finalizedAt: format(deletion.finalizedAt) },
          )}
        </div>
        {deletion.recordsPurgedAt !== undefined ? (
          <div>
            {t(
              'users.admin.accountDeletion.deleted.recordsPurged',
              'Its name history and IP records were removed on {{recordsPurgedAt}}.',
              { recordsPurgedAt: format(deletion.recordsPurgedAt) },
            )}
          </div>
        ) : null}
      </NoticeText>
    </NoticeRoot>
  )
}
