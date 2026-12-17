import { SCR_HOTKEY_ACTIONS, SCR_HOTKEY_UNITS, ScrHotkeyAction } from './scr-hotkey-data'

export type ScrHotkeyRace = 'terran' | 'protoss' | 'zerg'

export const ALL_SCR_HOTKEY_RACES: ReadonlyArray<ScrHotkeyRace> = ['terran', 'protoss', 'zerg']

/** How SC:R's hotkey editor groups a unit: units by where they move, buildings by tech tier. */
export type ScrHotkeyUnitKind = 'ground' | 'air' | 'basicBuilding' | 'advancedBuilding'

export const ALL_SCR_HOTKEY_UNIT_KINDS: ReadonlyArray<ScrHotkeyUnitKind> = [
  'ground',
  'air',
  'basicBuilding',
  'advancedBuilding',
]

/**
 * Which of a unit's command cards this is. Most units show one; some show another for a state they
 * can be in (sieged, cloaked, lifted off, burrowed), and workers show their build menus.
 */
export type ScrHotkeyCardKind =
  | 'general'
  | 'basicStructures'
  | 'advancedStructures'
  | 'uncloaked'
  | 'cloaked'
  | 'tankMode'
  | 'siegeMode'
  | 'lifted'
  | 'burrowed'

export interface ScrHotkeyCard {
  readonly kind: ScrHotkeyCardKind
  readonly actions: ReadonlyArray<ScrHotkeyAction>
}

export interface ScrHotkeyUnit {
  readonly race: ScrHotkeyRace
  readonly unitId: number
  readonly kind: ScrHotkeyUnitKind
  /** The unit's frame in SC:R's cmdicons. */
  readonly icon: number
  readonly cards: ReadonlyArray<ScrHotkeyCard>
}

/** The units SC:R's hotkey editor lists, in its order. */
export const ALL_SCR_HOTKEY_UNITS: ReadonlyArray<ScrHotkeyUnit> = SCR_HOTKEY_UNITS

/**
 * Where `action` sits on `unit`'s command cards.
 *
 * SC:R's hotkey editor knows one spot per command. The game has another one for the rally point of
 * Zerg town halls, whose usual spot is the Overlord speed upgrade's on a Lair and a Hive.
 */
export function getScrHotkeyPosition(
  unit: ScrHotkeyUnit,
  action: ScrHotkeyAction,
): { x: number; y: number } {
  if (unit.race === 'zerg' && action === 'STR_RALLYPOINT') {
    return { x: 2, y: 1 }
  }
  const { x, y } = SCR_HOTKEY_ACTIONS[action]
  return { x, y }
}

export const ALL_SCR_HOTKEY_ACTIONS = Object.keys(SCR_HOTKEY_ACTIONS) as ScrHotkeyAction[]

/**
 * The keys SC:R's hotkey editor accepts for a command: a letter, or one of the punctuation keys
 * beside them. Stored lowercase, the way the game's `Hotkeys` setting holds them.
 */
export const SCR_HOTKEY_KEYS: ReadonlySet<string> = new Set(
  "abcdefghijklmnopqrstuvwxyz`',.;[\\]".split(''),
)

export function isScrHotkeyKey(key: unknown): key is string {
  return typeof key === 'string' && SCR_HOTKEY_KEYS.has(key)
}

export function isScrHotkeyAction(action: unknown): action is ScrHotkeyAction {
  return typeof action === 'string' && Object.hasOwn(SCR_HOTKEY_ACTIONS, action)
}

/**
 * The commands a player has bound to something other than SC:R's default key. A command that isn't
 * listed is on its default.
 */
export type ScrHotkeyBindings = Partial<Record<ScrHotkeyAction, string>>

/** Every command's key. */
export type ScrHotkeyKeys = Record<ScrHotkeyAction, string>

/**
 * Where SC:R's settings file keeps commands' keys: `STR_<command>=<key>` lines in one string.
 *
 * The game applies these whenever the setting exists. Nothing else in the file turns them on or
 * off, including which hotkey profile its editor last had selected and `Starcraft-Game Custom
 * Hotkeys`, which is an option for games created through Battle.net.
 */
export const SCR_HOTKEYS_SETTING = 'Hotkeys'

export function isScrHotkeyBindings(value: unknown): value is ScrHotkeyBindings {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false
  }
  return Object.entries(value).every(
    ([action, key]) => isScrHotkeyAction(action) && isScrHotkeyKey(key),
  )
}

/** Every command's key under `bindings`. */
export function resolveScrHotkeys(bindings: Readonly<ScrHotkeyBindings>): ScrHotkeyKeys {
  const keys = {} as ScrHotkeyKeys
  for (const action of ALL_SCR_HOTKEY_ACTIONS) {
    keys[action] = bindings[action] ?? SCR_HOTKEY_ACTIONS[action].defaultKey
  }
  return keys
}

/** The bindings that give every command its key in `keys`. */
export function toScrHotkeyBindings(keys: Readonly<ScrHotkeyKeys>): ScrHotkeyBindings {
  const bindings: ScrHotkeyBindings = {}
  for (const action of ALL_SCR_HOTKEY_ACTIONS) {
    const key = keys[action]
    if (key !== SCR_HOTKEY_ACTIONS[action].defaultKey) {
      bindings[action] = key
    }
  }
  return bindings
}

