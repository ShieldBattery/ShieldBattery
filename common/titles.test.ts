import { describe, expect, test } from 'vitest'
import { MatchmakingDivision } from './matchmaking'
import { PROGRESS_METRICS, ProgressValues } from './progress'
import {
  ALL_TITLE_IDS,
  DEFAULT_TITLE_ID,
  EARNED_TITLES,
  getEarnedTitleIds,
  getNewlyEarnedTitleIds,
  getRequirementMetrics,
  getTitleDefinition,
  getTitleProgress,
  GRANTED_TITLE_IDS,
  isGrantedTitle,
  isRequirementMet,
  isTitleId,
  TitleDivision,
  TitleId,
  TITLES,
  toTitleDivision,
} from './titles'

const HOUR_MS = 60 * 60 * 1000

function earned(values: ProgressValues): TitleId[] {
  return getEarnedTitleIds(values)
}

describe('common/titles#catalog', () => {
  test('defines every title id exactly once', () => {
    expect(TITLES.map(t => t.id).sort()).toEqual([...ALL_TITLE_IDS].sort())
    expect(new Set(TITLES.map(t => t.id)).size).toBe(TITLES.length)
  })

  test('lists titles in the order of ALL_TITLE_IDS', () => {
    expect(TITLES.map(t => t.id)).toEqual([...ALL_TITLE_IDS])
  })

  test('only checks requirements against metrics that exist', () => {
    for (const title of TITLES) {
      for (const metric of getRequirementMetrics(title.requirement)) {
        expect(Object.hasOwn(PROGRESS_METRICS, metric), `${title.id} uses ${metric}`).toBe(true)
      }
    }
  })

  test('has exactly one default title, and it is the default title id', () => {
    const defaults = TITLES.filter(t => t.requirement.kind === 'default')
    expect(defaults.map(t => t.id)).toEqual([DEFAULT_TITLE_ID])
  })
})

describe('common/titles#isTitleId', () => {
  test('accepts known ids', () => {
    expect(isTitleId('novice')).toBe(true)
    expect(isTitleId('developer')).toBe(true)
  })

  test('rejects unknown ids and non-strings', () => {
    expect(isTitleId('notATitle')).toBe(false)
    expect(isTitleId('')).toBe(false)
    expect(isTitleId(undefined)).toBe(false)
    expect(isTitleId(5)).toBe(false)
    expect(isTitleId('toString')).toBe(false)
  })
})

describe('common/titles#getTitleDefinition', () => {
  test('returns the definition for a known id', () => {
    expect(getTitleDefinition('gosu')?.id).toBe('gosu')
  })

  test('returns undefined for an unknown id', () => {
    expect(getTitleDefinition('notATitle')).toBeUndefined()
  })

  test('returns undefined for undefined', () => {
    expect(getTitleDefinition(undefined)).toBeUndefined()
  })
})

describe('common/titles#toTitleDivision', () => {
  test('maps unrated to nothing', () => {
    expect(toTitleDivision(MatchmakingDivision.Unrated)).toBeUndefined()
  })

  test('maps every tier of a division to the same title division', () => {
    expect(toTitleDivision(MatchmakingDivision.Bronze1)).toBe(TitleDivision.Bronze)
    expect(toTitleDivision(MatchmakingDivision.Gold3)).toBe(TitleDivision.Gold)
    expect(toTitleDivision(MatchmakingDivision.Diamond2)).toBe(TitleDivision.Diamond)
    expect(toTitleDivision(MatchmakingDivision.Champion)).toBe(TitleDivision.Champion)
  })
})

