/**
 * Generates the command hotkey tables the game hotkey settings are built on, from a local
 * StarCraft: Remastered install.
 *
 * SC:R's own hotkey editor is a web panel (`webui/dist/HotkeyPanel/HotkeyPanel.js`) that carries its
 * whole model inline: every rebindable command with its spot on the command card, and every unit
 * with the command cards it shows. Commands are named there by their stat_txt string id, and
 * `rez/stat_txt.json` gives each one its key name (the `STR_*` name the game's `Hotkeys` setting
 * uses), its default key (the first character of its text) and its English label. Both files are
 * read straight out of the install.
 *
 * Usage (run from repo root):
 *   pnpm run gen-scr-hotkeys -- [<StarCraft install folder>]
 *
 * The install folder defaults to `C:\Program Files (x86)\StarCraft`. Writes
 * `common/hotkeys/scr-hotkey-data.ts` and `client/settings/game/hotkeys/scr-hotkey-labels.ts`.
 */

import { CascStorage } from '@shieldbattery/broodcasc'
import { nodeFiles } from '@shieldbattery/broodcasc/node'
import { execSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'

const DATA_OUT = path.join('common', 'hotkeys', 'scr-hotkey-data.ts')
const LABELS_OUT = path.join('client', 'settings', 'game', 'hotkeys', 'scr-hotkey-labels.ts')

const PANEL_PATH = 'webui/dist/HotkeyPanel/HotkeyPanel.js'
const STAT_TXT_PATH = 'locales/enUS/Assets/rez/stat_txt.json'

// The hotkey panel's model ------------------------------------------------------------------------

interface PanelAction {
  id: number
  x: number
  y: number
  icon: string
}

interface PanelUnit {
  locKey: string
  type: string
  icon: string
  actionCards: Array<{ label: string; actions: PanelAction[] }>
}

/**
 * Runs the bundle module that defines the panel's `Actions` and `Units` tables and returns its
 * exports. The module is pure data: object literals referring to each other.
 */
function readPanelModel(bundle: string): {
  Actions: Record<string, PanelAction>
  Units: Record<string, PanelUnit[]>
} {
  const start = bundle.indexOf('var i=e.Actions=')
  if (start === -1) {
    throw new Error('Found no Actions table in the hotkey panel')
  }
  const fnHead = 'function(n,e,t)'
  const bodyStart = bundle.lastIndexOf(fnHead + '{', start) + fnHead.length
  let depth = 0
  let end = -1
  for (let i = bodyStart; i < bundle.length; i++) {
    const c = bundle[i]
    if (c === '"') {
      i++
      while (bundle[i] !== '"') {
        if (bundle.charCodeAt(i) === 92) {
          i++
        }
        i++
      }
    } else if (c === '{') {
      depth++
    } else if (c === '}') {
      depth--
      if (depth === 0) {
        end = i
        break
      }
    }
  }
  const exportsObject: any = {}
  vm.runInNewContext(bundle.slice(bodyStart + 1, end), { e: exportsObject, Object })
  return exportsObject
}

// stat_txt ------------------------------------------------------------------------------------

interface StatTxtString {
  key: string
  value: string
}

/** Reads stat_txt.json as a list indexed by string id - 1 (string ids start at 1). */
function readStatTxt(json: Buffer): StatTxtString[] {
  const entries: Array<{ Key: string; Value: string }> = JSON.parse(json.toString('utf8'))
  return entries.map(entry => ({
    key: entry.Key,
    // Control characters are stored as literal `\uXXXX` escapes inside the JSON string.
    value: entry.Value.replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) =>
      String.fromCharCode(parseInt(hex, 16)),
    ).replace(/\\n/g, '\n'),
  }))
}

/**
 * A button string is its hotkey, a button kind code, then its text (with color codes marking the
 * hotkey letter), optionally followed by a second line naming who uses it.
 */
function parseButtonString(value: string): { defaultKey: string; label: string } {
  const defaultKey = value[0].toLowerCase()
  const text = value.slice(1).split('\n')[0]
  // eslint-disable-next-line no-control-regex
  const label = text.replace(/[\u0000-\u001f]/g, '').trim()
  return { defaultKey, label }
}

/**
 * A unit's name without the race stat_txt starts most of them with, which the editor already shows
 * as the tab the unit is listed under.
 */
function unitName(value: string): string {
  return value
    .split('\u0000')[0]
    .replace(/^(Terran|Protoss|Zerg) /, '')
    .trim()
}

// Output -------------------------------------------------------------------------------------

const CARD_KINDS: Record<string, string> = {
  general: 'general',
  basicStructure: 'basicStructures',
  advancedStructure: 'advancedStructures',
  generalUncloaked: 'uncloaked',
  generalCloaked: 'cloaked',
  generalTankMode: 'tankMode',
  generalSiegeMode: 'siegeMode',
  generalLifted: 'lifted',
  generalBurrowed: 'burrowed',
}

const UNIT_KINDS: Record<string, string> = {
  ground: 'ground',
  air: 'air',
  'basic-building': 'basicBuilding',
  'advanced-building': 'advancedBuilding',
}

/** `STR_MAKE_T_MARINE` -> `makeTMarine`, for translation keys. */
function camelKey(stringKey: string): string {
  return stringKey
    .replace(/^STR_/, '')
    .toLowerCase()
    .replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase())
}

function iconFrame(icon: string): number {
  const match = /cmdicons\.(\d+)\.png/.exec(icon)
  if (!match) {
    throw new Error(`Unexpected icon ${icon}`)
  }
  return Number(match[1])
}

