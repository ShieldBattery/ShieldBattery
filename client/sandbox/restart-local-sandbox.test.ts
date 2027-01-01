import { describe, expect, test } from 'vitest'
import { PlayerInfo } from '../../common/games/game-launch-config'
import { PlayedSandboxSlot, SandboxRestartRequest } from '../../common/games/sandbox-restart'
import { MapInfoJson } from '../../common/maps'
import { makeSbUserId } from '../../common/users/sb-user-id'
import { meleeSlots, SandboxSetup } from './action-creators'
import { setupToRestart } from './restart-local-sandbox'

function makeMap(startSlots = [0, 1, 2, 3], umsForces: unknown[] = []): MapInfoJson {
  return {
    id: 'C:\\Maps\\Plain Title.scx',
    kind: umsForces.length ? 'ums' : 'melee',
    mapData: {
      width: 128,
      height: 128,
      slots: startSlots.length,
      umsSlots: 2,
      startLocations: startSlots.map(slot => ({ slot, x: 200 + 1000 * slot, y: 200 })),
      umsForces,
    },
  } as unknown as MapInfoJson
}

function requestWith(
  slots: PlayedSandboxSlot[],
  cheats: SandboxRestartRequest['cheats'] = [],
): SandboxRestartRequest {
  return { slots, cheats, inFront: false, carriedOver: {} as any }
}

const RANDOM_MELEE = {
  rules: 'melee',
  race: 'r',
  computers: [
    { race: 'r', aiOff: true },
    { race: 'r', ally: true },
  ],
  teams: 'teams',
  resources: 10_000,
  cheats: ['revealMap'],
} as const satisfies SandboxSetup

function slotsOf(sandbox: SandboxSetup): PlayerInfo[] {
  return sandbox.rules === 'melee'
    ? meleeSlots(makeSbUserId(1), sandbox.race, sandbox.computers, sandbox.teams).slots
    : []
}

describe('client/sandbox/restart-local-sandbox/setupToRestart', () => {
  test('gives everyone the race and start location they were played with', () => {
    // The ally sits in the first computer slot
    const request = requestWith([
      { slot: 0, race: 'p', startLocation: 3 },
      { slot: 1, race: 'z', startLocation: 0 },
      { slot: 2, race: 't', startLocation: 2 },
    ])
    expect(setupToRestart(makeMap(), RANDOM_MELEE, slotsOf(RANDOM_MELEE), request)).toMatchObject({
      rules: 'melee',
      race: 'p',
      startLocation: 3,
      computers: [
        { race: 't', startLocation: 2, aiOff: true },
        { race: 'z', startLocation: 0, ally: true },
      ],
      teams: 'teams',
      resources: 10_000,
    })
  })

  test('turns on the cheats that were on, not those it was set up with', () => {
    const request = requestWith([], ['fastBuild'])
    expect(setupToRestart(makeMap(), RANDOM_MELEE, slotsOf(RANDOM_MELEE), request).cheats).toEqual([
      'fastBuild',
    ])
  })

  test('leaves start locations to chance that the changed map no longer has', () => {
    const request = requestWith([
      { slot: 0, race: 'p', startLocation: 3 },
      { slot: 1, race: 'z', startLocation: 0 },
    ])
    expect(
      setupToRestart(makeMap([0, 1]), RANDOM_MELEE, slotsOf(RANDOM_MELEE), request),
    ).toMatchObject({ race: 'p', startLocation: undefined })
  })

  test("keeps the user's player on a map played with its own settings", () => {
    const player = (id: number) => ({ id, race: 'any', typeId: 6, computer: false })
    const map = makeMap([0, 1], [{ name: '', teamId: 1, players: [player(0), player(1)] }])
    const sandbox: SandboxSetup = { rules: 'map', race: 'r', umsPlayerId: 1, cheats: [] }
    const slots = [{ type: 'human' }] as unknown as PlayerInfo[]
    const request = requestWith([{ slot: 0, race: 'z', startLocation: 1 }], ['revealMap'])
    expect(setupToRestart(map, sandbox, slots, request)).toMatchObject({
      rules: 'map',
      race: 'z',
      umsPlayerId: 1,
      cheats: ['revealMap'],
    })
  })
})
