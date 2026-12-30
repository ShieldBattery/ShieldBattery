import { type MapLimitOptions, type MapSummary, summarizeMapJson } from '@shieldbattery/broodmap'
import { createHash } from 'node:crypto'
import path from 'node:path'
import { LocalMapDetails, LocalMapInfo, LocalMapKind } from '../../common/map-library'
import { MapForce, MapForcePlayerRace, MAX_MAP_FILE_SIZE_BYTES } from '../../common/maps'

/**
 * Reading a local map file's facts, and ShieldBattery's rules for them (whether it's a melee or UMS
 * map, how many players it seats). The rules must match the server's (`server-rs/src/maps/parse.rs`
 * and the `kind`/`player_count` columns of `maps`), so a local file filters and reads the same as
 * the uploaded copy of it would.
 */

/** More preplaced player-owned units than this make a map UMS. */
const MAX_MELEE_PLAYER_UNITS = 8
/** The `OWNR` controller value of a human slot; the other active values (1-7) are computers. */
const HUMAN_CONTROLLER = 6
/** The `SIDE` race value of a slot whose player picks their race. */
const ANY_RACE = 5
const FORCE_COUNT = 4

/**
 * Trigger actions that fit a melee map. Any other action makes a map UMS. The game only runs a map's
 * triggers with Use Map Settings, but nearly all melee maps have some: the default ones, others that
 * show the map's credits, and others that set up observers in case the map is played with Use Map
 * Settings (AI scripts that share vision, alliances, removing an observer's units). EUD death counts
 * are caught by the EUD check.
 */
const MELEE_COMPATIBLE_ACTIONS: ReadonlySet<string> = new Set([
  'NoAction',
  'Victory',
  'Defeat',
  'PreserveTrigger',
  'Wait',
  'PlaySound',
  'DisplayTextMessage',
  'MinimapPing',
  'ModifySwitch',
  'SetNextScenario',
  'SetMissionObjectives',
  'RunAiScript',
  'SetAlliance',
  'ModifyResources',
  'Comment',
  'RemoveUnit',
  'RemoveUnitAtLocation',
  'KillUnitAtLocation',
  'SetDeaths',
])

/**
 * The resource limits the server reads uploaded maps with (`parse_limits` in server-rs): broodmap's
 * defaults, with the file size capped at the largest map file ShieldBattery accepts. Every broodmap
 * call that parses a map file passes these, so a file that's readable in one place is readable in
 * all of them.
 */
export const MAP_LIMIT_OPTIONS = JSON.stringify({
  maxMapBytes: MAX_MAP_FILE_SIZE_BYTES,
} satisfies MapLimitOptions)

/**
 * Hashes a map file the way the server identifies map files: the hex-encoded SHA-256 of its
 * lowercase extension followed by its contents.
 */
export function hashMapBytes(filePath: string, bytes: Uint8Array): string {
  return createHash('sha256')
    .update(path.win32.extname(filePath).slice(1).toLowerCase())
    .update(bytes)
    .digest('hex')
}

/** Reads a map file's facts. Throws if `bytes` isn't a readable map. */
export function readMapSummary(bytes: Uint8Array): MapSummary {
  return JSON.parse(summarizeMapJson(bytes, MAP_LIMIT_OPTIONS)) as MapSummary
}

/** Drops control characters (StarCraft's color codes) other than line breaks. */
export function filterColorCodes(text: string): string {
  return Array.from(text)
    .filter(c => c.codePointAt(0)! > 0x1f || c === '\n' || c === '\r')
    .join('')
}

/**
 * Whether some of the map's slots are for observers, as on maps from before lobbies had observers.
 * Those only work with Use Map Settings, where their triggers share everyone's vision with the
 * observers' force. The server checks which force that is. A summary doesn't say, so this looks for
 * a force whose slots all have a fixed race, which observer slots do and players' slots don't.
 */
function hasObserverSlots(summary: MapSummary): boolean {
  if (!summary.triggerActionKinds.includes('RunAiScript')) {
    return false
  }
  const fixedRaceByForce = new Map<number, boolean>()
  for (const { controller, force, race } of summary.players) {
    if (controller >= 1 && controller <= 7) {
      fixedRaceByForce.set(force, (fixedRaceByForce.get(force) ?? true) && race !== ANY_RACE)
    }
  }
  return fixedRaceByForce.size > 1 && Array.from(fixedRaceByForce.values()).includes(true)
}

