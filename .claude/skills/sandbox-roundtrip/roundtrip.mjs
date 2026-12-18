#!/usr/bin/env node
// Checks that a saved sandbox position comes back exactly: opens the committed fixture scenarios
// in a dev app instance's game, saves them, reopens what was saved and saves it again, tests each
// from its edited position and goes back, and plays and retries a drill rep, comparing scenarios
// and the simulation's state hashes. See SKILL.md beside this file for what each check means and
// how to read a failure.
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { chromium } from '@playwright/test'
import { ROOT, sleep } from '../dev-env/stack-common.mjs'

const HELP = `usage: node .claude/skills/sandbox-roundtrip/roundtrip.mjs [--instance N] [--x86] [--keep]
                                                           [--only <name>[,<name>...]]

  --instance N  the dev app instance to run in (default 2; instance 1 is refused). Launched (and
                logged in) through verify-app's sb-app.mjs if it isn't running.
  --x86         run against the 32-bit game: sets launch32Bit for the instance's session, restarting
                the instance if it runs with the other setting, and puts it back afterwards
  --keep        leave the scenario files, the last game and the instance running, for debugging
  --only        run only these cases: ${'terran, zerg, protoss, drill, zgoals, tgoals, nodrill'}

Needs the dev stack running and a debug game DLL. Exit code 0 only if every check passed.`

const RENDERER = 'http://localhost:5566'
const SB_APP = path.join(ROOT, '.claude', 'skills', 'verify-app', 'sb-app.mjs')
const FIXTURE_DIR = path.join(ROOT, 'common', 'sandbox', 'round-trip-fixtures')
const DRILL_SAMPLE = path.join(ROOT, 'common', 'sandbox', 'scenario-drill-sample.json')
const FIXTURES = ['terran', 'zerg', 'protoss']
/** The cases beyond the fixtures' own round trips. */
const CASES = ['drill', 'zgoals', 'tgoals', 'nodrill']
const APPDATA_DIR = path.join(process.env.APPDATA ?? '', 'ShieldBattery-Local')
const SCENARIO_DIR = path.join(APPDATA_DIR, 'scenarios')
const LOGS_DIR = path.join(APPDATA_DIR, 'logs')
const CRASH_DUMP = path.join(LOGS_DIR, 'latest_crash.dmp')
const BLIZZARD_ERROR_DIR = path.join(process.env.LOCALAPPDATA ?? '', 'Temp', 'BlizzardError')

/** How far a unit may stand from where it was saved, in map pixels (x and y distances summed). */
const POSITION_TOLERANCE = 4
/** How many frames Test runs before going back to the edited position. */
const TEST_FRAMES = 300
/** Lines of the run's own game log that fail the log check. */
const BAD_LOG_LINES = /Long frame|OnIllegalNetRandCall|panicked|Could not find/

// Unit names for the diffs, for the types the fixtures and the drill sample use. Others show their
// units.dat id alone.
const UNIT_NAMES = new Map(
  Object.entries({
    0: 'Marine',
    1: 'Ghost',
    2: 'Vulture',
    3: 'Goliath',
    5: 'Siege Tank',
    7: 'SCV',
    8: 'Wraith',
    9: 'Science Vessel',
    11: 'Dropship',
    13: 'Spider Mine',
    30: 'Siege Tank (sieged)',
    32: 'Firebat',
    34: 'Medic',
    35: 'Larva',
    36: 'Egg',
    37: 'Zergling',
    38: 'Hydralisk',
    39: 'Ultralisk',
    41: 'Drone',
    42: 'Overlord',
    43: 'Mutalisk',
    44: 'Guardian',
    59: 'Cocoon',
    64: 'Probe',
    65: 'Zealot',
    66: 'Dragoon',
    69: 'Shuttle',
    72: 'Carrier',
    73: 'Interceptor',
    83: 'Reaver',
    85: 'Scarab',
    97: 'Lurker Egg',
    103: 'Lurker',
    106: 'Command Center',
    107: 'Comsat Station',
    108: 'Nuclear Silo',
    109: 'Supply Depot',
    110: 'Refinery',
    111: 'Barracks',
    112: 'Academy',
    113: 'Factory',
    114: 'Starport',
    120: 'Machine Shop',
    122: 'Engineering Bay',
    125: 'Bunker',
    131: 'Hatchery',
    132: 'Lair',
    133: 'Hive',
    138: "Queen's Nest",
    139: 'Evolution Chamber',
    142: 'Spawning Pool',
    154: 'Nexus',
    156: 'Pylon',
    160: 'Gateway',
    165: 'Templar Archives',
    166: 'Forge',
  }).map(([id, name]) => [Number(id), name]),
)