describe('common/titles#getEarnedTitleIds', () => {
  test('a user with no progress has earned nothing', () => {
    expect(getEarnedTitleIds({})).toEqual([])
  })

  test('the default title is not an earned title', () => {
    expect(EARNED_TITLES.map(t => t.id)).not.toContain(DEFAULT_TITLE_ID)
    expect(earned({ gamesPlayed: 100000 })).not.toContain(DEFAULT_TITLE_ID)
  })

  test('race tiers unlock at each threshold', () => {
    expect(earned({ raceWinsP: 24 })).toEqual([])
    expect(earned({ raceWinsP: 25 })).toEqual(['additionalPylons'])
    expect(earned({ raceWinsP: 100 })).toEqual(['additionalPylons', 'enTaroAdun'])
    expect(earned({ raceWinsP: 2500 })).toEqual([
      'additionalPylons',
      'enTaroAdun',
      'stormCaller',
      'powerOverwhelming',
      'khalasChosen',
      'executor',
    ])
    expect(earned({ raceWinsZ: 25 })).toEqual(['spawnMoreOverlords'])
    expect(earned({ raceWinsT: 25 })).toEqual(['supplyBlocked'])
    expect(earned({ raceWinsR: 25 })).toEqual(['coinFlip'])
  })

  test('every-race titles track the lowest of the three race metrics', () => {
    expect(earned({ raceWinsP: 10, raceWinsT: 10, raceWinsZ: 9 })).not.toContain('dabbler')
    expect(earned({ raceWinsP: 10, raceWinsT: 10 })).not.toContain('dabbler')
    expect(earned({ raceWinsP: 10, raceWinsT: 10, raceWinsZ: 10 })).toContain('dabbler')
    expect(earned({ raceWinsP: 1000, raceWinsT: 24, raceWinsZ: 1000 })).not.toContain('offRacer')
    expect(earned({ raceWinsP: 1000, raceWinsT: 25, raceWinsZ: 1000 })).toContain('offRacer')
  })

  test('random wins do not count toward every-race titles', () => {
    expect(earned({ raceWinsP: 10, raceWinsT: 10, raceWinsR: 10 })).not.toContain('dabbler')
  })

  test('reaching a division awards it and every lower one', () => {
    expect(earned({ peakDivision: TitleDivision.Bronze })).toEqual(['bronzeAge'])
    expect(earned({ peakDivision: TitleDivision.Gold })).toEqual([
      'bronzeAge',
      'silverBullet',
      'goldStandard',
    ])
    expect(earned({ peakDivision: TitleDivision.Champion })).toEqual([
      'bronzeAge',
      'silverBullet',
      'goldStandard',
      'wentPlatinum',
      'gosu',
      'bonjwa',
    ])
  })

  test('time played tiers are in milliseconds', () => {
    expect(earned({ msPlayed: 24 * HOUR_MS - 1 })).not.toContain('clockedIn')
    expect(earned({ msPlayed: 24 * HOUR_MS })).toContain('clockedIn')
    expect(earned({ msPlayed: 24 * HOUR_MS })).not.toContain('overtime')
    expect(earned({ msPlayed: 100 * HOUR_MS })).toContain('overtime')
  })

  test('established is earned at 1 game', () => {
    expect(earned({ gamesPlayed: 0 })).not.toContain('established')
    expect(earned({ gamesPlayed: 1 })).toContain('established')
  })

  test('granted titles are never earned', () => {
    const everything: ProgressValues = Object.fromEntries(
      Object.keys(PROGRESS_METRICS).map(m => [m, Number.MAX_SAFE_INTEGER]),
    )
    const result = earned(everything)
    for (const id of GRANTED_TITLE_IDS) {
      expect(result).not.toContain(id)
    }
    expect(result).toContain('established')
  })
})

describe('common/titles#GRANTED_TITLE_IDS', () => {
  test('is exactly the titles with a granted requirement', () => {
    expect([...GRANTED_TITLE_IDS].sort()).toEqual(
      TITLES.filter(t => t.requirement.kind === 'granted')
        .map(t => t.id)
        .sort(),
    )
    expect(GRANTED_TITLE_IDS).toContain('administrator')
    expect(GRANTED_TITLE_IDS).toContain('leagueChampion')
    for (const id of GRANTED_TITLE_IDS) {
      expect(isGrantedTitle(id)).toBe(true)
    }
    expect(isGrantedTitle('novice')).toBe(false)
    expect(isGrantedTitle('gosu')).toBe(false)
  })
})

describe('common/titles#isRequirementMet', () => {
  test('the default requirement is always met', () => {
    expect(isRequirementMet({ kind: 'default' }, {})).toBe(true)
  })

  test('the granted requirement is never met', () => {
    expect(isRequirementMet({ kind: 'granted' }, { gamesPlayed: 1000000 })).toBe(false)
  })
})

