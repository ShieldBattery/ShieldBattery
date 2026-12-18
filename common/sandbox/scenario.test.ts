import { describe, expect, test } from 'vitest'
import {
  readSandboxScenario,
  SANDBOX_SCENARIO_FORMAT_VERSION,
  summarizeSandboxScenario,
} from './scenario'
import drillSample from './scenario-drill-sample.json'
import sample from './scenario-sample.json'

function copyOfSample(): any {
  return JSON.parse(JSON.stringify(sample))
}

function copyOfDrillSample(): any {
  return JSON.parse(JSON.stringify(drillSample))
}

describe('common/sandbox/scenario', () => {
  test('the shared sample reads back exactly as it is written', () => {
    const result = readSandboxScenario(copyOfSample())
    expect(result.ok).toBe(true)
    if (!result.ok) {
      return
    }
    expect(JSON.parse(JSON.stringify(result.scenario))).toEqual(sample)
  })

  test('the sample is of the format this build writes', () => {
    expect(sample.formatVersion).toBe(SANDBOX_SCENARIO_FORMAT_VERSION)
  })

  test('fields the format lacks are left out', () => {
    const file = copyOfSample()
    file.extra = 'x'
    file.units[0].extra = 5
    const result = readSandboxScenario(file)
    expect(result.ok).toBe(true)
    expect(result.ok && 'extra' in result.scenario).toBe(false)
    expect(result.ok && 'extra' in result.scenario.units[0]).toBe(false)
  })

  test('a newer format is refused as newer', () => {
    const file = copyOfSample()
    file.formatVersion = SANDBOX_SCENARIO_FORMAT_VERSION + 1
    const result = readSandboxScenario(file)
    expect(result).toMatchObject({ ok: false, newerVersion: true })
  })

  test('a file without a format version is refused', () => {
    const file = copyOfSample()
    delete file.formatVersion
    expect(readSandboxScenario(file)).toMatchObject({
      ok: false,
      reason: 'formatVersion is missing',
    })
  })

  test('an attack on a unit the scenario lacks is refused', () => {
    const file = copyOfSample()
    file.units[1].order.target = 99
    expect(readSandboxScenario(file)).toMatchObject({
      ok: false,
      reason: 'units[1].order.target names no unit of the scenario',
    })
  })

  test('an owner past the players is refused', () => {
    const file = copyOfSample()
    file.units[0].owner = 2
    expect(readSandboxScenario(file).ok).toBe(false)
  })

  test('two units with one index are refused', () => {
    const file = copyOfSample()
    file.units[1].index = 0
    expect(readSandboxScenario(file).ok).toBe(false)
  })

  test('a scenario must start with the local player', () => {
    const file = copyOfSample()
    file.players.reverse()
    expect(readSandboxScenario(file).ok).toBe(false)
  })

  test('an unknown order or cheat is refused', () => {
    const order = copyOfSample()
    order.units[0].order = { kind: 'teleport' }
    expect(readSandboxScenario(order).ok).toBe(false)
    const cheat = copyOfSample()
    cheat.cheats = ['showMeTheMoney']
    expect(readSandboxScenario(cheat).ok).toBe(false)
  })

  test('something that is no scenario at all is refused', () => {
    expect(readSandboxScenario(null).ok).toBe(false)
    expect(readSandboxScenario([]).ok).toBe(false)
    expect(readSandboxScenario('scenario').ok).toBe(false)
  })

  describe('drills', () => {
    test('the shared drill sample reads back exactly as it is written', () => {
      const result = readSandboxScenario(copyOfDrillSample())
      expect(result.ok).toBe(true)
      if (!result.ok) {
        return
      }
      expect(result.scenario.drill).toBeDefined()
      expect(JSON.parse(JSON.stringify(result.scenario))).toEqual(drillSample)
    })

    test('a scenario without a drill has none', () => {
      const result = readSandboxScenario(copyOfSample())
      expect(result.ok && 'drill' in result.scenario).toBe(false)
    })

    test('a drill attacking a unit the scenario lacks is refused', () => {
      const file = copyOfDrillSample()
      const step = file.drill.steps.find((s: any) => s.mark.kind === 'attack')
      step.mark.targets = [9999]
      expect(readSandboxScenario(file).ok).toBe(false)
    })

    test('a kill goal of the local player is refused', () => {
      const file = copyOfDrillSample()
      file.drill.goals[0].owner = 0
      expect(readSandboxScenario(file).ok).toBe(false)
    })

    test('speeds must be known and slowest first', () => {
      const unknown = copyOfDrillSample()
      unknown.drill.speeds = [0.3, 1]
      expect(readSandboxScenario(unknown).ok).toBe(false)
      const backwards = copyOfDrillSample()
      backwards.drill.speeds = [1, 0.5]
      expect(readSandboxScenario(backwards).ok).toBe(false)
    })

    test('a drill without goals or with a step past its steps to repeat from is refused', () => {
      const noGoals = copyOfDrillSample()
      noGoals.drill.goals = []
      expect(readSandboxScenario(noGoals).ok).toBe(false)
      const repeat = copyOfDrillSample()
      repeat.drill.repeatFrom = repeat.drill.steps.length
      expect(readSandboxScenario(repeat).ok).toBe(false)
    })

    test('a drill without full speed is refused', () => {
      const file = copyOfDrillSample()
      for (const speeds of [[0.5], [0.25], [0.25, 0.5]]) {
        file.drill.speeds = speeds
        expect(readSandboxScenario(file).ok).toBe(false)
      }
      for (const speeds of [[1], [0.5, 1], [0.25, 0.5, 1]]) {
        file.drill.speeds = speeds
        expect(readSandboxScenario(file).ok).toBe(true)
      }
      file.drill.speeds = []
      expect(readSandboxScenario(file).ok).toBe(false)
    })

    test('a goal count and time must be within range', () => {
      const file = copyOfDrillSample()
      const kill = file.drill.goals[0]
      kill.count = 0
      expect(readSandboxScenario(file).ok).toBe(false)
      kill.count = 1
      expect(readSandboxScenario(file).ok).toBe(true)
      file.drill.goals = [{ kind: 'within', seconds: 3600 }]
      expect(readSandboxScenario(file).ok).toBe(true)
      file.drill.goals = [{ kind: 'within', seconds: 3601 }]
      expect(readSandboxScenario(file).ok).toBe(false)
      file.drill.goals = [{ kind: 'within', seconds: 0 }]
      expect(readSandboxScenario(file).ok).toBe(false)
      file.drill.goals = [{ kind: 'loseAtMost', count: 0 }]
      expect(readSandboxScenario(file).ok).toBe(true)
      file.drill.goals = [{ kind: 'loseAtMost', count: -1 }]
      expect(readSandboxScenario(file).ok).toBe(false)
    })

    test('a kill goal must name a player of the scenario', () => {
      const file = copyOfDrillSample()
      file.drill.goals[0].owner = 2
      expect(readSandboxScenario(file).ok).toBe(false)
    })

    test('a goal label is at most 24 characters', () => {
      const file = copyOfDrillSample()
      file.drill.goals[0].label = 'x'.repeat(24)
      expect(readSandboxScenario(file).ok).toBe(true)
      file.drill.goals[0].label = 'x'.repeat(25)
      expect(readSandboxScenario(file).ok).toBe(false)
    })

    test('the aim and each step caption are at most 120 characters', () => {
      const file = copyOfDrillSample()
      file.drill.aim = 'x'.repeat(120)
      file.drill.steps[0].caption = 'x'.repeat(120)
      expect(readSandboxScenario(file).ok).toBe(true)
      file.drill.aim = 'x'.repeat(121)
      expect(readSandboxScenario(file).ok).toBe(false)
      file.drill.aim = 'x'
      file.drill.steps[0].caption = 'x'.repeat(121)
      expect(readSandboxScenario(file).ok).toBe(false)
    })

    test('a drill has at most 8 goals and 32 steps', () => {
      const goal = { kind: 'within', seconds: 60 }
      const step = { mark: { kind: 'none' }, wait: false }
      const file = copyOfDrillSample()
      file.drill.goals = Array.from({ length: 8 }, () => goal)
      file.drill.steps = Array.from({ length: 32 }, () => step)
      expect(readSandboxScenario(file).ok).toBe(true)
      file.drill.goals.push(goal)
      expect(readSandboxScenario(file).ok).toBe(false)
      file.drill.goals.pop()
      file.drill.steps.push(step)
      expect(readSandboxScenario(file).ok).toBe(false)
    })

    test('a step needs a true or false wait', () => {
      for (const wait of ['yes', 1, null, undefined]) {
        const file = copyOfDrillSample()
        file.drill.steps[0].wait = wait
        expect(readSandboxScenario(file).ok).toBe(false)
      }
    })

    test('an attack mark names at least one target', () => {
      const file = copyOfDrillSample()
      const step = file.drill.steps.find((s: any) => s.mark.kind === 'attack')
      step.mark.targets = []
      expect(readSandboxScenario(file).ok).toBe(false)
      step.mark.targets = [0]
      expect(readSandboxScenario(file).ok).toBe(true)
      delete step.mark.targets
      expect(readSandboxScenario(file).ok).toBe(false)
    })

    test('a moveTo radius is from 16 to 1024 pixels', () => {
      const file = copyOfDrillSample()
      const mark = file.drill.steps[0].mark
      for (const [radius, ok] of [
        [15, false],
        [16, true],
        [1024, true],
        [1025, false],
        [48.5, false],
      ] as const) {
        mark.radius = radius
        expect(readSandboxScenario(file).ok).toBe(ok)
      }
      mark.radius = 48
      mark.x = 8193
      expect(readSandboxScenario(file).ok).toBe(false)
    })

    test('a mark of an unknown kind is refused', () => {
      const file = copyOfDrillSample()
      file.drill.steps[0].mark = { kind: 'follow' }
      expect(readSandboxScenario(file).ok).toBe(false)
    })

    test('a drill is summarized as one', () => {
      const result = readSandboxScenario(copyOfDrillSample())
      expect(result.ok && summarizeSandboxScenario(result.scenario).hasDrill).toBe(true)
      const plain = readSandboxScenario(copyOfSample())
      expect(plain.ok && summarizeSandboxScenario(plain.scenario).hasDrill).toBe(false)
    })
  })

  describe('players', () => {
    test('there are at most 8 players, and at least one', () => {
      const file = copyOfSample()
      file.players = [file.players[0], ...Array.from({ length: 7 }, () => file.players[1])]
      expect(readSandboxScenario(file).ok).toBe(true)
      file.players.push(file.players[1])
      expect(readSandboxScenario(file).ok).toBe(false)
      file.players = []
      expect(readSandboxScenario(file).ok).toBe(false)
    })

    test('the local player is there only once', () => {
      const file = copyOfSample()
      file.players[1].kind = 'you'
      expect(readSandboxScenario(file).ok).toBe(false)
    })

    test('a player kind, race and AI flag must be known', () => {
      for (const [field, value] of [
        ['kind', 'human'],
        ['race', 'x'],
        ['aiOff', 'yes'],
        ['aiOff', undefined],
      ] as const) {
        const file = copyOfSample()
        file.players[1][field] = value
        expect(readSandboxScenario(file).ok).toBe(false)
      }
    })

    test('a team, minerals and gas are whole numbers within range', () => {
      const ranges = [
        ['team', 255],
        ['minerals', 0xffff_ffff],
        ['gas', 0xffff_ffff],
      ] as const
      for (const [field, max] of ranges) {
        const file = copyOfSample()
        file.players[1][field] = max
        expect(readSandboxScenario(file).ok).toBe(true)
        for (const bad of [max + 1, -1, 1.5, '1']) {
          file.players[1][field] = bad
          expect(readSandboxScenario(file).ok).toBe(false)
        }
      }
    })

    test('an upgrade id is below 61 and its level at most 255', () => {
      const file = copyOfSample()
      file.players[1].upgrades = [{ id: 60, level: 255 }]
      expect(readSandboxScenario(file).ok).toBe(true)
      file.players[1].upgrades = [{ id: 61, level: 1 }]
      expect(readSandboxScenario(file).ok).toBe(false)
      file.players[1].upgrades = [{ id: -1, level: 1 }]
      expect(readSandboxScenario(file).ok).toBe(false)
      file.players[1].upgrades = [{ id: 0, level: 256 }]
      expect(readSandboxScenario(file).ok).toBe(false)
      file.players[1].upgrades = [{ id: 0, level: -1 }]
      expect(readSandboxScenario(file).ok).toBe(false)
      file.players[1].upgrades = [{ id: 0 }]
      expect(readSandboxScenario(file).ok).toBe(false)
      file.players[1].upgrades = Array.from({ length: 62 }, () => ({ id: 0, level: 1 }))
      expect(readSandboxScenario(file).ok).toBe(false)
    })

    test('a tech id is below 44', () => {
      const file = copyOfSample()
      file.players[1].tech = [43]
      expect(readSandboxScenario(file).ok).toBe(true)
      file.players[1].tech = [44]
      expect(readSandboxScenario(file).ok).toBe(false)
      file.players[1].tech = [-1]
      expect(readSandboxScenario(file).ok).toBe(false)
      file.players[1].tech = Array.from({ length: 45 }, () => 0)
      expect(readSandboxScenario(file).ok).toBe(false)
    })
  })

  describe('game type and cheats', () => {
    test('the game type must be a known one, and not Use map settings', () => {
      const file = copyOfSample()
      file.gameType = 'melee'
      expect(readSandboxScenario(file).ok).toBe(true)
      file.gameType = 'ums'
      expect(readSandboxScenario(file).ok).toBe(false)
      file.gameType = 'bogus'
      expect(readSandboxScenario(file).ok).toBe(false)
      delete file.gameType
      expect(readSandboxScenario(file).ok).toBe(false)
    })

    test('a game sub type is from 1 to 7', () => {
      const file = copyOfSample()
      for (const [subType, ok] of [
        [1, true],
        [7, true],
        [0, false],
        [8, false],
        [1.5, false],
        ['1', false],
      ] as const) {
        file.gameSubType = subType
        expect(readSandboxScenario(file).ok).toBe(ok)
      }
      delete file.gameSubType
      expect(readSandboxScenario(file).ok).toBe(true)
    })

    test('there are no more cheats than the game has', () => {
      const file = copyOfSample()
      file.cheats = [
        'revealMap',
        'invincible',
        'fastBuild',
        'noSupplyLimit',
        'noTechRequirements',
        'unlimitedEnergy',
      ]
      expect(readSandboxScenario(file).ok).toBe(true)
      file.cheats.push('revealMap')
      expect(readSandboxScenario(file).ok).toBe(false)
    })

    test('a cheat is named once', () => {
      const file = copyOfSample()
      file.cheats = ['revealMap', 'fastBuild', 'revealMap']
      expect(readSandboxScenario(file)).toMatchObject({
        ok: false,
        reason: 'cheats[2] names a cheat named before it',
      })
    })
  })

  describe('orders', () => {
    /** The sample with its first unit given `order`. */
    function withOrder(order: unknown): any {
      const file = copyOfSample()
      file.units[0].order = order
      return file
    }

    const complete: Record<string, any> = {
      none: { kind: 'none' },
      hold: { kind: 'hold' },
      move: { kind: 'move', x: 10, y: 20 },
      attackMove: { kind: 'attackMove', x: 10, y: 20 },
      gather: { kind: 'gather', x: 10, y: 20 },
      patrol: { kind: 'patrol', x: 10, y: 20, returnX: 30, returnY: 40 },
      attackUnit: { kind: 'attackUnit', target: 3 },
    }

    test('every kind of order reads when complete', () => {
      for (const order of Object.values(complete)) {
        expect(readSandboxScenario(withOrder(order)).ok).toBe(true)
      }
    })

    test('an order missing a field it needs is refused', () => {
      for (const order of Object.values(complete)) {
        for (const field of Object.keys(order).filter(key => key !== 'kind')) {
          const { [field]: _, ...without } = order
          expect(readSandboxScenario(withOrder(without)).ok).toBe(false)
        }
      }
      expect(readSandboxScenario(withOrder(undefined)).ok).toBe(false)
      expect(readSandboxScenario(withOrder({})).ok).toBe(false)
    })

    test('an order coordinate is a whole number of pixels within the largest map', () => {
      for (const order of Object.values(complete)) {
        for (const field of Object.keys(order).filter(key => key !== 'kind' && key !== 'target')) {
          expect(readSandboxScenario(withOrder({ ...order, [field]: 8192 })).ok).toBe(true)
          for (const bad of [8193, -1, 1.5, '10']) {
            expect(readSandboxScenario(withOrder({ ...order, [field]: bad })).ok).toBe(false)
          }
        }
      }
    })

    test('an attack order names a unit index below 3400', () => {
      for (const target of [-1, 3400, 1.5, '3']) {
        expect(readSandboxScenario(withOrder({ kind: 'attackUnit', target })).ok).toBe(false)
      }
    })
  })

  describe('unit states', () => {
    /** The sample with a unit added at index 100: a Marine of player 1's, with `fields` over it. */
    function withUnit(fields: Record<string, unknown>): any {
      const file = copyOfSample()
      file.units.push({
        index: 100,
        unitType: 0,
        owner: 1,
        x: 100,
        y: 100,
        hitPoints: 40,
        shields: 0,
        energy: 0,
        order: { kind: 'none' },
        ...fields,
      })
      return file
    }

    /** Adds a unit to `file`, a Marine of player 1's with `fields` over it, and returns it. */
    function unit(file: any, fields: Record<string, unknown>): any {
      file.units.push({
        index: file.units.length + 200,
        unitType: 0,
        owner: 1,
        x: 100,
        y: 100,
        hitPoints: 40,
        shields: 0,
        energy: 0,
        order: { kind: 'none' },
        ...fields,
      })
      return file.units[file.units.length - 1]
    }

    test('a unit in each state reads back exactly as it is written', () => {
      const file = copyOfSample()
      const bunker = unit(file, { unitType: 125 })
      unit(file, { loadedIn: bunker.index })
      const commandCenter = unit(file, { unitType: 106 })
      unit(file, { unitType: 108, attachedTo: commandCenter.index, hasNuke: true })
      unit(file, { unitType: 72, hangar: 8 })
      unit(file, { unitType: 2, spiderMines: 1 })
      unit(file, { unitType: 7, carrying: 'gas' })
      unit(file, { unitType: 111, lifted: true })
      unit(file, { unitType: 103, owner: 0, burrowed: true })
      unit(file, { unitType: 132, owner: 0, larvae: 3 })
      unit(file, { unitType: 36, owner: 0, into: 37, framesLeft: 200 })
      unit(file, { unitType: 131, owner: 0, into: 132, framesLeft: 1000 })
      const scv = unit(file, { unitType: 7 })
      unit(file, { unitType: 109, framesLeft: 300, builder: scv.index })
      unit(file, { unitType: 111, training: { queue: [0, 0, 32], framesLeft: 100 } })
      unit(file, { unitType: 112, research: { kind: 'upgrade', id: 7, framesLeft: 2000 } })
      unit(file, { stim: 20, kills: 4, parasitedBy: [0], blindedBy: [0, 1] })
      unit(file, { unitType: 1, cloaked: true })
      unit(file, { unitType: 111, rally: { x: 300, y: 400, unit: scv.index } })
      const result = readSandboxScenario(file)
      expect(result.ok ? undefined : result.reason).toBe(undefined)
      expect(result.ok && JSON.parse(JSON.stringify(result.scenario))).toEqual(file)
    })

    test('a state set to false reads as unset', () => {
      const result = readSandboxScenario(withUnit({ burrowed: false }))
      expect(result.ok && 'burrowed' in result.scenario.units.at(-1)!).toBe(false)
    })

    test('a loaded unit must name a transport of its owner that takes it', () => {
      const file = copyOfSample()
      const dropship = unit(file, { unitType: 11 })
      const marine = unit(file, { loadedIn: dropship.index })
      expect(readSandboxScenario(file).ok).toBe(true)
      marine.loadedIn = 999
      expect(readSandboxScenario(file).ok).toBe(false)
      marine.loadedIn = marine.index
      expect(readSandboxScenario(file).ok).toBe(false)
      const zergling = unit(file, { unitType: 37, owner: 0 })
      marine.loadedIn = zergling.index
      expect(readSandboxScenario(file).ok).toBe(false)
      dropship.owner = 0
      marine.loadedIn = dropship.index
      expect(readSandboxScenario(file).ok).toBe(false)
      const bunker = unit(file, { unitType: 125, owner: 0 })
      const zealot = unit(file, { unitType: 65, owner: 0, loadedIn: bunker.index })
      marine.loadedIn = undefined
      expect(readSandboxScenario(file).ok).toBe(false)
      zealot.loadedIn = undefined
      expect(readSandboxScenario(file).ok).toBe(true)
    })

    test('an addon must name a building of its owner it attaches to, one addon each', () => {
      const file = copyOfSample()
      const factory = unit(file, { unitType: 113 })
      const shop = unit(file, { unitType: 120, attachedTo: factory.index })
      expect(readSandboxScenario(file).ok).toBe(true)
      const starport = unit(file, { unitType: 114 })
      shop.attachedTo = starport.index
      expect(readSandboxScenario(file).ok).toBe(false)
      shop.attachedTo = factory.index
      unit(file, { unitType: 120, attachedTo: factory.index })
      expect(readSandboxScenario(file).ok).toBe(false)
      file.units.pop()
      factory.owner = 0
      expect(readSandboxScenario(file).ok).toBe(false)
      factory.owner = 1
      factory.lifted = true
      expect(readSandboxScenario(file).ok).toBe(false)
    })

    test('a building under construction names an SCV of its owner as its builder', () => {
      const file = copyOfSample()
      const scv = unit(file, { unitType: 7 })
      const building = unit(file, { unitType: 109, framesLeft: 300, builder: scv.index })
      expect(readSandboxScenario(file).ok).toBe(true)
      scv.owner = 0
      expect(readSandboxScenario(file).ok).toBe(false)
      scv.owner = 1
      scv.unitType = 41
      expect(readSandboxScenario(file).ok).toBe(false)
      scv.unitType = 7
      building.builder = 9999
      expect(readSandboxScenario(file).ok).toBe(false)
    })

    test('a morph names a unit the unit becomes', () => {
      const file = copyOfSample()
      const hatchery = unit(file, { unitType: 131, owner: 0, into: 132, framesLeft: 100 })
      expect(readSandboxScenario(file).ok).toBe(true)
      for (const into of [133, 131, 37]) {
        hatchery.into = into
        expect(readSandboxScenario(file).ok).toBe(false)
      }
      hatchery.into = 132
      const egg = unit(file, { unitType: 36, owner: 0, into: 47, framesLeft: 100 })
      expect(readSandboxScenario(file).ok).toBe(true)
      egg.into = 44
      expect(readSandboxScenario(file).ok).toBe(false)
    })

    test('a building trains at most 5 units', () => {
      const file = copyOfSample()
      const building = unit(file, {
        unitType: 111,
        training: { queue: [0, 0, 0, 0, 0], framesLeft: 9 },
      })
      expect(readSandboxScenario(file).ok).toBe(true)
      building.training.queue.push(0)
      expect(readSandboxScenario(file).ok).toBe(false)
      building.training.queue = [228]
      expect(readSandboxScenario(file).ok).toBe(false)
    })

    test('a stim is from 1 to 255, on a unit that stims', () => {
      for (const [stim, ok] of [
        [1, true],
        [255, true],
        [0, false],
        [256, false],
        [1.5, false],
      ] as const) {
        expect(readSandboxScenario(withUnit({ stim })).ok).toBe(ok)
      }
      expect(readSandboxScenario(withUnit({ unitType: 10, stim: 20 })).ok).toBe(true)
      expect(readSandboxScenario(withUnit({ unitType: 3, stim: 20 })).ok).toBe(false)
    })

    test('kills are from 1 to 255', () => {
      for (const [kills, ok] of [
        [1, true],
        [255, true],
        [0, false],
        [256, false],
        [-1, false],
      ] as const) {
        expect(readSandboxScenario(withUnit({ kills })).ok).toBe(ok)
      }
    })

    test('a hangar holds as many as the unit can', () => {
      for (const [unitType, hangar, ok] of [
        [83, 10, true],
        [83, 11, false],
        [81, 10, true],
        [72, 8, true],
        [72, 9, false],
        [82, 8, true],
        [82, 9, false],
      ] as const) {
        expect(readSandboxScenario(withUnit({ unitType, hangar })).ok).toBe(ok)
      }
    })

    test('an addon is not attached to a lifted building', () => {
      const file = copyOfSample()
      const factory = unit(file, { unitType: 113, lifted: true })
      unit(file, { unitType: 120, attachedTo: factory.index })
      expect(readSandboxScenario(file).ok).toBe(false)
      delete factory.lifted
      expect(readSandboxScenario(file).ok).toBe(true)
    })

    test('a state is refused on a unit that has no such state', () => {
      expect(readSandboxScenario(withUnit({ attachedTo: 0 })).ok).toBe(false)
      expect(readSandboxScenario(withUnit({ hangar: 2 })).ok).toBe(false)
      expect(readSandboxScenario(withUnit({ unitType: 72, hangar: 9 })).ok).toBe(false)
      expect(readSandboxScenario(withUnit({ spiderMines: 2 })).ok).toBe(false)
      expect(readSandboxScenario(withUnit({ hasNuke: true })).ok).toBe(false)
      expect(readSandboxScenario(withUnit({ carrying: 'minerals' })).ok).toBe(false)
      expect(readSandboxScenario(withUnit({ unitType: 7, carrying: 'ore' })).ok).toBe(false)
      expect(readSandboxScenario(withUnit({ lifted: true })).ok).toBe(false)
      expect(readSandboxScenario(withUnit({ burrowed: 'yes' })).ok).toBe(false)
      expect(readSandboxScenario(withUnit({ larvae: 1 })).ok).toBe(false)
      expect(readSandboxScenario(withUnit({ unitType: 131, larvae: 4 })).ok).toBe(false)
      expect(readSandboxScenario(withUnit({ unitType: 36, framesLeft: 9 })).ok).toBe(false)
      expect(readSandboxScenario(withUnit({ unitType: 36, into: 37 })).ok).toBe(false)
      expect(readSandboxScenario(withUnit({ unitType: 36, into: 0, framesLeft: 9 })).ok).toBe(false)
      expect(readSandboxScenario(withUnit({ framesLeft: 0 })).ok).toBe(false)
      expect(readSandboxScenario(withUnit({ builder: 0, framesLeft: 9 })).ok).toBe(false)
      expect(readSandboxScenario(withUnit({ training: { queue: [], framesLeft: 9 } })).ok).toBe(
        false,
      )
      expect(
        readSandboxScenario(withUnit({ research: { kind: 'tech', id: 44, framesLeft: 9 } })).ok,
      ).toBe(false)
      expect(readSandboxScenario(withUnit({ unitType: 7, stim: 20 })).ok).toBe(false)
      expect(readSandboxScenario(withUnit({ cloaked: true })).ok).toBe(false)
      expect(readSandboxScenario(withUnit({ parasitedBy: [2] })).ok).toBe(false)
      expect(readSandboxScenario(withUnit({ rally: { x: 1, y: 1 } })).ok).toBe(false)
      expect(
        readSandboxScenario(withUnit({ unitType: 111, rally: { x: 1, y: 1, unit: 999 } })).ok,
      ).toBe(false)
    })
  })

  describe('creep', () => {
    test("a run must lie on one of the map's rows, within its columns", () => {
      const file = copyOfSample()
      file.creep = [[127, 120, 8]]
      expect(readSandboxScenario(file).ok).toBe(true)
      file.creep = [[128, 0, 1]]
      expect(readSandboxScenario(file).ok).toBe(false)
      file.creep = [[0, 120, 9]]
      expect(readSandboxScenario(file).ok).toBe(false)
      file.creep = [[0, 0, 0]]
      expect(readSandboxScenario(file).ok).toBe(false)
      file.creep = [[0, 0]]
      expect(readSandboxScenario(file).ok).toBe(false)
    })

    test('no creep reads as none written', () => {
      const file = copyOfSample()
      file.creep = []
      const result = readSandboxScenario(file)
      expect(result.ok && 'creep' in result.scenario).toBe(false)
    })
  })
})