// ---- Arguments ----

function parseArgs(argv) {
  const o = { instance: 2, x86: false, keep: false, only: null }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--instance') o.instance = Number(argv[++i])
    else if (a === '--x86') o.x86 = true
    else if (a === '--keep') o.keep = true
    else if (a === '--only') o.only = argv[++i].split(',').map(s => s.trim())
    else if (a === '--help' || a === '-h') {
      console.log(HELP)
      process.exit(0)
    } else {
      console.error(`unknown argument ${a}\n\n${HELP}`)
      process.exit(2)
    }
  }
  if (!Number.isInteger(o.instance) || o.instance < 2 || o.instance > 12) {
    console.error('--instance must be 2..12: instance 1 is the developer’s own and is never used')
    process.exit(2)
  }
  const known = [...FIXTURES, ...CASES]
  for (const name of o.only ?? []) {
    if (!known.includes(name)) {
      console.error(`unknown case ${name} (${known.join(', ')})`)
      process.exit(2)
    }
  }
  return o
}

// ---- Reporting ----

const results = []

function fmtSecs(ms) {
  return `${(ms / 1000).toFixed(1)}s`
}

function report(name, check, ok, detail, ms) {
  results.push({ name, check, ok })
  const head = `${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(8)} ${check.padEnd(26)} ${fmtSecs(ms).padStart(6)}`
  const lines = (detail ?? '').split('\n').filter(Boolean)
  if (ok) {
    console.log(lines.length ? `${head}  ${lines[0]}` : head)
  } else {
    console.log(head)
    for (const line of lines.slice(0, 40)) console.log(`        ${line}`)
    if (lines.length > 40) console.log(`        ... ${lines.length - 40} more`)
  }
}

/** Runs `fn`, reporting its outcome as one check. Returns its result, or throws on failure. */
async function check(name, what, fn) {
  const began = Date.now()
  try {
    const result = await fn()
    report(name, what, true, result?.detail, Date.now() - began)
    return result
  } catch (err) {
    report(name, what, false, err.detail ?? err.message, Date.now() - began)
    throw new CaseFailed()
  }
}

class CaseFailed extends Error {}

function fail(message, detail) {
  const err = new Error(message)
  err.detail = detail ? `${message}\n${detail}` : message
  return err
}

// ---- The app instance ----

function sbApp(args, { quiet = false } = {}) {
  const r = spawnSync(process.execPath, [SB_APP, ...args], { encoding: 'utf8' })
  const out = `${r.stdout ?? ''}${r.stderr ?? ''}`.trim()
  if (!quiet && out) {
    for (const line of out.split('\n')) console.log(`  | ${line}`)
  }
  return { ok: r.status === 0, out }
}

