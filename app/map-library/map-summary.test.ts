import type { MapSummary } from '@shieldbattery/broodmap'
import { describe, expect, test } from 'vitest'
import { LocalMapKind } from '../../common/map-library'
import {
  filterColorCodes,
  normalizeSearch,
  sortName,
  toLocalMapDetails,
  toLocalMapInfo,
} from './map-summary'

const HUMAN = 6
const COMPUTER = 5
const INACTIVE = 0
const ANY_RACE = 5

function summary(overrides: Partial<MapSummary> = {}): MapSummary {
  return {
    name: '(2)Test',
    description: null,
    width: 128,
    height: 96,
    tileset: 4,
    stringEncoding: 'utf8',
    players: [
      { controller: HUMAN, race: ANY_RACE, force: 0 },
      { controller: HUMAN, race: ANY_RACE, force: 0 },
      ...Array.from({ length: 6 }, () => ({ controller: INACTIVE, race: ANY_RACE, force: 0 })),
    ],
    forces: Array.from({ length: 4 }, () => ({ name: null })),
    usesEud: false,
    triggerActionKinds: ['Defeat', 'ModifyResources', 'NoAction', 'Victory'],
    triggerCount: 4,
    placedUnits: 30,
    playerUnits: 0,
    startLocations: 2,
    playerStartLocations: [
      { slot: 0, x: 288, y: 2864 },
      { slot: 1, x: 3808, y: 912 },
    ],
    ...overrides,
  }
}

describe('app/map-library/map-summary/toLocalMapDetails', () => {
  test('counts the slots of UMS and of every other game type apart', () => {
    const details = toLocalMapDetails(
      summary({
        startLocations: 4,
        players: [
          { controller: HUMAN, race: ANY_RACE, force: 0 },
          { controller: HUMAN, race: ANY_RACE, force: 1 },
          { controller: HUMAN, race: ANY_RACE, force: 1 },
          { controller: COMPUTER, race: ANY_RACE, force: 1 },
          ...Array.from({ length: 4 }, () => ({ controller: INACTIVE, race: ANY_RACE, force: 0 })),
        ],
      }),
    )

    expect(details.slots).toBe(4)
    expect(details.umsSlots).toBe(3)
  })

  test('has no slots of either kind when no player can be in the game', () => {
    const details = toLocalMapDetails(
      summary({
        players: Array.from({ length: 8 }, () => ({
          controller: INACTIVE,
          race: ANY_RACE,
          force: 0,
        })),
      }),
    )

    expect(details.slots).toBe(0)
    expect(details.umsSlots).toBe(0)
  })

  test('groups the active slots into the forces that have any, as the server does', () => {
    const details = toLocalMapDetails(
      summary({
        players: [
          { controller: HUMAN, race: 0, force: 0 },
          { controller: HUMAN, race: ANY_RACE, force: 2 },
          { controller: COMPUTER, race: 2, force: 2 },
          { controller: INACTIVE, race: ANY_RACE, force: 0 },
          // Not in any force
          { controller: HUMAN, race: 1, force: 4 },
          // Neither a race nor a choice of one, which the game plays as Terran
          { controller: 7, race: 4, force: 0 },
          { controller: INACTIVE, race: ANY_RACE, force: 3 },
          { controller: INACTIVE, race: ANY_RACE, force: 3 },
        ],
        forces: [
          { name: '\u0003Zerg \u0004swarm' },
          { name: 'Empty' },
          { name: null },
          { name: 'Inactive' },
        ],
      }),
    )

    expect(details.umsForces).toEqual([
      {
        name: 'Zerg swarm',
        teamId: 1,
        players: [
          { id: 0, race: 'z', typeId: HUMAN, computer: false },
          { id: 5, race: 't', typeId: 7, computer: true },
        ],
      },
      {
        name: '',
        teamId: 3,
        players: [
          { id: 1, race: 'any', typeId: HUMAN, computer: false },
          { id: 2, race: 'p', typeId: COMPUTER, computer: true },
        ],
      },
    ])
  })

  test('has the start locations of the player slots', () => {
    expect(toLocalMapDetails(summary()).startLocations).toEqual([
      { slot: 0, x: 288, y: 2864 },
      { slot: 1, x: 3808, y: 912 },
    ])
  })
})

