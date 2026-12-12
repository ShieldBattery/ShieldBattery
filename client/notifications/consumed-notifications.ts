import { NotificationType, SbNotification } from '../../common/notifications'
import { isPostGameViewOpenForGame } from '../matchmaking/post-game-view'
import { RootState } from '../root-reducer'

/**
 * Whether a notification only repeats what the player is already looking at, so it should be
 * cleared instead of displayed. A matchmaking result is consumed while the post-game view is open
 * for its game.
 */
export function isConsumedByOpenView(notification: SbNotification, state: RootState): boolean {
  return (
    notification.type === NotificationType.MatchmakingResult &&
    isPostGameViewOpenForGame(state, notification.gameId)
  )
}
