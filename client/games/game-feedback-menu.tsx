import { useContext } from 'react'
import { useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { SbUserId } from '../../common/users/sb-user-id'
import { openDialog } from '../dialogs/action-creators'
import { DialogType } from '../dialogs/dialog-type'
import { shortTimestamp } from '../i18n/date-formats'
import { useFormat } from '../i18n/locale-formats'
import { MaterialIcon } from '../icons/material/material-icon'
import { DestructiveMenuItem, MenuItem, MenuItemProps } from '../material/menu/item'
import { MenuItemSymbol, MenuItemType } from '../material/menu/menu-item-symbol'
import { useAppDispatch, useAppSelector } from '../redux-hooks'
import {
  BaseUserMenuItemsProvider,
  MenuItemCategory,
  UserMenuContext,
} from '../users/user-context-menu'
import { CommendIcon } from './commend-icon'
import { commendBlockedText, GameFeedbackState } from './game-feedback'

/**
 * Adds Commend and Report to the context menu of each player shown within, for the players the
 * current user can still commend or report in the game `feedback` is for.
 */
export function GameFeedbackMenuProvider({
  gameId,
  feedback,
  children,
}: {
  gameId: string
  feedback: GameFeedbackState
  children: React.ReactNode
}) {
  return (
    <BaseUserMenuItemsProvider
      items={userId =>
        feedback.candidates.includes(userId)
          ? new Map([
              [
                MenuItemCategory.GameFeedback,
                [
                  <CommendPlayerMenuItem key='commend' feedback={feedback} />,
                  <ReportPlayerMenuItem
                    key='report'
                    gameId={gameId}
                    candidates={feedback.candidates}
                  />,
                ],
              ],
            ])
          : new Map()
      }>
      {children}
    </BaseUserMenuItemsProvider>
  )
}

const AvailableCommendMenuItem = styled(MenuItem)`
  color: var(--theme-amber);
`

function CommendPlayerMenuItem({
  feedback,
  ...menuItemProps
}: Omit<MenuItemProps, 'text'> & {
  feedback: GameFeedbackState
}) {
  const { t } = useTranslation()
  const { userId, onMenuClose } = useContext(UserMenuContext)
  const shortTimestampFormat = useFormat(shortTimestamp)
  const name = useAppSelector(s => s.users.byId.get(userId)?.name) ?? ''
  const availability = feedback.commendAvailability(userId)
  const text = t('gameCommend.menu.commend', 'Commend')

  return availability.kind === 'available' ? (
    <AvailableCommendMenuItem
      {...menuItemProps}
      icon={<CommendIcon size={20} />}
      text={text}
      onClick={() => {
        feedback.commend(userId, name)
        onMenuClose()
      }}
    />
  ) : (
    <MenuItem
      {...menuItemProps}
      icon={<CommendIcon size={20} />}
      text={text}
      secondaryText={commendBlockedText(availability, name, t, shortTimestampFormat)}
      disabled={true}
    />
  )
}

CommendPlayerMenuItem[MenuItemSymbol] = MenuItemType.Default

function ReportPlayerMenuItem({
  gameId,
  candidates,
  ...menuItemProps
}: Omit<MenuItemProps, 'text'> & {
  gameId: string
  candidates: ReadonlyArray<SbUserId>
}) {
  const { t } = useTranslation()
  const dispatch = useAppDispatch()
  const { userId, onMenuClose } = useContext(UserMenuContext)

  return (
    <DestructiveMenuItem
      {...menuItemProps}
      icon={<MaterialIcon icon='flag' size={20} />}
      text={t('gameReport.menu.report', 'Report')}
      onClick={() => {
        dispatch(
          openDialog({
            type: DialogType.ReportGame,
            initData: {
              gameId,
              reportedUserCandidates: [...candidates],
              initialReportedUserId: userId,
            },
          }),
        )
        onMenuClose()
      }}
    />
  )
}

ReportPlayerMenuItem[MenuItemSymbol] = MenuItemType.Default
