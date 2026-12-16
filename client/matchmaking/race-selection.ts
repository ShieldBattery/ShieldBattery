import { AssignedRaceChar, RaceChar } from '../../common/races'

/** The race settings of one matchmaking mode. */
export interface RaceSelection {
  race: RaceChar | null
  useAlternateRace: boolean
  alternateRace: AssignedRaceChar
}

/** Returns the race that would be played in mirror matchups, if there is one. */
export function getActiveAlternateRace(selection: RaceSelection): AssignedRaceChar | undefined {
  const { race, useAlternateRace, alternateRace } = selection
  return useAlternateRace && race && race !== 'r' && alternateRace !== race
    ? alternateRace
    : undefined
}

/**
 * Makes `race` the main race. Picking the current alternate race swaps the two, and picking random
 * turns the alternate race off, as random can't be combined with one.
 */
export function selectMainRace(selection: RaceSelection, race: RaceChar): RaceSelection {
  if (race === 'r') {
    return { ...selection, race, useAlternateRace: false }
  }
  if (getActiveAlternateRace(selection) === race) {
    // An active alternate race implies that the main race is an assigned one
    return { ...selection, race, alternateRace: selection.race as AssignedRaceChar }
  }
  return { ...selection, race }
}

export type AlternateRaceBlocker = 'random' | 'noMainRace' | 'mainIsRandom' | 'isMainRace'

/** Returns why `race` can't be used as the alternate race, or `undefined` if it can be. */
export function getAlternateRaceBlocker(
  selection: RaceSelection,
  race: RaceChar,
): AlternateRaceBlocker | undefined {
  if (race === 'r') {
    return 'random'
  }
  if (!selection.race) {
    return 'noMainRace'
  }
  if (selection.race === 'r') {
    return 'mainIsRandom'
  }
  return selection.race === race ? 'isMainRace' : undefined
}

/** Makes `race` the alternate race, or turns the alternate race off if it already was `race`. */
export function toggleAlternateRace(selection: RaceSelection, race: RaceChar): RaceSelection {
  if (race === 'r' || getAlternateRaceBlocker(selection, race)) {
    return selection
  }
  return getActiveAlternateRace(selection) === race
    ? { ...selection, useAlternateRace: false }
    : { ...selection, useAlternateRace: true, alternateRace: race }
}