describe('common/titles#getNewlyEarnedTitleIds', () => {
  test('returns a title when the change crosses its threshold', () => {
    expect(getNewlyEarnedTitleIds(['raceWinsP'], { raceWinsP: 24 }, { raceWinsP: 25 })).toEqual([
      'additionalPylons',
    ])
  })

  test('returns every tier crossed by one change', () => {
    expect(getNewlyEarnedTitleIds(['raceWinsP'], { raceWinsP: 0 }, { raceWinsP: 100 })).toEqual([
      'additionalPylons',
      'enTaroAdun',
    ])
  })

  test('does not return a title that was already met before', () => {
    expect(getNewlyEarnedTitleIds(['raceWinsP'], { raceWinsP: 25 }, { raceWinsP: 26 })).toEqual([])
  })

  test('does not return titles that depend only on unchanged metrics', () => {
    expect(
      getNewlyEarnedTitleIds(
        ['chatMessages'],
        { raceWinsP: 24 },
        { raceWinsP: 25, chatMessages: 1 },
      ),
    ).toEqual([])
  })

  test('returns nothing for no changed metrics', () => {
    expect(getNewlyEarnedTitleIds([], {}, { gamesPlayed: 5000 })).toEqual([])
  })

  test('returns an every-race title when the last of the three races reaches the value', () => {
    const before = { raceWinsP: 10, raceWinsT: 10, raceWinsZ: 9 }
    const after = { raceWinsP: 10, raceWinsT: 10, raceWinsZ: 10 }
    expect(getNewlyEarnedTitleIds(['raceWinsZ'], before, after)).toEqual(['dabbler'])
  })

  test('does not return an every-race title while another race is still lower', () => {
    const before = { raceWinsP: 9, raceWinsT: 3, raceWinsZ: 3 }
    const after = { raceWinsP: 10, raceWinsT: 3, raceWinsZ: 3 }
    expect(getNewlyEarnedTitleIds(['raceWinsP'], before, after)).toEqual([])
  })

  test('lists a title once when several changed metrics lead to it', () => {
    const before = { raceWinsP: 9, raceWinsT: 9, raceWinsZ: 9 }
    const after = { raceWinsP: 10, raceWinsT: 10, raceWinsZ: 10 }
    expect(getNewlyEarnedTitleIds(['raceWinsP', 'raceWinsT', 'raceWinsZ'], before, after)).toEqual([
      'dabbler',
    ])
  })
})

describe('common/titles#getTitleProgress', () => {
  test('is undefined for default and granted requirements', () => {
    expect(getTitleProgress({ kind: 'default' }, {})).toBeUndefined()
    expect(getTitleProgress({ kind: 'granted' }, {})).toBeUndefined()
  })

  test('reports the metric value for an atLeast requirement', () => {
    expect(
      getTitleProgress({ kind: 'atLeast', metric: 'gamesPlayed', value: 100 }, { gamesPlayed: 40 }),
    ).toEqual({ current: 40, target: 100 })
  })

  test('treats a missing metric as 0', () => {
    expect(getTitleProgress({ kind: 'atLeast', metric: 'gamesPlayed', value: 100 }, {})).toEqual({
      current: 0,
      target: 100,
    })
  })

  test('can exceed the target once the requirement is met', () => {
    expect(
      getTitleProgress(
        { kind: 'atLeast', metric: 'gamesPlayed', value: 100 },
        { gamesPlayed: 150 },
      ),
    ).toEqual({ current: 150, target: 100 })
  })

  test('reports the lowest metric for an eachAtLeast requirement', () => {
    expect(
      getTitleProgress(
        { kind: 'eachAtLeast', metrics: ['raceWinsP', 'raceWinsT', 'raceWinsZ'], value: 25 },
        { raceWinsP: 30, raceWinsT: 12 },
      ),
    ).toEqual({ current: 0, target: 25 })
    expect(
      getTitleProgress(
        { kind: 'eachAtLeast', metrics: ['raceWinsP', 'raceWinsT', 'raceWinsZ'], value: 25 },
        { raceWinsP: 30, raceWinsT: 12, raceWinsZ: 20 },
      ),
    ).toEqual({ current: 12, target: 25 })
  })
})