describe('app/map-library/map-summary/toLocalMapInfo', () => {
  test('a map with melee triggers and two human slots is melee', () => {
    expect(toLocalMapInfo(summary())).toEqual({
      name: '(2)Test',
      width: 128,
      height: 96,
      tileset: 4,
      kind: LocalMapKind.Melee,
      playerCount: 2,
      isEud: false,
    })
  })

  test('melee variants built on removing or killing units and death counts stay melee', () => {
    const info = toLocalMapInfo(
      summary({
        triggerActionKinds: [
          'RemoveUnitAtLocation',
          'KillUnitAtLocation',
          'SetDeaths',
          'Victory',
          'Wait',
        ],
      }),
    )
    expect(info.kind).toBe(LocalMapKind.Melee)
  })

  test('any other trigger action makes a map UMS', () => {
    const info = toLocalMapInfo(summary({ triggerActionKinds: ['CreateUnit', 'Victory'] }))
    expect(info.kind).toBe(LocalMapKind.Ums)
  })

  test('a map with observer slots is UMS', () => {
    const players = (observerRace: number) => [
      { controller: HUMAN, race: ANY_RACE, force: 0 },
      { controller: HUMAN, race: ANY_RACE, force: 0 },
      { controller: HUMAN, race: observerRace, force: 1 },
      { controller: HUMAN, race: observerRace, force: 1 },
    ]
    const triggerActionKinds = ['RunAiScript', 'Victory']
    const kindOf = (overrides: Partial<MapSummary>) => toLocalMapInfo(summary(overrides)).kind

    expect(kindOf({ players: players(1), triggerActionKinds })).toBe(LocalMapKind.Ums)
    // Two teams, on a map with the trigger for observers it has no slots for
    expect(kindOf({ players: players(ANY_RACE), triggerActionKinds })).toBe(LocalMapKind.Melee)
    // Without the trigger, nobody would see more than their own start location
    expect(kindOf({ players: players(1) })).toBe(LocalMapKind.Melee)
    // Fixed races alone don't make anyone an observer
    const oneForce = players(1).map(player => ({ ...player, force: 0 }))
    expect(kindOf({ players: oneForce, triggerActionKinds })).toBe(LocalMapKind.Melee)
  })

  test('EUDs make a map UMS', () => {
    const info = toLocalMapInfo(summary({ usesEud: true }))
    expect(info).toMatchObject({ kind: LocalMapKind.Ums, isEud: true })
  })

  test('more than 8 preplaced player units make a map UMS', () => {
    expect(toLocalMapInfo(summary({ playerUnits: 8 })).kind).toBe(LocalMapKind.Melee)
    expect(toLocalMapInfo(summary({ playerUnits: 9 })).kind).toBe(LocalMapKind.Ums)
  })

  test('a map that can not seat two players in melee is UMS', () => {
    const players = summary().players.map((p, i) => (i === 1 ? { ...p, controller: 0 } : p))
    expect(toLocalMapInfo(summary({ players })).kind).toBe(LocalMapKind.Ums)
  })

  test('UMS maps count the human slots in a force, melee maps every active slot', () => {
    const players = [
      { controller: HUMAN, race: ANY_RACE, force: 0 },
      { controller: HUMAN, race: ANY_RACE, force: 1 },
      { controller: HUMAN, race: ANY_RACE, force: 4 },
      { controller: COMPUTER, race: 1, force: 2 },
      ...Array.from({ length: 4 }, () => ({ controller: INACTIVE, race: ANY_RACE, force: 0 })),
    ]
    expect(toLocalMapInfo(summary({ players })).playerCount).toBe(4)
    expect(
      toLocalMapInfo(summary({ players, triggerActionKinds: ['CreateUnit'] })).playerCount,
    ).toBe(2)
  })

  test('names lose their color codes, and a missing name is empty', () => {
    expect(toLocalMapInfo(summary({ name: '\u0003Fighting \u0004Spirit' })).name).toBe(
      'Fighting Spirit',
    )
    expect(toLocalMapInfo(summary({ name: null })).name).toBe('')
  })
})

describe('app/map-library/map-summary/filterColorCodes', () => {
  test('keeps line breaks', () => {
    expect(filterColorCodes('a\u0001b\nc\r\td')).toBe('ab\nc\rd')
  })
})

describe('app/map-library/map-summary/normalizeSearch', () => {
  test('matches the server: lowercase, punctuation runs to one space, trimmed', () => {
    expect(normalizeSearch('(4)Lights Out1.6e')).toBe('4 lights out1 6e')
    expect(normalizeSearch('  --Fighting  Spirit--  ')).toBe('fighting spirit')
    expect(normalizeSearch('[EUD]왕의기사')).toBe('eud 왕의기사')
    expect(normalizeSearch('100%_\\done')).toBe('100 done')
    expect(normalizeSearch('大陸')).toBe('大陸')
  })
})

describe('app/map-library/map-summary/sortName', () => {
  test('drops leading prefixes, tags and punctuation', () => {
    expect(sortName('(4)Lights Out')).toBe('Lights Out')
    expect(sortName('[EUD] (2)Bound')).toBe('Bound')
    expect(sortName('  ~Cat')).toBe('Cat')
    expect(sortName('Python')).toBe('Python')
  })

  test('falls back to the whole name when nothing would be left', () => {
    expect(sortName('(4)')).toBe('(4)')
  })
})