function main() {
  const args = process.argv.slice(2).filter(arg => arg !== '--')
  const installDir = args[0] ?? 'C:\\Program Files (x86)\\StarCraft'
  const storage = new CascStorage(nodeFiles(installDir))
  const model = readPanelModel(Buffer.from(storage.readFile(PANEL_PATH)).toString('utf8'))
  const statTxt = readStatTxt(Buffer.from(storage.readFile(STAT_TXT_PATH)))
  storage.free()
  const stringAt = (id: number) => statTxt[id - 1]

  const actions = Object.values(model.Actions)
    .map(action => {
      const string = stringAt(action.id)
      return {
        key: string.key,
        ...parseButtonString(string.value),
        x: action.x,
        y: action.y,
        icon: iconFrame(action.icon),
      }
    })
    .sort((a, b) => a.key.localeCompare(b.key))

  const units: Array<{
    race: string
    unitId: number
    name: string
    kind: string
    icon: number
    cards: Array<{ kind: string; actions: string[] }>
  }> = []
  for (const [race, raceUnits] of Object.entries(model.Units)) {
    for (const unit of raceUnits) {
      const unitId = unit.locKey === 'FIRST_UNIT_STRING' ? 0 : Number(unit.locKey.split('_').pop())
      units.push({
        race,
        unitId,
        name: unitName(stringAt(unitId + 1).value),
        kind: UNIT_KINDS[unit.type],
        icon: iconFrame(unit.icon),
        cards: unit.actionCards.map(card => {
          const kind = CARD_KINDS[card.label]
          if (!kind) {
            throw new Error(`Unknown command card ${card.label}`)
          }
          return { kind, actions: card.actions.map(action => stringAt(action.id).key) }
        }),
      })
    }
  }

  const header = [
    '// Generated by tools/gen-scr-hotkeys.ts from StarCraft: Remastered. Do not edit by hand; run',
    '// `pnpm run gen-scr-hotkeys` after a game patch changes the hotkey editor.',
    '',
  ]

  const data = [
    ...header,
    "import type { ScrHotkeyActionInfo, ScrHotkeyUnit } from './scr-hotkeys'",
    '',
    '/**',
    ' * Every command SC:R lets a player rebind, by the name its `Hotkeys` setting stores it under: its',
    ' * column and row on the command card (1-3 each), its default key and its icon frame in cmdicons.',
    ' */',
    'export const SCR_HOTKEY_ACTIONS = {',
    ...actions.map(
      a =>
        `  ${a.key}: { x: ${a.x}, y: ${a.y}, defaultKey: ${JSON.stringify(a.defaultKey)}, icon: ${a.icon} },`,
    ),
    '} as const satisfies Record<string, ScrHotkeyActionInfo>',
    '',
    'export type ScrHotkeyAction = keyof typeof SCR_HOTKEY_ACTIONS',
    '',
    '/** The units SC:R lists in its hotkey editor, in its order, with the command cards each shows. */',
    'export const SCR_HOTKEY_UNITS: ReadonlyArray<ScrHotkeyUnit> = [',
    ...units.map(
      u =>
        `  { race: '${u.race}', unitId: ${u.unitId}, kind: '${u.kind}', icon: ${u.icon}, cards: [${u.cards
          .map(c => `{ kind: '${c.kind}', actions: [${c.actions.map(a => `'${a}'`).join(', ')}] }`)
          .join(', ')}] },`,
    ),
    ']',
    '',
  ]

  const unitNames = new Map<number, string>()
  for (const unit of units) {
    unitNames.set(unit.unitId, unit.name)
  }

  const labels = [
    ...header,
    "import type { TFunction } from 'i18next'",
    "import type { ScrHotkeyAction } from '../../../../common/hotkeys/scr-hotkey-data'",
    '',
    '/** The name SC:R gives a rebindable command. */',
    'export function getScrHotkeyActionLabel(action: ScrHotkeyAction, t: TFunction): string {',
    '  switch (action) {',
    ...actions.flatMap(a => [
      `    case '${a.key}':`,
      `      return t('settings.game.hotkeys.commands.${camelKey(a.key)}', ${JSON.stringify(a.label)})`,
    ]),
    '    default:',
    '      return action satisfies never',
    '  }',
    '}',
    '',
    '/** The name of a unit SC:R lists in its hotkey editor, by unit id. */',
    'export function getScrHotkeyUnitName(unitId: number, t: TFunction): string {',
    '  switch (unitId) {',
    ...Array.from(unitNames.entries())
      .sort(([a], [b]) => a - b)
      .flatMap(([unitId, name]) => [
        `    case ${unitId}:`,
        `      return t('settings.game.hotkeys.units.unit${unitId}', ${JSON.stringify(name)})`,
      ]),
    '    default:',
    "      return t('settings.game.hotkeys.units.unknown', 'Unknown unit')",
    '  }',
    '}',
    '',
  ]

  fs.mkdirSync(path.dirname(DATA_OUT), { recursive: true })
  fs.mkdirSync(path.dirname(LABELS_OUT), { recursive: true })
  fs.writeFileSync(DATA_OUT, data.join('\n'))
  fs.writeFileSync(LABELS_OUT, labels.join('\n'))
  execSync(`pnpm exec oxfmt "${DATA_OUT}" "${LABELS_OUT}"`, { stdio: 'inherit' })
  console.log(`Wrote ${actions.length} commands and ${units.length} units`)
}

main()
