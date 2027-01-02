import { describe, expect, test } from 'vitest'
import { ALL_GAME_TYPES, GameType } from '../games/game-type'
import { carriedOverGameSubType, gameSetupForMap, gameTypeForMap } from './map-game-type'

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

  test('a newer save of a map keeps the game type picked for it', () => {
    const map = { kind: 'melee' as const, mapData: { slots: 4 } }
    const setup = { gameType: GameType.UseMapSettings, gameSubType: 0, prevMap: map, map }

    expect(gameSetupForMap({ ...setup, isNewSave: true }).gameType).toBe(GameType.UseMapSettings)
    expect(gameSetupForMap({ ...setup, isNewSave: false }).gameType).toBe(GameType.Melee)
  })

  test('a newer save that turned a map into the other kind changes the game type', () => {
    const melee = { kind: 'melee' as const, mapData: { slots: 4 } }
    const ums = { kind: 'ums' as const, mapData: { slots: 4 } }

    expect(
      gameSetupForMap({
        gameType: GameType.Melee,
        gameSubType: 0,
        prevMap: melee,
        map: ums,
        isNewSave: true,
      }).gameType,
    ).toBe(GameType.UseMapSettings)
    expect(
      gameSetupForMap({
        gameType: GameType.UseMapSettings,
        gameSubType: 0,
        prevMap: ums,
        map: melee,
        isNewSave: true,
        regularGameType: GameType.FreeForAll,
      }).gameType,
    ).toBe(GameType.FreeForAll)
  })

  test('the teams are refit when a newer save has fewer slots', () => {
    expect(
      gameSetupForMap({
        gameType: GameType.TopVsBottom,
        gameSubType: 4,
        prevMap: { kind: 'melee', mapData: { slots: 8 } },
        map: { kind: 'melee', mapData: { slots: 4 } },
        isNewSave: true,
      }),
    ).toEqual({ gameType: GameType.TopVsBottom, gameSubType: 2 })
  })
})
