import { DialogState } from '../dialogs/dialog-reducer'
import { DialogType } from '../dialogs/dialog-type'
import { RootState } from '../root-reducer'

/**
 * Whether the view that shows a player how a matchmaking game ended is open for the given game.
 * A result for such a game is already in front of the player, so it needs no notification.
 */
export function isPostGameViewOpenForGame(state: RootState, gameId: string): boolean {
  return state.dialog.history.some(
    d =>
      d.type === DialogType.PostMatch &&
      (d as DialogState<typeof DialogType.PostMatch>).initData?.game.id === gameId,
  )
}
