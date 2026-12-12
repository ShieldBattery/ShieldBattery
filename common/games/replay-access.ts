import { ReadonlyDeep } from 'type-fest'
import { SbUserId } from '../users/sb-user-id'
import { GameConfig, GameSource } from './configuration'

/**
 * Determines if a user can access replays for a game.
 * - Matchmaking games: any user can access
 * - Lobby games with `listed` visibility: any user can access, since the game itself was public
 * - Other lobby games (unlisted, or predating the visibility field): only participants can
 *   access, where participants include team members and observers
 *
 * Takes any game record shape that carries its config, so the server's `GameRecord` and the
 * client's `GameRecordJson` both work.
 */
export function canUserAccessReplay(
  game: { readonly config: ReadonlyDeep<GameConfig> },
  userId: SbUserId | undefined,
): boolean {
  const { config } = game
  if (config.gameSource === GameSource.Matchmaking) {
    return true
  }

  if (config.gameSource === GameSource.Lobby) {
    if (config.gameSourceExtra?.visibility === 'listed') {
      return true
    }

    if (userId === undefined) {
      return false
    }
    // Participants are the people who played or observed; computer slots never count
    return (
      config.teams.some(team => team.some(p => !p.isComputer && p.id === userId)) ||
      (config.observers?.includes(userId) ?? false)
    )
  }

  return false
}
