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

export interface ScrHotkeyActionInfo {
  /** Column on the command card, 1-3 from the left. */
  readonly x: number
  /** Row on the command card, 1-3 from the top. */
  readonly y: number
  /** The key SC:R binds the command to out of the box. */
  readonly defaultKey: string
  /** The command's frame in SC:R's cmdicons. */
  readonly icon: number
}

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

/** Every command's key, or `null` for a command left without one. */
export type ScrHotkeyKeys = Record<ScrHotkeyAction, string | null>

/** Where SC:R's settings file keeps a command's key: `STR_<command>=<key>` lines in one string. */
export const SCR_HOTKEYS_SETTING = 'Hotkeys'
/** The settings group that holds which hotkey profile is active. */
export const SCR_GENERAL_SETTINGS = 'General settings'
export const SCR_HOTKEY_PROFILE_SETTING = 'Starcraft-Active Hotkey Profile'
/** The profile SC:R's hotkey editor saves a player's own keys to, and reads `Hotkeys` from. */
export const SCR_CUSTOM_HOTKEY_PROFILE = '$device'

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

/** The bindings that give every command its key in `keys`, leaving out commands without one. */
export function toScrHotkeyBindings(keys: Readonly<ScrHotkeyKeys>): ScrHotkeyBindings {
  const bindings: ScrHotkeyBindings = {}
  for (const action of ALL_SCR_HOTKEY_ACTIONS) {
    const key = keys[action]
    if (key !== null && key !== SCR_HOTKEY_ACTIONS[action].defaultKey) {
      bindings[action] = key
    }
  }
  return bindings
}

/**
 * Reads a player's command bindings out of SC:R's settings, as SC:R applies them: the `Hotkeys`
 * lines count only while the custom profile is the active one. Lines for commands or keys the
 * editor doesn't know are left out.
 */
export function parseScrHotkeySettings(
  settings: Readonly<Record<string, unknown>>,
): ScrHotkeyBindings {
  const general = settings[SCR_GENERAL_SETTINGS]
  const profile =
    typeof general === 'object' && general !== null
      ? (general as Record<string, unknown>)[SCR_HOTKEY_PROFILE_SETTING]
      : undefined
  const hotkeys = settings[SCR_HOTKEYS_SETTING]
  if (profile !== SCR_CUSTOM_HOTKEY_PROFILE || typeof hotkeys !== 'string') {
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
 * Writes `bindings` into SC:R's settings the way its hotkey editor saves: every command's line in
 * `Hotkeys`, and the custom profile made active. Lines `settings` already holds for commands the
 * editor doesn't know are kept, as are the other settings in the profile's group.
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

  const general = settings[SCR_GENERAL_SETTINGS]
  return {
    ...settings,
    [SCR_HOTKEYS_SETTING]: lines.join('\n') + '\n',
    [SCR_GENERAL_SETTINGS]: {
      ...(typeof general === 'object' && general !== null ? general : {}),
      [SCR_HOTKEY_PROFILE_SETTING]: SCR_CUSTOM_HOTKEY_PROFILE,
    },
  }
}

/** Every command card some unit shows, each once per unit that shows it. */
function allCards(): Iterable<ScrHotkeyCard> {
  return SCR_HOTKEY_UNITS.flatMap(unit => unit.cards)
}

/**
 * Binds `action` to `key` the way SC:R's hotkey editor does: any other command sharing a command
 * card with `action` that was on `key` is left without a key, for the player to bind again.
 */
export function rebindScrHotkey(
  keys: Readonly<ScrHotkeyKeys>,
  action: ScrHotkeyAction,
  key: string,
): ScrHotkeyKeys {
  const result = { ...keys, [action]: key }
  for (const card of allCards()) {
    if (!card.actions.includes(action)) {
      continue
    }
    for (const other of card.actions) {
      if (other !== action && result[other] === key) {
        result[other] = null
      }
    }
  }
  return result
}

/** The units whose command cards show `action`, for naming who a binding is shared with. */
export function unitsWithScrHotkey(action: ScrHotkeyAction): ScrHotkeyUnit[] {
  return SCR_HOTKEY_UNITS.filter(unit => unit.cards.some(card => card.actions.includes(action)))
}
