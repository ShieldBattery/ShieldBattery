#!/usr/bin/env node
// Checks that a saved sandbox position comes back exactly: opens the committed fixture scenarios
// in a dev app instance's game, saves them, reopens what was saved and saves it again, runs each
// from its setup and goes back, and plays scenarios: watches the reference run, tries,
// rewinds and reviews attempts, records a reference run and plays it back in another launch,
// comparing scenarios and the simulation's state hashes. See SKILL.md beside this file for what each check means and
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
  --only        run only these cases: terran, zerg, protoss, drift, clock, walls, play, record,
                editrecord, preview, finish, long, gas, untouched, v1, zgoals, tgoals, nogoals, layered,
                fallback, rules, levels, cut, handover

Needs the dev stack running and a debug game DLL. Exit code 0 only if every check passed.`

const RENDERER = 'http://localhost:5566'
const SB_APP = path.join(ROOT, '.claude', 'skills', 'verify-app', 'sb-app.mjs')
const FIXTURE_DIR = path.join(ROOT, 'common', 'sandbox', 'round-trip-fixtures')
const MUTA_SAMPLE = path.join(ROOT, 'common', 'sandbox', 'scenario-muta-sample.json')
const V1_SAMPLE = path.join(ROOT, 'common', 'sandbox', 'scenario-v1-sample.json')
const FIXTURES = ['terran', 'zerg', 'protoss', 'drift']
/** The cases beyond the fixtures' own round trips. */
const CASES = [
  'clock',
  'walls',
  'play',
  'record',
  'editrecord',
  'preview',
  'finish',
  'long',
  'gas',
  'untouched',
  'v1',
  'zgoals',
  'tgoals',
  'nogoals',
  'layered',
  'fallback',
  'rules',
  'levels',
  'cut',
  'handover',
]
const APPDATA_DIR = path.join(process.env.APPDATA ?? '', 'ShieldBattery-Local')
const SCENARIO_DIR = path.join(APPDATA_DIR, 'scenarios')
const LOGS_DIR = path.join(APPDATA_DIR, 'logs')
const CRASH_DUMP = path.join(LOGS_DIR, 'latest_crash.dmp')
const BLIZZARD_ERROR_DIR = path.join(process.env.LOCALAPPDATA ?? '', 'Temp', 'BlizzardError')

/** Text in Cyrillic, Hangul and Hanzi with an emoji, which UTF-16 holds as a surrogate pair. */
const ANY_TEXT = 'Мута 뮤탈 微操 🙂'
/** How far a unit may stand from where it was saved, in map pixels (x and y distances summed). */
const POSITION_TOLERANCE = 4
/** How many frames the game runs from the setup before going back to it. */
const RUN_FRAMES = 300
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
  async start(id, play = false) {
    await this.launch({ id, play })
  }

  /**
   * Starts a sandbox game of `scenario`, never saved, straight in Try, as one practiced from a
   * moment of a replay is launched, resolving once it is playing.
   */
  async startCut(scenario) {
    // As it would come from the game: no field left undefined.
    await this.launch({ scenario: JSON.parse(JSON.stringify(scenario)), play: true, cut: true })
  }

  async launch({ id, scenario: given, play, cut = false }) {
    // Starting through the client's own action is what the sandbox page's buttons do, without
    // clicking them; the map is found among the listed maps by the scenario's hash. The page is
    // served by the dev stack's renderer, whose modules are imported from it.
    await this.page.evaluate(
      async ({ id, given, play, cut, renderer }) => {
        const [{ startSandboxGame }, { fetchJson }, { apiUrl }] = await Promise.all([
          import(`${renderer}/client/sandbox/action-creators.ts`),
          import(`${renderer}/client/network/fetch.ts`),
          import(`${renderer}/common/urls.ts`),
        ])
        const ipc = window.SHIELDBATTERY_ELECTRON_API.ipcRenderer
        let scenario = given
        if (!scenario) {
          const read = await ipc.invoke('sandboxScenarioRead', id)
          if (!read?.ok) throw new Error(`scenario ${id} can't be read: ${read?.reason}`)
          scenario = read.scenario
        }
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
        // The game reads the real cursor until it is posted a mouse event, and would scroll the view
        // of a scenario if that rests at an edge of the screen.
        const hold = setInterval(() => {
          const gameId = window.__sbReduxStore.getState().gameClient.gameId
          if (gameId) {
            window.__sbDebugGame
              .input(gameId, [{ type: 'mouseMove', x: 960, y: 400 }])
              .catch(() => {})
          }
        }, 100)
        await new Promise((resolve, reject) =>
          window.__sbReduxStore.dispatch(
            startSandboxGame(
              map,
              cut
                ? { rules: 'scenario', scenario, cheats: [], play, tryAtOnce: true, unsaved: true }
                : { rules: 'scenario', scenario, cheats: scenario.cheats, play },
              { onSuccess: resolve, onError: reject },
            ),
          ),
        ).finally(() => clearInterval(hold))
      },
      { id, given, play, cut, renderer: RENDERER },
    )
    this.gameId = await this.currentGameId()
  }

  currentGameId() {
    return this.page.evaluate(() => window.__sbReduxStore.getState().gameClient.gameId)
  }

  /**
   * Waits for a game other than the one running to take its place, as one a game asks the app
   * for does, and checks the log of the one it replaced.
   */
  async replaced(timeoutMs = 60000) {
    const before = this.gameId
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      const id = await this.currentGameId().catch(() => undefined)
      if (id && id !== before) {
        if (before) checkGameLog(this.n, before)
        this.gameId = id
        return id
      }
      await sleep(250)
    }
    throw fail(`no game took the place of ${before} in ${timeoutMs / 1000}s`)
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

  /**
   * Polls the sandbox state until `test` returns something truthy, which is returned. With
   * `goOn`, watching that stops at a moment of the coaching is told to go on.
   */
  async waitFor(what, test, timeoutMs = 60000, { goOn = false } = {}) {
    const deadline = Date.now() + timeoutMs
    let last = null
    while (Date.now() < deadline) {
      try {
        last = await this.sandbox()
        const value = last && test(last)
        if (value) return value
        if (goOn && last?.mode === 'watch' && last.session?.heldAt != null) {
          await this.act('continue')
        }
      } catch (err) {
        last = { error: err.message }
      }
      await sleep(250)
    }
    throw fail(`timed out after ${timeoutMs / 1000}s waiting for ${what}`, summarize(last))
  }

  /**
   * Deletes the scenarios `ids` from the logged in account on the server and from this computer
   * (with their attempts and their account records), as the scenario page's Delete does: the
   * app's sync uploads every scenario file it finds, so the run's files would otherwise stay in
   * the account's lists. A scenario the server doesn't have, or has as another account's, stays
   * there.
   */
  async forgetScenarios(ids) {
    await this.page.evaluate(
      async ({ ids, renderer }) => {
        const [{ fetchJson }, { apiUrl }] = await Promise.all([
          import(`${renderer}/client/network/fetch.ts`),
          import(`${renderer}/common/urls.ts`),
        ])
        const ipc = window.SHIELDBATTERY_ELECTRON_API.ipcRenderer
        for (const id of ids) {
          await fetchJson(apiUrl`scenarios/${id}`, { method: 'DELETE' }).catch(() => {})
          await ipc.invoke('sandboxScenarioDelete', id).catch(() => {})
        }
      },
      { ids, renderer: RENDERER },
    )
  }

  /**
   * Ends the running game, if any, and checks the game log it wrote, returning the lines of it
   * that fail the log check.
   */
  end() {
    sbApp(['end', String(this.n)], { quiet: true })
    if (!this.gameId) return []
    const { bad, section } = checkGameLog(this.n, this.gameId)
    this.lastLog = section
    this.gameId = undefined
    return bad
  }
}

function summarize(state) {
  if (!state) return 'last state: no sandbox game'
  if (state.error) return `last query failed: ${state.error}`
  const { mode, clock, paused, frame, settled, settle, saves, runs, session } = state
  return `last state: mode ${mode}, clock ${clock}, paused ${paused}, frame ${frame}, settled ${settled}, settle ${JSON.stringify(
    settle,
  )}, last save ${JSON.stringify(saves.at(-1) ?? null)}, last runs ${JSON.stringify(
    runs?.slice(-3) ?? null,
  )}, session ${JSON.stringify(session ? { ...session, moments: undefined } : null)}`
}

/** The state hash out of the sync probe's text, for a passing line. */
const hashOf = state => state.match(/ hash ([0-9a-f]{16})/)?.[1] ?? state

const maxSeq = state =>
  Math.max(
    0,
    ...[...state.positions, ...state.runs, ...state.attempts, ...state.saves].map(x => x.seq),
  )

/** The first note of `run`'s `event` newer than `after`, in `state`. */
const runNote = (state, after, run, event) =>
  state.runs.find(x => x.seq > after && x.run === run && x.event === event)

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

/** `scenario`'s players, the tags their recordings give each unit by its index left out. */
/**
 * The scenario's players with what names units by index left out: a recorded side's tags, and
 * a rules side's group units and attacked units (compared through the unit matching instead).
 */
const playersUntagged = scenario =>
  scenario.players?.map(p => {
    let player = p.recording ? { ...p, recording: { ...p.recording, unitTags: undefined } } : p
    if (p.rules) {
      player = {
        ...player,
        rules: {
          groups: p.rules.groups.map(g => ({
            ...g,
            units: undefined,
            orders: g.orders.map(o =>
              o.order.kind === 'attackUnit' ? { ...o, order: { kind: 'attackUnit' } } : o,
            ),
          })),
        },
      }
    }
    return player
  })

/**
 * The differences between scenarios `a` and `b`, as lines naming what differs. Units are matched
 * by owner and type, nearest first, so their indexes may differ; the indexes a unit refers to
 * others by, and the tags a recorded side gives a unit by its index, are compared through that
 * matching.
 */
