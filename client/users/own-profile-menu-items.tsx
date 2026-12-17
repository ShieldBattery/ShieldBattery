import * as React from 'react'
import { useTranslation } from 'react-i18next'
import { useQuery } from 'urql'
import { openDialog } from '../dialogs/action-creators'
import { DialogType } from '../dialogs/dialog-type'
import { graphql } from '../gql'
import { MenuItem } from '../material/menu/item'
import { useAppDispatch } from '../redux-hooks'
import { openSettings } from '../settings/action-creators'
import { UserSettingsPage } from '../settings/settings-page'

const OwnProfileMenuQuery = graphql(/* GraphQL */ `
  query OwnProfileMenu {
    currentUser {
      id
      name
      lastNameChange
      canChangeDisplayName
      nextDisplayNameChangeAllowedAt
    }
  }
`)

/**
 * Returns the menu items for editing your own profile ("Change avatar" and "Change display name"),
 * or no items when `enabled` is false. The display name item stays disabled until the current
 * user's name change limits have loaded.
 */
export function useOwnProfileMenuItems({
  enabled,
  onDismiss,
}: {
  enabled: boolean
  onDismiss: () => void
}): React.ReactNode[] {
  const { t } = useTranslation()
  const dispatch = useAppDispatch()
  const [{ data }] = useQuery({
    query: OwnProfileMenuQuery,
    pause: !enabled,
    context: { suspense: false },
  })

  if (!enabled) {
    return []
  }

  const currentUser = data?.currentUser
  return [
    <MenuItem
      key='change-avatar'
      text={t('users.contextMenu.changeAvatar', 'Change avatar')}
      onClick={() => {
        dispatch(openSettings(UserSettingsPage.Account))
        onDismiss()
      }}
    />,
    <MenuItem
      key='change-display-name'
      text={t('users.contextMenu.changeDisplayName', 'Change display name')}
      disabled={!currentUser}
      onClick={() => {
        if (!currentUser) {
          return
        }
        dispatch(
          openDialog({
            type: DialogType.ChangeDisplayName,
            initData: {
              currentName: currentUser.name,
              lastChange: currentUser.lastNameChange
                ? new Date(currentUser.lastNameChange)
                : undefined,
              canChangeDisplayName: currentUser.canChangeDisplayName,
              nextDisplayNameChangeAllowedAt: currentUser.nextDisplayNameChangeAllowedAt
                ? new Date(currentUser.nextDisplayNameChangeAllowedAt)
                : undefined,
            },
          }),
        )
        onDismiss()
      }}
    />,
  ]
}
