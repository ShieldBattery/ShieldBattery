import { describe, expect, test } from 'vitest'
import { ALL_GAME_TYPES, GameType } from '../games/game-type'
import { carriedOverGameSubType, gameTypeForMap } from './map-game-type'

describe('common/lobbies/map-game-type', () => {
  test('a UMS map takes Use Map Settings from any game type', () => {
    for (const gameType of ALL_GAME_TYPES) {
      expect(gameTypeForMap(gameType, 'ums')).toBe(GameType.UseMapSettings)
    }
  })

  test('a melee map keeps every game type but Use Map Settings', () => {
    for (const gameType of ALL_GAME_TYPES.filter(type => type !== GameType.UseMapSettings)) {
      expect(gameTypeForMap(gameType, 'melee')).toBe(gameType)
    }
    expect(gameTypeForMap(GameType.UseMapSettings, 'melee')).toBe(GameType.Melee)
    expect(gameTypeForMap(GameType.UseMapSettings, 'melee', GameType.OneVsOne)).toBe(
      GameType.OneVsOne,
    )
  })

  test('a balanced split stays balanced on a map with fewer slots', () => {
    expect(
      carriedOverGameSubType({
        gameType: GameType.TopVsBottom,
        gameSubType: 4,
        prevSlots: 8,
        nextGameType: GameType.TopVsBottom,
        slots: 4,
      }),
    ).toBe(2)
  })

  test("a sub-type doesn't carry over between kinds of teams", () => {
    expect(
      carriedOverGameSubType({
        gameType: GameType.TeamMelee,
        gameSubType: 3,
        prevSlots: 8,
        nextGameType: GameType.TopVsBottom,
        slots: 8,
      }),
    ).toBe(4)
    expect(
      carriedOverGameSubType({
        gameType: GameType.UseMapSettings,
        gameSubType: 0,
        prevSlots: 2,
        nextGameType: GameType.TopVsBottom,
        slots: 6,
      }),
    ).toBe(3)
    expect(
      carriedOverGameSubType({
        gameType: GameType.TopVsBottom,
        gameSubType: 4,
        prevSlots: 8,
        nextGameType: GameType.UseMapSettings,
        slots: 8,
      }),
    ).toBe(0)
  })
})
