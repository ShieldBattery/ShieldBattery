import { useContext } from 'react'
import { useTranslation } from 'react-i18next'
import { ReadonlyDeep } from 'type-fest'
import { GameRecordJson } from '../../common/games/games'
import { SbUserId } from '../../common/users/sb-user-id'
import { useSelfUser } from '../auth/auth-utils'
import { openDialog } from '../dialogs/action-creators'
import { DialogType } from '../dialogs/dialog-type'
import { DestructiveMenuItem, MenuItemProps } from '../material/menu/item'
import { MenuItemSymbol, MenuItemType } from '../material/menu/menu-item-symbol'
import { useAppDispatch } from '../redux-hooks'
import {
  BaseUserMenuItemsProvider,
  MenuItemCategory,
  UserMenuContext,
} from '../users/user-context-menu'
import { useGameFeedback } from './game-feedback'

/** Provides report actions for the human players in a selected game's roster. */
export function GamePlayerReportMenuProvider({
  game,
  children,
}: {
  game: ReadonlyDeep<GameRecordJson>
  children: React.ReactNode
}) {
  const selfUser = useSelfUser()
  const players = game.config.teams.flat().filter(p => !p.isComputer)
  const selfIsParticipant = players.some(p => p.id === selfUser?.id)
  const otherPlayerIds = players.filter(p => p.id !== selfUser?.id).map(p => p.id)
  const feedback = useGameFeedback(
    game.id,
    otherPlayerIds,
    !!game.results && !game.canceledAt && selfIsParticipant,
  )

  return (
    <BaseUserMenuItemsProvider
      items={userId =>
        feedback.candidates.includes(userId)
          ? new Map([
              [
                MenuItemCategory.GameFeedback,
                [
                  <ReportPlayerMenuItem
                    key='report-player'
                    gameId={game.id}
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
      text={t('gameReport.menu.reportPlayer', 'Report player')}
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
