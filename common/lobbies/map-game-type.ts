import { adjustedGameSubType } from '.'
import { GameType, isTeamType } from '../games/game-type'
import { MapInfoKind } from '../maps'

/**
 * Returns the game type to play a map of `mapKind` with, given the one set up for the map before
 * it. The two kinds don't mix: other game types ignore the triggers and units a UMS map is made of,
 * and with Use Map Settings a melee map's triggers and forces take the place of the melee rules. So
 * a UMS map always takes Use Map Settings, and a melee map takes `regularGameType` in place of it.
 * Any other game type is kept.
 */
export function gameTypeForMap(
  gameType: GameType,
  mapKind: MapInfoKind,
  regularGameType: GameType = GameType.Melee,
): GameType {
  if (mapKind === 'ums') {
    return GameType.UseMapSettings
  }
  return gameType === GameType.UseMapSettings ? regularGameType : gameType
}

/**
 * Returns `gameSubType` as it carries over to `nextGameType` on a map with `slots` player slots,
 * having been set up for `gameType` on one with `prevSlots`. It's 0 for game types without
 * sub-types.
 */
export function carriedOverGameSubType({
  gameType,
  gameSubType,
  prevSlots,
  nextGameType,
  slots,
}: {
  gameType: GameType
  gameSubType: number
  prevSlots?: number
  nextGameType: GameType
  slots: number
}): number {
  if (!isTeamType(nextGameType)) {
    return 0
  }
  // Sub-types only share meaning within a kind: a seat count for top vs bottom, a team count for
  // team melee/FFA. A sub-type carried across kinds (or in from a non-team type) has no meaning to
  // preserve, so it's treated as never set and takes the new type's default.
  const sameSubTypeKind =
    isTeamType(gameType) &&
    (gameType === GameType.TopVsBottom) === (nextGameType === GameType.TopVsBottom)
  return adjustedGameSubType({
    gameType: nextGameType,
    subType: sameSubTypeKind ? gameSubType : 0,
    prevSlots,
    slots,
  })
}
