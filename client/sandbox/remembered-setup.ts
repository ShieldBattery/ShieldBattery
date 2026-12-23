import { ReadonlyDeep } from 'type-fest'
import { MapInfoJson, SbMapId } from '../../common/maps'
import { ALL_RACE_CHARS, RaceChar } from '../../common/races'
import { ALL_SANDBOX_CHEATS, SandboxCheat } from '../../common/sandbox/sandbox-cheats'
import { SbUserId } from '../../common/users/sb-user-id'
import { getUserLocalStorageValue, useUserLocalStorageValue } from '../react/state-hooks'
import { SandboxComputer, SandboxSetup, SandboxTeams } from './action-creators'
import { nameStartLocations } from './start-locations'

/** Which rules a sandbox game on a map with UMS content is played under. */
export type SandboxRules = 'map' | 'melee'

export const RESOURCE_CHOICES = [undefined, 10_000, 100_000] as const
export type ResourceChoice = (typeof RESOURCE_CHOICES)[number]

/**
 * The choices made the last time a sandbox game was set up, to start the next one with. Start
 * locations and the slot played only make sense on the map they were picked on, so they're only
 * kept for the map last set up.
 */
export interface RememberedSandboxSetup {
  race: RaceChar
  computerRaces: RaceChar[]
  /** Whether each computer's AI is off, in the order of `computerRaces`. */
  computerAiOff?: boolean[]
  /** Whether each computer is the user's ally under teams, in the order of `computerRaces`. */
  computerAllies?: boolean[]
  teams: SandboxTeams
  rules: SandboxRules
  resources?: ResourceChoice
  cheats: SandboxCheat[]
  mapId?: SbMapId
  startLocation?: number
  /** Each computer's start location, in the order of `computerRaces` (`null` for none). */
  computerStartLocations?: Array<number | null>
  umsPlayerId?: number
}

const REMEMBERED_SETUP_KEY = 'sandbox.lastSetup'

export const DEFAULT_SETUP: RememberedSandboxSetup = {
  race: 't',
  computerRaces: [],
  teams: 'freeForAll',
  rules: 'map',
  cheats: [],
}

function toRaceChar(value: unknown): RaceChar | undefined {
  return ALL_RACE_CHARS.find(r => r === value)
}

function toSlot(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < 8
    ? value
    : undefined
}

function validateRememberedSetup(value: unknown): RememberedSandboxSetup | undefined {
  if (!value || typeof value !== 'object') {
    return undefined
  }
  const v = value as Record<string, unknown>
  const resources = RESOURCE_CHOICES.find(r => r !== undefined && r === v.resources)
  const cheats: unknown[] = Array.isArray(v.cheats) ? v.cheats : []
  return {
    race: toRaceChar(v.race) ?? DEFAULT_SETUP.race,
    computerRaces: Array.isArray(v.computerRaces)
      ? v.computerRaces.map(r => toRaceChar(r) ?? 'r').slice(0, 7)
      : [],
    computerAiOff: Array.isArray(v.computerAiOff)
      ? v.computerAiOff.map(off => off === true).slice(0, 7)
      : undefined,
    computerAllies: Array.isArray(v.computerAllies)
      ? v.computerAllies.map(ally => ally === true).slice(0, 7)
      : undefined,
    // Teams were once only the user against every computer, which is teams without allies.
    teams: v.teams === 'teams' || v.teams === 'versusComputers' ? 'teams' : 'freeForAll',
    rules: v.rules === 'melee' ? 'melee' : 'map',
    resources,
    cheats: ALL_SANDBOX_CHEATS.filter(c => cheats.includes(c)),
    mapId: typeof v.mapId === 'string' ? (v.mapId as SbMapId) : undefined,
    startLocation: toSlot(v.startLocation),
    computerStartLocations: Array.isArray(v.computerStartLocations)
      ? v.computerStartLocations.map(l => toSlot(l) ?? null)
      : undefined,
    umsPlayerId: toSlot(v.umsPlayerId),
  }
}

/** Returns the choices of the user's last sandbox setup, and a function that replaces them. */
export function useRememberedSetup() {
  return useUserLocalStorageValue(REMEMBERED_SETUP_KEY, DEFAULT_SETUP, validateRememberedSetup)
}

/** Returns the choices of the last sandbox setup of the user `userId`. */
export function readRememberedSetup(userId: SbUserId): RememberedSandboxSetup {
  return (
    validateRememberedSetup(getUserLocalStorageValue(userId, REMEMBERED_SETUP_KEY)) ?? DEFAULT_SETUP
  )
}