async function cdpUp(port) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/json/version`, {
      signal: AbortSignal.timeout(3000),
    })
    return res.ok
  } catch {
    return false
  }
}

function settingsFile(n) {
  return path.join(APPDATA_DIR, `settings-session${n}.json`)
}

function readLaunch32Bit(n) {
  try {
    return !!JSON.parse(fs.readFileSync(settingsFile(n), 'utf8')).launch32Bit
  } catch {
    return false
  }
}

function writeLaunch32Bit(n, value) {
  const file = settingsFile(n)
  const settings = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {}
  settings.launch32Bit = value
  fs.writeFileSync(file, JSON.stringify(settings, null, 2))
}

// ---- Talking to the game through the app's renderer ----

class Game {
  constructor(n) {
    this.n = n
    this.port = 9221 + n
  }

  async connect() {
    this.browser = await chromium.connectOverCDP(`http://127.0.0.1:${this.port}`, {
      timeout: 20000,
    })
    const pages = this.browser
      .contexts()
      .flatMap(c => c.pages())
      .filter(p => !p.url().startsWith('devtools://'))
    this.page = pages.find(p => /^(shieldbattery:|http:\/\/localhost:5566)/.test(p.url()))
    if (!this.page) throw new Error('the app has no page')
  }

  async close() {
    await this.browser?.close().catch(() => {})
  }

  /** Starts a sandbox game from the saved scenario `id`, resolving once it is playing. */
  async start(id, playDrill = false) {
    // Starting through the client's own action is what the sandbox page's buttons do, without
    // clicking them; the map is found among the listed maps by the scenario's hash. The page is
    // served by the dev stack's renderer, whose modules are imported from it.
    await this.page.evaluate(
      async ({ id, playDrill, renderer }) => {
        const [{ startSandboxGame }, { fetchJson }, { apiUrl }] = await Promise.all([
          import(`${renderer}/client/sandbox/action-creators.ts`),
          import(`${renderer}/client/network/fetch.ts`),
          import(`${renderer}/common/urls.ts`),
        ])
        const ipc = window.SHIELDBATTERY_ELECTRON_API.ipcRenderer
        const read = await ipc.invoke('sandboxScenarioRead', id)
        if (!read?.ok) throw new Error(`scenario ${id} can't be read: ${read?.reason}`)
        const { scenario } = read
        let map
        for (const visibility of ['OFFICIAL', 'PUBLIC', 'UNLISTED']) {
          const listed = await fetchJson(apiUrl`maps?visibility=${visibility}&q=${scenario.map.name}`)
          map = listed.maps.find(m => m.hash === scenario.map.hash)
          if (map) break
        }
        if (!map) {
          throw new Error(
            `no listed map has the hash ${scenario.map.hash} (${scenario.map.name}); upload it`,
          )
        }
        await new Promise((resolve, reject) =>
          window.__sbReduxStore.dispatch(
            startSandboxGame(
              map,
              { rules: 'scenario', scenario, cheats: scenario.cheats, playDrill },
              { onSuccess: resolve, onError: reject },
            ),
          ),
        )
      },
      { id, playDrill, renderer: RENDERER },
    )
    this.gameId = await this.page.evaluate(() => window.__sbReduxStore.getState().gameClient.gameId)
  }

  /** The sandbox game's debug state, or `null` outside one. */
  async sandbox() {
    const state = await this.page.evaluate(() => window.__sbDebugGame.queryGameState())
    return state.sandbox ?? null
  }

  /** Asks the sandbox game for what one of its overlay controls asks. */
  async act(kind, fields = {}) {
    // Straight through the app's IPC rather than the client's debug bridge: the renderer comes
    // from whichever checkout runs the dev stack, while the app (which handles this) is this one.
    await this.page.evaluate(
      async action => {
        const id = window.__sbReduxStore.getState().gameClient.gameId
        await window.SHIELDBATTERY_ELECTRON_API.ipcRenderer.invoke(
          'activeGameDebugSandbox',
          id,
          action,
        )
      },
      { kind, ...fields },
    )
  }

  /**
   * Sends, as the person's input would, a selection of their units of `unitType` and then the game
   * command whose bytes are `command`.
   */
  async command(unitType, command) {
    await this.act('command', { unitType, command })
  }

  /** Polls the sandbox state until `test` returns something truthy, which is returned. */
  async waitFor(what, test, timeoutMs = 60000) {
    const deadline = Date.now() + timeoutMs
    let last = null
    while (Date.now() < deadline) {
      try {
        last = await this.sandbox()
        const value = last && test(last)
        if (value) return value
      } catch (err) {
        last = { error: err.message }
      }
      await sleep(250)
    }
    throw fail(`timed out after ${timeoutMs / 1000}s waiting for ${what}`, summarize(last))
  }

  /** Ends the running game, if any, and checks the game log it wrote. */
  end() {
    sbApp(['end', String(this.n)], { quiet: true })
    if (this.gameId) {
      checkGameLog(this.n, this.gameId)
      this.gameId = undefined
    }
  }
}

function summarize(state) {
  if (!state) return 'last state: no sandbox game'
  if (state.error) return `last query failed: ${state.error}`
  const { mode, frame, settled, settle, saves } = state
  return `last state: mode ${mode}, frame ${frame}, settled ${settled}, settle ${JSON.stringify(
    settle,
  )}, last save ${JSON.stringify(saves.at(-1) ?? null)}`
}

/** The state hash out of the sync probe's text, for a passing line. */
const hashOf = state => state.match(/ hash ([0-9a-f]{16})/)?.[1] ?? state

const maxSeq = state =>
  Math.max(
    0,
    ...[...state.positions, ...state.reps, ...(state.repEnds ?? []), ...state.saves].map(x => x.seq),
  )

// ---- Scenario comparison ----

const unitLabel = u =>
  `unit #${u.index} ${UNIT_NAMES.get(u.unitType) ?? 'type'} [type ${u.unitType}, owner ${
    u.owner
  }] at (${u.x}, ${u.y})`

const BASE_FIELDS = new Set(['index', 'unitType', 'owner', 'x', 'y'])

function creepTiles(scenario) {
  const tiles = new Set()
  for (const [y, x, length] of scenario.creep ?? []) {
    for (let i = 0; i < length; i++) tiles.add(`${x + i},${y}`)
  }
  return tiles
}