function compareScenarios(a, b) {
  const diffs = []
  const untagged = { a: playersUntagged(a), b: playersUntagged(b) }
  for (const key of ['formatVersion', 'map', 'gameType', 'gameSubType', 'players', 'camera']) {
    if (key === 'players') {
      if (stable(untagged.a) !== stable(untagged.b)) {
        diffs.push(`${key}: ${stable(untagged.a)} -> ${stable(untagged.b)}`)
      }
    } else if (stable(a[key]) !== stable(b[key])) {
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
  for (const key of ['seed', 'varyLuck', 'vision', 'areas', 'goals', 'reference', 'moments']) {
    if (stable(a[key]) !== stable(b[key])) {
      diffs.push(`${key}: ${stable(a[key])} -> ${stable(b[key])}`)
    }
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
  a.players?.forEach((player, i) => {
    player.rules?.groups.forEach((group, g) => {
      const other = b.players?.[i]?.rules?.groups[g]
      if (!other) return
      const unitsA = group.units.map(ref).sort()
      const unitsB = [...other.units].sort()
      if (stable(unitsA) !== stable(unitsB)) {
        diffs.push(`player ${i}'s group ${group.name}: units ${stable(unitsA)} -> ${stable(unitsB)}`)
      }
      group.orders.forEach((order, o) => {
        const theirs = other.orders[o]?.order
        if (order.order.kind === 'attackUnit' && theirs?.kind === 'attackUnit') {
          if (ref(order.order.target) !== theirs.target) {
            diffs.push(`player ${i}'s group ${group.name}: order ${o} attacks #${ref(order.order.target)} -> #${theirs.target}`)
          }
        }
      })
    })
    const tagsA = player.recording?.unitTags
    const tagsB = b.players?.[i]?.recording?.unitTags
    if (!tagsA || !tagsB) return
    a.units.forEach((ua, at) => {
      const atB = b.units.findIndex(u => u.index === toB.get(ua.index))
      if (atB >= 0 && tagsA[at] !== tagsB[atB]) {
        diffs.push(`${unitLabel(ua)}: player ${i}'s recording tags it ${tagsA[at]} -> ${tagsB[atB]}`)
      }
    })
  })
  return diffs
}

// ---- Files and logs ----

const ownFiles = new Set()

function writeScenario(scenario) {
  fs.mkdirSync(SCENARIO_DIR, { recursive: true })
  const file = path.join(SCENARIO_DIR, `${scenario.id}.json`)
  fs.writeFileSync(file, JSON.stringify(scenario, null, 2))
  ownFiles.add(file)
  // The attempts the app keeps of it, once one is made.
  ownFiles.add(attemptsFileOf(scenario.id))
  return file
}

function attemptsFileOf(id) {
  return path.join(SCENARIO_DIR, 'attempts', `${id}.json`)
}

function readJsonFile(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

/** What the run's games wrote to the game log that fails the log check, and how much they wrote. */
const logScan = { games: 0, bytes: 0, problems: [] }

/**
 * Checks the game log section of game `gameId`, returning its lines that fail the log check and the
 * section itself. Each
 * launch trims the log file to its newest lines and starts its section with a
 * `[SESSION_START] ... game_id=` line, so the section is read as soon as its game ends, before the
 * next launch can trim it.
 */
function checkGameLog(n, gameId) {
  // A game that took another's place may have rolled the log over already.
  const files = [0, 1].map(i => path.join(LOGS_DIR, `game-session${n}.${i}.log`))
  const read = files.map(f => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : ''))
  const which = Math.max(0, read.findIndex(t => t.includes(`game_id=${gameId}`)))
  const file = files[which]
  const text = read[which]
  const marker = text.lastIndexOf(`game_id=${gameId}`)
  logScan.games++
  if (marker < 0) {
    logScan.problems.push(`game ${gameId}: no log section found in ${file}`)
    return { bad: [`no log section found in ${file}`], section: '' }
  }
  const start = text.lastIndexOf('\n', marker) + 1
  const next = text.indexOf('[SESSION_START]', marker)
  const section = text.slice(start, next < 0 ? text.length : text.lastIndexOf('\n', next))
  logScan.bytes += section.length
  const bad = section.split(/\r?\n/).filter(line => BAD_LOG_LINES.test(line))
  for (const line of bad.slice(0, 10)) logScan.problems.push(`log: ${line.slice(0, 240)}`)
  if (bad.length > 10) logScan.problems.push(`log: ... ${bad.length - 10} more in game ${gameId}`)
  return { bad, section }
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
  // Text of other scripts, and a character beyond the Basic Multilingual Plane, comes back as
  // written through the game.
  const copy = { ...fixture, id, name: `zz round trip ${name} ${runId} ${ANY_TEXT}` }
  const file = writeScenario(copy)

  const openAndSettle = async () => {
    game.end()
    await game.start(id)
    return game.waitFor(
      'the scenario to be rebuilt and settled on the setup',
      s => s.settled && s.mode === 'setup' && s.frame !== null && s,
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
    return { detail: `on the setup at frame ${state.frame}` }
  })
  await check(name, '2 settle', async () => checkSettle(state))
  let first
  await check(name, '3a saved = fixture', async () => {
    first = await save()
    const diffs = compareScenarios(fixture, first)
    if (first.name !== copy.name) diffs.push(`name: ${copy.name} -> ${first.name}`)
    if (diffs.length) throw fail(`${diffs.length} differences (fixture -> saved):`, diffs.join('\n'))
    return { detail: `${first.units.length} units` }
  })
  await check(name, '4 setup/run/setup hash', async () => {
    const before = maxSeq(await game.sandbox())
    await game.act('setPaused', { paused: false })
    const kept = await game.waitFor(
      'the setup to be kept as the game runs from it',
      s => s.mode === 'run' && s.positions.find(x => x.seq > before && x.kind === 'kept'),
    )
    await game.waitFor(
      `the game to run ${RUN_FRAMES} frames`,
      s => s.frame >= kept.frame + RUN_FRAMES,
      120000,
    )
    await game.act('backToSetup')
    const back = await game.waitFor(
      'the setup to be put back',
      s => s.mode === 'setup' && s.positions.find(x => x.seq > kept.seq && x.kind === 'putBack'),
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
    if (second.name !== first.name) diffs.push(`name: ${first.name} -> ${second.name}`)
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

/** A right click on the ground at map pixel (`x`, `y`): a move, not queued. */
const moveTo = (x, y) => [0x60, x & 0xff, x >> 8, y & 0xff, y >> 8, 0, 0, 0, 0, 0xe4, 0, 0]
/** An attack-move order to map pixel (`x`, `y`), not queued. */
const attackMoveTo = (x, y) => [0x61, x & 0xff, x >> 8, y & 0xff, y >> 8, 0, 0, 0, 0, 0xe4, 0, 14, 0]
const MUTALISK = 43

/** Opens scenario `id` to play it, resolving with the state once its reference run is followed. */
async function openToPlay(game, id, { reference = true } = {}) {
  game.end()
  await game.start(id, true)
  return game.waitFor(
    'the scenario to open on its start',
    s =>
      s.settled &&
      s.mode === 'opening' &&
      s.session?.shown === null &&
      (!reference || runNote(s, 0, 'reference', 'end')) &&
      s,
    120000,
  )
}

/** Watches the reference run to its end at 8x, resolving with the note of its end. */
async function watchToEnd(game) {
  const before = maxSeq(await game.sandbox())
  await game.act('watch')
  await game.waitFor('Watch to start', s => runNote(s, before, 'reference', 'start'))
  await game.act('setSpeed', { quarters: 32 })
  return game.waitFor(
    'the reference run to reach its end',
    s => runNote(s, before, 'reference', 'end'),
    120000,
    { goOn: true },
  )
}

/**
 * The muta sample played, with a moment added on the reference run's first frame: its reference
 * run followed as it opens, watched twice and in a second launch to the same end, held on the
 * moments it starts on and is sought to; hints turned off and on in an attempt; an attempt tried,
 * its review sought to its end and played through to it, turned to the reference run at a frame
 * between keyframes and rewound; and the same start in a second launch.
 */
async function playCase(game, runId) {
  const sample = readJsonFile(MUTA_SAMPLE)
  const id = randomUUID()
  const firstMoment = { frame: 0, window: 24, caption: 'Before anything moves', marks: [] }
  const moments = [firstMoment, ...(sample.moments ?? [])]
  writeScenario({ ...sample, id, name: `zz round trip play ${runId}`, varyLuck: false, moments })
  if (!sample.reference) throw fail('the muta sample has no reference run')
  const frames = sample.reference.frames
  let opened
  let presimEnd
  let referenceStart
  await check('play', '9a opens', async () => {
    opened = await openToPlay(game, id)
    presimEnd = runNote(opened, 0, 'reference', 'end')
    referenceStart = runNote(opened, 0, 'reference', 'start')
    if (presimEnd.frame !== frames) throw fail(`the reference run ended at ${presimEnd.frame}, not ${frames}`)
    if (!opened.session.referenceMatches) throw fail('the start differs from the reference run\'s')
    return { detail: `start ${referenceStart.state}, reference end ${presimEnd.state} at ${frames}` }
  })
  let watched
  let referenceHashes
  await check('play', '9b watch = followed', async () => {
    watched = await watchToEnd(game)
    referenceHashes = (await game.sandbox()).referenceHashes
    if (watched.state !== presimEnd.state) {
      throw fail('watching ended elsewhere', `followed ${presimEnd.state}\nwatched  ${watched.state}`)
    }
    if (referenceHashes.length !== frames) throw fail(`${referenceHashes.length} frame hashes, not ${frames}`)
    return { detail: `end ${watched.state}` }
  })
  await check('play', '9c watch again', async () => {
    const again = await watchToEnd(game)
    if (again.state !== watched.state) throw fail('watching again ended elsewhere', `${watched.state}\n${again.state}`)
    return { detail: `end ${again.state}` }
  })
  await check('play', '9j watch holds on moments', async () => {
    let before = maxSeq(await game.sandbox())
    await game.act('watch')
    await game.waitFor('Watch to start', s => runNote(s, before, 'reference', 'start'))
    const held = await game.waitFor(
      'Watch to hold on its first frame',
      s => s.mode === 'watch' && s.session?.heldAt === 0 && s,
    )
    await sleep(1000)
    const still = await game.sandbox()
    if (still.frame !== held.frame || still.session.heldAt !== 0 || still.session.runFrame !== 0) {
      throw fail('watching went on past the moment on its first frame', summarize(still))
    }
    const sought = moments.findIndex(x => x.frame > 24)
    before = maxSeq(still)
    await game.act('seek', { frame: moments[sought].frame })
    const atMoment = await game.waitFor(
      'the seek to a moment',
      s => runNote(s, before, 'reference', 'seek') && s,
    )
    if (atMoment.session.heldAt !== sought) {
      throw fail(`sought to moment ${sought}, held at ${atMoment.session.heldAt}`, summarize(atMoment))
    }
    before = maxSeq(atMoment)
    await game.act('seek', { frame: moments[sought].frame + 10 })
    const past = await game.waitFor('the seek past it', s => runNote(s, before, 'reference', 'seek') && s)
    if (past.session.heldAt != null) throw fail(`held at ${past.session.heldAt} between moments`)
    return { detail: `held at frame 0 and at moment ${sought} (frame ${moments[sought].frame})` }
  })
  await check('play', '9k hints change in the attempt', async () => {
    const before = maxSeq(await game.sandbox())
    await game.act('try')
    await game.waitFor('the attempt to start', s => s.mode === 'try' && runNote(s, before, 'attempt', 'start'))
    const hinted = s => s.session?.moments.map(x => x.hinted)
    const all = await game.waitFor('every hint to show', s => hinted(s)?.every(x => x) && s)
    await game.act('setHints', { hints: 'off' })
    await game.waitFor('the hints to go', s => hinted(s)?.every(x => !x))
    await game.act('setHints', { hints: 'fading' })
    await game.waitFor('the hints to come back', s => hinted(s)?.every(x => x))
    await game.act('stop')
    await game.waitFor('Review', s => s.mode === 'review')
    return { detail: `${all.session.moments.length} hints off and on again` }
  })
  let attemptStart
  let attemptEnd
  await check('play', '9d try and stop', async () => {
    const before = maxSeq(await game.sandbox())
    await game.act('try')
    attemptStart = await game.waitFor('the attempt to start', s => s.mode === 'try' && runNote(s, before, 'attempt', 'start'))
    await game.command(MUTALISK, attackMoveTo(3480, 3720))
    await game.waitFor('the attempt to run 90 frames', s => s.session?.runFrame >= 90)
    await game.command(MUTALISK, moveTo(3790, 3500))
    await game.waitFor('the attempt to run 150 frames', s => s.session?.runFrame >= 150)
    await game.act('stop')
    const state = await game.waitFor('Review', s => s.mode === 'review' && runNote(s, before, 'attempt', 'end') && s)
    attemptEnd = runNote(state, before, 'attempt', 'end')
    const kept = state.attempts.at(-1).attempt
    if (kept.frames !== attemptEnd.frame || kept.commands.length < 4 || kept.outcome !== 'stopped') {
      throw fail('the attempt kept differs', JSON.stringify({ ...kept, commands: kept.commands.length }))
    }
    return { detail: `${kept.commands.length} commands, ended at ${attemptEnd.frame}: ${attemptEnd.state}` }
  })
  await check('play', '9e review seeks to the end', async () => {
    let before = maxSeq(await game.sandbox())
    await game.act('seek', { frame: 0 })
    await game.waitFor('the seek to frame 0', s => runNote(s, before, 'attempt', 'seek'))
    before = maxSeq(await game.sandbox())
    await game.act('seek', { frame: attemptEnd.frame })
    const sought = await game.waitFor('the seek to the end', s => runNote(s, before, 'attempt', 'seek'))
    if (sought.frame !== attemptEnd.frame || sought.state !== attemptEnd.state) {
      throw fail('the seek ended elsewhere', `attempt ${attemptEnd.frame} ${attemptEnd.state}\nsought  ${sought.frame} ${sought.state}`)
    }
    return { detail: `frame ${sought.frame}: ${sought.state}` }
  })
  await check('play', '9f review plays to the end', async () => {
    let before = maxSeq(await game.sandbox())
    await game.act('seek', { frame: 0 })
    await game.waitFor('the seek to frame 0', s => runNote(s, before, 'attempt', 'seek'))
    before = maxSeq(await game.sandbox())
    await game.act('setSpeed', { quarters: 32 })
    await game.act('setPaused', { paused: false })
    const end = await game.waitFor('the review to reach the end', s => runNote(s, before, 'attempt', 'end'), 60000)
    if (end.state !== attemptEnd.state) throw fail('the review ended elsewhere', `${attemptEnd.state}\n${end.state}`)
    return { detail: `frame ${end.frame}: ${end.state}` }
  })
  await check('play', '9g flip = reference at N', async () => {
    // Past where watching was left in 9j, so the reference run's goals there come from its
    // earlier passes.
    const n = Math.min(141, attemptEnd.frame - 1, frames - 1)
    let before = maxSeq(await game.sandbox())
    await game.act('seek', { frame: n })
    const sought = await game.waitFor(
      `the seek to frame ${n}`,
      s => runNote(s, before, 'attempt', 'seek') && s.session.referenceGoals && s,
    )
    const compared = sought.session.referenceGoals.map(x => x.value)
    before = maxSeq(sought)
    await game.act('flip')
    const flipped = await game.waitFor('the flip', s => runNote(s, before, 'reference', 'seek'))
    const expected = referenceHashes[n - 1]
    if (flipped.frame !== n || flipped.state !== expected) {
      throw fail('the reference at the flip differs from watching it', `watched frame ${n}: ${expected}\nflipped frame ${flipped.frame}: ${flipped.state}`)
    }
    const state = await game.sandbox()
    if (!state.session.goals.length) throw fail('no goals shown after the flip')
    const shown = state.session.goals.map(x => x.value)
    if (stable(shown) !== stable(compared)) {
      throw fail(
        'the reference run\'s goals compared with the attempt differ from its own',
        `compared ${stable(compared)}\nshown    ${stable(shown)}`,
      )
    }
    return { detail: `frame ${n}: ${flipped.state}, goals ${stable(shown)}` }
  })
  await check('play', '9h rewind = keyframe', async () => {
    const before = maxSeq(await game.sandbox())
    await game.act('try')
    await game.waitFor('the attempt to start', s => s.mode === 'try' && runNote(s, before, 'attempt', 'start'))
    await game.command(MUTALISK, moveTo(3600, 3600))
    await game.waitFor('the attempt to run 200 frames', s => s.session?.runFrame >= 200)
    await game.act('rewind')
    const rewound = await game.waitFor('the rewind', s => runNote(s, before, 'attempt', 'rewind'))
    if (rewound.state !== rewound.keyframe) {
      throw fail('the rewind left another state than the keyframe', `keyframe ${rewound.keyframe}\nrewound  ${rewound.state}`)
    }
    if (rewound.frame > 200 - 120 + 24) throw fail(`rewound only to frame ${rewound.frame}`)
    return { detail: `to frame ${rewound.frame}: ${rewound.state}` }
  })
  await check('play', '9i second launch', async () => {
    const again = await openToPlay(game, id)
    const end = runNote(again, 0, 'reference', 'end')
    const start = runNote(again, 0, 'reference', 'start')
    if (start.state !== referenceStart.state || end.state !== presimEnd.state) {
      throw fail('the second launch plays the reference run otherwise', `first  start ${referenceStart.state} end ${presimEnd.state}\nsecond start ${start.state} end ${end.state}`)
    }
    const before = maxSeq(again)
    await game.act('try')
    const tried = await game.waitFor('the attempt to start', s => runNote(s, before, 'attempt', 'start'))
    if (tried.state !== attemptStart.state) {
      throw fail('the attempt starts otherwise in the second launch', `first  ${attemptStart.state}\nsecond ${tried.state}`)
    }
    return { detail: `reference ${start.state} -> ${end.state}, attempt start ${tried.state}` }
  })
  game.end()
}

/**
 * A reference run recorded in the builder from the muta sample's position: saved with the
 * scenario, watched from the builder to the end it was recorded to, and played back to it again
 * from the saved file in another launch.
 */
async function recordCase(game, runId) {
  const sample = readJsonFile(MUTA_SAMPLE)
  const id = randomUUID()
  const file = writeScenario({
    ...sample,
    id,
    name: `zz round trip record ${runId}`,
    reference: undefined,
    moments: undefined,
  })
  let recorded
  let recordStart
  await check('record', '10a records', async () => {
    game.end()
    await game.start(id)
    const state = await game.waitFor('the setup', s => s.settled && s.mode === 'setup' && s.frame !== null && s, 90000)
    const before = maxSeq(state)
    await game.act('record')
    recordStart = await game.waitFor('the recording to start', s => s.mode === 'run' && runNote(s, before, 'reference', 'record'))
    const from = (await game.sandbox()).frame
    await game.command(MUTALISK, attackMoveTo(3480, 3720))
    await game.waitFor('80 frames', s => s.frame >= from + 80)
    await game.command(MUTALISK, moveTo(3790, 3500))
    await game.waitFor('140 frames', s => s.frame >= from + 140)
    await game.command(MUTALISK, attackMoveTo(3480, 3720))
    await game.waitFor('220 frames', s => s.frame >= from + 220)
    await game.act('backToSetup')
    recorded = await game.waitFor('the recording to end', s => s.mode === 'setup' && runNote(s, before, 'reference', 'recorded'))
    return { detail: `${recorded.frame} frames, start ${recordStart.state}, end ${recorded.state}` }
  })
  await check('record', '10b saves it', async () => {
    const before = maxSeq(await game.sandbox())
    await game.act('save')
    const note = await game.waitFor('the save', s => s.saves.find(x => x.seq > before))
    if (!note.id) throw fail(`the save failed: ${note.error}`)
    const saved = readJsonFile(file)
    const run = saved.reference
    if (!run || run.frames !== recorded.frame || run.commands.length < 6 || run.startHash !== recordStart.state) {
      throw fail('the reference run saved differs', JSON.stringify(run && { ...run, commands: run.commands.length }))
    }
    return { detail: `${run.commands.length} commands over ${run.frames} frames` }
  })
  await check('record', '10c watched from the builder', async () => {
    const before = maxSeq(await game.sandbox())
    await game.act('watch')
    const end = await game.waitFor(
      'the reference run watched to its end',
      s => s.mode === 'watch' && s.runs.filter(x => x.seq > before && x.run === 'reference' && x.event === 'end').length >= 2 && s.runs.filter(x => x.seq > before && x.event === 'end').at(-1),
      120000,
      { goOn: true },
    )
    if (end.state !== recorded.state) throw fail('watching ended elsewhere than the recording', `recorded ${recorded.state}\nwatched  ${end.state}`)
    await backToSetup(game)
    return { detail: `end ${end.state}` }
  })
  await check('record', '10d played back in another launch', async () => {
    const opened = await openToPlay(game, id)
    const end = runNote(opened, 0, 'reference', 'end')
    if (!opened.session.referenceMatches || end.state !== recorded.state) {
      throw fail('the saved reference run plays back otherwise', `matches ${opened.session.referenceMatches}\nrecorded ${recorded.state}\nplayed   ${end.state}`)
    }
    return { detail: `end ${end.state}` }
  })
  game.end()
}

/**
 * The muta sample with no reference run opened on its setup, Mutalisks added beside the others (air
 * units the game pushes apart on their first frames, which a rebuild makes otherwise), and a run
 * recorded from there: Record rebuilds the edited position as a new launch of its save does, so the
 * saved run plays back there.
 */
async function editRecordCase(game, runId) {
  const sample = readJsonFile(MUTA_SAMPLE)
  const id = randomUUID()
  const file = writeScenario({
    ...sample,
    id,
    name: `zz round trip edit record ${runId}`,
    reference: undefined,
    moments: undefined,
  })
  let recorded
  let recordStart
  await check('editrecord', '12a records from an edited position', async () => {
    game.end()
    await game.start(id)
    const state = await game.waitFor('the setup', s => s.settled && s.mode === 'setup' && s.frame !== null && s, 90000)
    await game.act('spawn', { unitType: MUTALISK, player: 0, count: 3, x: 3800, y: 3640 })
    await sleep(500)
    const before = maxSeq(await game.sandbox())
    await game.act('record')
    const rebuilt = await game.waitFor('the edited position to be rebuilt', s => runNote(s, before, 'reference', 'rebuilt'))
    recordStart = await game.waitFor('the recording to start', s => s.mode === 'run' && runNote(s, before, 'reference', 'record'))
    const from = (await game.sandbox()).frame
    await game.command(MUTALISK, attackMoveTo(3480, 3720))
    await game.waitFor('80 frames', s => s.frame >= from + 80)
    await game.command(MUTALISK, moveTo(3790, 3500))
    await game.waitFor('160 frames', s => s.frame >= from + 160)
    await game.act('backToSetup')
    recorded = await game.waitFor('the recording to end', s => s.mode === 'setup' && runNote(s, before, 'reference', 'recorded'))
    return { detail: `opened ${state.frame}, rebuilt ${hashOf(rebuilt.state)}, ${recorded.frame} frames` }
  })
  await check('editrecord', '12b saves it', async () => {
    const before = maxSeq(await game.sandbox())
    await game.act('save')
    const note = await game.waitFor('the save', s => s.saves.find(x => x.seq > before))
    if (!note.id) throw fail(`the save failed: ${note.error}`)
    const saved = readJsonFile(file)
    const mutas = saved.units.filter(x => x.unitType === MUTALISK).length
    const run = saved.reference
    if (!run || run.startHash !== recordStart.state || mutas !== 12 || !run.camera?.length) {
      throw fail('the save differs', JSON.stringify({ mutas, run: run && { ...run, commands: run.commands.length, camera: run.camera?.length } }))
    }
    return { detail: `${mutas} Mutalisks, ${run.commands.length} commands, ${run.camera.length} camera keys` }
  })
  await check('editrecord', '12c played back in another launch', async () => {
    const opened = await openToPlay(game, id)
    const end = runNote(opened, 0, 'reference', 'end')
    if (!opened.session.referenceMatches || end.state !== recorded.state) {
      throw fail('the saved reference run plays back otherwise', `matches ${opened.session.referenceMatches}\nrecorded ${recorded.state}\nplayed   ${end.state}`)
    }
    return { detail: `end ${end.state}` }
  })
  game.end()
}

/**
 * The muta sample opened on its setup and its reference run looked over from the builder, as the
 * example run's page does: a moment added at a frame sought to, captioned and marked there, and the
 * setup put back as it was on the way back to it. The save holds the moment.
 */
async function previewCase(game, runId) {
  const sample = readJsonFile(MUTA_SAMPLE)
  const id = randomUUID()
  const file = writeScenario({ ...sample, id, name: `zz round trip preview ${runId}` })
  const caption = `zz looked over ${ANY_TEXT}`
  const path = [
    { x: 3790, y: 3680 },
    { x: 3600, y: 3640 },
    { x: 3470, y: 3724 },
  ]
  await check('preview', '13a moments edited over the run', async () => {
    game.end()
    await game.start(id)
    await game.waitFor('the setup', s => s.settled && s.mode === 'setup' && s.frame !== null, 90000)
    const before = maxSeq(await game.sandbox())
    await game.act('preview')
    const kept = await game.waitFor(
      'the edited position to be kept',
      s => s.positions.find(x => x.seq > before && x.kind === 'kept'),
    )
    const opened = await game.waitFor(
      'the run to be looked over',
      s => s.mode === 'watch' && s.session?.preview && s.session.runFrame === 0 && s,
      120000,
    )
    const moments = opened.session.moments.length
    await game.act('seek', { frame: 150 })
    await game.waitFor('the run at frame 150', s => s.session?.runFrame === 150)
    await game.act('addMoment', { moment: { frame: 150, window: 48, marks: [] } })
    const added = await game.waitFor(
      'the moment to come into the run',
      s => s.session?.moments.length === moments + 1 && s,
    )
    // Moments come in frame order: the sample's at 96 and 207 stand either side of it.
    const index = sample.moments.filter(x => x.frame <= 150).length
    await game.act('setMomentCaption', { moment: index, caption })
    await game.act('addMark', { moment: index, mark: { kind: 'path', points: path } })
    await sleep(300)
    if (added.mode !== 'watch' || !added.session.preview) {
      throw fail('adding a moment left the run', JSON.stringify(added.session))
    }
    await game.act('backToSetup')
    const back = await game.waitFor(
      'the setup to be put back',
      s => s.mode === 'setup' && s.positions.find(x => x.seq > kept.seq && x.kind === 'putBack'),
    )
    if (back.state !== kept.state || back.frame !== kept.frame) {
      throw fail(
        'the position put back differs from the one kept',
        `kept     frame ${kept.frame}: ${kept.state}\nput back frame ${back.frame}: ${back.state}`,
      )
    }
    return { detail: `${moments} -> ${moments + 1} moments, back at ${hashOf(back.state)}` }
  })
  await check('preview', '13b saves the moment', async () => {
    const before = maxSeq(await game.sandbox())
    await game.act('save')
    const note = await game.waitFor('the save', s => s.saves.find(x => x.seq > before))
    if (!note.id) throw fail(`the save failed: ${note.error}`)
    const saved = readJsonFile(file)
    const moment = saved.moments.find(x => x.frame === 150)
    const want = { frame: 150, window: 48, caption, marks: [{ kind: 'path', points: path }] }
    if (
      saved.moments.length !== sample.moments.length + 1 ||
      JSON.stringify(moment) !== JSON.stringify(want) ||
      saved.reference?.commands.length !== sample.reference.commands.length
    ) {
      throw fail('the save differs', JSON.stringify({ moments: saved.moments.length, moment }))
    }
    return { detail: `${saved.moments.length} moments` }
  })
  game.end()
}

/** A scenario of format 1 opens to be played, converted. */
/**
 * How many frames past the first research or upgrade to finish the `finish` case runs on. The
 * game follows the whole reference run in one frame as it opens, so a longer run would be logged
 * as a long frame on the 32-bit game.
 */
const PAST_FINISH_FRAMES = 24

/**
 * The Terran fixture played, with a reference run of no commands lasting until past the end of
 * the first research or upgrade it has under way: watched to its end, then tried past the frame
 * that finishes on. The game's observer UI keeps records of research outside the state the
 * sandbox puts back, and is told again of research finishing that it has seen finish before.
 */
async function finishCase(game, runId) {
  const fixture = readJsonFile(path.join(FIXTURE_DIR, 'terran.json'))
  const firstFinish = Math.min(
    ...fixture.units.flatMap(u => (u.research ? [u.research.framesLeft] : [])),
  )
  const frames = firstFinish + PAST_FINISH_FRAMES
  const id = randomUUID()
  writeScenario({
    ...fixture,
    id,
    name: `zz round trip finish ${runId}`,
    reference: { seed: fixture.seed, frames, commands: [] },
  })
  await check('finish', '14a watched to its end', async () => {
    await openToPlay(game, id)
    const end = await watchToEnd(game)
    if (end.frame !== frames) throw fail(`the run ended at frame ${end.frame}, not ${frames}`)
    return { detail: `frame ${end.frame}, past research finishing on frame ${firstFinish}` }
  })
  await check('finish', '14b tried past it', async () => {
    const before = maxSeq(await game.sandbox())
    await game.act('try')
    await game.waitFor('the attempt to start', s => runNote(s, before, 'attempt', 'start'))
    // An attempt runs at normal speed.
    const reached = await game.waitFor(
      `the attempt to reach frame ${frames}`,
      s => s.mode === 'try' && s.session?.runFrame >= frames && s,
      (frames / 24) * 1000 + 30000,
    )
    return { detail: `frame ${reached.session.runFrame}` }
  })
  game.end()
}

/** How many frames the long reference run lasts: two minutes of game time. */
const LONG_FRAMES = 2880
/**
 * The state hash the long reference run ends on, the 64-bit and the 32-bit game alike. The run
 * plays the Terran fixture on with no commands, so this changes only when the fixture, or what the
 * game simulates from it, does.
 */
const LONG_END_HASH = '9b2716d73a4344e3'

/**
 * The Terran fixture with a reference run of no commands lasting two minutes, followed through as
 * it opens over many calls of the game loop: it ends on the hash it always has, an attempt tried
 * while it is still being followed starts at once from the start, the follow-through finishes once
 * the attempt is reviewed, Watch asked meanwhile starts after it and ends on the same hash, and the
 * game logs no long frame.
 */
async function longCase(game, runId) {
  const fixture = readJsonFile(path.join(FIXTURE_DIR, 'terran.json'))
  const id = randomUUID()
  writeScenario({
    ...fixture,
    id,
    name: `zz round trip long ${runId}`,
    varyLuck: false,
    reference: { seed: fixture.seed, frames: LONG_FRAMES, commands: [] },
  })
  const longFrames = bad => bad.filter(line => /Long frame/.test(line))
  let start
  let end
  let progressSeen = 0
  await check('long', '16a followed as it opens', async () => {
    game.end()
    await game.start(id, true)
    const opened = await game.waitFor(
      'the scenario to open on its start with its reference run followed',
      s => {
        if (s.session?.following) progressSeen++
        return (
          s.settled &&
          s.mode === 'opening' &&
          s.session?.shown === null &&
          runNote(s, 0, 'reference', 'end') &&
          s
        )
      },
      120000,
    )
    start = runNote(opened, 0, 'reference', 'start')
    end = runNote(opened, 0, 'reference', 'end')
    const bad = longFrames(game.end())
    const problems = []
    if (end.frame !== LONG_FRAMES) problems.push(`the run ended at ${end.frame}, not ${LONG_FRAMES}`)
    if (hashOf(end.state) !== LONG_END_HASH) {
      problems.push(`the run ended on ${hashOf(end.state)}, not ${LONG_END_HASH}`)
    }
    problems.push(...bad.map(line => `log: ${line.slice(0, 240)}`))
    if (problems.length) {
      throw fail(`${problems.length} problems, end ${hashOf(end.state)}:`, problems.join('\n'))
    }
    return {
      detail: `end ${hashOf(end.state)} at ${end.frame}, progress seen ${progressSeen} times`,
    }
  })
  await check('long', '16b tried and watched meanwhile', async () => {
    await game.start(id, true)
    await game.waitFor(
      'the scenario to open',
      s => s.settled && s.mode === 'opening' && s.session && s,
      120000,
    )
    await game.act('try')
    const tried = await game.waitFor('the attempt to start', s =>
      s.mode === 'try' && runNote(s, 0, 'attempt', 'start') && s,
    )
    const problems = []
    const attemptStart = runNote(tried, 0, 'attempt', 'start')
    if (runNote(tried, 0, 'reference', 'end')) {
      problems.push('the reference run was followed to its end before the attempt started')
    }
    if (attemptStart.state !== start.state) {
      problems.push(`the attempt started on ${hashOf(attemptStart.state)}, not ${hashOf(start.state)}`)
    }
    await game.waitFor('the attempt to run 150 frames', s => s.session?.runFrame >= 150)
    await game.act('stop')
    const reviewed = await game.waitFor(
      'Review',
      s => s.mode === 'review' && runNote(s, 0, 'attempt', 'end') && s,
    )
    // The attempt reviewed while the follow-through goes on between its seeks.
    const attemptEnd = runNote(reviewed, 0, 'attempt', 'end')
    let before = maxSeq(reviewed)
    await game.act('seek', { frame: 0 })
    await game.waitFor('the seek to frame 0', s => runNote(s, before, 'attempt', 'seek'))
    before = maxSeq(await game.sandbox())
    await game.act('seek', { frame: attemptEnd.frame })
    const sought = await game.waitFor('the seek to the end', s =>
      runNote(s, before, 'attempt', 'seek'),
    )
    if (sought.frame !== attemptEnd.frame || sought.state !== attemptEnd.state) {
      problems.push(
        `the attempt sought to its end is at ${sought.frame} ${hashOf(sought.state)}, not ` +
          `${attemptEnd.frame} ${hashOf(attemptEnd.state)}`,
      )
    }
    // Asked before the reference run is followed through, Watch waits for it.
    await game.act('watch')
    const watching = await game.waitFor('Watch to start', s => {
      const followed = runNote(s, 0, 'reference', 'end')
      return followed && runNote(s, followed.seq, 'reference', 'start') && s
    }, 120000)
    const followed = runNote(watching, 0, 'reference', 'end')
    if (runNote(reviewed, 0, 'reference', 'end')) {
      problems.push('the reference run was followed to its end before the attempt was reviewed')
    }
    if (followed.state !== end.state) {
      problems.push(
        `followed in Review, the run ended on ${hashOf(followed.state)}, not ${hashOf(end.state)}`,
      )
    }
    await game.act('setSpeed', { quarters: 32 })
    const watchedEnd = await game.waitFor(
      'the reference run to reach its end',
      s => runNote(s, followed.seq, 'reference', 'end'),
      120000,
      { goOn: true },
    )
    if (watchedEnd.state !== end.state) {
      problems.push(`watched, the run ended on ${hashOf(watchedEnd.state)}, not ${hashOf(end.state)}`)
    }
    problems.push(...longFrames(game.end()).map(line => `log: ${line.slice(0, 240)}`))
    // Each stretch goes on from where the one before stopped, so the follow-through runs each frame
    // of the run once.
    const through = game.lastLog.match(/followed the reference run through to frame (\d+) in (\d+) calls of the game loop, (\d+) steps/)
    if (!through) problems.push('the game log has no line for the follow-through')
    else if (Number(through[3]) !== LONG_FRAMES) {
      problems.push(`the follow-through ran ${through[3]} steps for ${LONG_FRAMES} frames`)
    }
    if (problems.length) throw fail(`${problems.length} problems:`, problems.join('\n'))
    return { detail: `attempt start ${hashOf(attemptStart.state)}, end ${hashOf(watchedEnd.state)}` }
  })
}

const REFINERY = 110
/** The units.dat ids of the Refinery, the Extractor and the Assimilator. */
const GAS_BUILDINGS = [REFINERY, 149, 157]
/** A geyser of The Gardens no fixture has a gas building on, by the map pixel it is centered on. */
const FREE_GEYSER = { x: 1120, y: 3680 }

/**
 * The Terran fixture opened on its setup, a Refinery made on a free geyser and the position saved: a
 * gas building the game builds is the geyser it went on, so where the rebuild made the fixture's
 * Refinery and where the new one was made, the save lists one place holding gas, not a geyser
 * under each building as well.
 */
async function gasCase(game, runId) {
  const fixture = readJsonFile(path.join(FIXTURE_DIR, 'terran.json'))
  const id = randomUUID()
  const file = writeScenario({ ...fixture, id, name: `zz round trip gas ${runId}` })
  await check('gas', '15 gas buildings take their geysers', async () => {
    game.end()
    await game.start(id)
    const state = await game.waitFor(
      'the scenario to be rebuilt and settled on the setup',
      s => s.settled && s.mode === 'setup' && s.frame !== null && s,
      90000,
    )
    await game.act('spawn', { unitType: REFINERY, player: 0, count: 1, ...FREE_GEYSER })
    await sleep(500)
    const before = maxSeq(state)
    await game.act('save')
    const note = await game.waitFor('the save to be answered', s =>
      s.saves.find(x => x.seq > before),
    )
    if (!note.id) throw fail(`the save failed: ${note.error}`)
    const saved = readJsonFile(file)
    const places = saved.resources.map(r => `${r.x},${r.y}`)
    const buildings = saved.units.filter(
      u => GAS_BUILDINGS.includes(u.unitType) && u.framesLeft === undefined,
    )
    const problems = []
    if (!buildings.some(u => u.x === FREE_GEYSER.x && u.y === FREE_GEYSER.y)) {
      problems.push(`no Refinery was made at ${FREE_GEYSER.x},${FREE_GEYSER.y}`)
    }
    for (const u of buildings) {
      const listed = places.filter(p => p === `${u.x},${u.y}`).length
      if (listed !== 1) {
        problems.push(`${unitLabel(u)}: its place holds gas ${listed} times`)
      }
    }
    if (problems.length) throw fail(`${problems.length} problems:`, problems.join('\n'))
    return { detail: `${buildings.length} gas buildings, each on its own place` }
  })
  game.end()
}

const FIREBAT = 32
/** How many frames the game runs before it starts from there in the `untouched` case's last check. */
const KEEP_AFTER_FRAMES = 16

/** `value` as JSON with every object's keys in order, to compare values whatever their order. */
const canonical = value =>
  JSON.stringify(value, (k, v) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)))
      : v,
  )

/**
 * The drift fixture opened on its setup and changed for real: its Firebat ordered, its last unit (a
 * Zergling) erased and a Marine placed, then the game run from it and gone back. The save lists
 * every other unit exactly as the fixture does, index included, though the rebuild pushed the stacked air units
 * apart; the players keep what they had explored. Opened again and edited again, the untouched
 * units are still the fixture's. And started from a moment it ran to, the units partway along
 * a patrol are saved going on along it, their way back where it was.
 */
async function untouchedCase(game, runId) {
  const fixture = readJsonFile(path.join(FIXTURE_DIR, 'drift.json'))
  // As a moment cut from a replay has them, which a sandbox capture doesn't read.
  const explored = [[[110, 90, 30], [111, 90, 30]], [[10, 10, 20]]]
  const players = fixture.players.map((p, i) => ({ ...p, explored: explored[i] }))
  const id = randomUUID()
  const file = writeScenario({ ...fixture, players, id, name: `zz round trip untouched ${runId}` })
  const erased = fixture.units.at(-1)
  const firebat = fixture.units.find(u => u.unitType === FIREBAT)
  const untouched = fixture.units.filter(u => u !== erased && u !== firebat)
  const marineAt = [{ x: 3100, y: 3400 }, { x: 3160, y: 3400 }]
  /** What of `saved` isn't as the fixture, for the units the edits left untouched. */
  const notAsRead = saved => {
    const problems = []
    for (const unit of untouched) {
      const same = saved.units.find(u => u.index === unit.index)
      if (canonical(same) !== canonical(unit)) {
        problems.push(`${unitLabel(unit)}: saved as ${canonical(same) ?? 'nothing'}`)
      }
    }
    if (canonical(saved.players.map(p => p.explored)) !== canonical(explored)) {
      problems.push(`explored: ${canonical(saved.players.map(p => p.explored))}`)
    }
    return problems
  }
  // Placed for game player 0, which may be either side: the game shuffles the players.
  const placed = (saved, at) =>
    saved.units.find(
      u =>
        u.unitType === MARINE &&
        Math.abs(u.x - at.x) + Math.abs(u.y - at.y) <= 32 &&
        !untouched.some(x => x.index === u.index),
    )

  let first
  await check('untouched', '22a an edit saves the units it left untouched as read', async () => {
    await openOnSetup(game, id)
    await game.command(FIREBAT, moveTo(2600, 3000))
    await game.act('killInArea', {
      left: erased.x - 4,
      top: erased.y - 4,
      right: erased.x + 4,
      bottom: erased.y + 4,
    })
    await game.act('spawn', { unitType: MARINE, player: 0, count: 1, ...marineAt[0] })
    await sleep(500)
    // Running from the setup and going back changes nothing: the setup is put back.
    const before = maxSeq(await game.sandbox())
    await game.act('setPaused', { paused: false })
    const kept = await game.waitFor('the game to run', s => s.mode === 'run' && s.positions.find(x => x.seq > before && x.kind === 'kept'))
    await game.waitFor('the game to run 120 frames', s => s.frame >= kept.frame + 120, 60000)
    await backToSetup(game)
    first = await saveTo(game, file)
    const problems = notAsRead(first)
    const ordered = first.units.find(u => u.index === firebat.index)
    if (ordered?.unitType !== FIREBAT || ordered.order.kind !== 'move') {
      problems.push(`the Firebat ordered is saved as ${canonical(ordered)}`)
    }
    if (first.units.some(u => u.unitType === erased.unitType && u.owner === erased.owner)) {
      problems.push(`the ${unitLabel(erased)} erased is still saved`)
    }
    const marine = placed(first, marineAt[0])
    if (marine?.index !== fixture.units.length - 1) {
      problems.push(`the Marine placed is saved as ${canonical(marine)}, not last`)
    }
    if (first.units.length !== fixture.units.length) {
      problems.push(`${first.units.length} units saved, not ${fixture.units.length}`)
    }
    if (problems.length) throw fail(`${problems.length} problems:`, problems.join('\n'))
    return { detail: `${untouched.length} units saved as read, the Firebat ordered, one erased, one placed` }
  })
  await check('untouched', '22b another edit and save leaves them as read', async () => {
    await openOnSetup(game, id)
    await game.act('spawn', { unitType: MARINE, player: 0, count: 1, ...marineAt[1] })
    await sleep(500)
    const second = await saveTo(game, file)
    const problems = notAsRead(second)
    const marine = placed(first, marineAt[0])
    const again = second.units.find(u => u.index === marine?.index)
    if (canonical(again) !== canonical(marine)) {
      problems.push(`the Marine placed first is saved as ${canonical(again)}, not ${canonical(marine)}`)
    }
    if (placed(second, marineAt[1])?.index !== fixture.units.length) {
      problems.push(`the second Marine placed isn't saved last`)
    }
    if (problems.length) throw fail(`${problems.length} problems:`, problems.join('\n'))
    return { detail: `${second.units.length} units, ${untouched.length} as the fixture has them` }
  })
  await check('untouched', '22c a patrol moved on keeps its way back', async () => {
    const keptId = randomUUID()
    const keptFile = writeScenario({ ...fixture, id: keptId, name: `zz round trip untouched kept ${runId}` })
    await openOnSetup(game, keptId)
    let before = maxSeq(await game.sandbox())
    await game.act('setPaused', { paused: false })
    const kept = await game.waitFor('the game to run', s => s.mode === 'run' && s.positions.find(x => x.seq > before && x.kind === 'kept'))
    await game.waitFor(`the game to run ${KEEP_AFTER_FRAMES} frames`, s => s.frame >= kept.frame + KEEP_AFTER_FRAMES, 60000)
    before = maxSeq(await game.sandbox())
    await game.act('startFromHere')
    const reached = await game.waitFor('the position reached to be kept', s => s.positions.find(x => x.seq > before && x.kind === 'kept'))
    await game.waitFor('the setup', s => s.mode === 'setup' && s.paused && s.clock === 0)
    const saved = await saveTo(game, keptFile)
    const problems = []
    const patrols = fixture.units.filter(u => u.order.kind === 'patrol')
    for (const unit of patrols) {
      const now = saved.units.find(u => u.index === unit.index)
      const moved = now ? Math.abs(now.x - unit.x) + Math.abs(now.y - unit.y) : 0
      if (canonical(now?.order) !== canonical(unit.order) || moved <= POSITION_TOLERANCE) {
        problems.push(`${unitLabel(unit)}: saved at (${now?.x}, ${now?.y}) with ${canonical(now?.order)}`)
      }
    }
    if (problems.length) throw fail(`${problems.length} problems:`, problems.join('\n'))
    return { detail: `${patrols.length} patrols kept at frame ${reached.frame}, their way back as saved` }
  })
  game.end()
}

async function v1Case(game, runId) {
  const sample = readJsonFile(V1_SAMPLE)
  const id = randomUUID()
  writeScenario({ ...sample, id, name: `zz round trip v1 ${runId}` })
  await check('v1', '11 v1 converts and opens', async () => {
    const opened = await openToPlay(game, id, { reference: false })
    const goals = opened.session.goals
    if (!goals.length) throw fail('the converted scenario has no goals')
    return { detail: `${goals.length} goals: ${goals.map(g => g.kind).join(', ')}` }
  })
  game.end()
}

/**
 * The muta sample opened on its setup, every goal removed and the scenario saved over its file: the
 * file is written without goals, and opens again.
 */
async function noGoalsCase(game, runId) {
  const sample = readJsonFile(MUTA_SAMPLE)
  const id = randomUUID()
  const file = writeScenario({ ...sample, id, name: `zz round trip no goals ${runId}` })
  const openInEdit = async () => {
    game.end()
    await game.start(id)
    return game.waitFor(
      'the scenario to be rebuilt and settled on the setup',
      s => s.settled && s.mode === 'setup' && s.frame !== null && s,
      90000,
    )
  }
  await check('nogoals', '8a saved without goals', async () => {
    const state = await openInEdit()
    const count = (sample.goals?.pass.length ?? 0) + (sample.goals?.fail.length ?? 0)
    for (let i = 0; i < count; i++) {
      await game.act('removeGoal', { goal: 0 })
    }
    const before = maxSeq(state)
    await game.act('save')
    const note = await game.waitFor('the save to be answered', s =>
      s.saves.find(x => x.seq > before),
    )
    if (!note.id) throw fail(`the save failed: ${note.error}`)
    const saved = readJsonFile(file)
    if (saved.goals !== undefined) {
      throw fail('the file still has goals', JSON.stringify(saved.goals).slice(0, 300))
    }
    return { detail: `${saved.units.length} units, no goals` }
  })
  await check('nogoals', '8b reopens', async () => {
    const state = await openInEdit()
    return { detail: `on the setup at frame ${state.frame}` }
  })
  game.end()
}

/** Game commands the goal cases give: Stop, and a Siege Tank's Unsiege, each not queued. */
const STOP = [0x1a, 0]
const UNSIEGE = [0x25, 0]
/** How long an attempt in the goal cases is to last, in frames: 14 seconds of game time. */
const GOAL_FRAMES = 333

/**
 * The goal cases: a fixture played with one pass goal, to last, whose attempts pass once it is
 * reached with none of the person's units lost, of any type or of the types a fail goal names.
 * While an attempt runs, units of those types change type, hatch or morph, and a worker goes into
 * a gas building: none of that is a unit lost. `zgoals` also gives an order on the scenario's
 * start, which no attempt is to start with: attempt 1 and the next end on the same frame with
 * equal hashes.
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
  const goals = {
    pass: [{ kind: 'survive', untilFrame: GOAL_FRAMES }],
    fail: spec.lost.map(unitType => ({
      kind: 'loseMoreThan',
      count: 0,
      ...(unitType !== undefined ? { unitType } : {}),
    })),
  }
  const players = fixture.players.map(p =>
    p.kind === 'you' && spec.tech ? { ...p, tech: [...new Set([...p.tech, ...spec.tech])] } : p,
  )
  writeScenario({ ...fixture, id, name: `zz round trip ${name} ${runId}`, players, units, goals })

  let state
  await check(name, '7a opens to play', async () => {
    state = await openToPlay(game, id, { reference: false })
    return { detail: `opening at frame ${state.frame}` }
  })
  const tryOnce = async (label, first) => {
    const before = maxSeq(await game.sandbox())
    if (spec.onCard && first) {
      // Given on the start, before the first attempt.
      await game.command(spec.onCard.unitType, spec.onCard.command)
      await sleep(500)
    }
    await game.act('try')
    const began = await game.waitFor(`${label} to start`, s => runNote(s, before, 'attempt', 'start'))
    if (spec.inRep) await game.command(spec.inRep.unitType, spec.inRep.command)
    const ended = await game.waitFor(
      `${label} to end`,
      s => runNote(s, began.seq, 'attempt', 'end'),
      60000,
    )
    const kept = (await game.sandbox()).attempts.find(x => x.seq > began.seq).attempt
    return { began, ended, kept }
  }
  const describeEnd = ({ ended, kept }) =>
    `${kept.outcome} at frame ${ended.frame}: ${kept.events.map(e => `${e.kind}@${e.frame}`).join(', ') || 'no events'}`
  let first
  await check(name, '7b passes once it lasted', async () => {
    first = await tryOnce('attempt 1', true)
    const lost = first.kept.events.filter(e => e.kind === 'loss' || e.kind === 'tripped')
    if (first.kept.outcome !== 'passed' || lost.length || first.ended.frame < GOAL_FRAMES) {
      throw fail('the attempt did not pass once it lasted with nothing lost', describeEnd(first))
    }
    return { detail: describeEnd(first) }
  })
  if (spec.onCard) {
    await check(name, '7c start order left out', async () => {
      const second = await tryOnce('attempt 2', false)
      if (
        second.began.state !== first.began.state ||
        second.ended.frame !== first.ended.frame ||
        second.ended.state !== first.ended.state
      ) {
        throw fail(
          'the next attempt did not play out as attempt 1 did',
          `attempt 1: start ${first.began.state}, end at ${first.ended.frame} ${first.ended.state}\n` +
            `attempt 2: start ${second.began.state}, end at ${second.ended.frame} ${second.ended.state}`,
        )
      }
      return { detail: `both end at frame ${second.ended.frame}, hash ${second.ended.state}` }
    })
  }
  game.end()
}

// ---- Main ----

// ---- Recorded opponents ----

const ZERGLING = 37
const SCV = 7
const MARINE = 0
/** The game player ids the Terran person and the Zerg computer play as. */
const PERSON = 0
const ZERG = 1
/**
 * Where the six Zerglings stand, at the west edge of the Terran main, out of reach of the
 * Terran base: they stay idle until sent.
 */
const LING_SPOTS = [
  [2520, 3396],
  [2544, 3396],
  [2568, 3396],
  [2520, 3420],
  [2544, 3420],
  [2568, 3420],
]
/** The Terran mineral line, where the Zerglings are sent. */
const MINERAL_LINE = { x: 3290, y: 3790 }
/** A box over the Terran mineral line's SCVs (and the units by them), the minerals left out. */
const MINERAL_LINE_BOX = { left: 2990, top: 3738, right: 3500, bottom: 3840 }
/** An area round the Terran Command Center, for a recording's end to attack-move to. */
const BASE_AREA = { name: 'Terran main', left: 3200, top: 3600, right: 3400, bottom: 3720 }

const bytesOf = command => Buffer.from(command).toString('base64')
const tagBytes = tag => [tag & 0xff, (tag >> 8) & 0xff, (tag >> 16) & 0xff, (tag >>> 24) & 0xff]
/** A selection of the units tagged `tags`, in the game's extended form. */
const selectTags = tags => [0x63, tags.length, ...tags.flatMap(tagBytes)]
/** A right click on the unit tagged `tag` standing at map pixel (`x`, `y`). */
const rightClickOn = (x, y, tag) => [
  0x60,
  x & 0xff,
  x >> 8,
  y & 0xff,
  y >> 8,
  ...tagBytes(tag),
  0xe4,
  0,
  0,
]

/**
 * The muta sample's Terran base played by the person, with four of its Marines, and six Zerglings
 * in its main for the computer: a Zerg rush on a Terran mineral line. A pass goal to last 45
 * seconds lets it be tried.
 */
function lingDefense(id, name) {
  const muta = readJsonFile(MUTA_SAMPLE)
  const [zerg, terran] = muta.players
  const players = [
    { ...terran, kind: 'you', aiOff: false },
    { ...zerg, kind: 'computer', aiOff: true, controlledBy: 'holdStill' },
  ]
  delete players[0].controlledBy
  const terranUnits = muta.units
    .filter(u => u.owner === 1)
    .filter(u => u.unitType !== MARINE || u.index < 4)
    .map(u => ({ ...u, owner: PERSON }))
  const lings = LING_SPOTS.map(([x, y]) => ({
    index: 0,
    unitType: ZERGLING,
    owner: ZERG,
    x,
    y,
    hitPoints: 35,
    shields: 0,
    energy: 0,
    order: { kind: 'none' },
  }))
  const units = [...terranUnits, ...lings].map((u, index) => ({ ...u, index }))
  return {
    ...muta,
    // The sample's levels measure its own goals, not these.
    levels: undefined,
    id,
    name,
    description: 'Six Zerglings rush a Terran mineral line.',
    players,
    units,
    camera: { x: 3290, y: 3600 },
    areas: [BASE_AREA],
    goals: {
      pass: [{ kind: 'survive', untilFrame: 1080 }],
      fail: [{ kind: 'loseMoreThan', unitType: SCV, count: 6, label: 'SCVs' }],
    },
    reference: undefined,
    moments: undefined,
  }
}

/** `scenario` with its Zerg side recorded as given, the units named tagged 5000 + their index. */
function withZergRecording(scenario, { frames, orders, then }) {
  const tagOf = u => 5000 + u.index
  const lings = scenario.units.filter(u => u.unitType === ZERGLING)
  const named = u => [tagOf(u), u.owner, u.unitType, u.x, u.y]
  const commands = [
    { frame: 0, bytes: bytesOf(selectTags(lings.map(tagOf))), units: lings.map(named) },
    ...orders(tagOf, named),
  ]
  const players = scenario.players.map((p, i) =>
    i === ZERG
      ? {
          ...p,
          controlledBy: 'recorded',
          recording: {
            frames,
            unitTags: scenario.units.map(tagOf),
            selection: lings.map(tagOf),
            commands,
            then,
          },
        }
      : p,
  )
  return { ...scenario, players }
}

/** Opens scenario `id` on its setup, resolving with the state once it is settled there. */
async function openOnSetup(game, id) {
  game.end()
  await game.start(id)
  return game.waitFor('the setup', s => s.settled && s.mode === 'setup' && s.frame !== null && s, 90000)
}

/** Saves the game over its file, resolving with what was saved. */
async function saveTo(game, file) {
  const before = maxSeq(await game.sandbox())
  await game.act('save')
  const note = await game.waitFor('the save', s => s.saves.find(x => x.seq > before))
  if (!note.id) throw fail(`the save failed: ${note.error}`)
  return readJsonFile(file)
}

/**
 * Tries the scenario, from the builder or in a game opened to play it, until frame `frames` of
 * the attempt, stops it and seeks its review to that frame: resolves with the hash there and what
 * the attempt's playback of its opponents did.
 */
async function tryTo(game, frames) {
  let before = maxSeq(await game.sandbox())
  await game.act('try')
  await game.waitFor('the attempt to start', s => s.mode === 'try' && runNote(s, before, 'attempt', 'start'))
  const ran = await game.waitFor(
    `the attempt to run ${frames} frames`,
    s => (s.session?.runFrame >= frames + 10 || s.mode === 'review') && s,
    120000,
  )
  if (ran.mode === 'review') {
    const end = runNote(ran, before, 'attempt', 'end')
    throw fail(`the attempt ended at frame ${end?.frame}, before frame ${frames}`, stable(ran.attempts.at(-1)?.attempt?.outcome))
  }
  await game.act('stop')
  const reviewed = await game.waitFor(
    'Review',
    s => s.mode === 'review' && runNote(s, before, 'attempt', 'end') && s,
  )
  const playback = runNote(reviewed, before, 'attempt', 'playback')?.playback ?? null
  const rules = runNote(reviewed, before, 'attempt', 'rules')?.rules ?? null
  before = maxSeq(reviewed)
  await game.act('seek', { frame: frames })
  const sought = await game.waitFor(`the seek to frame ${frames}`, s => runNote(s, before, 'attempt', 'seek'))
  return { state: sought.state, playback, rules }
}

/** Goes back to the setup, from the game run from it or a session opened from it. */
async function backToSetup(game) {
  await game.act('backToSetup')
  await game.waitFor('the setup', s => s.mode === 'setup')
}

/**
 * Records a take in the builder: `give` gives the take's commands, and the take ends once frame
 * `frames` of it is reached. Resolves with the note of its end: `recorded` when it became the
 * reference run, `recordedSides` when it gave orders to computer players' sides alone.
 */
async function take(game, frames, give) {
  const before = maxSeq(await game.sandbox())
  await game.act('record')
  await game.waitFor('the take to start', s => s.mode === 'run' && runNote(s, before, 'reference', 'record'))
  const from = (await game.sandbox()).frame
  await give(async at => game.waitFor(`frame ${at} of the take`, s => s.frame >= from + at, 60000))
  await game.waitFor(`frame ${frames} of the take`, s => s.frame >= from + frames, 60000)
  await game.act('backToSetup')
  const ended = await game.waitFor(
    'the take to end',
    s =>
      s.mode === 'setup' &&
      (runNote(s, before, 'reference', 'recorded') ?? runNote(s, before, 'reference', 'recordedSides')) &&
      s,
  )
  return {
    end: runNote(ended, before, 'reference', 'recorded') ?? runNote(ended, before, 'reference', 'recordedSides'),
    playback: runNote(ended, before, 'reference', 'playback')?.playback ?? null,
  }
}

/**
 * The one clock: a game opens held still on its setup at 0:00, runs from it, and Restart goes back
 * to it running or paused as it was, dropping what was changed since. The Terran base with the six
 * Zerglings of the `layered` case, the Zerg side's units ordered as the game runs; what was changed
 * after 0:00 stays out of a save of the start, and is the setup once the game starts from there.
 */
async function clockCase(game, runId) {
  const id = randomUUID()
  const file = writeScenario(lingDefense(id, `zz round trip clock ${runId}`))
  const marines = scenario => scenario.units.filter(u => u.unitType === MARINE).length
  const zerglings = scenario => scenario.units.filter(u => u.unitType === ZERGLING)
  /** Runs the game until its clock is past `frames`, paused there. */
  const runTo = async frames => {
    await game.act('setPaused', { paused: false })
    await game.waitFor(`the clock to pass ${frames}`, s => s.mode === 'run' && s.clock >= frames)
    await game.act('setPaused', { paused: true })
    return game.waitFor('the game to pause', s => s.paused && s)
  }
  let setup
  let start
  await check('clock', '24a opens paused at 0:00', async () => {
    const opened = await openOnSetup(game, id)
    await sleep(1000)
    const later = await game.sandbox()
    for (const s of [opened, later]) {
      if (!s.paused || s.clock !== 0 || s.edited) throw fail('not held at 0:00', summarize(s))
    }
    if (later.frame !== opened.frame) throw fail(`frame ${opened.frame} ran on to ${later.frame}`)
    setup = await saveTo(game, file)
    return { detail: `held at frame ${opened.frame}` }
  })
  await check('clock', '24b restart while running runs on from 0:00', async () => {
    const before = maxSeq(await game.sandbox())
    await game.act('setPaused', { paused: false })
    start = await game.waitFor('the setup to be kept', s => s.mode === 'run' && s.positions.find(x => x.seq > before && x.kind === 'kept'))
    await game.waitFor('the clock to run', s => s.clock >= 120)
    await game.act('restart')
    const back = await game.waitFor('the setup to be put back', s => s.positions.find(x => x.seq > start.seq && x.kind === 'putBack'))
    const again = await game.waitFor('the game to run again', s => s.mode === 'run' && s.positions.some(x => x.seq > back.seq && x.kind === 'kept') && s)
    if (back.state !== start.state) throw fail('the setup put back differs', `${start.state}\n${back.state}`)
    if (again.paused || again.clock >= 120) throw fail('it did not run on from 0:00', summarize(again))
    await game.waitFor('the clock to run on', s => !s.paused && s.clock >= again.clock + 48)
    return { detail: `restarted at the setup's hash ${hashOf(back.state)}, running at ${again.clock}` }
  })
  let moment
  await check('clock', '24c changes made paused after 0:00 are of that moment', async () => {
    const paused = await runTo(150)
    if (paused.edited) throw fail('changed before anything was')
    await game.act('spawn', { unitType: MARINE, player: PERSON, count: 1, x: 3000, y: 3500 })
    await game.act('setUpgrade', { player: PERSON, upgrade: 0, level: 2 })
    await sleep(1000)
    moment = await game.sandbox()
    if (moment.frame !== paused.frame || !moment.paused) throw fail('the world ran on', summarize(moment))
    if (!moment.edited) throw fail('the changes were not noticed')
    return { detail: `placed and upgraded at ${moment.clock}, held at frame ${moment.frame}` }
  })
  await check('clock', '24d the start saved after 0:00 is the setup', async () => {
    const before = maxSeq(await game.sandbox())
    await game.act('save', { start: true })
    const note = await game.waitFor('the save', s => s.saves.find(x => x.seq > before))
    if (!note.id) throw fail(`the save failed: ${note.error}`)
    const diffs = compareScenarios(setup, readJsonFile(file))
    if (diffs.length) throw fail(`${diffs.length} differences (setup -> start saved):`, diffs.join('\n'))
    const now = await game.sandbox()
    if (now.mode !== 'run' || now.clock !== moment.clock || !now.paused || !now.edited) {
      throw fail('the game did not stay where it was', summarize(now))
    }
    return { detail: `${setup.units.length} units, the game still at ${now.clock}` }
  })
  await check('clock', '24e restart while paused lands paused at 0:00 without the changes', async () => {
    const before = maxSeq(await game.sandbox())
    await game.act('restart')
    const back = await game.waitFor('the setup to be put back', s => s.mode === 'setup' && s.positions.find(x => x.seq > before && x.kind === 'putBack'))
    await sleep(500)
    const now = await game.sandbox()
    if (back.state !== start.state) throw fail('the setup put back differs', `${start.state}\n${back.state}`)
    if (now.mode !== 'setup' || !now.paused || now.clock !== 0 || now.edited) throw fail('not held at 0:00', summarize(now))
    const diffs = compareScenarios(setup, await saveTo(game, file))
    if (diffs.length) throw fail(`${diffs.length} differences (setup -> setup after):`, diffs.join('\n'))
    return { detail: `hash ${hashOf(back.state)}, saved as before` }
  })
  await check('clock', "24f the other side's units take orders as the game runs", async () => {
    await game.act('setPaused', { paused: false })
    await game.waitFor('the clock to run', s => s.mode === 'run' && s.clock >= 24)
    await game.act('actAs', { player: ZERG })
    await game.command(ZERGLING, moveTo(2900, 3480))
    await game.waitFor('the clock to run on', s => s.clock >= 200)
    await game.act('setPaused', { paused: true })
    await game.waitFor('the game to pause', s => s.paused)
    await game.act('spawn', { unitType: MARINE, player: PERSON, count: 1, x: 3000, y: 3500 })
    await sleep(500)
    return { detail: 'ordered as the Zerg side' }
  })
  await check('clock', '24g starting from here makes the moment the setup', async () => {
    const reached = await game.sandbox()
    await game.act('startFromHere')
    const now = await game.waitFor('0:00', s => s.mode === 'setup' && s.paused && s)
    if (now.clock !== 0 || now.edited || now.frame !== reached.frame) throw fail('not the moment at 0:00', summarize(now))
    const saved = await saveTo(game, file)
    if (marines(saved) !== marines(setup) + 1) {
      throw fail(`${marines(saved)} Marines saved, not one more than ${marines(setup)}`)
    }
    const was = zerglings(setup)
    const moved = zerglings(saved).filter(u => was.every(x => Math.abs(x.x - u.x) + Math.abs(x.y - u.y) > 100))
    if (moved.length !== was.length) throw fail(`${moved.length} of ${was.length} Zerglings moved`)
    return { detail: `${saved.units.length} units, the Marine placed and ${moved.length} Zerglings moved` }
  })
  game.end()
}

const ZEALOT = 65
const DRAGOON = 66

/**
 * Rings of buildings on open ground of The Gardens, by the top left tile of each: every gap of the
 * Armories is too tight for each of the units sent at them, the Supply Depots let only the Zergling
 * out, and the Engineering Bays all three. Each unit is sent at the gap after building `after` of
 * the bottom wall, or of a side wall.
 */
const WALL_RINGS = [
  {
    name: 'Armories',
    unitType: 123,
    size: [3, 2],
    count: 4,
    at: [20, 16],
    out: [],
    sent: [
      { unitType: ZERGLING, wall: 'bottom', after: 1 },
      { unitType: ZEALOT, wall: 'bottom', after: 2 },
      { unitType: DRAGOON, wall: 'bottom', after: 3 },
    ],
  },
  {
    name: 'Supply Depots',
    unitType: 109,
    size: [3, 2],
    count: 4,
    at: [34, 16],
    out: [ZERGLING],
    sent: [
      { unitType: ZERGLING, wall: 'bottom', after: 1 },
      { unitType: ZEALOT, wall: 'bottom', after: 2 },
      { unitType: DRAGOON, wall: 'bottom', after: 3 },
    ],
  },
  {
    name: 'Engineering Bays',
    unitType: 122,
    size: [4, 3],
    count: 3,
    at: [90, 17],
    out: [ZERGLING, ZEALOT, DRAGOON],
    sent: [
      { unitType: ZERGLING, wall: 'left', after: 1 },
      { unitType: ZEALOT, wall: 'right', after: 1 },
      { unitType: DRAGOON, wall: 'left', after: 2 },
    ],
  },
]

/** The buildings of a ring, the box they fill, and its units with where each is sent. */
function wallRing({ unitType, size: [width, height], count, at: [left, top], sent }) {
  const buildings = []
  for (let row = 0; row < count; row++) {
    for (let column = 0; column < count; column++) {
      if (row > 0 && row < count - 1 && column > 0 && column < count - 1) continue
      const x = (left + column * width) * 32 + width * 16
      const y = (top + row * height) * 32 + height * 16
      buildings.push({ unitType, x, y })
    }
  }
  const boxAt = by => ({
    left: (left + by * width) * 32,
    top: (top + by * height) * 32,
    right: (left + (count - by) * width) * 32,
    bottom: (top + (count - by) * height) * 32,
  })
  const [box, inside] = [boxAt(0), boxAt(1)]
  const within = (value, low, high) => Math.min(Math.max(value, low + 24), high - 24)
  const units = sent.map(({ unitType: kind, wall, after }) => {
    const x = (left + after * width) * 32
    const y = (top + after * height) * 32
    const middle = { x: (inside.left + inside.right) / 2, y: (inside.top + inside.bottom) / 2 }
    const [from, to] =
      wall === 'bottom'
        ? [
            { x: within(x, inside.left, inside.right), y: middle.y },
            { x, y: box.bottom + 72 },
          ]
        : [
            { x: middle.x + (wall === 'left' ? -40 : 40), y: within(y, inside.top, inside.bottom) },
            { x: wall === 'left' ? box.left - 72 : box.right + 72, y },
          ]
    return { unitType: kind, ...from, order: { kind: 'move', ...to } }
  })
  return { buildings, box, units }
}

/** Whether map pixel (`x`, `y`) is within `margin` of `box`. */
const isNear = (box, x, y, margin) =>
  x > box.left - margin && x < box.right + margin && y > box.top - margin && y < box.bottom + margin

/**
 * The check of walls against the game itself: rings of buildings whose gaps let out no unit, the
 * Zergling alone and every unit, with one of each kind inside sent straight at a gap. The units the
 * check says some gap of a ring lets through are the ones that get out of it.
 */
async function wallsCase(game, runId) {
  const id = randomUUID()
  const rings = WALL_RINGS.map(ring => ({ ...ring, ...wallRing(ring) }))
  const units = rings
    .flatMap(ring => [...ring.buildings, ...ring.units])
    .map((unit, index) => ({
      index,
      owner: PERSON,
      hitPoints: 20,
      shields: 0,
      energy: 0,
      order: { kind: 'none' },
      ...unit,
    }))
  const base = readJsonFile(path.join(FIXTURE_DIR, 'drift.json'))
  writeScenario({ ...base, id, name: `zz round trip walls ${runId}`, description: '', units })
  const names = kinds => kinds.map(x => ({ [ZERGLING]: 'Zergling', [ZEALOT]: 'Zealot', [DRAGOON]: 'Dragoon' })[x]).join(', ') || 'none'
  const kinds = [ZERGLING, ZEALOT, DRAGOON]
  /** Which of the three kinds the check says get out of each ring. */
  const leaks = walls =>
    rings.map(({ box }) => {
      const gaps = walls.gaps.filter(({ from, to }) => isNear(box, (from[0] + to[0]) / 2, (from[1] + to[1]) / 2, 0))
      return { gaps: gaps.length, out: kinds.filter(kind => gaps.some(x => x.fits.includes(kind))) }
    })
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)

  await check('walls', '25a says what each wall lets through', async () => {
    const opened = await openOnSetup(game, id)
    if (opened.walls !== null) throw fail('the walls are checked before that is asked for')
    await game.act('checkWalls', { on: true })
    const { walls } = await game.waitFor('the gaps', s => s.walls?.gaps.length && s)
    for (const [index, leak] of leaks(walls).entries()) {
      const { name, buildings, out } = rings[index]
      if (leak.gaps < buildings.length) throw fail(`${name}: ${leak.gaps} gaps found between ${buildings.length} buildings`)
      if (!same(leak.out, out)) throw fail(`${name}: said to let out ${names(leak.out)}, not ${names(out)}`)
    }
    return { detail: rings.map(x => `${x.name}: ${names(x.out)}`).join('; ') }
  })
  await check('walls', '25b the units that get out are those', async () => {
    await game.act('setPaused', { paused: false })
    const { walls } = await game.waitFor('the units to have gone', s => s.clock >= 200 && s.walls && s)
    for (const { name, box, out } of rings) {
      // Each unit was sent 72 pixels past its ring.
      const near = walls.units.filter(x => isNear(box, x.x, x.y, 100) && kinds.includes(x.unitType))
      if (near.length !== kinds.length) throw fail(`${name}: ${near.length} units by it, not ${kinds.length}`)
      const got = kinds.filter(kind => near.some(x => x.unitType === kind && !isNear(box, x.x, x.y, 0)))
      if (!same(got, out)) throw fail(`${name}: ${names(got)} got out, not ${names(out)}`)
    }
    return { detail: `${walls.units.length} units on the map after 200 frames` }
  })
  await check('walls', '25c follows the buildings', async () => {
    // Without the building in the corner of the ring, the two beside it stand corner to corner,
    // which lets nothing by either and is one gap rather than two.
    const [{ buildings }] = rings
    const [{ x, y }] = buildings
    const armories = async () => leaks((await game.sandbox()).walls)[0]
    const before = await armories()
    await game.act('killInArea', { left: x - 4, top: y - 4, right: x + 4, bottom: y + 4 })
    await game.waitFor('the gaps to change', s => s.walls && leaks(s.walls)[0].gaps === before.gaps - 1)
    const without = await armories()
    if (without.out.length) throw fail(`said to let out ${names(without.out)} with its corner gone`)
    await game.act('backToSetup')
    await game.waitFor('the ring to be whole again', s => s.mode === 'setup' && s.walls && same(leaks(s.walls)[0], before))
    await game.act('checkWalls', { on: false })
    await game.waitFor('the check to be off', s => s.walls === null)
    return { detail: `${before.gaps} gaps, ${without.gaps} without a corner` }
  })
  game.end()
}

/**
 * Layered recording: the Zerglings recorded first by the author acting as the Zerg side, then a
 * take of the person's side alone, in which the Zerglings play their recording back; the reference
 * run keeps them and watches back the same, and attempts at it play the Zerglings back the same,
 * twice in the builder and in another launch.
 */
async function layeredCase(game, runId) {
  const id = randomUUID()
  const file = writeScenario(lingDefense(id, `zz round trip layered ${runId}`))
  let lingsTaken
  await check('layered', '17a the Zerg side recorded', async () => {
    await openOnSetup(game, id)
    const { end } = await take(game, 240, async at => {
      await game.act('actAs', { player: ZERG })
      await game.command(ZERGLING, attackMoveTo(MINERAL_LINE.x, MINERAL_LINE.y))
      await at(60)
      await game.command(ZERGLING, moveTo(2900, 3480))
      await at(100)
      await game.command(ZERGLING, attackMoveTo(MINERAL_LINE.x, MINERAL_LINE.y))
    })
    if (end.event !== 'recordedSides') throw fail(`the take ended as ${end.event}, not recordedSides`)
    const after = await game.sandbox()
    if (after.actingAs !== null) {
      throw fail(`the take ended with the person still acting as player ${after.actingAs}`)
    }
    const saved = await saveTo(game, file)
    const zerg = saved.players[ZERG]
    const recording = zerg.recording
    if (zerg.controlledBy !== 'recorded' || !recording || recording.commands.length < 6 || saved.reference) {
      throw fail('the save differs', JSON.stringify({ ...zerg, recording: recording && { ...recording, commands: recording.commands.length, unitTags: recording.unitTags.length } }))
    }
    lingsTaken = recording
    return { detail: `${recording.commands.length} commands over ${recording.frames} frames, no reference run` }
  })
  let recorded
  let referenceSaved
  await check('layered', '17b the person recorded against them', async () => {
    await game.act('setRecordingEnd', { player: ZERG, then: { kind: 'hunt' } })
    const { end, playback } = await take(game, 360, async at => {
      await at(20)
      await game.command(MARINE, attackMoveTo(3300, 3760))
    })
    if (end.event !== 'recorded') throw fail(`the take ended as ${end.event}, not recorded`)
    if (!playback || playback.played < lingsTaken.commands.length) {
      throw fail('the Zerglings were not played back in the take', JSON.stringify(playback))
    }
    recorded = end
    const saved = await saveTo(game, file)
    referenceSaved = saved.reference
    const zerg = saved.players[ZERG]
    const players = new Set(referenceSaved?.commands.map(x => x.player))
    if (!referenceSaved || !players.has(ZERG) || !players.has(PERSON) || !referenceSaved.opponentsHash) {
      throw fail('the reference run saved differs', JSON.stringify(referenceSaved && { ...referenceSaved, commands: referenceSaved.commands.length, camera: undefined, players: [...players] }))
    }
    if (zerg.recording?.then?.kind !== 'hunt' || stable(zerg.recording.commands) !== stable(lingsTaken.commands)) {
      throw fail("the Zerg side's recording changed", stable(zerg.recording?.then))
    }
    return {
      detail: `${referenceSaved.commands.length} commands, ${referenceSaved.commands.filter(x => x.player === ZERG).length} of them the Zerglings', playback ${stable(playback)}, end ${end.state}`,
    }
  })
  await check('layered', '17c watched twice the same', async () => {
    // Each Watch from the builder opens a session that follows the run through first, then
    // watches it: two ends noted.
    const ends = []
    for (let i = 0; i < 2; i++) {
      const before = maxSeq(await game.sandbox())
      await game.act('watch')
      const end = await game.waitFor(
        'the reference run watched to its end',
        s => s.mode === 'watch' && s.runs.filter(x => x.seq > before && x.run === 'reference' && x.event === 'end').length >= 2 && s.runs.filter(x => x.seq > before && x.event === 'end').at(-1),
        120000,
        { goOn: true },
      )
      ends.push(end.state)
      await backToSetup(game)
    }
    if (ends.some(x => x !== recorded.state)) throw fail('watching ended elsewhere than the take', `take    ${recorded.state}\nwatched ${ends.join(', ')}`)
    return { detail: `end ${ends[0]} twice` }
  })
  let tried
  await check('layered', '17d tried twice the same', async () => {
    const first = await tryTo(game, 300)
    await backToSetup(game)
    const second = await tryTo(game, 300)
    await backToSetup(game)
    if (first.state !== second.state) throw fail('the attempts differ at frame 300', `${first.state}\n${second.state}`)
    if (!first.playback?.played) throw fail('the attempt played nothing back', stable(first.playback))
    tried = first
    return { detail: `frame 300: ${first.state}, playback ${stable(first.playback)}` }
  })
  await check('layered', '17e the same in another launch', async () => {
    const opened = await openToPlay(game, id)
    const end = runNote(opened, 0, 'reference', 'end')
    if (!opened.session.referenceMatches || end.state !== recorded.state) {
      throw fail('the saved reference run plays back otherwise', `matches ${opened.session.referenceMatches}\nrecorded ${recorded.state}\nplayed   ${end.state}`)
    }
    const again = await tryTo(game, 300)
    if (again.state !== tried.state) throw fail('the attempt differs at frame 300 in this launch', `builder ${tried.state}\nlaunch  ${again.state}`)
    return { detail: `reference end ${end.state}, attempt ${again.state}` }
  })
  game.end()
}

/**
 * What a recorded side does where its orders no longer fit: an order at an SCV gone made an
 * attack-move to where it was, and idle Zerglings sent on once their recording has ended, by
 * hunting or to an area, the same in another launch.
 */
async function fallbackCase(game, runId) {
  const base = lingDefense(randomUUID(), '')
  const target = base.units.find(u => u.unitType === SCV)
  const atScv = withZergRecording(base, {
    frames: 48,
    orders: (tagOf, named) => [
      { frame: 2, bytes: bytesOf(rightClickOn(target.x, target.y, tagOf(target))), units: [named(target)] },
    ],
    then: { kind: 'stay' },
  })
  const atId = randomUUID()
  writeScenario({ ...atScv, id: atId, name: `zz round trip fallback target ${runId}` })
  await check('fallback', '18a an order at a unit gone attack-moves', async () => {
    await openOnSetup(game, atId)
    const there = await tryTo(game, 60)
    await backToSetup(game)
    if (there.playback?.converted !== 0) throw fail('an order at an SCV there was changed', stable(there.playback))
    await game.act('killInArea', MINERAL_LINE_BOX)
    await sleep(500)
    const gone = await tryTo(game, 60)
    await backToSetup(game)
    if (!(gone.playback?.converted >= 1)) throw fail('the order at the SCV gone was not made an attack-move', stable(gone.playback))
    return { detail: `there ${stable(there.playback)}; gone ${stable(gone.playback)}` }
  })
  const idle = withZergRecording(base, { frames: 24, orders: () => [], then: { kind: 'stay' } })
  const idleId = randomUUID()
  const idleFile = writeScenario({ ...idle, id: idleId, name: `zz round trip fallback idle ${runId}` })
  let ended
  await check('fallback', '18b idle units sent on as the recording ends', async () => {
    await openOnSetup(game, idleId)
    const results = {}
    for (const then of [{ kind: 'stay' }, { kind: 'hunt' }, { kind: 'attackMoveTo', area: 0 }]) {
      await game.act('setRecordingEnd', { player: ZERG, then })
      await sleep(300)
      results[then.kind] = await tryTo(game, 120)
      await backToSetup(game)
    }
    const sent = kind => results[kind].playback?.sentOn ?? 0
    if (sent('stay') !== 0 || sent('hunt') < LING_SPOTS.length || sent('attackMoveTo') < LING_SPOTS.length) {
      throw fail('the recording ends do not send the Zerglings as they should', stable(Object.fromEntries(Object.entries(results).map(([k, v]) => [k, v.playback]))))
    }
    if (new Set(Object.values(results).map(x => x.state)).size !== 3) {
      throw fail('two recording ends play out the same', stable(results))
    }
    ended = results.attackMoveTo
    await saveTo(game, idleFile)
    return { detail: Object.entries(results).map(([k, v]) => `${k}: ${v.playback.sentOn} sent, ${v.state}`).join('; ') }
  })
  await check('fallback', '18c the same in another launch', async () => {
    await openToPlay(game, idleId, { reference: false })
    const again = await tryTo(game, 120)
    if (again.state !== ended.state) throw fail('the attempt differs in this launch', `builder ${ended.state}\nlaunch  ${again.state}`)
    return { detail: `frame 120: ${again.state}` }
  })
  game.end()
}

/** How long the commands of the cut scenario's replay last, in frames. */
const CUT_FRAMES = 480
/** The frame of the cut scenario's attempts their hashes are compared at. */
const CUT_AT = 240

/**
 * The Zerg rush of `lingDefense` as a scenario practiced from a moment of a replay would be: no
 * goals, the Zerg side controlled by the replay, and the replay's commands of both sides from
 * the moment on. In the replay, the Zerglings attack-move into the mineral line at frame 24 and
 * the Marines attack-move to where the Zerglings stood at frame 30.
 */
function cutFromReplay(id, name) {
  const base = lingDefense(id, name)
  const tagOf = u => 5000 + u.index
  const named = u => [tagOf(u), u.owner, u.unitType, u.x, u.y]
  const lings = base.units.filter(u => u.unitType === ZERGLING)
  const marines = base.units.filter(u => u.unitType === MARINE)
  const players = base.players.map((p, i) => (i === ZERG ? { ...p, controlledBy: 'replay' } : p))
  const { description, areas, goals, ...rest } = base
  return {
    ...rest,
    players,
    fromReplay: {
      frame: 9000,
      frames: CUT_FRAMES,
      unitTags: base.units.map(tagOf),
      players: [{ selection: marines.map(tagOf) }, { selection: lings.map(tagOf) }],
      commands: [
        { frame: 0, player: ZERG, bytes: bytesOf(selectTags(lings.map(tagOf))), units: lings.map(named) },
        { frame: 24, player: ZERG, bytes: bytesOf(attackMoveTo(MINERAL_LINE.x, MINERAL_LINE.y)) },
        { frame: 2, player: PERSON, bytes: bytesOf(selectTags(marines.map(tagOf))), units: marines.map(named) },
        { frame: 30, player: PERSON, bytes: bytesOf(attackMoveTo(LING_SPOTS[1][0], LING_SPOTS[1][1])) },
      ].sort((a, b) => a.frame - b.frame),
    },
  }
}

/**
 * Stops the attempt running and seeks its review to frame `frames`, once it has run past it:
 * resolves with the hash there and what its playback of the other sides did.
 */
async function stopAt(game, frames, before) {
  await game.waitFor(`the attempt to run ${frames} frames`, s => s.session?.runFrame >= frames + 10, 120000)
  await game.act('stop')
  const reviewed = await game.waitFor('Review', s => s.mode === 'review' && runNote(s, before, 'attempt', 'end') && s)
  const playback = runNote(reviewed, before, 'attempt', 'playback')?.playback ?? null
  const seekFrom = maxSeq(reviewed)
  await game.act('seek', { frame: frames })
  const sought = await game.waitFor(`the seek to frame ${frames}`, s => runNote(s, seekFrom, 'attempt', 'seek'))
  return { state: sought.state, playback }
}

/**
 * A scenario practiced from a moment of a replay: launched never saved and straight in Try, its
 * attempts the same every time, a rewind and Try again back at the moment, watching the replay's
 * own run, the other side held still from the next attempt, saved as a scenario of its own and
 * reopened to the same attempt, and played as the other side.
 */
async function cutCase(game, runId) {
  const id = randomUUID()
  const name = `zz round trip cut ${runId}`
  const scenario = cutFromReplay(id, name)
  // Saved in the game, its file is this run's to delete.
  ownFiles.add(path.join(SCENARIO_DIR, `${id}.json`))
  ownFiles.add(attemptsFileOf(id))
  let start
  let first
  await check('cut', '21a opens in Try, never saved', async () => {
    game.end()
    await game.startCut(scenario)
    const opened = await game.waitFor(
      'the first attempt',
      s => s.settled && s.mode === 'try' && runNote(s, 0, 'attempt', 'start') && s,
      120000,
    )
    start = runNote(opened, 0, 'attempt', 'start')
    const cut = opened.session?.cut
    if (!cut || !cut.unsaved || !cut.fromReplay || cut.you !== 't') {
      throw fail('the session is not of an unsaved scenario taken from a replay', stable(cut))
    }
    if (fs.existsSync(path.join(SCENARIO_DIR, `${id}.json`))) throw fail('the scenario was saved as it launched')
    if (start.frame !== 0) throw fail(`the attempt started at frame ${start.frame}`)
    return { detail: `attempt from ${hashOf(start.state)}` }
  })
  await check('cut', '21b tried twice the same', async () => {
    first = await stopAt(game, CUT_AT, 0)
    if (!(first.playback?.played >= 2)) throw fail("the replay's commands were not played", stable(first.playback))
    const before = maxSeq(await game.sandbox())
    const again = await tryTo(game, CUT_AT)
    const againStart = runNote(await game.sandbox(), before, 'attempt', 'start')
    if (againStart.state !== start.state) {
      throw fail('Try again starts elsewhere than the moment', `first ${start.state}\nagain ${againStart.state}`)
    }
    if (again.state !== first.state) throw fail('the attempts differ', `first ${first.state}\nagain ${again.state}`)
    return { detail: `frame ${CUT_AT}: ${hashOf(first.state)}, playback ${stable(first.playback)}` }
  })
  await check('cut', '21c rewinds to the moment', async () => {
    const before = maxSeq(await game.sandbox())
    await game.act('try')
    await game.waitFor('the attempt to start', s => s.mode === 'try' && runNote(s, before, 'attempt', 'start'))
    await game.waitFor('the attempt to run 60 frames', s => s.session?.runFrame >= 60)
    await game.act('rewind')
    const rewound = await game.waitFor('the rewind', s => runNote(s, before, 'attempt', 'rewind'))
    if (rewound.frame !== 0 || rewound.state !== start.state) {
      throw fail('the rewind did not come back to the moment', `moment   ${start.state}\nframe ${rewound.frame} ${rewound.state}`)
    }
    const after = await stopAt(game, CUT_AT, before)
    if (after.state !== first.state) throw fail('the attempt rewound plays on otherwise', `first   ${first.state}\nrewound ${after.state}`)
    return { detail: `to frame 0: ${hashOf(rewound.state)}` }
  })
  await check('cut', "21d watch plays the replay's run", async () => {
    const ends = []
    for (let i = 0; i < 2; i++) {
      const end = await watchToEnd(game)
      ends.push(end)
    }
    if (ends[0].frame !== CUT_FRAMES) throw fail(`the run ended at frame ${ends[0].frame}`)
    if (ends[0].state !== ends[1].state) throw fail('watching twice ends otherwise', `${ends[0].state}\n${ends[1].state}`)
    if (ends[0].state === first.state) throw fail('the run is the attempt')
    return { detail: `frame ${ends[0].frame}: ${hashOf(ends[0].state)}` }
  })
  await check('cut', '21e the other side held still', async () => {
    // The opponent is switched where the controls offer it: on the opening card and the result
    // of an attempt.
    await tryTo(game, 30)
    await game.act('setOpponent', { fromReplay: false })
    await game.waitFor('the switch', s => s.session?.cut?.fromReplay === false)
    const still = await tryTo(game, CUT_AT)
    if (still.state === first.state) throw fail('the attempt is the same as with the replay played')
    if (still.playback?.played) throw fail('commands were played back', stable(still.playback))
    await game.act('setOpponent', { fromReplay: true })
    await game.waitFor('the switch back', s => s.session?.cut?.fromReplay === true)
    const back = await tryTo(game, CUT_AT)
    if (back.state !== first.state) throw fail('switched back, the attempt differs', `first ${first.state}\nback  ${back.state}`)
    return { detail: `held still: ${hashOf(still.state)}` }
  })
  await check('cut', '21f saved and reopened', async () => {
    const before = maxSeq(await game.sandbox())
    await game.act('saveLaunched')
    const note = await game.waitFor('the save', s => s.saves.find(x => x.seq > before))
    if (!note.id) throw fail(`the save failed: ${note.error}`)
    const named = await game.waitFor('the name saved under', s => s.session?.cut?.savedAs)
    const saved = readJsonFile(path.join(SCENARIO_DIR, `${id}.json`))
    if (saved.name !== name || named !== name) throw fail(`saved as ${saved.name} (shown ${named})`)
    if (saved.players[ZERG].controlledBy !== 'replay' || !saved.fromReplay || saved.goals) {
      throw fail('the save is not the scenario launched', stable({ players: saved.players, goals: saved.goals }))
    }
    const reopened = await openToPlay(game, id, { reference: false })
    if (reopened.session?.cut?.unsaved !== false) throw fail('the reopened scenario is not saved', stable(reopened.session?.cut))
    const again = await tryTo(game, CUT_AT)
    if (again.state !== first.state) throw fail('reopened, the attempt differs', `first    ${first.state}\nreopened ${again.state}`)
    return { detail: `${saved.units.length} units, ${saved.fromReplay.commands.length} commands; frame ${CUT_AT}: ${hashOf(again.state)}` }
  })
  await check('cut', '21g played as the other side', async () => {
    await game.act('swapSides')
    await game.replaced()
    const opened = await game.waitFor(
      'the swapped scenario to open in Try',
      s => s.settled && s.mode === 'try' && runNote(s, 0, 'attempt', 'start') && s,
      120000,
    )
    const cut = opened.session?.cut
    if (cut?.you !== 'z' || !cut.unsaved || !cut.fromReplay) throw fail('not played as the Zerg side, unsaved', stable(cut))
    const swapped = await stopAt(game, CUT_AT, 0)
    if (!(swapped.playback?.played >= 2)) throw fail("the Terran side's commands were not played", stable(swapped.playback))
    if (swapped.state === first.state) throw fail('the attempt is the same as played as the Terran side')
    const files = fs.readdirSync(SCENARIO_DIR).filter(f => f.endsWith('.json'))
    const stray = files.filter(f => readJsonFile(path.join(SCENARIO_DIR, f)).name === name && f !== `${id}.json`)
    if (stray.length) throw fail(`the swapped scenario was saved: ${stray.join(', ')}`)
    return { detail: `frame ${CUT_AT}: ${hashOf(swapped.state)}, playback ${stable(swapped.playback)}` }
  })
  game.end()
}

/** The frame the handover scenario's replay side finds itself drifted on. */
const HANDOVER_AT = 14

/**
 * The cut scenario with the Zerg side's replay drifted from the start: after selecting its
 * Zerglings at frame 0 it selects a Hydralisk the position doesn't have, at frames 10, 12 and 14,
 * so on frame 14 three of its four commands naming units were dropped and it stops following the
 * replay, its Zerglings hunting rather than attack-moving into the mineral line at frame 24.
 */
function handoverFromReplay(id, name) {
  const scenario = cutFromReplay(id, name)
  const ghost = 9001
  const missing = [ghost, ZERG, 38, 2000, 600]
  const strays = [10, 12, HANDOVER_AT].map(frame => ({
    frame,
    player: ZERG,
    bytes: bytesOf(selectTags([ghost])),
    units: [missing],
  }))
  const commands = [...scenario.fromReplay.commands, ...strays].sort((a, b) => a.frame - b.frame)
  return { ...scenario, fromReplay: { ...scenario.fromReplay, commands } }
}

/** Fails if the attempt's playback of its opponents lost its place in a review since `since`. */
function noPlaybackLost(s, since) {
  const lost = runNote(s, since, 'attempt', 'playbackLost')
  if (lost) throw fail(`the review's playback lost its place at frame ${lost.frame}`)
}

/**
 * A side played from a replay that drifts hands over to what it does at the replay's end: on the
 * same frame in every attempt, after a rewind past it, tried on from before and after it in a
 * review, and with the review flipped to the replay's run and back.
 */
async function handoverCase(game, runId) {
  const id = randomUUID()
  const scenario = handoverFromReplay(id, `zz round trip handover ${runId}`)
  ownFiles.add(path.join(SCENARIO_DIR, `${id}.json`))
  ownFiles.add(attemptsFileOf(id))
  const handedOver = playback => {
    const at = playback?.handedOver ?? []
    if (at.length !== 1 || at[0][1] !== HANDOVER_AT) {
      throw fail(`the Zerg side did not hand over at frame ${HANDOVER_AT}`, stable(playback))
    }
  }
  let first
  await check('handover', '23a hands over on the frame it drifts', async () => {
    game.end()
    await game.startCut(scenario)
    await game.waitFor('the first attempt', s => s.settled && s.mode === 'try' && runNote(s, 0, 'attempt', 'start') && s, 120000)
    first = await stopAt(game, CUT_AT, 0)
    handedOver(first.playback)
    if (first.playback.played !== 1 || first.playback.dropped !== 3) {
      throw fail('commands after the handover were followed', stable(first.playback))
    }
    if (!(first.playback.sentOn > 0)) throw fail('nothing took the side over', stable(first.playback))
    noPlaybackLost(await game.sandbox(), 0)
    return { detail: `frame ${CUT_AT}: ${hashOf(first.state)}, playback ${stable(first.playback)}` }
  })
  await check('handover', '23b the same in another attempt', async () => {
    const before = maxSeq(await game.sandbox())
    const again = await tryTo(game, CUT_AT)
    handedOver(again.playback)
    if (again.state !== first.state) throw fail('the attempts differ', `first ${first.state}\nagain ${again.state}`)
    noPlaybackLost(await game.sandbox(), before)
    return { detail: `frame ${CUT_AT}: ${hashOf(again.state)}` }
  })
  await check('handover', '23c rewound past the handover', async () => {
    const before = maxSeq(await game.sandbox())
    await game.act('try')
    await game.waitFor('the attempt to start', s => s.mode === 'try' && runNote(s, before, 'attempt', 'start'))
    await attemptAt(game, 200)
    await game.act('rewind')
    const rewound = await game.waitFor('the rewind', s => runNote(s, before, 'attempt', 'rewind'))
    if (rewound.frame <= HANDOVER_AT) throw fail(`the rewind went back to frame ${rewound.frame}, before the handover`)
    const after = await stopAt(game, CUT_AT, before)
    handedOver(after.playback)
    if (after.state !== first.state) throw fail('the attempt rewound plays on otherwise', `first   ${first.state}\nrewound ${after.state}`)
    return { detail: `rewound to frame ${rewound.frame}` }
  })
  for (const [label, from] of [
    ['23d tried on from after the handover', 100],
    ['23e tried on from before the handover', 8],
  ]) {
    await check('handover', label, async () => {
      let before = maxSeq(await game.sandbox())
      await game.act('seek', { frame: from })
      await game.waitFor(`the seek to frame ${from}`, s => runNote(s, before, 'attempt', 'seek'))
      before = maxSeq(await game.sandbox())
      await game.act('tryFromHere')
      await game.waitFor('the attempt from here', s => s.mode === 'try' && runNote(s, before, 'attempt', 'tryFromHere'))
      const fromHere = await stopAt(game, CUT_AT, before)
      handedOver(fromHere.playback)
      noPlaybackLost(await game.sandbox(), before)
      if (fromHere.state !== first.state) throw fail(`tried on from frame ${from} the attempt differs`, `first     ${first.state}\nfrom here ${fromHere.state}`)
      return { detail: `frame ${CUT_AT}: ${hashOf(fromHere.state)}` }
    })
  }
  await check('handover', '23f flipped to the replay and back', async () => {
    let before = maxSeq(await game.sandbox())
    await game.act('flip')
    await game.waitFor('the flip to the replay', s => runNote(s, before, 'reference', 'seek'))
    before = maxSeq(await game.sandbox())
    await game.act('flip')
    const back = await game.waitFor('the flip back', s => runNote(s, before, 'attempt', 'seek'))
    if (back.frame !== CUT_AT || back.state !== first.state) throw fail('flipped back, the attempt differs', `first ${first.state}\nframe ${back.frame} ${back.state}`)
    // Reviewed from the start after the flip, the playback follows along to the end.
    before = maxSeq(await game.sandbox())
    await game.act('seek', { frame: 0 })
    await game.waitFor('the seek to frame 0', s => runNote(s, before, 'attempt', 'seek'))
    before = maxSeq(await game.sandbox())
    await game.act('seek', { frame: CUT_AT })
    const again = await game.waitFor(`the seek to frame ${CUT_AT}`, s => runNote(s, before, 'attempt', 'seek'))
    if (again.state !== first.state) throw fail('sought again, the attempt differs', `first ${first.state}\nagain ${again.state}`)
    noPlaybackLost(await game.sandbox(), 0)
    return { detail: `frame ${CUT_AT}: ${hashOf(back.state)}` }
  })
  game.end()
}

const HYDRALISK = 38
const WRAITH = 8
/** Where the two Hydralisks guarding the Zerg side's spot stand. */
const HYDRA_SPOTS = [
  [2520, 3460],
  [2560, 3460],
]
/** Where the Zerglings retreat to: back where they started. */
const LING_RETREAT = { x: 2544, y: 3400 }

/**
 * The Zerg rush on a Terran mineral line played by simple rules: four Zerglings attack-move into
 * the mineral line, fighting back, retreating below 60% and starting over every 10 seconds, while
 * two Zerglings and two Hydralisks hold their spot and chase what comes within 5 tiles. The
 * person's Marines attack-move to the mineral line to meet the rush, and a Wraith of theirs flies
 * past the spot and on, faster than the Hydralisks.
 */
function rulesRush(id, name) {
  const base = lingDefense(id, name)
  const hydras = HYDRA_SPOTS.map(([x, y]) => ({
    index: 0,
    unitType: HYDRALISK,
    owner: ZERG,
    x,
    y,
    hitPoints: 80,
    shields: 0,
    energy: 0,
    order: { kind: 'none' },
  }))
  const wraith = {
    index: 0,
    unitType: WRAITH,
    owner: PERSON,
    x: 2100,
    y: 3400,
    hitPoints: 120,
    shields: 0,
    energy: 50,
    order: { kind: 'move', x: 3400, y: 3150 },
  }
  const units = [...base.units, ...hydras, wraith]
    .map((u, index) => ({ ...u, index }))
    .map(u =>
      u.owner === PERSON && u.unitType === MARINE
        ? { ...u, order: { kind: 'attackMove', x: MINERAL_LINE.x, y: MINERAL_LINE.y } }
        : u,
    )
  const lings = units.filter(u => u.unitType === ZERGLING).map(u => u.index)
  const guards = [...lings.slice(4), ...units.filter(u => u.unitType === HYDRALISK).map(u => u.index)]
  const rules = {
    groups: [
      {
        name: 'Raiders',
        units: lings.slice(0, 4),
        orders: [{ frame: 24, order: { kind: 'attackMove', x: MINERAL_LINE.x, y: MINERAL_LINE.y } }],
        fightBack: true,
        retreat: { below: 60, ...LING_RETREAT },
        repeatEvery: 240,
      },
      {
        name: 'Guards',
        units: guards,
        orders: [{ frame: 0, order: { kind: 'hold' } }],
        fightBack: false,
        chase: { range: 5 },
      },
    ],
  }
  const players = base.players.map((p, i) => (i === ZERG ? { ...p, controlledBy: 'rules', rules } : p))
  return {
    ...base,
    description: 'Zerglings rush a Terran mineral line by simple rules, guards chasing what comes near.',
    players,
    units,
  }
}

/** Waits for the attempt being tried to reach frame `frame`, resolving with the state. */
async function attemptAt(game, frame) {
  const ran = await game.waitFor(
    `the attempt to run ${frame} frames`,
    s => (s.session?.runFrame >= frame || s.mode === 'review') && s,
    120000,
  )
  if (ran.mode === 'review') throw fail(`the attempt ended before frame ${frame}`)
  return ran
}

/** Stops the attempt being tried and seeks its review to frame `frame`, resolving with the hash. */
async function stopAndSeek(game, frame) {
  let before = maxSeq(await game.sandbox())
  await game.act('stop')
  const reviewed = await game.waitFor('Review', s => s.mode === 'review' && runNote(s, before, 'attempt', 'end') && s)
  before = maxSeq(reviewed)
  await game.act('seek', { frame })
  return (await game.waitFor(`the seek to frame ${frame}`, s => runNote(s, before, 'attempt', 'seek'))).state
}

/**
 * A side played by simple rules: the same in two attempts and in another launch, exact after a
 * rewind and tried on from a frame of its review, each reaction and the repeat happening, an order
 * given on the setup kept as a group's timed order rather than run, and a reference run recorded against
 * it watched back to the end it was recorded to, twice and in another launch.
 */
async function rulesCase(game, runId) {
  const id = randomUUID()
  const file = writeScenario(rulesRush(id, `zz round trip rules ${runId}`))
  const FRAMES = 360
  let first
  await check('rules', '19a tried twice the same', async () => {
    await openOnSetup(game, id)
    first = await tryTo(game, FRAMES)
    await backToSetup(game)
    const second = await tryTo(game, FRAMES)
    await backToSetup(game)
    if (first.state !== second.state) throw fail(`the attempts differ at frame ${FRAMES}`, `${first.state}\n${second.state}`)
    if (stable(first.rules) !== stable(second.rules)) throw fail('the rules did otherwise', `${stable(first.rules)}\n${stable(second.rules)}`)
    if (!first.rules?.orders) throw fail('the rules gave no orders', stable(first.rules))
    return { detail: `frame ${FRAMES}: ${first.state}, rules ${stable(first.rules)}` }
  })
  await check('rules', '19b rewound and tried on from here exactly', async () => {
    let before = maxSeq(await game.sandbox())
    await game.act('try')
    await game.waitFor('the attempt to start', s => s.mode === 'try' && runNote(s, before, 'attempt', 'start'))
    await attemptAt(game, 300)
    await game.act('rewind')
    const rewound = await game.waitFor('the rewind', s => runNote(s, before, 'attempt', 'rewind'))
    if (rewound.state !== rewound.keyframe) throw fail('the rewind left another state than the keyframe', `${rewound.keyframe}\n${rewound.state}`)
    await attemptAt(game, FRAMES + 10)
    const afterRewind = await stopAndSeek(game, FRAMES)
    if (afterRewind !== first.state) throw fail(`after the rewind to frame ${rewound.frame} the attempt differs at frame ${FRAMES}`, `first  ${first.state}\nrewound ${afterRewind}`)
    // Tried on from frame 200 of the attempt reviewed.
    before = maxSeq(await game.sandbox())
    await game.act('seek', { frame: 200 })
    await game.waitFor('the seek to frame 200', s => runNote(s, before, 'attempt', 'seek'))
    before = maxSeq(await game.sandbox())
    await game.act('tryFromHere')
    await game.waitFor('the attempt from here', s => s.mode === 'try' && runNote(s, before, 'attempt', 'tryFromHere'))
    await attemptAt(game, FRAMES + 10)
    const fromHere = await stopAndSeek(game, FRAMES)
    await backToSetup(game)
    if (fromHere !== first.state) throw fail(`tried on from frame 200 the attempt differs at frame ${FRAMES}`, `first     ${first.state}\nfrom here ${fromHere}`)
    return { detail: `rewound to frame ${rewound.frame}, tried on from 200: both ${fromHere} at frame ${FRAMES}` }
  })
  await check('rules', '19c each reaction happens', async () => {
    const r = first.rules
    if (!(r.foughtBack > 0) || !(r.retreated > 0) || !(r.chased > 0) || !(r.gaveUp > 0) || !(r.returned > 0)) {
      throw fail('a reaction never happened', stable(r))
    }
    // With fighting back, retreating and chasing off, the run goes otherwise.
    await game.act('setRulesGroup', { player: ZERG, group: 0, fightBack: false, retreat: null, chase: null, repeatEvery: 240 })
    await game.act('setRulesGroup', { player: ZERG, group: 1, fightBack: false, retreat: null, chase: null, repeatEvery: null })
    await sleep(300)
    const calm = await tryTo(game, FRAMES)
    await backToSetup(game)
    if (calm.rules.foughtBack || calm.rules.retreated || calm.rules.chased) throw fail('reactions turned off still happened', stable(calm.rules))
    if (calm.state === first.state) throw fail('the run goes the same without the reactions', calm.state)
    // Back as the file has it.
    await openOnSetup(game, id)
    return { detail: `fought back ${r.foughtBack}, retreated ${r.retreated}, chased ${r.chased}, gave up ${r.gaveUp}, returned ${r.returned}; without them ${calm.state}` }
  })
  await check('rules', '19d the repeat starts the orders over', async () => {
    const r = first.rules
    // Rounds at frames 24 and 264 of the first 360.
    if (r.orders < 3 || r.repeats < 1) throw fail('the Raiders did not start over', stable(r))
    return { detail: `${r.orders} orders given, ${r.repeats} of them repeats` }
  })
  await check('rules', '19e an order given on the setup is kept, not run', async () => {
    const before = readJsonFile(file)
    await game.act('openRulesGroup', { player: ZERG, group: 1 })
    await game.act('setOrderCursor', { frame: 120 })
    await game.act('actAs', { player: ZERG })
    await game.command(HYDRALISK, moveTo(2700, 3300))
    await sleep(500)
    await game.act('actAs', { player: null })
    await game.act('openRulesGroup', { player: ZERG, group: null })
    const saved = await saveTo(game, file)
    const orders = saved.players[ZERG].rules?.groups[1]?.orders ?? []
    const kept = orders.find(o => o.frame === 120)
    if (stable(kept?.order) !== stable({ kind: 'move', x: 2700, y: 3300 })) throw fail('the order was not kept at frame 120', stable(orders))
    const hydrasBefore = before.units.filter(u => u.unitType === HYDRALISK).map(u => [u.x, u.y])
    const hydrasAfter = saved.units.filter(u => u.unitType === HYDRALISK).map(u => [u.x, u.y])
    if (stable(hydrasBefore) !== stable(hydrasAfter)) throw fail('the Hydralisks were moved', `${stable(hydrasBefore)}\n${stable(hydrasAfter)}`)
    // The scenario as it was, for the reference run.
    writeScenario(rulesRush(id, `zz round trip rules ${runId}`))
    return { detail: `kept ${stable(kept)}` }
  })
  let recorded
  await check('rules', '19f a reference run recorded against the rules', async () => {
    await openOnSetup(game, id)
    const { end } = await take(game, FRAMES, async at => {
      await at(20)
      await game.command(MARINE, attackMoveTo(3300, 3760))
    })
    if (end.event !== 'recorded') throw fail(`the take ended as ${end.event}, not recorded`)
    recorded = end
    const saved = await saveTo(game, file)
    const reference = saved.reference
    const players = new Set(reference?.commands.map(x => x.player))
    if (!reference || !players.has(ZERG) || !players.has(PERSON) || !reference.opponentsHash) {
      throw fail('the reference run saved differs', JSON.stringify(reference && { ...reference, commands: reference.commands.length, camera: undefined, players: [...players] }))
    }
    if (saved.players[ZERG].controlledBy !== 'rules') throw fail('the Zerg side no longer follows its rules', saved.players[ZERG].controlledBy)
    return { detail: `${reference.commands.length} commands, ${reference.commands.filter(x => x.player === ZERG).length} of them the rules', end ${end.state}` }
  })
  await check('rules', '19g watched twice the same', async () => {
    const ends = []
    for (let i = 0; i < 2; i++) {
      const before = maxSeq(await game.sandbox())
      await game.act('watch')
      const end = await game.waitFor(
        'the reference run watched to its end',
        s => s.mode === 'watch' && s.runs.filter(x => x.seq > before && x.run === 'reference' && x.event === 'end').length >= 2 && s.runs.filter(x => x.seq > before && x.event === 'end').at(-1),
        120000,
        { goOn: true },
      )
      ends.push(end.state)
      await backToSetup(game)
    }
    if (ends.some(x => x !== recorded.state)) throw fail('watching ended elsewhere than the take', `take    ${recorded.state}\nwatched ${ends.join(', ')}`)
    return { detail: `end ${ends[0]} twice` }
  })
  await check('rules', '19h the same in another launch', async () => {
    const opened = await openToPlay(game, id)
    const end = runNote(opened, 0, 'reference', 'end')
    if (!opened.session.referenceMatches || end.state !== recorded.state) {
      throw fail('the saved reference run plays back otherwise', `matches ${opened.session.referenceMatches}\nrecorded ${recorded.state}\nplayed   ${end.state}`)
    }
    const again = await tryTo(game, FRAMES)
    if (again.state !== first.state) throw fail(`the attempt differs at frame ${FRAMES} in this launch`, `builder ${first.state}\nlaunch  ${again.state}`)
    return { detail: `reference end ${end.state}, attempt ${again.state}` }
  })
  game.end()
}

// ---- Levels ----

/**
 * Two of the rush's Zerglings beside the person's Marines, which kill them as they stand: a
 * scenario whose attempts pass on their own, its pass goal to kill both.
 */
function lingsByMarines(id, name) {
  const base = lingDefense(id, name)
  const marine = base.units.find(u => u.unitType === MARINE)
  let lings = 0
  const units = base.units
    .filter(u => u.unitType !== ZERGLING || lings++ < 2)
    .map((u, index) => ({ ...u, index }))
  let placed = 0
  for (const u of units) {
    if (u.unitType === ZERGLING) {
      u.x = marine.x + 72
      u.y = marine.y + 24 * placed++
    }
  }
  return {
    ...base,
    units,
    goals: {
      pass: [{ kind: 'kill', owner: ZERG, unitType: ZERGLING, count: 2, label: 'Zerglings' }],
      fail: base.goals.fail,
    },
  }
}

/**
 * Tries the scenario until the attempt ends, resolving with its end, what was kept of it and the
 * session as the attempt left it.
 */
async function tryToEnd(game) {
  const before = maxSeq(await game.sandbox())
  await game.act('try')
  const began = await game.waitFor('the attempt to start', s => runNote(s, before, 'attempt', 'start'))
  await game.act('setSpeed', { quarters: 32 })
  const ended = await game.waitFor(
    'the attempt to end',
    s => runNote(s, began.seq, 'attempt', 'end') && s.mode === 'review' && s,
    120000,
  )
  const end = runNote(ended, began.seq, 'attempt', 'end')
  const kept = ended.attempts.find(x => x.seq > began.seq)?.attempt
  return { end, kept, session: ended.session }
}

const levelText = l => (l ? `${l.tier} ${l.mmr} at ${l.value}` : 'no level')

/**
 * Levels: a passing Try in the builder is the author's run, the bars are spaced from it at the
 * level named and saved with the scenario; played, a passing attempt reaches the same headline
 * value and level twice and in another launch, its best is kept in the attempts file and shown as
 * the scenario reopens, and once what the scenario asks changes the best is of an earlier version.
 */
async function levelsCase(game, runId) {
  const id = randomUUID()
  const file = writeScenario(lingsByMarines(id, `zz round trip levels ${runId}`))
  let run
  let saved
  await check('levels', '20a the author\'s Try spaces the bars', async () => {
    await openOnSetup(game, id)
    const tried = await tryToEnd(game)
    if (tried.kept?.outcome !== 'passed') {
      throw fail('the Try did not pass', stable(tried.kept?.events))
    }
    if (tried.kept.level) throw fail('a Try at a scenario without levels reached a level', levelText(tried.kept.level))
    await backToSetup(game)
    await game.act('setHeadline', { headline: 'timeTaken' })
    const draft = await game.waitFor(
      'the levels',
      s => s.draftLevels?.levels?.headline === 'timeTaken' && s.draftLevels,
    )
    run = draft.run
    if (draft.runSource !== 'try' || run !== tried.end.frame) {
      throw fail(`the run is ${run} (${draft.runSource}), not the Try's ${tried.end.frame} frames`)
    }
    if (draft.levels.bars.diamond !== run || draft.runTier !== 'diamond') {
      throw fail('the run is not on the Diamond bar', stable(draft))
    }
    await game.act('stepBar', { index: 0, delta: 1 })
    const stepped = await game.waitFor(
      'the Silver bar to step',
      s => s.draftLevels?.levels?.bars.silver !== draft.levels.bars.silver && s.draftLevels,
    )
    if (stepped.levels.bars.silver !== draft.levels.bars.silver + 24) {
      throw fail('the Silver bar stepped by other than a second', stable(stepped.levels.bars))
    }
    // At Champion, as the bars above a run lower than one bar apart go no lower than nothing.
    await game.act('setRunTier', { tier: 'champion' })
    const top = await game.waitFor(
      'the run at Champion',
      s => s.draftLevels?.runTier === 'champion' && s.draftLevels,
    )
    if (top.levels.bars.champion !== run) {
      throw fail('the run is not on the Champion bar', stable(top.levels.bars))
    }
    await game.act('setRunTier', { tier: 'diamond' })
    await game.waitFor('the run at Diamond', s => s.draftLevels?.levels?.bars.diamond === run)
    saved = await saveTo(game, file)
    const { levels } = saved
    if (levels?.headline !== 'timeTaken' || levels.run !== run || levels.setBy !== 'author') {
      throw fail('the levels were not saved as made', stable(levels))
    }
    return { detail: `run ${run} frames; bars ${stable(levels.bars)}` }
  })
  if (!saved) return
  let first
  await check('levels', '20b a pass reaches the same level twice', async () => {
    await openToPlay(game, id, { reference: false })
    const opened = await game.sandbox()
    if (opened.session?.best) throw fail('a best is shown before any attempt', stable(opened.session.best))
    if (opened.session?.levels?.headline !== 'timeTaken') throw fail('the session has no levels')
    first = await tryToEnd(game)
    const level = first.kept?.level
    if (first.kept?.outcome !== 'passed' || !level) throw fail('the attempt did not pass with a level', stable(first.kept))
    if (level.value !== run || level.tier !== 'diamond' || level.mmr !== 1880) {
      throw fail(`the attempt reached ${levelText(level)}, not Diamond 1880 at ${run}`)
    }
    if (!first.session.newBest || first.session.attemptLevel?.tier !== 'diamond') {
      throw fail('the first pass is not marked a new best', stable(first.session))
    }
    const second = await tryToEnd(game)
    if (stable(second.kept?.level) !== stable(level)) {
      throw fail(`attempt 2 reached ${levelText(second.kept?.level)}, attempt 1 ${levelText(level)}`)
    }
    if (second.session.newBest) throw fail('an equal pass is marked a new best')
    return { detail: levelText(level) }
  })
  await check('levels', '20c the best is kept and shown on reopening', async () => {
    const stored = readJsonFile(attemptsFileOf(id))
    const best = stored.bests?.at(-1)
    if (stored.bests?.length !== 1 || best.value !== run || best.tier !== 'diamond') {
      throw fail('the attempts file keeps no best of the pass', stable(stored.bests))
    }
    await openToPlay(game, id, { reference: false })
    const reopened = await game.sandbox()
    const shown = reopened.session?.best
    if (!shown || shown.value !== run || shown.tier !== 'diamond' || shown.earlier) {
      throw fail('the best is not shown as reached at this version', stable(shown))
    }
    const again = await tryToEnd(game)
    if (stable(again.kept?.level) !== stable(first.kept.level)) {
      throw fail(`in another launch the attempt reached ${levelText(again.kept?.level)}`)
    }
    return { detail: `best ${shown.tier} ${shown.mmr}; launch 2 ${levelText(again.kept.level)}` }
  })
  await check('levels', '20d a changed challenge makes the best earlier', async () => {
    game.end()
    const changed = {
      ...saved,
      goals: {
        ...saved.goals,
        fail: saved.goals.fail.map(g => ({ ...g, count: g.count - 1 })),
      },
      updatedAt: new Date().toISOString(),
    }
    fs.writeFileSync(file, JSON.stringify(changed, null, 2))
    await openToPlay(game, id, { reference: false })
    const reopened = await game.sandbox()
    const shown = reopened.session?.best
    if (!shown?.earlier) throw fail('the best is not shown as of an earlier version', stable(shown))
    const tried = await tryToEnd(game)
    if (!tried.session.newBest) throw fail('a pass over a best of an earlier version is not a new best')
    const stored = readJsonFile(attemptsFileOf(id))
    if (stored.bests?.length !== 2) throw fail('the new version\'s best is not kept beside the earlier one', stable(stored.bests))
    return { detail: `earlier best shown; new best ${levelText(tried.kept.level)}` }
  })
  game.end()
}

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
      const ids = [...ownFiles]
        .filter(file => path.dirname(file) === SCENARIO_DIR)
        .map(file => path.basename(file, '.json'))
      await game?.forgetScenarios(ids).catch(err => console.log(`  scenarios not deleted: ${err}`))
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
        if (name === 'clock') await clockCase(game, runId)
        else if (name === 'walls') await wallsCase(game, runId)
        else if (name === 'play') await playCase(game, runId)
        else if (name === 'record') await recordCase(game, runId)
        else if (name === 'editrecord') await editRecordCase(game, runId)
        else if (name === 'preview') await previewCase(game, runId)
        else if (name === 'finish') await finishCase(game, runId)
        else if (name === 'long') await longCase(game, runId)
        else if (name === 'gas') await gasCase(game, runId)
        else if (name === 'untouched') await untouchedCase(game, runId)
        else if (name === 'v1') await v1Case(game, runId)
        else if (name === 'nogoals') await noGoalsCase(game, runId)
        else if (name === 'layered') await layeredCase(game, runId)
        else if (name === 'fallback') await fallbackCase(game, runId)
        else if (name === 'rules') await rulesCase(game, runId)
        else if (name === 'levels') await levelsCase(game, runId)
        else if (name === 'cut') await cutCase(game, runId)
        else if (name === 'handover') await handoverCase(game, runId)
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
