import { describe, expect, test } from 'vitest'
import {
  getActiveAlternateRace,
  getAlternateRaceBlocker,
  RaceSelection,
  selectMainRace,
  toggleAlternateRace,
} from './race-selection'

const zergOnly: RaceSelection = { race: 'z', useAlternateRace: false, alternateRace: 'z' }
const zergThenProtoss: RaceSelection = { race: 'z', useAlternateRace: true, alternateRace: 'p' }

describe('matchmaking/race-selection', () => {
  test('changing the main race keeps the alternate race', () => {
    expect(selectMainRace(zergThenProtoss, 't')).toEqual({
      race: 't',
      useAlternateRace: true,
      alternateRace: 'p',
    })
  })

  test('making the alternate race the main race swaps them', () => {
    expect(selectMainRace(zergThenProtoss, 'p')).toEqual({
      race: 'p',
      useAlternateRace: true,
      alternateRace: 'z',
    })
  })

  test('an unused alternate race is not swapped in', () => {
    const selection: RaceSelection = { race: 'z', useAlternateRace: false, alternateRace: 'p' }
    expect(selectMainRace(selection, 'p')).toEqual({
      race: 'p',
      useAlternateRace: false,
      alternateRace: 'p',
    })
  })

  test('random turns the alternate race off', () => {
    const result = selectMainRace(zergThenProtoss, 'r')
    expect(result).toEqual({ race: 'r', useAlternateRace: false, alternateRace: 'p' })
    expect(getActiveAlternateRace(result)).toBeUndefined()
  })

  test('picking a first race', () => {
    expect(
      selectMainRace({ race: null, useAlternateRace: false, alternateRace: 'z' }, 't').race,
    ).toBe('t')
  })

  test('toggling the alternate race sets, replaces and clears it', () => {
    const protoss = toggleAlternateRace(zergOnly, 'p')
    expect(getActiveAlternateRace(protoss)).toBe('p')
    const terran = toggleAlternateRace(protoss, 't')
    expect(getActiveAlternateRace(terran)).toBe('t')
    expect(getActiveAlternateRace(toggleAlternateRace(terran, 't'))).toBeUndefined()
  })

  test('a stored alternate race equal to the main race does not count as active', () => {
    expect(
      getActiveAlternateRace({ race: 'z', useAlternateRace: true, alternateRace: 'z' }),
    ).toBeUndefined()
  })

  test.each([
    ['random', zergOnly, 'r'],
    ['noMainRace', { ...zergOnly, race: null }, 'p'],
    ['mainIsRandom', { ...zergOnly, race: 'r' }, 'p'],
    ['isMainRace', zergOnly, 'z'],
  ] as const)('%s blocks the alternate race', (blocker, selection, race) => {
    expect(getAlternateRaceBlocker(selection, race)).toBe(blocker)
    expect(toggleAlternateRace(selection, race)).toEqual(selection)
  })

  test('other races can be the alternate race', () => {
    expect(getAlternateRaceBlocker(zergOnly, 'p')).toBeUndefined()
  })
})