/**
 * Whether a map has content beyond what melee games use (`ums_content` on the server): EUD triggers,
 * trigger actions melee maps don't use, slots for observers, or more preplaced player units than a
 * melee start has. Such maps are rendered with their units as placed.
 */
export function hasUmsContent(summary: MapSummary): boolean {
  return (
    summary.usesEud ||
    summary.triggerActionKinds.some(kind => !MELEE_COMPATIBLE_ACTIONS.has(kind)) ||
    hasObserverSlots(summary) ||
    summary.playerUnits > MAX_MELEE_PLAYER_UNITS
  )
}

/** Counts a map's player slots, with Use Map Settings and with every other game type. */
function countPlayerSlots(summary: MapSummary): { playersMelee: number; playersUms: number } {
  let playersMelee = 0
  let playersUms = 0
  for (const slot of summary.players) {
    if (slot.controller < 1 || slot.controller > 7) {
      continue
    }
    playersMelee += 1
    if (slot.controller === HUMAN_CONTROLLER && slot.force < FORCE_COUNT) {
      playersUms += 1
    }
  }
  return { playersMelee, playersUms }
}

/**
 * The lobby race for a slot's `SIDE` value. Values that aren't a race a lobby can offer are treated
 * as Terran, the race the game falls back to.
 */
function lobbyRace(race: number): MapForcePlayerRace {
  switch (race) {
    case 0:
      return 'z'
    case 2:
      return 'p'
    case ANY_RACE:
      return 'any'
    default:
      return 't'
  }
}

/** How the map groups its active slots into forces with Use Map Settings. */
function umsForces(summary: MapSummary): MapForce[] {
  return summary.forces
    .map((force, index) => ({
      name: filterColorCodes(force.name ?? ''),
      teamId: index + 1,
      players: summary.players.flatMap((slot, id) =>
        slot.controller >= 1 && slot.controller <= 7 && slot.force === index
          ? {
              id,
              race: lobbyRace(slot.race),
              typeId: slot.controller,
              computer: slot.controller !== HUMAN_CONTROLLER,
            }
          : [],
      ),
    }))
    .filter(force => force.players.length > 0)
}

/** Applies ShieldBattery's rules to a map's facts. */
export function toLocalMapInfo(summary: MapSummary): LocalMapInfo {
  const { playersMelee, playersUms } = countPlayerSlots(summary)
  const isUms = playersMelee < 2 || summary.usesEud || hasUmsContent(summary)

  let playerCount: number
  if (isUms) {
    playerCount = playersUms > 0 ? playersUms : playersMelee
  } else {
    playerCount = playersMelee > 0 ? playersMelee : playersUms
  }

  return {
    name: filterColorCodes(summary.name ?? ''),
    width: summary.width,
    height: summary.height,
    tileset: summary.tileset,
    kind: isUms ? LocalMapKind.Ums : LocalMapKind.Melee,
    playerCount,
    isEud: summary.usesEud,
  }
}

/** Applies ShieldBattery's rules to a map's facts, with what only showing or playing it takes. */
export function toLocalMapDetails(summary: MapSummary): LocalMapDetails {
  const { playersMelee, playersUms } = countPlayerSlots(summary)
  return {
    ...toLocalMapInfo(summary),
    description: filterColorCodes(summary.description ?? ''),
    slots: playersMelee,
    umsSlots: playersUms,
    umsForces: umsForces(summary),
    umsContent: hasUmsContent(summary),
    startLocations: summary.playerStartLocations,
  }
}

const ALNUM = /[\p{Alphabetic}\p{Nd}]/u

/**
 * Normalizes text for searching the way the server does (`normalize_search`): lowercased, every
 * run of characters that aren't letters or digits collapsed into one space, and trimmed.
 */
export function normalizeSearch(text: string): string {
  let out = ''
  let pendingSpace = false
  for (const c of text.toLowerCase()) {
    if (ALNUM.test(c)) {
      if (pendingSpace && out) {
        out += ' '
      }
      pendingSpace = false
      out += c
    } else {
      pendingSpace = true
    }
  }
  return out
}

/** Leading parenthesized prefixes (`(4)`), bracketed tags (`[EUD]`) and punctuation. */
const SORT_NAME_PREFIX = /^(?:\([^)]*\)|\[[^\]]*\]|[^\p{Alphabetic}\p{Nd}])+/u

/**
 * The name to sort by, matching the server's `sort_name`: without leading prefixes, tags and
 * punctuation, so `(4)Lights Out` sorts under L. Falls back to the full name if nothing is left.
 */
export function sortName(name: string): string {
  return name.replace(SORT_NAME_PREFIX, '') || name
}