const stable = value => JSON.stringify(value, (k, v) => v)

/**
 * The differences between scenarios `a` and `b`, as lines naming what differs. Units are matched
 * by owner and type, nearest first, so their indexes may differ; the indexes a unit refers to
 * others by are compared through that matching.
 */
function compareScenarios(a, b) {
  const diffs = []
  for (const key of ['formatVersion', 'map', 'gameType', 'gameSubType', 'players', 'camera']) {
    if (stable(a[key]) !== stable(b[key])) {
      diffs.push(`${key}: ${stable(a[key])} -> ${stable(b[key])}`)
    }
  }
  for (const key of ['resources', 'cheats']) {
    // Compared as multisets: each entry of one is taken off the other once.
    const rest = (b[key] ?? []).map(stable)
    const lost = []
    for (const entry of (a[key] ?? []).map(stable)) {
      const at = rest.indexOf(entry)
      if (at < 0) lost.push(entry)
      else rest.splice(at, 1)
    }
    if (lost.length || rest.length) {
      diffs.push(`${key}: lost ${lost.join(' ') || 'none'}; gained ${rest.join(' ') || 'none'}`)
    }
  }
  if (stable(a.drill) !== stable(b.drill)) {
    diffs.push(`drill: ${stable(a.drill)} -> ${stable(b.drill)}`)
  }
  const creepA = creepTiles(a)
  const creepB = creepTiles(b)
  const lost = [...creepA].filter(t => !creepB.has(t))
  const gained = [...creepB].filter(t => !creepA.has(t))
  if (lost.length || gained.length) {
    diffs.push(
      `creep: ${lost.length} tiles lost (${lost.slice(0, 8).join(' ')}), ${gained.length} ` +
        `gained (${gained.slice(0, 8).join(' ')}) [tile x,y]`,
    )
  }

  // Pair units of one owner and type, the nearest pairs first.
  const pairs = []
  for (const ua of a.units) {
    for (const ub of b.units) {
      if (ua.owner === ub.owner && ua.unitType === ub.unitType) {
        pairs.push({ ua, ub, d: Math.abs(ua.x - ub.x) + Math.abs(ua.y - ub.y) })
      }
    }
  }
  pairs.sort((p, q) => p.d - q.d || p.ua.index - q.ua.index || p.ub.index - q.ub.index)
  const toB = new Map()
  const matchedB = new Set()
  for (const { ua, ub } of pairs) {
    if (toB.has(ua.index) || matchedB.has(ub.index)) continue
    toB.set(ua.index, ub.index)
    matchedB.add(ub.index)
  }
  const byIndexB = new Map(b.units.map(u => [u.index, u]))
  const ref = i => (i === undefined ? undefined : toB.has(i) ? toB.get(i) : `unmatched #${i}`)
  const mapped = u => {
    const m = { ...u }
    for (const key of ['loadedIn', 'attachedTo', 'builder']) {
      if (key in m) m[key] = ref(m[key])
    }
    if (m.rally?.unit !== undefined) m.rally = { ...m.rally, unit: ref(m.rally.unit) }
    if (m.order?.kind === 'attackUnit') m.order = { ...m.order, target: ref(m.order.target) }
    return m
  }
  for (const ua of a.units) {
    if (!toB.has(ua.index)) {
      diffs.push(`${unitLabel(ua)}: missing`)
      continue
    }
    const ub = byIndexB.get(toB.get(ua.index))
    const ma = mapped(ua)
    const fields = new Set([...Object.keys(ma), ...Object.keys(ub)])
    const unitDiffs = []
    const moved = Math.abs(ua.x - ub.x) + Math.abs(ua.y - ub.y)
    if (moved > POSITION_TOLERANCE) {
      unitDiffs.push(`position (${ua.x}, ${ua.y}) -> (${ub.x}, ${ub.y})`)
    }
    for (const key of fields) {
      if (BASE_FIELDS.has(key)) continue
      if (stable(ma[key]) !== stable(ub[key])) {
        unitDiffs.push(`'${key}' ${stable(ma[key]) ?? '(none)'} -> ${stable(ub[key]) ?? '(none)'}`)
      }
    }
    for (const d of unitDiffs) diffs.push(`${unitLabel(ua)}: ${d}`)
  }
  for (const ub of b.units) {
    if (!matchedB.has(ub.index)) diffs.push(`${unitLabel(ub)}: extra (not in the first)`)
  }
  return diffs
}

// ---- Files and logs ----

const ownFiles = new Set()

