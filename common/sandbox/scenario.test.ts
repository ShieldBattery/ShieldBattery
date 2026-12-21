import { describe, expect, test } from 'vitest'
import protossFixture from './round-trip-fixtures/protoss.json'
import terranFixture from './round-trip-fixtures/terran.json'
import zergFixture from './round-trip-fixtures/zerg.json'
import {
  cutText,
  MAX_CAMERA_KEYS,
  readSandboxScenario,
  readScenarioAttempt,
  SANDBOX_SCENARIO_FORMAT_VERSION,
  SandboxScenario,
  scenarioChallengeHash,
  ScenarioCreepRun,
  summarizeSandboxScenario,
} from './scenario'
import replaySample from './scenario-replay-sample.json'
import sample from './scenario-sample.json'
import v1Sample from './scenario-v1-sample.json'

function copyOfSample(): any {
  return JSON.parse(JSON.stringify(sample))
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

  test("any text reads back as it is written, a field's length counted in UTF-16 units", () => {
    const text = 'Мута 뮤탈 微操 🙂'
    const file = copyOfSample()
    file.name = text
    file.areas[0].name = text
    file.moments[0].caption = text
    const key = file.moments[1].marks.find((x: any) => x.kind === 'key')
    key.text = '뮤탈 🙂'
    const result = readSandboxScenario(JSON.parse(JSON.stringify(file)))
    expect(result.ok).toBe(true)
    if (!result.ok) {
      return
    }
    expect(result.scenario.name).toBe(text)
    expect(result.scenario.areas?.[0].name).toBe(text)
    expect(result.scenario.moments?.[0].caption).toBe(text)
    expect(JSON.parse(JSON.stringify(result.scenario))).toEqual(file)

    // An area name takes 32 units: 16 emoji fill it, a 17th is too many.
    file.areas[0].name = '🙂'.repeat(16)
    expect(readSandboxScenario(JSON.parse(JSON.stringify(file))).ok).toBe(true)
    file.areas[0].name = '🙂'.repeat(17)
    expect(readSandboxScenario(JSON.parse(JSON.stringify(file))).ok).toBe(false)
  })

  test('text is cut between characters, never inside one', () => {
    expect(cutText('Мута 🙂', 10)).toBe('Мута 🙂')
    expect(cutText('Мута 🙂', 6)).toBe('Мута ')
    expect(cutText('Мута 🙂', 7)).toBe('Мута 🙂')
    expect(cutText('뮤탈', 1)).toBe('뮤')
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

  describe('seed, vision and who controls computers', () => {
    test('the sample has them all', () => {
      expect(sample).toMatchObject({ seed: 305419896, varyLuck: true, vision: 'fog' })
      expect(sample.players.map(p => 'controlledBy' in p && p.controlledBy)).toEqual([
        false,
        'holdStill',
      ])
    })

    test('a missing or out of range seed is refused', () => {
      const missing = copyOfSample()
      delete missing.seed
      expect(readSandboxScenario(missing).ok).toBe(false)
      for (const seed of [-1, 0x1_0000_0000, 1.5, '1']) {
        const file = copyOfSample()
        file.seed = seed
        expect(readSandboxScenario(file).ok).toBe(false)
      }
      for (const seed of [0, 0xffff_ffff]) {
        const file = copyOfSample()
        file.seed = seed
        expect(readSandboxScenario(file).ok).toBe(true)
      }
    })

    test('varyLuck must be true or false', () => {
      const file = copyOfSample()
      file.varyLuck = 1
      expect(readSandboxScenario(file)).toMatchObject({ reason: 'varyLuck is not true or false' })
    })

    test('vision is fog or revealed', () => {
      const file = copyOfSample()
      file.vision = 'revealed'
      expect(readSandboxScenario(file).ok).toBe(true)
      file.vision = 'dark'
      expect(readSandboxScenario(file).ok).toBe(false)
    })

    test('only a computer is controlled by something', () => {
      const file = copyOfSample()
      file.players[0].controlledBy = 'holdStill'
      expect(readSandboxScenario(file)).toMatchObject({ ok: false })
      const unknown = copyOfSample()
      unknown.players[1].controlledBy = 'script'
      expect(readSandboxScenario(unknown).ok).toBe(false)
      const unset = copyOfSample()
      delete unset.players[1].controlledBy
      const result = readSandboxScenario(unset)
      expect(result.ok && 'controlledBy' in result.scenario.players[1]).toBe(false)
    })
  })

  describe('areas', () => {
    test('an area has a name of 1 to 32 characters, each once', () => {
      const file = copyOfSample()
      file.areas[0].name = ''
      expect(readSandboxScenario(file).ok).toBe(false)
      file.areas[0].name = 'x'.repeat(32)
      expect(readSandboxScenario(file).ok).toBe(true)
      file.areas[0].name = 'x'.repeat(33)
      expect(readSandboxScenario(file).ok).toBe(false)
      file.areas[0].name = file.areas[1].name
      expect(readSandboxScenario(file)).toMatchObject({
        reason: 'areas[1].name is the name of another area',
      })
    })

    test('an area has its left edge not past its right, and its top not below its bottom', () => {
      const file = copyOfSample()
      file.areas[0].left = file.areas[0].right
      file.areas[0].top = file.areas[0].bottom
      expect(readSandboxScenario(file).ok).toBe(true)
      file.areas[0].left = file.areas[0].right + 1
      expect(readSandboxScenario(file).ok).toBe(false)
      file.areas[0].left = 0
      file.areas[0].top = file.areas[0].bottom + 1
      expect(readSandboxScenario(file).ok).toBe(false)
    })

    test('an area is inside the map', () => {
      const file = copyOfSample()
      const edge = file.map.width * 32 - 1
      file.areas[0].right = edge
      expect(readSandboxScenario(file).ok).toBe(true)
      file.areas[0].right = edge + 1
      expect(readSandboxScenario(file).ok).toBe(false)
      file.areas[0].right = 100
      file.areas[0].bottom = file.map.height * 32
      expect(readSandboxScenario(file).ok).toBe(false)
      file.areas[0].bottom = 100
      file.areas[0].left = -1
      expect(readSandboxScenario(file).ok).toBe(false)
    })

    test('a scenario has at most 16 areas', () => {
      const file = copyOfSample()
      file.areas = Array.from({ length: 16 }, (_, i) => ({ ...file.areas[0], name: `Area ${i}` }))
      expect(readSandboxScenario(file).ok).toBe(true)
      file.areas.push({ ...file.areas[0], name: 'One more' })
      expect(readSandboxScenario(file).ok).toBe(false)
    })

    test('an empty list of areas is left out', () => {
      const file = copyOfSample()
      file.areas = []
      file.goals.pass = file.goals.pass.filter((g: any) => g.kind !== 'reach')
      file.goals.fail = file.goals.fail.filter((g: any) => g.kind !== 'enemyEnters')
      const result = readSandboxScenario(file)
      expect(result.ok && 'areas' in result.scenario).toBe(false)
    })
  })

  describe('goals', () => {
    const passGoal = (kind: string) => copyOfSample().goals.pass.find((g: any) => g.kind === kind)
    const withPass = (...goals: any[]) => {
      const file = copyOfSample()
      file.goals = { pass: goals, fail: [] }
      delete file.levels
      return file
    }
    const withFail = (...goals: any[]) => {
      const file = copyOfSample()
      file.goals = { pass: [], fail: goals }
      delete file.levels
      return file
    }
    const reason = (file: any) => {
      const result = readSandboxScenario(file)
      return result.ok ? 'ok' : result.reason
    }

    test('a scenario with neither kind of goal has none', () => {
      const file = copyOfSample()
      file.goals = { pass: [], fail: [] }
      const result = readSandboxScenario(file)
      expect(result.ok && 'goals' in result.scenario).toBe(false)
      expect(result.ok && summarizeSandboxScenario(result.scenario).hasGoals).toBe(false)
    })

    test('a scenario with goals is summarized as having them, and a reference', () => {
      const result = readSandboxScenario(copyOfSample())
      expect(result.ok && summarizeSandboxScenario(result.scenario)).toMatchObject({
        hasGoals: true,
        hasReference: true,
      })
      const plain = copyOfSample()
      delete plain.reference
      const read = readSandboxScenario(plain)
      expect(read.ok && summarizeSandboxScenario(read.scenario).hasReference).toBe(false)
    })

    test('both lists of goals are required, and each holds at most 16', () => {
      const file = copyOfSample()
      delete file.goals.fail
      expect(readSandboxScenario(file).ok).toBe(false)
      const goal = { kind: 'survive', untilFrame: 100 }
      expect(readSandboxScenario(withPass(...Array(16).fill(goal))).ok).toBe(true)
      expect(readSandboxScenario(withPass(...Array(17).fill(goal))).ok).toBe(false)
      const fail = { kind: 'timeRunsOut', frame: 100 }
      expect(readSandboxScenario(withFail(...Array(16).fill(fail))).ok).toBe(true)
      expect(readSandboxScenario(withFail(...Array(17).fill(fail))).ok).toBe(false)
    })

    test('an unknown kind of goal is refused', () => {
      expect(readSandboxScenario(withPass({ kind: 'dance' })).ok).toBe(false)
      expect(readSandboxScenario(withFail({ kind: 'dance' })).ok).toBe(false)
    })

    test('a label is at most 24 characters', () => {
      const goal = { ...passGoal('survive'), label: 'x'.repeat(24) }
      expect(readSandboxScenario(withPass(goal)).ok).toBe(true)
      goal.label = 'x'.repeat(25)
      expect(readSandboxScenario(withPass(goal)).ok).toBe(false)
    })

    test('frames run from 1 to two hours of game time', () => {
      const max = 24 * 60 * 60 * 2
      for (const make of [
        (n: number) => withPass({ kind: 'survive', untilFrame: n }),
        (n: number) => withFail({ kind: 'timeRunsOut', frame: n }),
        (n: number) => withPass({ ...passGoal('have'), byFrame: n }),
        (n: number) => withPass({ ...passGoal('gather'), byFrame: n }),
        (n: number) => withFail({ kind: 'enemyEnters', area: 0, byFrame: n }),
      ]) {
        expect(readSandboxScenario(make(1)).ok).toBe(true)
        expect(readSandboxScenario(make(max)).ok).toBe(true)
        expect(readSandboxScenario(make(0)).ok).toBe(false)
        expect(readSandboxScenario(make(max + 1)).ok).toBe(false)
        expect(readSandboxScenario(make(1.5)).ok).toBe(false)
      }
    })

    test('a goal names an area the scenario has', () => {
      const reach = passGoal('reach')
      expect(readSandboxScenario(withPass({ ...reach, area: 1 })).ok).toBe(true)
      expect(reason(withPass({ ...reach, area: 2 }))).toBe(
        'goals.pass[0].area names no area of the scenario',
      )
      expect(readSandboxScenario(withFail({ kind: 'enemyEnters', area: 2 })).ok).toBe(false)
      const none = withPass(reach)
      delete none.areas
      expect(readSandboxScenario(none).ok).toBe(false)
    })

    test('kill and spot name another player, never the local one', () => {
      const kill = passGoal('kill')
      expect(readSandboxScenario(withPass({ ...kill, owner: 0, units: undefined })).ok).toBe(false)
      expect(readSandboxScenario(withPass({ ...kill, owner: 2, units: undefined })).ok).toBe(false)
      const spot = passGoal('spot')
      expect(readSandboxScenario(withPass({ ...spot, owner: 0 })).ok).toBe(false)
      expect(readSandboxScenario(withPass({ ...spot, owner: 2 })).ok).toBe(false)
      expect(readSandboxScenario(withPass(spot)).ok).toBe(true)
    })

    test('a goal that names units names ones the scenario has, of the right player', () => {
      const kill = { kind: 'kill', owner: 1, units: [3, 4], count: 2 }
      expect(readSandboxScenario(withPass(kill)).ok).toBe(true)
      expect(readSandboxScenario(withPass({ ...kill, units: [] })).ok).toBe(false)
      expect(readSandboxScenario(withPass({ ...kill, units: [3, 99] })).ok).toBe(false)
      // Unit 0 is the local player's.
      expect(reason(withPass({ ...kill, units: [3, 0] }))).toBe(
        'goals.pass[0].units[1] names a unit that player 1 does not own',
      )
      expect(readSandboxScenario(withPass({ ...kill, units: [3, 3] })).ok).toBe(false)
      const lose = { kind: 'loseMoreThan', units: [0, 1], count: 0 }
      expect(readSandboxScenario(withFail(lose)).ok).toBe(true)
      expect(readSandboxScenario(withFail({ ...lose, units: [3] })).ok).toBe(false)
      expect(readSandboxScenario(withFail({ ...lose, units: [] })).ok).toBe(false)
    })

    test('a kill count is from 1 to 3400 and at most the units the goal names', () => {
      const kill = { kind: 'kill', owner: 1, count: 3400 }
      expect(readSandboxScenario(withPass(kill)).ok).toBe(true)
      expect(readSandboxScenario(withPass({ ...kill, count: 3401 })).ok).toBe(false)
      expect(readSandboxScenario(withPass({ ...kill, count: 0 })).ok).toBe(false)
      expect(readSandboxScenario(withPass({ ...kill, units: [3, 4], count: 2 })).ok).toBe(true)
      expect(readSandboxScenario(withPass({ ...kill, units: [3, 4], count: 3 })).ok).toBe(false)
    })

    test('a loss count is from 0 to 3400', () => {
      const lose = { kind: 'loseMoreThan', count: 0 }
      expect(readSandboxScenario(withFail(lose)).ok).toBe(true)
      expect(readSandboxScenario(withFail({ ...lose, count: 3400 })).ok).toBe(true)
      expect(readSandboxScenario(withFail({ ...lose, count: 3401 })).ok).toBe(false)
      expect(readSandboxScenario(withFail({ ...lose, count: -1 })).ok).toBe(false)
    })

    test('have names exactly one of a unit type, a tech and an upgrade', () => {
      expect(readSandboxScenario(withPass({ kind: 'have', count: 1 })).ok).toBe(false)
      expect(
        readSandboxScenario(withPass({ kind: 'have', unitType: 0, tech: 1, count: 1 })).ok,
      ).toBe(false)
      expect(
        readSandboxScenario(withPass({ kind: 'have', tech: 1, upgrade: 1, count: 1 })).ok,
      ).toBe(false)
    })

    test('have counts a tech once, an upgrade 1 to 255 times and units 1 to 3400', () => {
      expect(readSandboxScenario(withPass({ kind: 'have', tech: 43, count: 1 })).ok).toBe(true)
      expect(readSandboxScenario(withPass({ kind: 'have', tech: 44, count: 1 })).ok).toBe(false)
      expect(readSandboxScenario(withPass({ kind: 'have', tech: 1, count: 2 })).ok).toBe(false)
      expect(readSandboxScenario(withPass({ kind: 'have', upgrade: 60, count: 255 })).ok).toBe(true)
      expect(readSandboxScenario(withPass({ kind: 'have', upgrade: 61, count: 1 })).ok).toBe(false)
      expect(readSandboxScenario(withPass({ kind: 'have', upgrade: 1, count: 256 })).ok).toBe(false)
      expect(readSandboxScenario(withPass({ kind: 'have', upgrade: 1, count: 0 })).ok).toBe(false)
      expect(readSandboxScenario(withPass({ kind: 'have', unitType: 227, count: 3400 })).ok).toBe(
        true,
      )
      expect(readSandboxScenario(withPass({ kind: 'have', unitType: 228, count: 1 })).ok).toBe(
        false,
      )
      expect(readSandboxScenario(withPass({ kind: 'have', unitType: 1, count: 3401 })).ok).toBe(
        false,
      )
      expect(readSandboxScenario(withPass({ kind: 'have', unitType: 1, count: 0 })).ok).toBe(false)
    })

    test('reach needs at least one unit', () => {
      const reach = passGoal('reach')
      expect(readSandboxScenario(withPass({ ...reach, count: 1 })).ok).toBe(true)
      expect(readSandboxScenario(withPass({ ...reach, count: 0 })).ok).toBe(false)
    })

    test('gather is for 1 to a million', () => {
      const gather = passGoal('gather')
      expect(readSandboxScenario(withPass({ ...gather, amount: 1_000_000 })).ok).toBe(true)
      expect(readSandboxScenario(withPass({ ...gather, amount: 1_000_001 })).ok).toBe(false)
      expect(readSandboxScenario(withPass({ ...gather, amount: 0 })).ok).toBe(false)
      expect(readSandboxScenario(withPass({ ...gather, resource: 'larvae' })).ok).toBe(false)
    })
  })

  describe('the reference run', () => {
    const reason = (file: any) => {
      const result = readSandboxScenario(file)
      return result.ok ? 'ok' : result.reason
    }

    test('a run lasts 1 frame to two hours', () => {
      const file = copyOfSample()
      file.reference.commands = []
      file.reference.frames = 0
      expect(readSandboxScenario(file).ok).toBe(false)
      file.reference.frames = 24 * 60 * 60 * 2
      expect(readSandboxScenario(file).ok).toBe(true)
      file.reference.frames += 1
      expect(readSandboxScenario(file).ok).toBe(false)
    })

    test('a command is within the run and after the one before it', () => {
      const file = copyOfSample()
      file.reference.commands = file.reference.commands.slice(0, 2)
      file.reference.commands[0].frame = 0
      file.reference.commands[1].frame = file.reference.frames
      expect(readSandboxScenario(file).ok).toBe(true)
      file.reference.commands[1].frame = file.reference.frames + 1
      expect(readSandboxScenario(file).ok).toBe(false)
      file.reference.commands[0].frame = 5
      file.reference.commands[1].frame = 4
      expect(reason(file)).toBe(
        'reference.commands[1].frame is before the frame of the command before it',
      )
    })

    test('a command is run by a player of the scenario', () => {
      const file = copyOfSample()
      file.reference.commands[0].player = 1
      expect(readSandboxScenario(file).ok).toBe(true)
      file.reference.commands[0].player = 2
      expect(readSandboxScenario(file).ok).toBe(false)
    })

    test('a command is 1 to 128 bytes of base64', () => {
      const file = copyOfSample()
      const set = (bytes: string) => {
        file.reference.commands[0].bytes = bytes
        return readSandboxScenario(file).ok
      }
      expect(set('AA==')).toBe(true)
      // 128 bytes: 42 groups of three, and two more.
      expect(set('A'.repeat(168) + 'AAA=')).toBe(true)
      expect(set('A'.repeat(168) + 'AA==')).toBe(true)
      expect(set('A'.repeat(172))).toBe(false)
      expect(set('')).toBe(false)
      expect(set('AA=')).toBe(false)
      expect(set('A===')).toBe(false)
      expect(set('AA!A')).toBe(false)
      expect(set('=AAA')).toBe(false)
    })

    test('a run holds at most 100000 commands', () => {
      const file = copyOfSample()
      const command = file.reference.commands[0]
      file.reference.commands = Array.from({ length: 100_000 }, () => command)
      expect(readSandboxScenario(file).ok).toBe(true)
      file.reference.commands.push(command)
      expect(readSandboxScenario(file).ok).toBe(false)
    })

    test('the start hash is 16 lowercase hex digits, and may be left out', () => {
      const file = copyOfSample()
      for (const hash of ['0123456789ABCDEF', '0123456789abcde', '0123456789abcdeg']) {
        file.reference.startHash = hash
        expect(readSandboxScenario(file).ok).toBe(false)
      }
      delete file.reference.startHash
      const result = readSandboxScenario(file)
      expect(result.ok && 'startHash' in result.scenario.reference!).toBe(false)
    })
  })

  describe('the camera track', () => {
    const track = () => [
      { frame: 0, x: 100, y: 200 },
      { frame: 10, x: 120, y: 200 },
      { frame: 40, x: 300, y: 250 },
    ]
    const withTrack = (camera: any) => {
      const file = copyOfSample()
      file.reference.camera = camera
      return file
    }

    test('a reference run with a track reads back as it is written', () => {
      const result = readSandboxScenario(withTrack(track()))
      expect(result.ok && result.scenario.reference!.camera).toEqual(track())
    })

    test('a run without one still reads, with none', () => {
      const result = readSandboxScenario(copyOfSample())
      expect(result.ok && 'camera' in result.scenario.reference!).toBe(false)
    })

    test('keys are by strictly increasing frame within the run', () => {
      const frames = copyOfSample().reference.frames
      const keys = track()
      keys[1].frame = 0
      expect(readSandboxScenario(withTrack(keys)).ok).toBe(false)
      keys[1].frame = 10
      keys[2].frame = 5
      const result = readSandboxScenario(withTrack(keys))
      expect(!result.ok && result.reason).toBe(
        'reference.camera[2].frame is not after the frame of the key before it',
      )
      keys[2].frame = frames
      expect(readSandboxScenario(withTrack(keys)).ok).toBe(true)
      keys[2].frame = frames + 1
      expect(readSandboxScenario(withTrack(keys)).ok).toBe(false)
    })

    test('keys are on the map', () => {
      const map = copyOfSample().map
      const keys = track()
      keys[1].x = map.width * 32
      expect(readSandboxScenario(withTrack(keys)).ok).toBe(false)
      keys[1].x = map.width * 32 - 1
      keys[1].y = -1
      expect(readSandboxScenario(withTrack(keys)).ok).toBe(false)
    })

    test('a track holds at most MAX_CAMERA_KEYS keys', () => {
      const file = copyOfSample()
      file.reference.frames = MAX_CAMERA_KEYS + 10
      const keys = (count: number) =>
        Array.from({ length: count }, (_, frame) => ({ frame, x: 0, y: 0 }))
      file.reference.camera = keys(MAX_CAMERA_KEYS)
      expect(readSandboxScenario(file).ok).toBe(true)
      file.reference.camera = keys(MAX_CAMERA_KEYS + 1)
      expect(readSandboxScenario(file).ok).toBe(false)
    })
  })

  describe('moments', () => {
    const withMoments = (...moments: any[]) => {
      const file = copyOfSample()
      file.moments = moments
      return file
    }
    const moment = (marks: any[] = [], extra: any = {}) => ({
      frame: 10,
      window: 20,
      marks,
      ...extra,
    })
    const markOf = (kind: string) =>
      copyOfSample()
        .moments.flatMap((m: any) => m.marks)
        .find((m: any) => m.kind === kind)

    test('moments are sorted by frame, and at most 64', () => {
      expect(readSandboxScenario(withMoments(moment([], { frame: 0 }), moment([]))).ok).toBe(true)
      expect(
        readSandboxScenario(withMoments(moment([], { frame: 5 }), moment([], { frame: 5 }))).ok,
      ).toBe(true)
      expect(
        readSandboxScenario(withMoments(moment([], { frame: 6 }), moment([], { frame: 5 }))).ok,
      ).toBe(false)
      expect(
        readSandboxScenario(withMoments(...Array.from({ length: 64 }, () => moment()))).ok,
      ).toBe(true)
      expect(
        readSandboxScenario(withMoments(...Array.from({ length: 65 }, () => moment()))).ok,
      ).toBe(false)
    })

    test('a moment is at frame 0 to two hours, with a window of 1 frame to a minute', () => {
      const max = 24 * 60 * 60 * 2
      expect(readSandboxScenario(withMoments(moment([], { frame: 0 }))).ok).toBe(true)
      expect(readSandboxScenario(withMoments(moment([], { frame: max }))).ok).toBe(true)
      expect(readSandboxScenario(withMoments(moment([], { frame: max + 1 }))).ok).toBe(false)
      expect(readSandboxScenario(withMoments(moment([], { frame: -1 }))).ok).toBe(false)
      expect(readSandboxScenario(withMoments(moment([], { window: 1 }))).ok).toBe(true)
      expect(readSandboxScenario(withMoments(moment([], { window: 1440 }))).ok).toBe(true)
      expect(readSandboxScenario(withMoments(moment([], { window: 0 }))).ok).toBe(false)
      expect(readSandboxScenario(withMoments(moment([], { window: 1441 }))).ok).toBe(false)
    })

    test('a caption is at most 120 characters', () => {
      expect(readSandboxScenario(withMoments(moment([], { caption: 'x'.repeat(120) }))).ok).toBe(
        true,
      )
      expect(readSandboxScenario(withMoments(moment([], { caption: 'x'.repeat(121) }))).ok).toBe(
        false,
      )
    })

    test('a moment has at most 8 marks, each of a known kind', () => {
      const key = { kind: 'key', text: 'S' }
      expect(readSandboxScenario(withMoments(moment(Array(8).fill(key)))).ok).toBe(true)
      expect(readSandboxScenario(withMoments(moment(Array(9).fill(key)))).ok).toBe(false)
      expect(readSandboxScenario(withMoments(moment([{ kind: 'circle' }]))).ok).toBe(false)
    })

    test('a move is between points of the map', () => {
      const move = markOf('move')
      expect(readSandboxScenario(withMoments(moment([move]))).ok).toBe(true)
      const edge = 128 * 32 - 1
      expect(
        readSandboxScenario(withMoments(moment([{ to: { x: edge, y: edge }, kind: 'move' }]))).ok,
      ).toBe(true)
      expect(
        readSandboxScenario(withMoments(moment([{ ...move, to: { x: edge + 1, y: 0 } }]))).ok,
      ).toBe(false)
      expect(
        readSandboxScenario(withMoments(moment([{ ...move, from: { x: 0, y: -1 } }]))).ok,
      ).toBe(false)
      expect(readSandboxScenario(withMoments(moment([{ kind: 'move' }]))).ok).toBe(false)
    })

    test('a ring holds 1 to 64 units of the scenario', () => {
      const ring = (units: number[]) => withMoments(moment([{ kind: 'ring', units }]))
      expect(readSandboxScenario(ring([0, 3])).ok).toBe(true)
      expect(readSandboxScenario(ring([])).ok).toBe(false)
      expect(readSandboxScenario(ring([0, 99])).ok).toBe(false)
      expect(readSandboxScenario(ring(Array(65).fill(0))).ok).toBe(false)
    })

    test('a path has 2 to 32 points', () => {
      const path = (count: number) =>
        withMoments(moment([{ kind: 'path', points: Array(count).fill({ x: 1, y: 2 }) }]))
      expect(readSandboxScenario(path(2)).ok).toBe(true)
      expect(readSandboxScenario(path(32)).ok).toBe(true)
      expect(readSandboxScenario(path(1)).ok).toBe(false)
      expect(readSandboxScenario(path(33)).ok).toBe(false)
    })

    test('a key has 1 to 24 characters of text', () => {
      const key = (text: string) => withMoments(moment([{ kind: 'key', text }]))
      expect(readSandboxScenario(key('S')).ok).toBe(true)
      expect(readSandboxScenario(key('x'.repeat(24))).ok).toBe(true)
      expect(readSandboxScenario(key('')).ok).toBe(false)
      expect(readSandboxScenario(key('x'.repeat(25))).ok).toBe(false)
    })

    test('no moments are left out', () => {
      const result = readSandboxScenario(withMoments())
      expect(result.ok && 'moments' in result.scenario).toBe(false)
    })
  })

  describe('attempts', () => {
    const scenario = (): SandboxScenario => {
      const result = readSandboxScenario(copyOfSample())
      if (!result.ok) {
        throw new Error(result.reason)
      }
      return result.scenario
    }
    const attempt = (): any => ({
      seed: 7,
      frames: 500,
      outcome: 'passed',
      commands: [
        { frame: 0, player: 0, bytes: 'AA==' },
        { frame: 500, player: 0, bytes: 'AQI=' },
      ],
      moments: ['done', 'missed', 'shown'],
      events: [
        { kind: 'met', frame: 10, goal: 0 },
        { kind: 'missed', frame: 11, goal: 9 },
        { kind: 'tripped', frame: 12, goal: 4 },
        { kind: 'kill', frame: 13, unitType: 0 },
        { kind: 'loss', frame: 500, unitType: 43 },
      ],
    })
    const reason = (value: any) => {
      const result = readScenarioAttempt(value, scenario())
      return result.ok ? 'ok' : result.reason
    }

    test('an attempt reads back as it is written', () => {
      const result = readScenarioAttempt(attempt(), scenario())
      expect(result).toEqual({ ok: true, attempt: attempt() })
    })

    test('an attempt with a camera track reads back as it is written', () => {
      const value = attempt()
      value.camera = [
        { frame: 0, x: 10, y: 20 },
        { frame: 300, x: 40, y: 50 },
      ]
      expect(readScenarioAttempt(value, scenario())).toEqual({ ok: true, attempt: value })
    })

    test('an attempt camera track is by increasing frame, within the attempt, on the map', () => {
      const value = attempt()
      value.camera = [
        { frame: 5, x: 10, y: 20 },
        { frame: 5, x: 40, y: 50 },
      ]
      expect(reason(value)).toBe('camera[1].frame is not after the frame of the key before it')
      value.camera = [{ frame: 501, x: 10, y: 20 }]
      expect(reason(value)).not.toBe('ok')
      value.camera = [{ frame: 1, x: 10, y: 99999 }]
      expect(reason(value)).not.toBe('ok')
      value.camera = Array.from({ length: MAX_CAMERA_KEYS + 1 }, (_, frame) => ({
        frame,
        x: 0,
        y: 0,
      }))
      expect(reason(value)).not.toBe('ok')
    })

    test('fields an attempt lacks are left out', () => {
      const value = attempt()
      value.extra = 1
      value.events[0].extra = 2
      const result = readScenarioAttempt(value, scenario())
      expect(result).toEqual({ ok: true, attempt: attempt() })
    })

    test('something that is no attempt is refused', () => {
      expect(reason(null)).toBe('The attempt is not an object')
      expect(reason([])).toBe('The attempt is not an object')
      const value = attempt()
      value.outcome = 'won'
      expect(reason(value).startsWith('outcome')).toBe(true)
    })

    test('an attempt has at most as many moments as the scenario', () => {
      const value = attempt()
      value.moments.push('shown')
      expect(reason(value)).toBe('moments has more than 3 entries')
      value.moments = ['done']
      expect(reason(value)).toBe('ok')
      value.moments = ['nope']
      expect(reason(value).startsWith('moments[0]')).toBe(true)
    })

    test('events name goals the scenario has', () => {
      const value = attempt()
      value.events = [{ kind: 'met', frame: 1, goal: 10 }]
      expect(reason(value)).toBe('events[0].goal is not a whole number from 0 to 9')
      value.events = [{ kind: 'tripped', frame: 1, goal: 5 }]
      expect(reason(value).startsWith('events[0].goal')).toBe(true)
      value.events = [{ kind: 'met', frame: 1, goal: -1 }]
      expect(reason(value).startsWith('events[0].goal')).toBe(true)
    })

    test('an attempt at a scenario without goals has no goal events', () => {
      const plain = copyOfSample()
      delete plain.goals
      delete plain.levels
      const result = readSandboxScenario(plain)
      if (!result.ok) {
        throw new Error(result.reason)
      }
      const value = attempt()
      expect(readScenarioAttempt(value, result.scenario).ok).toBe(false)
      value.events = [{ kind: 'kill', frame: 1, unitType: 3 }]
      value.moments = []
      expect(readScenarioAttempt(value, result.scenario).ok).toBe(true)
    })

    test('frames of commands and events are within the attempt', () => {
      const value = attempt()
      value.commands[1].frame = 501
      expect(reason(value).startsWith('commands[1].frame')).toBe(true)
      const late = attempt()
      late.events[0].frame = 501
      expect(reason(late).startsWith('events[0].frame')).toBe(true)
    })

    test('commands are in order, by players of the scenario, of 1 to 128 bytes of base64', () => {
      const unordered = attempt()
      unordered.commands = [
        { frame: 5, player: 0, bytes: 'AA==' },
        { frame: 4, player: 0, bytes: 'AA==' },
      ]
      expect(reason(unordered)).toBe(
        'commands[1].frame is before the frame of the command before it',
      )
      const stranger = attempt()
      stranger.commands[0].player = 2
      expect(reason(stranger).startsWith('commands[0].player')).toBe(true)
      const bytes = attempt()
      bytes.commands[0].bytes = 'not base64!'
      expect(reason(bytes).startsWith('commands[0].bytes')).toBe(true)
    })

    test('the seed and frames are whole numbers in range', () => {
      for (const [field, bad] of [
        ['seed', -1],
        ['seed', 0x1_0000_0000],
        ['frames', -1],
        ['frames', 24 * 60 * 60 * 2 + 1],
        ['frames', 0.5],
      ] as const) {
        const value = attempt()
        value[field] = bad
        value.commands = []
        value.events = []
        expect(reason(value).startsWith(field)).toBe(true)
      }
    })
  })

  describe('a version 1 file', () => {
    const v1 = (): any => JSON.parse(JSON.stringify(v1Sample))

    test('is converted to the current version', () => {
      const result = readSandboxScenario(v1())
      expect(result.ok).toBe(true)
      if (!result.ok) {
        return
      }
      expect(result.scenario.formatVersion).toBe(SANDBOX_SCENARIO_FORMAT_VERSION)
      expect('drill' in result.scenario).toBe(false)
      expect(result.converted).toEqual({
        fromVersion: 1,
        droppedSteps: v1Sample.drill.steps.length,
      })
    })

    test('has its drill goals as goals, and the aim as the description', () => {
      const result = readSandboxScenario(v1())
      expect(result.ok && result.scenario.goals).toEqual({
        pass: [{ kind: 'kill', owner: 1, unitType: 0, count: 8, label: 'Marines' }],
        fail: [{ kind: 'loseMoreThan', unitType: 43, count: 2, label: 'Mutalisks' }],
      })
      expect(result.ok && result.scenario.description).toBe(v1Sample.drill.aim)
    })

    test('keeps a description it has', () => {
      const file = v1()
      file.description = 'Mine'
      const result = readSandboxScenario(file)
      expect(result.ok && result.scenario.description).toBe('Mine')
    })

    test('gets a seed that is the same each time, no luck varying and fog', () => {
      const first = readSandboxScenario(v1())
      const second = readSandboxScenario(v1())
      expect(first.ok && first.scenario.seed).toBe(second.ok && second.scenario.seed)
      expect(first.ok && Number.isInteger(first.scenario.seed)).toBe(true)
      expect(first.ok && first.scenario).toMatchObject({ varyLuck: false, vision: 'fog' })
      const other = v1()
      other.id = '11111111-2222-4333-8444-555555555555'
      const different = readSandboxScenario(other)
      expect(different.ok && different.scenario.seed).not.toBe(first.ok && first.scenario.seed)
    })

    test('has a seed of the lowercased id by 32-bit FNV-1a', () => {
      const file = v1()
      file.id = 'ABCDEF00-0000-4000-8000-000000000000'
      const upper = readSandboxScenario(file)
      file.id = file.id.toLowerCase()
      const lower = readSandboxScenario(file)
      expect(upper.ok && upper.scenario.seed).toBe(lower.ok && lower.scenario.seed)
      let hash = 0x811c9dc5
      for (const char of file.id) {
        hash = Math.imul(hash ^ char.charCodeAt(0), 0x01000193) >>> 0
      }
      expect(lower.ok && lower.scenario.seed).toBe(hash)
    })

    test('has its computers hold still, and not the local player', () => {
      const result = readSandboxScenario(v1())
      expect(result.ok && result.scenario.players.map(p => p.controlledBy)).toEqual(
        v1Sample.players.map(p => (p.kind === 'computer' ? 'holdStill' : undefined)),
      )
    })

    test('turns a time limit into a failure where there are kills to make, else a span to survive', () => {
      const withKill = v1()
      withKill.drill.goals.push({ kind: 'within', seconds: 90, label: 'Time' })
      const killing = readSandboxScenario(withKill)
      expect(killing.ok && killing.scenario.goals?.fail).toContainEqual({
        kind: 'timeRunsOut',
        frame: Math.round((90 * 1000) / 42),
        label: 'Time',
      })
      const noKill = v1()
      noKill.drill.goals = [
        { kind: 'loseAtMost', count: 0 },
        { kind: 'within', seconds: 60 },
      ]
      const surviving = readSandboxScenario(noKill)
      expect(surviving.ok && surviving.scenario.goals).toEqual({
        pass: [{ kind: 'survive', untilFrame: 1429 }],
        fail: [{ kind: 'loseMoreThan', count: 0 }],
      })
    })

    test('without a drill has no goals and no dropped steps', () => {
      const file = v1()
      delete file.drill
      const result = readSandboxScenario(file)
      expect(result.ok && 'goals' in result.scenario).toBe(false)
      expect(result.ok && result.converted).toEqual({ fromVersion: 1, droppedSteps: 0 })
    })

    test('is checked by the rules of version 1', () => {
      const file = v1()
      file.drill.goals[0].owner = 0
      expect(readSandboxScenario(file).ok).toBe(false)
      const speeds = v1()
      speeds.drill.speeds = [0.5]
      expect(readSandboxScenario(speeds).ok).toBe(false)
      const target = v1()
      target.drill.steps.find((s: any) => s.mark.kind === 'attack').mark.targets = [99]
      expect(readSandboxScenario(target).ok).toBe(false)
    })

    test('read back as a version 2 file, comes out the same', () => {
      const first = readSandboxScenario(v1())
      expect(first.ok).toBe(true)
      if (!first.ok) {
        return
      }
      const again = readSandboxScenario(JSON.parse(JSON.stringify(first.scenario)))
      expect(again.ok && again.scenario).toEqual(first.scenario)
      expect(again.ok && again.converted).toBeUndefined()
    })

    test('a version 2 file has no conversion', () => {
      const result = readSandboxScenario(copyOfSample())
      expect(result.ok && result.converted).toBeUndefined()
    })

    test('a version before 1 is refused', () => {
      const file = copyOfSample()
      file.formatVersion = 0
      expect(readSandboxScenario(file)).toMatchObject({ ok: false })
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

  describe('a scenario taken from a replay', () => {
    const copyOfReplaySample = (): any => JSON.parse(JSON.stringify(replaySample))

    test('the replay sample reads back exactly as it is written', () => {
      const result = readSandboxScenario(copyOfReplaySample())
      expect(result.ok).toBe(true)
      if (!result.ok) {
        return
      }
      expect(JSON.parse(JSON.stringify(result.scenario))).toEqual(replaySample)
      expect(result.scenario.fromReplay?.commands).toHaveLength(3)
      expect(result.scenario.players[1].controlledBy).toBe('replay')
      expect(result.scenario.players[0].explored).toEqual([
        [10, 20, 30],
        [11, 18, 36],
      ])
    })

    test('empty selections, groups, units and explored runs are left out', () => {
      const file = copyOfReplaySample()
      file.fromReplay.players[0] = { selection: [], groups: [] }
      file.fromReplay.commands[1].units = []
      file.players[0].explored = []
      const result = readSandboxScenario(file)
      expect(result.ok).toBe(true)
      if (!result.ok) {
        return
      }
      expect(result.scenario.fromReplay?.players[0]).toEqual({})
      expect(result.scenario.fromReplay?.commands[1]).not.toHaveProperty('units')
      expect(result.scenario.players[0]).not.toHaveProperty('explored')
    })

    test("a replay side's end reads back, and is refused on a side the replay doesn't play", () => {
      const file = copyOfReplaySample()
      file.players[1].replayEnd = { kind: 'stay' }
      const result = readSandboxScenario(file)
      expect(result.ok && result.scenario.players[1].replayEnd).toEqual({ kind: 'stay' })

      const held = copyOfReplaySample()
      held.players[1].controlledBy = 'holdStill'
      held.players[1].replayEnd = { kind: 'hunt' }
      const refused = readSandboxScenario(held)
      expect(refused.ok).toBe(false)
      expect(!refused.ok && refused.reason).toContain('players[1].replayEnd')

      const nowhere = copyOfReplaySample()
      nowhere.players[1].replayEnd = { kind: 'attackMoveTo', area: 40 }
      expect(readSandboxScenario(nowhere).ok).toBe(false)
    })

    test('a scenario made in the sandbox has no replay', () => {
      const result = readSandboxScenario(copyOfSample())
      expect(result.ok && 'fromReplay' in result.scenario).toBe(false)
    })

    const refused: Array<[string, (file: any) => void, string]> = [
      ['a tag short of a unit', f => f.fromReplay.unitTags.pop(), 'fromReplay.unitTags'],
      ['a state short of a player', f => f.fromReplay.players.pop(), 'fromReplay.players'],
      [
        'a command of a player no scenario has',
        f => (f.fromReplay.commands[0].player = 2),
        'player',
      ],
      [
        'a command after the frames it covers',
        f => (f.fromReplay.commands[2].frame = 241),
        'frame',
      ],
      [
        'commands out of order',
        f => (f.fromReplay.commands[0].frame = 13),
        'is before the frame of the command before it',
      ],
      ['bytes that are no base64', f => (f.fromReplay.commands[0].bytes = '!!!!'), 'is not base64'],
      ['an owner no player has', f => (f.fromReplay.commands[1].units[0][1] = 2), 'units[0][1]'],
      ['a unit of the wrong shape', f => f.fromReplay.commands[1].units[0].pop(), 'units[0]'],
      ['a negative frame', f => (f.fromReplay.frame = -1), 'fromReplay.frame'],
      ['a group twice', f => (f.fromReplay.players[0].groups[1][0] = 1), 'is group 1 again'],
      ['a group past 9', f => (f.fromReplay.players[0].groups[1][0] = 10), 'groups[1][0]'],
      [
        'a tag that is no whole number',
        f => (f.fromReplay.players[0].selection[0] = 1.5),
        'selection[0]',
      ],
      [
        'explored tiles past the map',
        f => (f.players[0].explored[0] = [10, 120, 30]),
        'explored[0][2]',
      ],
      ['an unknown controller', f => (f.players[1].controlledBy = 'bot'), 'controlledBy'],
    ]
    test.each(refused)('%s is refused', (_name, change, problem) => {
      const file = copyOfReplaySample()
      change(file)
      const result = readSandboxScenario(file)
      expect(result.ok).toBe(false)
      expect(!result.ok && result.reason).toContain(problem)
    })
  })

  describe("a side's recorded orders", () => {
    // The Zerg fixture's Terran side is recorded, with what each part of a recording can hold.
    const copyOfRecorded = (): any => JSON.parse(JSON.stringify(zergFixture))

    test('a recording reads back as it is written', () => {
      const result = readSandboxScenario(copyOfRecorded())
      expect(result.ok).toBe(true)
      if (!result.ok) {
        return
      }
      const player = result.scenario.players[1]
      expect(player.controlledBy).toBe('recorded')
      expect(player.recording?.commands).toHaveLength(3)
      expect(player.recording?.then).toEqual({ kind: 'attackMoveTo', area: 0 })
    })

    test('an empty selection, groups and units are left out', () => {
      const file = copyOfRecorded()
      const recording = file.players[1].recording
      recording.selection = []
      recording.groups = []
      recording.commands[0].units = []
      const result = readSandboxScenario(file)
      expect(result.ok).toBe(true)
      if (!result.ok) {
        return
      }
      const read = result.scenario.players[1].recording!
      expect(read).not.toHaveProperty('selection')
      expect(read).not.toHaveProperty('groups')
      expect(read.commands[0]).not.toHaveProperty('units')
    })

    test('a hunt or a stay names no area', () => {
      for (const kind of ['hunt', 'stay']) {
        const file = copyOfRecorded()
        file.players[1].recording.then = { kind, area: 0 }
        const result = readSandboxScenario(file)
        expect(result.ok && result.scenario.players[1].recording?.then).toEqual({ kind })
      }
    })

    test('a side with no recording may hold still', () => {
      const file = copyOfRecorded()
      delete file.players[1].recording
      file.players[1].controlledBy = 'holdStill'
      expect(readSandboxScenario(file).ok).toBe(true)
    })

    test('a run recorded against recorded sides says what they did', () => {
      const file = copyOfSample()
      file.reference.opponentsHash = '89abcdef01234567'
      const result = readSandboxScenario(file)
      expect(result.ok && result.scenario.reference?.opponentsHash).toBe('89abcdef01234567')
      delete file.reference.opponentsHash
      const without = readSandboxScenario(file)
      expect(without.ok && 'opponentsHash' in without.scenario.reference!).toBe(false)
    })

    const refused: Array<[string, (file: any) => void, string]> = [
      [
        'a recorded side with no recording',
        f => delete f.players[1].recording,
        'is recorded, but the player has no recording',
      ],
      [
        'a recording on a side held still',
        f => (f.players[1].controlledBy = 'holdStill'),
        'players[1].recording',
      ],
      [
        'a recording on the person',
        f => (f.players[0].recording = f.players[1].recording),
        'players[0].recording',
      ],
      ['a tag short of a unit', f => f.players[1].recording.unitTags.pop(), 'unitTags'],
      [
        'commands out of order',
        f => (f.players[1].recording.commands[0].frame = 20),
        'is before the frame of the command before it',
      ],
      [
        'a command after the recording ends',
        f => (f.players[1].recording.commands[2].frame = 241),
        'commands[2].frame',
      ],
      ['no frames', f => (f.players[1].recording.frames = 0), 'recording.frames'],
      [
        'an end at an area the scenario lacks',
        f => (f.players[1].recording.then.area = 1),
        'names no area of the scenario',
      ],
      ['an unknown end', f => (f.players[1].recording.then = { kind: 'flee' }), 'then.kind'],
      [
        'an owner no player has',
        f => (f.players[1].recording.commands[2].units[0][1] = 2),
        'units[0][1]',
      ],
    ]
    test.each(refused)('%s is refused', (_name, change, problem) => {
      const file = copyOfRecorded()
      change(file)
      const result = readSandboxScenario(file)
      expect(result.ok).toBe(false)
      expect(!result.ok && result.reason).toContain(problem)
    })

    test('an opponents hash that is no 16 hex digits is refused', () => {
      const file = copyOfSample()
      file.reference.opponentsHash = 'abc'
      const result = readSandboxScenario(file)
      expect(!result.ok && result.reason).toContain('reference.opponentsHash')
    })
  })

  describe("a side's simple rules", () => {
    // The Protoss fixture's Terran side plays by rules: one group with every optional part, and
    // one with none.
    const copyOfRules = (): any => JSON.parse(JSON.stringify(protossFixture))

    test('rules read back as they are written', () => {
      const file = copyOfRules()
      const result = readSandboxScenario(file)
      expect(result.ok).toBe(true)
      expect(result.ok && result.scenario.players[1]).toEqual(file.players[1])
    })

    test('a group with no retreat, chase or repeat leaves them out', () => {
      const result = readSandboxScenario(copyOfRules())
      const group = result.ok ? result.scenario.players[1].rules!.groups[1] : undefined
      expect(group).toBeDefined()
      expect(group).not.toHaveProperty('retreat')
      expect(group).not.toHaveProperty('chase')
      expect(group).not.toHaveProperty('repeatEvery')
    })

    test('frames that stay equal are allowed', () => {
      const file = copyOfRules()
      file.players[1].rules.groups[0].orders[1].frame = 24
      expect(readSandboxScenario(file).ok).toBe(true)
    })

    const refused: Array<[string, (file: any) => void, string]> = [
      [
        'rules on a side held still',
        f => (f.players[1].controlledBy = 'holdStill'),
        'players[1].rules',
      ],
      ['rules on the person', f => (f.players[0].rules = f.players[1].rules), 'players[0].rules'],
      [
        'a side with no rules',
        f => delete f.players[1].rules,
        'is rules, but the player has no rules',
      ],
      [
        'too many groups',
        f => {
          const groups = f.players[1].rules.groups
          while (groups.length < 17) {
            groups.push({ ...groups[1] })
          }
        },
        'rules.groups',
      ],
      ['a group with no name', f => (f.players[1].rules.groups[0].name = '  '), 'groups[0].name'],
      [
        'a name that is too long',
        f => (f.players[1].rules.groups[0].name = 'x'.repeat(33)),
        'groups[0].name',
      ],
      [
        'a unit that is no whole number',
        f => (f.players[1].rules.groups[0].units[1] = 1.5),
        'units[1]',
      ],
      ['a unit the scenario lacks', f => (f.players[1].rules.groups[0].units[1] = 99), 'units[1]'],
      [
        'a unit of another player',
        f => (f.players[1].rules.groups[0].units[1] = 13),
        'names a unit of another player',
      ],
      [
        'a unit in two groups',
        f => (f.players[1].rules.groups[1].units[0] = 14),
        'groups[1].units[0]',
      ],
      [
        'orders out of order',
        f => (f.players[1].rules.groups[0].orders[1].frame = 23),
        'is before the frame of the order before it',
      ],
      [
        'a frame past the largest',
        f => (f.players[1].rules.groups[0].orders[0].frame = 0x10000),
        'orders[0].frame',
      ],
      [
        'too many orders',
        f => {
          const orders = f.players[1].rules.groups[1].orders
          while (orders.length < 65) {
            orders.push(orders[0])
          }
        },
        'groups[1].orders',
      ],
      [
        'an unknown order',
        f => (f.players[1].rules.groups[0].orders[0].order.kind = 'flee'),
        'orders[0].order.kind',
      ],
      [
        'an attack on a unit the scenario lacks',
        f => (f.players[1].rules.groups[0].orders[4].order.target = 99),
        'orders[4].order.target',
      ],
      ['no fightBack', f => delete f.players[1].rules.groups[1].fightBack, 'groups[1].fightBack'],
      [
        'a retreat below nothing',
        f => (f.players[1].rules.groups[0].retreat.below = 0),
        'retreat.below',
      ],
      [
        'a retreat below everything',
        f => (f.players[1].rules.groups[0].retreat.below = 100),
        'retreat.below',
      ],
      [
        'a retreat off the map',
        f => (f.players[1].rules.groups[0].retreat.x = 128 * 32),
        'retreat.x',
      ],
      ['a chase of no range', f => (f.players[1].rules.groups[0].chase.range = 0), 'chase.range'],
      ['a chase too far', f => (f.players[1].rules.groups[0].chase.range = 33), 'chase.range'],
      ['a repeat too soon', f => (f.players[1].rules.groups[0].repeatEvery = 23), 'repeatEvery'],
      [
        'a repeat before the last order',
        f => (f.players[1].rules.groups[0].repeatEvery = 680),
        'repeatEvery',
      ],
    ]
    test.each(refused)('%s is refused', (_name, change, problem) => {
      const file = copyOfRules()
      change(file)
      const result = readSandboxScenario(file)
      expect(result.ok).toBe(false)
      expect(!result.ok && result.reason).toContain(problem)
    })
  })

  describe('levels', () => {
    const levelsOf = (file: any) => {
      const result = readSandboxScenario(file)
      return result.ok ? 'ok' : result.reason
    }

    test('levels read back as they are written', () => {
      const result = readSandboxScenario(copyOfSample())
      expect(result.ok && result.scenario.levels).toEqual({
        headline: 'timeTaken',
        bars: { silver: 1200, gold: 1056, platinum: 912, diamond: 768, champion: 624 },
        setBy: 'author',
        run: 768,
      })
    })

    test('levels without the run they were spaced from read back', () => {
      const file = copyOfSample()
      delete file.levels.run
      const result = readSandboxScenario(file)
      expect(result.ok && result.scenario.levels && 'run' in result.scenario.levels).toBe(false)
    })

    test('a scenario without levels has none', () => {
      const file = copyOfSample()
      delete file.levels
      const result = readSandboxScenario(file)
      expect(result.ok && 'levels' in result.scenario).toBe(false)
    })

    test('bars that rise are read for a metric where higher is better', () => {
      const file = copyOfSample()
      file.levels = {
        headline: 'valueKilled',
        bars: { silver: 100, gold: 200, platinum: 300, diamond: 400, champion: 500 },
        setBy: 'author',
      }
      expect(levelsOf(file)).toBe('ok')
      file.levels.headline = 'timeSurvived'
      expect(levelsOf(file)).toBe('ok')
      file.levels.headline = 'mined'
      expect(levelsOf(file)).toBe('ok')
    })

    test('bars that fall are read for a metric where lower is better', () => {
      const file = copyOfSample()
      file.levels = {
        headline: 'valueLost',
        bars: { silver: 500, gold: 400, platinum: 300, diamond: 200, champion: 100 },
        setBy: 'author',
      }
      expect(levelsOf(file)).toBe('ok')
    })

    const refused: Array<[string, (file: any) => void, string]> = [
      [
        'bars that rise where lower is better',
        f => (f.levels.bars = { silver: 1, gold: 2, platinum: 3, diamond: 4, champion: 5 }),
        'levels.bars.gold',
      ],
      [
        'bars that fall where higher is better',
        f => {
          f.levels.headline = 'mined'
        },
        'levels.bars.gold',
      ],
      ['equal bars', f => (f.levels.bars.platinum = f.levels.bars.gold), 'levels.bars.platinum'],
      ['a champion bar out of order', f => (f.levels.bars.champion = 2000), 'levels.bars.champion'],
      ['a bad metric', f => (f.levels.headline = 'speed'), 'levels.headline'],
      ['a bad setBy', f => (f.levels.setBy = 'players'), 'levels.setBy'],
      ['no setBy', f => delete f.levels.setBy, 'levels.setBy'],
      ['a negative bar', f => (f.levels.bars.champion = -1), 'levels.bars.champion'],
      ['a bar too big', f => (f.levels.bars.silver = 10_000_001), 'levels.bars.silver'],
      ['a fractional bar', f => (f.levels.bars.gold = 1000.5), 'levels.bars.gold'],
      ['a missing bar', f => delete f.levels.bars.diamond, 'levels.bars.diamond'],
      ['a negative run', f => (f.levels.run = -1), 'levels.run'],
      ['a run too big', f => (f.levels.run = 10_000_001), 'levels.run'],
      ['levels that are no object', f => (f.levels = 5), 'levels'],
      ['no pass goal', f => (f.goals.pass = []), 'need a pass goal'],
      ['no goals', f => delete f.goals, 'need a pass goal'],
    ]
    test.each(refused)('%s is refused', (_name, change, problem) => {
      const file = copyOfSample()
      change(file)
      const reason = levelsOf(file)
      expect(reason).not.toBe('ok')
      expect(reason).toContain(problem)
    })
  })

  describe('attempt levels', () => {
    const scenario = (): SandboxScenario => {
      const result = readSandboxScenario(copyOfSample())
      if (!result.ok) {
        throw new Error(result.reason)
      }
      return result.scenario
    }
    const attempt = (): any => ({
      seed: 7,
      frames: 500,
      outcome: 'passed',
      level: { value: 500, tier: 'diamond', mmr: 7600 },
      commands: [],
      moments: [],
      events: [],
    })
    const reason = (value: any, at = scenario()) => {
      const result = readScenarioAttempt(value, at)
      return result.ok ? 'ok' : result.reason
    }

    test('the level of a passed attempt reads back', () => {
      expect(readScenarioAttempt(attempt(), scenario())).toEqual({ ok: true, attempt: attempt() })
    })

    test('an attempt without a level reads back without one', () => {
      const value = attempt()
      delete value.level
      const result = readScenarioAttempt(value, scenario())
      expect(result.ok && 'level' in result.attempt).toBe(false)
    })

    test('a level on an attempt that did not pass is refused', () => {
      for (const outcome of ['failed', 'stopped']) {
        const value = attempt()
        value.outcome = outcome
        expect(reason(value)).toContain('level')
      }
    })

    test('a level at a scenario without levels is refused', () => {
      const without = scenario()
      delete without.levels
      expect(reason(attempt(), without)).toBe('level is set at a scenario without levels')
    })

    const refused: Array<[string, (value: any) => void, string]> = [
      ['a bad tier', v => (v.level.tier = 'wood'), 'level.tier'],
      ['a negative mmr', v => (v.level.mmr = -1), 'level.mmr'],
      ['an mmr too high', v => (v.level.mmr = 10_001), 'level.mmr'],
      ['a fractional mmr', v => (v.level.mmr = 7000.5), 'level.mmr'],
      ['a negative value', v => (v.level.value = -1), 'level.value'],
      ['a value too big', v => (v.level.value = 10_000_001), 'level.value'],
      ['a level that is no object', v => (v.level = 3), 'level'],
    ]
    test.each(refused)('%s is refused', (_name, change, problem) => {
      const value = attempt()
      change(value)
      expect(reason(value)).toContain(problem)
    })
  })

  describe('scenarioChallengeHash', () => {
    const scenario = (): SandboxScenario => {
      const result = readSandboxScenario(copyOfSample())
      if (!result.ok) {
        throw new Error(result.reason)
      }
      return result.scenario
    }

    test('is 16 lowercase hex digits', () => {
      expect(scenarioChallengeHash(scenario())).toMatch(/^[0-9a-f]{16}$/)
    })

    test('does not depend on the order of keys', () => {
      const shuffled = Object.fromEntries(
        Object.entries(scenario()).reverse(),
      ) as unknown as SandboxScenario
      shuffled.levels = {
        setBy: 'author',
        bars: { champion: 624, diamond: 768, platinum: 912, gold: 1056, silver: 1200 },
        headline: 'timeTaken',
        run: 768,
      }
      expect(scenarioChallengeHash(shuffled)).toBe(scenarioChallengeHash(scenario()))
    })

    test('does not depend on fields left undefined', () => {
      expect(
        scenarioChallengeHash({ ...scenario(), fromReplay: undefined, description: undefined }),
      ).toBe(scenarioChallengeHash(scenario()))
    })

    test('stays the same when what does not change the ask does', () => {
      const before = scenarioChallengeHash(scenario())
      const changed = scenario()
      changed.name = 'Another name'
      changed.description = 'Another description'
      changed.updatedAt = '2030-01-01T00:00:00.000Z'
      changed.camera = { x: 0, y: 0 }
      changed.moments = []
      delete changed.reference
      expect(scenarioChallengeHash(changed)).toBe(before)
    })

    test('changes with the goals', () => {
      const changed = scenario()
      changed.goals!.fail = []
      expect(scenarioChallengeHash(changed)).not.toBe(scenarioChallengeHash(scenario()))
    })

    test('changes with the bars', () => {
      const changed = scenario()
      changed.levels!.bars.gold -= 1
      expect(scenarioChallengeHash(changed)).not.toBe(scenarioChallengeHash(scenario()))
    })

    test('changes with the headline metric', () => {
      const changed = scenario()
      changed.levels!.headline = 'valueLost'
      expect(scenarioChallengeHash(changed)).not.toBe(scenarioChallengeHash(scenario()))
    })

    test('changes with where a unit stands', () => {
      const changed = scenario()
      changed.units[0].x += 1
      expect(scenarioChallengeHash(changed)).not.toBe(scenarioChallengeHash(scenario()))
    })

    const read = (file: unknown): SandboxScenario => {
      const result = readSandboxScenario(JSON.parse(JSON.stringify(file)))
      if (!result.ok) {
        throw new Error(result.reason)
      }
      return result.scenario
    }
    const positions = {
      terran: () => read(terranFixture),
      zerg: () => read(zergFixture),
      protoss: () => read(protossFixture),
      sample: () => scenario(),
      replay: () => read(replaySample),
    }

    /**
     * `scenario` with its units listed in reverse and renumbered from 100 down, every index that
     * names a unit renumbered with them, as another capture of the same position could list them.
     */
    function relisted(scenario: SandboxScenario): SandboxScenario {
      const count = scenario.units.length
      const renumber = (index: number) => 100 + count - index
      const result: SandboxScenario = JSON.parse(JSON.stringify(scenario))
      result.units = result.units.reverse().map(unit => {
        unit.index = renumber(unit.index)
        if (unit.order.kind === 'attackUnit') {
          unit.order.target = renumber(unit.order.target)
        }
        if (unit.loadedIn !== undefined) unit.loadedIn = renumber(unit.loadedIn)
        if (unit.attachedTo !== undefined) unit.attachedTo = renumber(unit.attachedTo)
        if (unit.builder !== undefined) unit.builder = renumber(unit.builder)
        if (unit.rally?.unit !== undefined) unit.rally.unit = renumber(unit.rally.unit)
        return unit
      })
      for (const goal of [...(result.goals?.pass ?? []), ...(result.goals?.fail ?? [])]) {
        if ('units' in goal && goal.units) {
          goal.units = goal.units.map(renumber).reverse()
        }
      }
      // Tags are kept by index, which the renumbered units no longer go from 0 by.
      const retag = (tags: number[]) => {
        const byIndex: number[] = []
        tags.forEach((tag, index) => (byIndex[renumber(index)] = tag))
        return byIndex
      }
      for (const player of result.players) {
        for (const group of player.rules?.groups ?? []) {
          group.units = group.units.map(renumber).reverse()
          for (const timed of group.orders) {
            if (timed.order.kind === 'attackUnit') {
              timed.order.target = renumber(timed.order.target)
            }
          }
        }
        if (player.recording) {
          player.recording.unitTags = retag(player.recording.unitTags)
        }
        player.tech.reverse()
        player.upgrades.reverse()
      }
      if (result.fromReplay) {
        result.fromReplay.unitTags = retag(result.fromReplay.unitTags)
      }
      result.resources.reverse()
      result.cheats.reverse()
      result.creep?.reverse()
      return result
    }

    test.each(Object.keys(positions) as Array<keyof typeof positions>)(
      'does not depend on the order the units of %s are listed and numbered in',
      name => {
        const position = positions[name]()
        expect(scenarioChallengeHash(relisted(position))).toBe(scenarioChallengeHash(position))
      },
    )

    test('does not depend on how the creep is split into runs', () => {
      const position = positions.zerg()
      const split = position.creep!.flatMap(([y, x, length]): ScenarioCreepRun[] =>
        length > 1
          ? [
              [y, x + 1, length - 1],
              [y, x, 1],
            ]
          : [[y, x, length]],
      )
      expect(scenarioChallengeHash({ ...position, creep: split })).toBe(
        scenarioChallengeHash(position),
      )
    })

    test('changes when a passenger is loaded in another transport', () => {
      const position = positions.terran()
      const changed = positions.terran()
      const passenger = changed.units.find(unit => unit.loadedIn !== undefined)!
      // A Marine in the Dropship moved to the Bunker, or the other way round.
      const other = changed.units.find(
        unit => [11, 125].includes(unit.unitType) && unit.index !== passenger.loadedIn,
      )!
      passenger.loadedIn = other.index
      expect(scenarioChallengeHash(relisted(changed))).not.toBe(scenarioChallengeHash(position))
    })

    test('changes when two units of a kind trade hit points', () => {
      const position = positions.sample()
      const changed = positions.sample()
      // Two Mutalisks, one of them hurt.
      const [a, b] = changed.units.filter(unit => unit.unitType === 43)
      expect(a.hitPoints).not.toBe(b.hitPoints)
      ;[a.hitPoints, b.hitPoints] = [b.hitPoints, a.hitPoints]
      expect(scenarioChallengeHash(relisted(changed))).not.toBe(scenarioChallengeHash(position))
    })

    test('changes when a goal counts other units', () => {
      const position = positions.sample()
      const changed = positions.sample()
      // The kill goal that names three Marines names two of them and the Missile Turret.
      const goal = changed.goals!.pass.find(x => x.kind === 'kill' && x.units)!
      if (goal.kind !== 'kill') {
        throw new Error('the sample has a kill goal naming units')
      }
      const counted = new Set(goal.units)
      const other = changed.units.find(x => x.owner === goal.owner && !counted.has(x.index))!
      goal.units = [...goal.units!.slice(1), other.index]
      expect(scenarioChallengeHash(relisted(changed))).not.toBe(scenarioChallengeHash(position))
    })

    test('changes when a recording knows a unit by another tag', () => {
      const position = positions.terran()
      const changed = positions.terran()
      const tags = changed.players.find(x => x.recording)!.recording!.unitTags
      const tagged = tags.findIndex(tag => tag !== 0)
      const other = tags.findIndex(tag => tag !== tags[tagged])
      ;[tags[tagged], tags[other]] = [tags[other], tags[tagged]]
      expect(scenarioChallengeHash(relisted(changed))).not.toBe(scenarioChallengeHash(position))
    })
  })
})