/**
 * Reads a player's command bindings out of SC:R's settings. Lines for commands or keys the editor
 * doesn't know are left out.
 */
export function parseScrHotkeySettings(
  settings: Readonly<Record<string, unknown>>,
): ScrHotkeyBindings {
  const hotkeys = settings[SCR_HOTKEYS_SETTING]
  if (typeof hotkeys !== 'string') {
    return {}
  }

  const bindings: ScrHotkeyBindings = {}
  for (const line of hotkeys.split(/\r?\n/)) {
    const separator = line.indexOf('=')
    const action = line.slice(0, separator)
    const key = line.slice(separator + 1).toLowerCase()
    if (
      separator > 0 &&
      isScrHotkeyAction(action) &&
      isScrHotkeyKey(key) &&
      key !== SCR_HOTKEY_ACTIONS[action].defaultKey
    ) {
      bindings[action] = key
    }
  }
  return bindings
}

/**
 * Writes `bindings` into SC:R's settings the way its hotkey editor saves: a line in `Hotkeys` for
 * every command. Lines `settings` already holds for commands the editor doesn't know are kept.
 */
export function applyScrHotkeySettings(
  settings: Readonly<Record<string, unknown>>,
  bindings: Readonly<ScrHotkeyBindings>,
): Record<string, unknown> {
  const keys = resolveScrHotkeys(bindings)
  const lines = ALL_SCR_HOTKEY_ACTIONS.map(action => `${action}=${keys[action]}`)
  const existing = settings[SCR_HOTKEYS_SETTING]
  if (typeof existing === 'string') {
    for (const line of existing.split(/\r?\n/)) {
      const action = line.slice(0, line.indexOf('='))
      if (action && !isScrHotkeyAction(action)) {
        lines.push(line)
      }
    }
  }
  return { ...settings, [SCR_HOTKEYS_SETTING]: lines.join('\n') + '\n' }
}

/** For each command, the commands that appear on some command card together with it. */
const cardNeighbors: ReadonlyMap<ScrHotkeyAction, ReadonlySet<ScrHotkeyAction>> = (() => {
  const neighbors = new Map<ScrHotkeyAction, Set<ScrHotkeyAction>>()
  for (const { actions } of ALL_SCR_HOTKEY_UNITS.flatMap(unit => unit.cards)) {
    for (const action of actions) {
      const others = neighbors.get(action) ?? new Set()
      neighbors.set(action, others)
      for (const other of actions) {
        if (other !== action) {
          others.add(other)
        }
      }
    }
  }
  return neighbors
})()

/** The commands on `key` in `keys` that share a command card with `action`. */
function neighborsOnKey(
  keys: Readonly<ScrHotkeyKeys>,
  action: ScrHotkeyAction,
  key: string,
): ScrHotkeyAction[] {
  return Array.from(cardNeighbors.get(action) ?? []).filter(other => keys[other] === key)
}

/**
 * The commands that have the same key as another command on one of their command cards, with the
 * commands they share it with. SC:R's own files can hold these, since nothing stops a player from
 * editing them by hand.
 */
export function findScrHotkeyConflicts(
  keys: Readonly<ScrHotkeyKeys>,
): ReadonlyMap<ScrHotkeyAction, ReadonlyArray<ScrHotkeyAction>> {
  const conflicts = new Map<ScrHotkeyAction, ScrHotkeyAction[]>()
  for (const action of ALL_SCR_HOTKEY_ACTIONS) {
    const others = neighborsOnKey(keys, action, keys[action])
    if (others.length > 0) {
      conflicts.set(action, others)
    }
  }
  return conflicts
}

export type ScrHotkeyRebind =
  | {
      kind: 'rebound'
      keys: ScrHotkeyKeys
      /** The commands that had the key, and now have the rebound command's previous one. */
      swapped: ReadonlyArray<ScrHotkeyAction>
    }
  | {
      kind: 'blocked'
      /** The command that has the key. */
      takenBy: ScrHotkeyAction
      /** The command that stops `takenBy` from taking the rebound command's previous key. */
      blockedBy: ScrHotkeyAction
    }

/**
 * Binds `action` to `key`. Two commands on one command card can't share a key, so commands that
 * have it on a card with `action` take the key `action` had. If one of them can't, because yet
 * another command on its cards is on that key, nothing changes.
 */
export function rebindScrHotkey(
  keys: Readonly<ScrHotkeyKeys>,
  action: ScrHotkeyAction,
  key: string,
): ScrHotkeyRebind {
  const previousKey = keys[action]
  const swapped = key === previousKey ? [] : neighborsOnKey(keys, action, key)
  const result = { ...keys, [action]: key }
  for (const other of swapped) {
    result[other] = previousKey
  }
  for (const other of swapped) {
    const blockedBy = neighborsOnKey(result, other, previousKey).at(0)
    if (blockedBy) {
      return { kind: 'blocked', takenBy: other, blockedBy }
    }
  }
  return { kind: 'rebound', keys: result, swapped }
}

/** The units whose command cards show `action`, for naming who a binding is shared with. */
export function unitsWithScrHotkey(action: ScrHotkeyAction): ScrHotkeyUnit[] {
  return ALL_SCR_HOTKEY_UNITS.filter(unit => unit.cards.some(card => card.actions.includes(action)))
}
