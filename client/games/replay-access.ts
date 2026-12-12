import { ReadonlyDeep } from 'type-fest'
import { GameSource } from '../../common/games/configuration'
import { GameRecordJson } from '../../common/games/games'
import { SbUserId } from '../../common/users/sb-user-id'

/**
 * Whether the game's replay is certain to be available to `userId` if one was uploaded, using the
 * same rule the server applies when it decides to send a replay along with a game: matchmaking
 * games and listed lobby games are open to everyone, and any other lobby game only to the people
 * who played or observed in it. When this is false, a missing replay may just mean the viewer
 * can't have it.
 */
export function isReplayOpenToViewer(
  game: ReadonlyDeep<GameRecordJson>,
  userId: SbUserId | undefined,
): boolean {
  if (game.config.gameSource === GameSource.Matchmaking) {
    return true
  }
  if (game.config.gameSource !== GameSource.Lobby) {
    return false
  }
  if (game.config.gameSourceExtra?.visibility === 'listed') {
    return true
  }
  if (userId === undefined) {
    return false
  }
  return (
    game.config.teams.some(team => team.some(p => !p.isComputer && p.id === userId)) ||
    (game.config.observers?.includes(userId) ?? false)
  )
}
