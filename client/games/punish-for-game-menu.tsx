import { useContext } from 'react'
import { useTranslation } from 'react-i18next'
import { useHasAnyPermission } from '../admin/admin-permissions'
import { useSelfUser } from '../auth/auth-utils'
import { DestructiveMenuItem, MenuItemProps } from '../material/menu/item'
import { MenuItemSymbol, MenuItemType } from '../material/menu/menu-item-symbol'
import { useIsNavigationAvailable } from '../navigation/navigation-available'
import { useNavigationTracker } from '../navigation/navigation-tracker'
import { useAppSelector } from '../redux-hooks'
import { navigateToUserPunishmentsForGame } from '../users/action-creators'
import {
  BaseUserMenuItemsProvider,
  MenuItemCategory,
  UserMenuContext,
} from '../users/user-context-menu'

/**
 * Adds "Punish for this game" to the context menu of each player shown within, for moderators who
 * can ban. The item opens the player's punishments page with `gameId` as the origin of whatever
 * punishment gets applied there.
 */
export function PunishForGameMenuProvider({
  gameId,
  children,
}: {
  /** The raw game ID (not the route-encoded form). */
  gameId: string
  children: React.ReactNode
}) {
  const canBan = useHasAnyPermission('banUsers')
  const selfUser = useSelfUser()
  const isNavigationAvailable = useIsNavigationAvailable()

  return (
    <BaseUserMenuItemsProvider
      items={userId =>
        canBan && isNavigationAvailable && userId !== selfUser?.id
          ? new Map([
              [
                MenuItemCategory.Destructive,
                [<PunishForGameMenuItem key='punish-for-game' gameId={gameId} />],
              ],
            ])
          : new Map()
      }>
      {children}
    </BaseUserMenuItemsProvider>
  )
}

function PunishForGameMenuItem({
  gameId,
  ...menuItemProps
}: Omit<MenuItemProps, 'text'> & { gameId: string }) {
  const { t } = useTranslation()
  const { userId, onMenuClose } = useContext(UserMenuContext)
  const { onNavigation } = useNavigationTracker()
  const user = useAppSelector(s => s.users.byId.get(userId))

  return (
    <DestructiveMenuItem
      {...menuItemProps}
      text={t('users.contextMenu.punishForGame', 'Punish for this game')}
      disabled={!user}
      onClick={() => {
        if (user) {
          navigateToUserPunishmentsForGame(user.id, user.name, gameId)
          onNavigation()
        }
        onMenuClose()
      }}
    />
  )
}

PunishForGameMenuItem[MenuItemSymbol] = MenuItemType.Default
