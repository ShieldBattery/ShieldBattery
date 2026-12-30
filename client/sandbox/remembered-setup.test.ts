import { describe, expect, test } from 'vitest'
import { MapInfoJson, SbMapId } from '../../common/maps'
import {
  againstComputer,
  DEFAULT_SETUP,
  fitChoices,
  rememberChoices,
  rememberedChoicesFor,
  RememberedSandboxSetup,
  setupFromChoices,
} from './remembered-setup'

const MAP_ID = 'map-1' as SbMapId

function makeMap(overrides: Partial<MapInfoJson['mapData']> = {}, id = MAP_ID): MapInfoJson {
  return {
    id,
    name: 'Fighting Spirit',
    kind: 'melee',
    mapData: {
      width: 128,
      height: 128,
      slots: 4,
      startLocations: [
        { slot: 0, x: 200, y: 200 },
        { slot: 1, x: 3900, y: 200 },
        { slot: 2, x: 200, y: 3900 },
        { slot: 3, x: 3900, y: 3900 },
      ],
      umsForces: [],
      ...overrides,
    },
  } as unknown as MapInfoJson
}

const UMS_FORCES = [
  {
    name: 'Force 1',
    teamId: 1,
    players: [
      { id: 0, race: 'any', typeId: 6, computer: false },
      { id: 2, race: 'z', typeId: 6, computer: false },
      { id: 5, race: 'p', typeId: 5, computer: true },
    ],
  },
] as unknown as MapInfoJson['mapData']['umsForces']

const REMEMBERED: RememberedSandboxSetup = {
  race: 'z',
  computerRaces: ['p', 't'],
  computerAiOff: [true, false],
  computerAllies: [false, true],
  teams: 'teams',
  rules: 'melee',
  resources: 10_000,
  cheats: ['revealMap'],
  mapId: MAP_ID,
  startLocation: 1,
  computerStartLocations: [3, null],
}

const start = (map: MapInfoJson, remembered: RememberedSandboxSetup) =>
  setupFromChoices(map, rememberedChoicesFor(map, remembered))

describe('starting a sandbox game with the choices remembered', () => {
  test('starts alone on a melee map when nothing is remembered', () => {
    expect(start(makeMap(), DEFAULT_SETUP)).toEqual({
      rules: 'melee',
      race: 't',
      computers: [],
      teams: 'freeForAll',
      cheats: [],
    })
  })

  test('starts as the last time on the same map', () => {
    expect(start(makeMap(), REMEMBERED)).toEqual({
      rules: 'melee',
      race: 'z',
      startLocation: 1,
      computers: [
        { race: 'p', startLocation: 3, aiOff: true, ally: false },
        { race: 't', aiOff: false, ally: true },
      ],
      teams: 'teams',
      resources: 10_000,
      cheats: ['revealMap'],
    })
  })

  test('leaves the start locations of another map behind', () => {
    const setup = start(makeMap({}, 'map-2' as SbMapId), REMEMBERED)
    expect(setup).toMatchObject({ race: 'z', startLocation: undefined })
    expect(setup).toMatchObject({ computers: [{ startLocation: undefined }, { race: 't' }] })
  })

  test('puts nobody on a start location that is gone or taken', () => {
    const setup = start(makeMap(), {
      ...REMEMBERED,
      startLocation: 7,
      computerStartLocations: [2, 2],
    })
    expect(setup).toMatchObject({ startLocation: undefined })
    expect(setup).toMatchObject({ computers: [{ startLocation: 2 }, { startLocation: undefined }] })
  })

  test('keeps to the computers the map has room for, with no teams for one', () => {
    expect(start(makeMap({ slots: 2 }), REMEMBERED)).toMatchObject({
      computers: [{ race: 'p' }],
      teams: 'freeForAll',
    })
  })

  test("plays a map under its own settings as one of its people's slots", () => {
    const map = makeMap({ umsContent: true, umsForces: UMS_FORCES })
    expect(start(map, DEFAULT_SETUP)).toMatchObject({ rules: 'map', umsPlayerId: 0 })
    const as = (umsPlayerId: number) =>
      start(map, { ...REMEMBERED, rules: 'map', umsPlayerId }) as { umsPlayerId?: number }
    expect(as(2).umsPlayerId).toBe(2)
    expect(as(5).umsPlayerId).toBe(0)
  })

  test('plays a map with settings but no slot for a person as melee', () => {
    const map = makeMap({ umsContent: true, umsForces: [] })
    expect(start(map, DEFAULT_SETUP)).toMatchObject({ rules: 'melee' })
  })
})

test('choices remembered are chosen again on the same map', () => {
  const map = makeMap()
  const choices = rememberedChoicesFor(map, REMEMBERED)
  expect(rememberedChoicesFor(map, rememberChoices(map, choices))).toEqual(choices)
})

describe('fitChoices', () => {
  test('keeps the choices still possible on a map that changed', () => {
    const choices = {
      ...rememberedChoicesFor(makeMap(), REMEMBERED),
      umsPlayerId: 2,
      computers: [
        { id: 7, race: 'p' as const, startLocation: 3, aiOff: true },
        { id: 9, race: 't' as const, startLocation: 0 },
      ],
    }

    const smaller = makeMap({
      slots: 3,
      startLocations: [
        { slot: 0, x: 200, y: 200 },
        { slot: 1, x: 3900, y: 200 },
      ],
      umsForces: UMS_FORCES,
    })
    expect(fitChoices(smaller, choices)).toEqual({
      ...choices,
      computers: [
        { id: 7, race: 'p', startLocation: undefined, aiOff: true },
        { id: 9, race: 't', startLocation: 0 },
      ],
    })

    const tiny = makeMap({ slots: 2, startLocations: [], umsForces: [] })
    expect(fitChoices(tiny, choices)).toEqual({
      ...choices,
      startLocation: undefined,
      umsPlayerId: undefined,
      computers: [{ id: 7, race: 'p', startLocation: undefined, aiOff: true }],
    })
  })
})

describe('againstComputer', () => {
  test('puts one computer of any race in place of the ones remembered', () => {
    expect(start(makeMap(), againstComputer(REMEMBERED, true))).toEqual({
      rules: 'melee',
      race: 'z',
      startLocation: 1,
      computers: [{ race: 'r', startLocation: undefined, aiOff: false, ally: false }],
      teams: 'freeForAll',
      resources: 10_000,
      cheats: ['revealMap'],
    })
  })

  test('takes every computer out and keeps the rest', () => {
    expect(start(makeMap(), againstComputer(REMEMBERED, false))).toMatchObject({
      race: 'z',
      startLocation: 1,
      computers: [],
      resources: 10_000,
    })
  })
})