/** Returns `remembered` with one computer of any race in place of its computers, or with none. */
export function againstComputer(
  remembered: ReadonlyDeep<RememberedSandboxSetup>,
  against: boolean,
): RememberedSandboxSetup {
  return {
    ...remembered,
    cheats: Array.from(remembered.cheats),
    computerRaces: against ? ['r'] : [],
    computerAiOff: undefined,
    computerAllies: undefined,
    computerStartLocations: undefined,
  }
}

/** Everything chosen for a sandbox game on a map, whichever rules it ends up played under. */
export interface SandboxChoices {
  race: RaceChar
  startLocation?: number
  computers: ReadonlyArray<SandboxComputer>
  teams: SandboxTeams
  /** The rules wanted, on a map that can be played under its own settings. */
  rules: SandboxRules
  umsPlayerId?: number
  resources?: ResourceChoice
  cheats: ReadonlyArray<SandboxCheat>
}

/** The ids of the player slots a person can take when `map` is played under its own settings. */
function humanSlotIds(map: ReadonlyDeep<MapInfoJson>): number[] {
  return map.mapData.umsForces.flatMap(f => f.players.filter(p => !p.computer).map(p => p.id))
}

/**
 * Returns the rules a sandbox game on `map` is played under when `wanted` ones are asked for: its
 * own settings only where it has any, and a slot for a person under them.
 */
export function rulesOn(map: ReadonlyDeep<MapInfoJson>, wanted: SandboxRules): SandboxRules {
  const hasUmsContent = map.kind === 'ums' || map.mapData.umsContent === true
  return hasUmsContent && humanSlotIds(map).length ? wanted : 'melee'
}

/** How the players are teamed up: teams take at least two computers. */
export function teamsWith(computerCount: number, wanted: SandboxTeams): SandboxTeams {
  return computerCount >= 2 ? wanted : 'freeForAll'
}

/**
 * Returns what `remembered` chooses on `map`: as many of its computers as the map has room for, and
 * its start locations and slot only if they were picked on this map and are still there.
 */
export function rememberedChoicesFor(
  map: ReadonlyDeep<MapInfoJson>,
  remembered: ReadonlyDeep<RememberedSandboxSetup>,
): SandboxChoices {
  const { width, height, startLocations, slots } = map.mapData
  const locations = nameStartLocations(startLocations, width, height)
  const forMap = remembered.mapId === map.id ? remembered : undefined
  const taken = new Set<number>()
  const takeLocation = (slot: number | null | undefined) => {
    if (typeof slot !== 'number' || taken.has(slot) || !locations.some(l => l.slot === slot)) {
      return undefined
    }
    taken.add(slot)
    return slot
  }

  const humanIds = humanSlotIds(map)
  return {
    race: remembered.race,
    startLocation: takeLocation(forMap?.startLocation),
    computers: remembered.computerRaces.slice(0, Math.max(1, slots) - 1).map((race, i) => ({
      race,
      startLocation: takeLocation(forMap?.computerStartLocations?.[i]),
      aiOff: remembered.computerAiOff?.[i] === true,
      ally: remembered.computerAllies?.[i] === true,
    })),
    teams: remembered.teams,
    rules: remembered.rules,
    umsPlayerId: humanIds.find(id => id === forMap?.umsPlayerId) ?? humanIds[0],
    resources: remembered.resources,
    cheats: remembered.cheats,
  }
}

/** Returns what to remember of `choices` made for a sandbox game on `map`. */
export function rememberChoices(
  map: ReadonlyDeep<MapInfoJson>,
  choices: SandboxChoices,
): RememberedSandboxSetup {
  const { race, startLocation, computers, teams, rules, umsPlayerId, resources, cheats } = choices
  return {
    race,
    computerRaces: computers.map(c => c.race),
    computerAiOff: computers.map(c => c.aiOff === true),
    computerAllies: computers.map(c => c.ally === true),
    teams,
    rules,
    resources,
    cheats: Array.from(cheats),
    mapId: map.id,
    startLocation,
    computerStartLocations: computers.map(c => c.startLocation ?? null),
    umsPlayerId,
  }
}

/** Returns the setup of the sandbox game on `map` that `choices` describe. */
export function setupFromChoices(
  map: ReadonlyDeep<MapInfoJson>,
  choices: SandboxChoices,
): SandboxSetup {
  const { race, startLocation, computers, teams, rules, umsPlayerId, resources, cheats } = choices
  const conditions = { resources, cheats }
  return rulesOn(map, rules) === 'melee'
    ? {
        ...conditions,
        rules: 'melee',
        race,
        startLocation,
        computers: computers.map(c => ({
          race: c.race,
          startLocation: c.startLocation,
          aiOff: c.aiOff,
          ally: c.ally,
        })),
        teams: teamsWith(computers.length, teams),
      }
    : { ...conditions, rules: 'map', race, umsPlayerId }
}
