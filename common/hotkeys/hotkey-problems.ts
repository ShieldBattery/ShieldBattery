import { SCR_HOTKEY_UNITS, ScrHotkeyAction } from './scr-hotkey-data'
import { ALL_SCR_HOTKEY_ACTIONS, ScrHotkeyKeys, ScrHotkeyUnit } from './scr-hotkeys'

/** What stops a command's key from being saved as it is. */
export type HotkeyProblem =
  /** It has no key. */
  | { kind: 'unassigned' }
  /** The commands in `with` are on the same key, on a command card they share with it. */
  | { kind: 'conflict'; with: ScrHotkeyAction[] }

export type HotkeyProblemKind = HotkeyProblem['kind']

export type HotkeyProblems = ReadonlyMap<ScrHotkeyAction, HotkeyProblem>

/** Finds the commands that can't be saved with the keys they have in `keys`. */
export function findHotkeyProblems(keys: Readonly<ScrHotkeyKeys>): HotkeyProblems {
  const problems = new Map<ScrHotkeyAction, HotkeyProblem>()
  for (const action of ALL_SCR_HOTKEY_ACTIONS) {
    if (keys[action] === null) {
      problems.set(action, { kind: 'unassigned' })
    }
  }
  for (const card of SCR_HOTKEY_UNITS.flatMap(unit => unit.cards)) {
    for (const action of card.actions) {
      const key = keys[action]
      if (key === null) {
        continue
      }
      for (const other of card.actions) {
        if (other === action || keys[other] !== key) {
          continue
        }
        const existing = problems.get(action)
        if (existing?.kind !== 'conflict') {
          problems.set(action, { kind: 'conflict', with: [other] })
        } else if (!existing.with.includes(other)) {
          existing.with.push(other)
        }
      }
    }
  }
  return problems
}

/** How many commands have no key, and how many clash with another. */
export function countHotkeyProblems(problems: HotkeyProblems): {
  unassigned: number
  conflicting: number
} {
  let unassigned = 0
  for (const problem of problems.values()) {
    if (problem.kind === 'unassigned') {
      unassigned += 1
    }
  }
  return { unassigned, conflicting: problems.size - unassigned }
}

/** The worst problem among the commands `units` show: a conflict over a command without a key. */
export function worstHotkeyProblem(
  units: ReadonlyArray<ScrHotkeyUnit>,
  problems: HotkeyProblems,
): HotkeyProblemKind | undefined {
  let worst: HotkeyProblemKind | undefined
  for (const action of units.flatMap(unit => unit.cards.flatMap(card => card.actions))) {
    const kind = problems.get(action)?.kind
    if (kind === 'conflict') {
      return kind
    }
    worst ??= kind
  }
  return worst
}