function writeScenario(scenario) {
  fs.mkdirSync(SCENARIO_DIR, { recursive: true })
  const file = path.join(SCENARIO_DIR, `${scenario.id}.json`)
  fs.writeFileSync(file, JSON.stringify(scenario, null, 2))
  ownFiles.add(file)
  return file
}

function readJsonFile(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

/** What the run's games wrote to the game log that fails the log check, and how much they wrote. */
const logScan = { games: 0, bytes: 0, problems: [] }

/**
 * Checks the game log section of game `gameId`. Each launch trims the log file to its newest lines
 * and starts its section with a `[SESSION_START] ... game_id=` line, so the section is read as soon
 * as its game ends, before the next launch can trim it.
 */
function checkGameLog(n, gameId) {
  const file = path.join(LOGS_DIR, `game-session${n}.0.log`)
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
  const marker = text.lastIndexOf(`game_id=${gameId}`)
  logScan.games++
  if (marker < 0) {
    logScan.problems.push(`game ${gameId}: no log section found in ${file}`)
    return
  }
  const start = text.lastIndexOf('\n', marker) + 1
  const next = text.indexOf('[SESSION_START]', marker)
  const section = text.slice(start, next < 0 ? text.length : text.lastIndexOf('\n', next))
  logScan.bytes += section.length
  const bad = section.split(/\r?\n/).filter(line => BAD_LOG_LINES.test(line))
  for (const line of bad.slice(0, 10)) logScan.problems.push(`log: ${line.slice(0, 240)}`)
  if (bad.length > 10) logScan.problems.push(`log: ... ${bad.length - 10} more in game ${gameId}`)
}

function crashState() {
  const blizzardErrors = fs.existsSync(BLIZZARD_ERROR_DIR) ? fs.readdirSync(BLIZZARD_ERROR_DIR) : []
  const dump = fs.existsSync(CRASH_DUMP) ? fs.statSync(CRASH_DUMP).mtimeMs : 0
  return { blizzardErrors, dump }
}

// ---- The cases ----

async function scenarioCase(game, name, runId) {
  const fixture = readJsonFile(path.join(FIXTURE_DIR, `${name}.json`))
  const id = randomUUID()
  const copy = { ...fixture, id, name: `zz round trip ${name} ${runId}` }
  const file = writeScenario(copy)

  const openAndSettle = async () => {
    game.end()
    await game.start(id)
    return game.waitFor(
      'the scenario to be rebuilt and settled in Edit',
      s => s.settled && s.mode === 'edit' && s.frame !== null && s,
      90000,
    )
  }
  const checkSettle = state => {
    const { settle } = state
    const hasStates = fixture.units.some(u => Object.keys(u).some(k => SETTLED_FIELDS.has(k)))
    if (!settle) {
      if (hasStates) throw fail('no settle report, though the scenario has units in states')
      return { detail: 'no unit had a state to settle' }
    }
    if (settle.givenUp.length || settle.reached !== settle.total) {
      throw fail(
        `${settle.reached} of ${settle.total} states reached in ${settle.steps} steps; given up:`,
        settle.givenUp.join('\n'),
      )
    }
    return { detail: `${settle.reached} of ${settle.total} states in ${settle.steps} steps` }
  }
  const save = async () => {
    const before = maxSeq(await game.sandbox())
    await game.act('save')
    const note = await game.waitFor(
      'the save to be answered',
      s => s.saves.find(x => x.seq > before),
      30000,
    )
    if (!note.id) throw fail(`the save failed: ${note.error}`)
    return readJsonFile(file)
  }

  let state
  await check(name, '1 opens', async () => {
    state = await openAndSettle()
    return { detail: `edit at frame ${state.frame}` }
  })
  await check(name, '2 settle', async () => checkSettle(state))
  let first
  await check(name, '3a saved = fixture', async () => {
    first = await save()
    const diffs = compareScenarios(fixture, first)
    if (diffs.length) throw fail(`${diffs.length} differences (fixture -> saved):`, diffs.join('\n'))
    return { detail: `${first.units.length} units` }
  })
  await check(name, '4 edit/test/edit hash', async () => {
    const before = maxSeq(await game.sandbox())
    await game.act('test')
    const kept = await game.waitFor(
      'Test to keep the edited position',
      s => s.mode === 'test' && s.positions.find(x => x.seq > before && x.kind === 'kept'),
    )
    await game.waitFor(
      `Test to run ${TEST_FRAMES} frames`,
      s => s.frame >= kept.frame + TEST_FRAMES,
      120000,
    )
    await game.act('edit')
    const back = await game.waitFor(
      'Edit to put the edited position back',
      s => s.mode === 'edit' && s.positions.find(x => x.seq > kept.seq && x.kind === 'putBack'),
    )
    if (back.state !== kept.state || back.frame !== kept.frame) {
      throw fail(
        'the position put back differs from the one kept',
        `kept     frame ${kept.frame}: ${kept.state}\nput back frame ${back.frame}: ${back.state}`,
      )
    }
    return { detail: `frame ${kept.frame}, hash ${hashOf(back.state)}` }
  })
  let reopened
  await check(name, '3b reopened settles', async () => {
    reopened = await openAndSettle()
    return checkSettle(reopened)
  })
  await check(name, '3c re-saved = saved', async () => {
    const second = await save()
    const diffs = compareScenarios(first, second)
    if (diffs.length) {
      throw fail(`${diffs.length} differences (saved -> re-saved):`, diffs.join('\n'))
    }
    return { detail: `${second.units.length} units` }
  })
  game.end()
}

/** The unit fields that name a state the rebuilt game brings the unit to in logic steps. */
const SETTLED_FIELDS = new Set([
  'burrowed',
  'loadedIn',
  'attachedTo',
  'hangar',
  'carrying',
  'lifted',
  'larvae',
  'framesLeft',
  'into',
  'builder',
  'training',
  'research',
  'stim',
  'cloaked',
])

async function drillCase(game, runId) {
  const sample = readJsonFile(DRILL_SAMPLE)
  const id = randomUUID()
  writeScenario({ ...sample, id, name: `zz round trip drill ${runId}` })
  let state
  await check('drill', '5a opens in Play', async () => {
    game.end()
    await game.start(id, true)
    state = await game.waitFor(
      'the drill to open',
      s => s.settled && s.mode === 'play' && s.frame !== null && s,
      90000,
    )
    const settle = state.settle
    if (settle && (settle.givenUp.length || settle.reached !== settle.total)) {
      throw fail('the drill scenario did not settle', settle.givenUp.join('\n'))
    }
    return { detail: `play at frame ${state.frame}` }
  })
  let first
  await check('drill', '5b rep starts', async () => {
    const before = maxSeq(state)
    await game.act('startDrill')
    first = await game.waitFor('rep 1 to start', s => s.reps.find(x => x.seq > before))
    if (first.rep !== 1) throw fail(`the first rep started is rep ${first.rep}`)
    return { detail: `rep 1 at frame ${first.frame}, hash ${hashOf(first.state)}` }
  })
  await check('drill', '5c retry hash', async () => {
    // Let the rep run a little (or sit held on a coaching step) before retrying it.
    await sleep(2000)
    await game.act('retryDrill')
    const second = await game.waitFor('rep 2 to start', s => s.reps.find(x => x.seq > first.seq))
    if (second.rep !== 2 || second.state !== first.state || second.frame !== first.frame) {
      throw fail(
        'the retry did not start from the state rep 1 started from',
        `rep ${first.rep} frame ${first.frame}: ${first.state}\nrep ${second.rep} frame ${second.frame}: ${second.state}`,
      )
    }
    return { detail: `rep 2 at frame ${second.frame}, hash ${hashOf(second.state)}` }
  })
  game.end()
}

/**
 * The drill sample opened in Edit, every goal of its drill removed and the scenario saved over its
 * file: the file is written without a drill, and opens again.
 */
async function noDrillCase(game, runId) {
  const sample = readJsonFile(DRILL_SAMPLE)
  const id = randomUUID()
  const file = writeScenario({ ...sample, id, name: `zz round trip no drill ${runId}` })
  const openInEdit = async () => {
    game.end()
    await game.start(id)
    return game.waitFor(
      'the scenario to be rebuilt and settled in Edit',
      s => s.settled && s.mode === 'edit' && s.frame !== null && s,
      90000,
    )
  }
  await check('nodrill', '8a saved without drill', async () => {
    const state = await openInEdit()
    for (let i = 0; i < sample.drill.goals.length; i++) {
      await game.act('removeDrillGoal', { goal: 0 })
    }
    const before = maxSeq(state)
    await game.act('save')
    const note = await game.waitFor('the save to be answered', s =>
      s.saves.find(x => x.seq > before),
    )
    if (!note.id) throw fail(`the save failed: ${note.error}`)
    const saved = readJsonFile(file)
    if (saved.drill !== undefined) {
      throw fail('the file still has a drill', JSON.stringify(saved.drill).slice(0, 300))
    }
    return { detail: `${saved.units.length} units, no drill` }
  })
  await check('nodrill', '8b reopens', async () => {
    const state = await openInEdit()
    return { detail: `edit at frame ${state.frame}` }
  })
  game.end()
}

/** Game commands the goal cases give: Stop, and a Siege Tank's Unsiege, each not queued. */
const STOP = [0x1a, 0]
const UNSIEGE = [0x25, 0]
/** A drill's time limit in the goal cases, in seconds, and the frames a rep takes to reach it. */
const GOAL_SECONDS = 14
const GOAL_FRAMES = Math.ceil((GOAL_SECONDS * 1000) / 42)

/**
 * The goal cases: a fixture played as a drill with no Kill goal, whose reps pass once its time
 * limit is reached with none of the person's units lost, of any type or of the types a goal names.
 * While a rep runs, units of those types change type, hatch or morph, and a worker goes into a gas
 * building: none of that is a unit lost. `zgoals` also gives an order on the start card, which no
 * rep is to start with: rep 1 and its retry end on the same frame of the rep with equal hashes.
 */
const GOAL_CASES = {
  zgoals: {
    fixture: 'zerg',
    // Lose nothing at all, no Egg (one hatches into two Zerglings), no Cocoon or Lurker Egg (they
    // hatch) and no Drone (one goes into the Extractor).
    lost: [undefined, 36, 59, 97, 41],
    // The Drone carrying gas gathers from the Extractor.
    gather: { index: 14, x: 1024, y: 384 },
    inRep: null,
    onCard: { unitType: 38, command: STOP },
  },
  tgoals: {
    fixture: 'terran',
    // Lose nothing at all, no sieged Siege Tank (it unsieges, with Tank Siege Mode researched) and
    // no SCV (one goes into the Refinery).
    lost: [undefined, 30, 7],
    tech: [5],
    gather: { index: 8, x: 3008, y: 3712 },
    inRep: { unitType: 30, command: UNSIEGE },
    onCard: null,
  },
}

async function goalCase(game, name, runId) {
  const spec = GOAL_CASES[name]
  const fixture = readJsonFile(path.join(FIXTURE_DIR, `${spec.fixture}.json`))
  const id = randomUUID()
  const units = fixture.units.map(u =>
    u.index === spec.gather.index
      ? { ...u, order: { kind: 'gather', x: spec.gather.x, y: spec.gather.y } }
      : u,
  )
  const drill = {
    aim: 'zz round trip goals',
    goals: [
      ...spec.lost.map(unitType => ({
        kind: 'loseAtMost',
        count: 0,
        ...(unitType !== undefined ? { unitType } : {}),
      })),
      { kind: 'within', seconds: GOAL_SECONDS },
    ],
    steps: [],
    speeds: [1],
  }
  const players = fixture.players.map(p =>
    p.kind === 'you' && spec.tech ? { ...p, tech: [...new Set([...p.tech, ...spec.tech])] } : p,
  )
  writeScenario({ ...fixture, id, name: `zz round trip ${name} ${runId}`, players, units, drill })

  let state
  await check(name, '7a opens in Play', async () => {
    game.end()
    await game.start(id, true)
    state = await game.waitFor(
      'the drill to open',
      s => s.settled && s.mode === 'play' && s.frame !== null && s,
      90000,
    )
    return { detail: `play at frame ${state.frame}` }
  })
  const playRep = async (start, label) => {
    const before = maxSeq(await game.sandbox())
    if (spec.onCard && start === 'startDrill') {
      // Given while the start card is up, before the first rep.
      await game.command(spec.onCard.unitType, spec.onCard.command)
      await sleep(500)
    }
    await game.act(start)
    const began = await game.waitFor(`${label} to start`, s => s.reps.find(x => x.seq > before))
    if (spec.inRep) await game.command(spec.inRep.unitType, spec.inRep.command)
    const ended = await game.waitFor(
      `${label} to end`,
      s => (s.repEnds ?? []).find(x => x.seq > began.seq),
      60000,
    )
    return { began, ended }
  }
  const describeEnd = ({ began, ended }) =>
    `rep ${ended.rep} ${ended.passed ? 'passed' : 'failed'} after ${ended.frame - began.frame} ` +
    `frames: ${ended.goals.map(g => `${g.kind} ${g.value}/${g.target} ${g.state}`).join(', ')}`
  let first
  await check(name, '7b passes at time limit', async () => {
    first = await playRep('startDrill', 'rep 1')
    const lost = first.ended.goals.filter(g => g.kind === 'lost' && g.value !== 0)
    if (!first.ended.passed || lost.length || first.ended.frame - first.began.frame < GOAL_FRAMES) {
      throw fail('the rep did not pass at its time limit with nothing lost', describeEnd(first))
    }
    return { detail: describeEnd(first) }
  })
  if (spec.onCard) {
    await check(name, '7c card order left out', async () => {
      const second = await playRep('retryDrill', 'rep 2')
      const length = r => r.ended.frame - r.began.frame
      if (
        second.began.state !== first.began.state ||
        length(second) !== length(first) ||
        hashOf(second.ended.state) !== hashOf(first.ended.state)
      ) {
        throw fail(
          'the retry did not play out as rep 1 did',
          `rep 1: start ${hashOf(first.began.state)}, end after ${length(first)} frames ` +
            `${hashOf(first.ended.state)}\nrep 2: start ${hashOf(second.began.state)}, end ` +
            `after ${length(second)} frames ${hashOf(second.ended.state)}`,
        )
      }
      return { detail: `both end after ${length(second)} frames, hash ${hashOf(second.ended.state)}` }
    })
  }
  game.end()
}

// ---- Main ----

async function main() {
  const o = parseArgs(process.argv.slice(2))
  const n = o.instance
  const runId = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15)
  const began = Date.now()
  console.log(
    `sandbox round trip: instance ${n}, ${o.x86 ? '32' : '64'}-bit, run ${runId}` +
      `${o.keep ? ', keeping files and game' : ''}`,
  )

  const originalLaunch32Bit = readLaunch32Bit(n)
  let launched = false
  let settingChanged = false
  let game
  const crashesBefore = crashState()

  const cleanUp = async () => {
    if (!o.keep) {
      game?.end()
      for (const file of ownFiles) fs.rmSync(file, { force: true })
    }
    await game?.close()
    if (launched && !o.keep) sbApp(['stop', String(n)], { quiet: true })
    if (settingChanged) {
      writeLaunch32Bit(n, originalLaunch32Bit)
      if (o.keep && launched) {
        console.log(
          `  instance ${n} keeps running the ${o.x86 ? '32' : '64'}-bit game until it restarts`,
        )
      }
    }
  }
  let interrupted = false
  process.on('SIGINT', () => {
    interrupted = true
    console.log('interrupted; cleaning up')
    cleanUp().finally(() => process.exit(130))
  })

  try {
    const running = await cdpUp(9221 + n)
    if (originalLaunch32Bit !== o.x86) {
      if (running) {
        console.log(`  restarting instance ${n} for the ${o.x86 ? '32' : '64'}-bit game`)
        sbApp(['stop', String(n)], { quiet: true })
      }
      writeLaunch32Bit(n, o.x86)
      settingChanged = true
    }
    if (!running || settingChanged) {
      const r = sbApp(['launch', String(n)])
      if (!r.ok) throw new Error(`instance ${n} could not be launched`)
      launched = true
    }
    game = new Game(n)
    await game.connect()

    const cases = o.only ?? [...FIXTURES, ...CASES]
    for (const name of cases) {
      try {
        if (name === 'drill') await drillCase(game, runId)
        else if (name === 'nodrill') await noDrillCase(game, runId)
        else if (name in GOAL_CASES) await goalCase(game, name, runId)
        else await scenarioCase(game, name, runId)
      } catch (err) {
        if (!(err instanceof CaseFailed)) {
          report(name, 'runs', false, err.stack ?? String(err), 0)
        }
        if (interrupted) return 130
      }
    }
    game.end()

    await check('logs', '6 log hygiene', async () => {
      const problems = [...logScan.problems]
      const after = crashState()
      const newErrors = after.blizzardErrors.filter(x => !crashesBefore.blizzardErrors.includes(x))
      for (const dir of newErrors) problems.push(`new BlizzardError dump: ${dir}`)
      if (after.dump !== crashesBefore.dump) problems.push(`new crash dump: ${CRASH_DUMP}`)
      if (problems.length) throw fail(`${problems.length} problems:`, problems.join('\n'))
      return {
        detail: `${logScan.games} games, ${(logScan.bytes / 1024).toFixed(0)} KiB of game log, clean`,
      }
    })
  } catch (err) {
    if (!(err instanceof CaseFailed)) report('run', 'setup', false, err.stack ?? String(err), 0)
  } finally {
    if (!interrupted) await cleanUp()
  }

  const failed = results.filter(r => !r.ok)
  console.log(
    `${failed.length ? 'FAILED' : 'PASSED'}: ${results.length - failed.length} of ${
      results.length
    } checks passed in ${fmtSecs(Date.now() - began)}`,
  )
  return failed.length ? 1 : 0
}

main().then(
  code => process.exit(code),
  err => {
    console.error(err)
    process.exit(1)
  },
)
