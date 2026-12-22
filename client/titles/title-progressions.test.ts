import { describe, expect, test } from 'vitest'
import { getEarnedTitleIds, TitleId, TITLES } from '../../common/titles'
import { getOpenProgressions } from './title-progressions'

function held(...ids: TitleId[]): ReadonlySet<string> {
  return new Set(ids)
}

function find(progressions: ReturnType<typeof getOpenProgressions>, tierId: TitleId) {
  return progressions.find(p => p.tiers.some(t => t.id === tierId))
}

describe('client/titles/title-progressions', () => {
  test('every title that can be worked toward is in exactly one progression', () => {
    const ids = getOpenProgressions(held(), {}).flatMap(p => p.tiers.map(t => t.id))
    const expected = TITLES.filter(
      t => !t.secret && t.requirement.kind !== 'default' && t.requirement.kind !== 'granted',
    ).map(t => t.id)

    expect(ids.toSorted()).toEqual(expected.toSorted())
  })

  test('titles measured differently are separate progressions', () => {
    const progressions = getOpenProgressions(held(), {})

    expect(find(progressions, 'oldGuard')!.tiers.map(t => t.id)).toEqual([
      'seasonTicketHolder',
      'oldGuard',
    ])
    expect(find(progressions, 'loneWolf')!.tiers.map(t => t.id)).toEqual(['loneWolf', 'gladiator'])
  })

  test('the next title is the first one that is neither held nor already earned', () => {
    const progress = { raceWinsP: 150 }

    expect(
      find(getOpenProgressions(held('additionalPylons', 'enTaroAdun'), progress), 'executor')!.next
        .id,
    ).toBe('stormCaller')
    // `enTaroAdun` was revoked
    expect(find(getOpenProgressions(held('additionalPylons'), progress), 'executor')!.next.id).toBe(
      'stormCaller',
    )
  })

  test('a finished progression is left out', () => {
    const progress = { rankedSeasons: 12 }
    const progressions = getOpenProgressions(new Set(getEarnedTitleIds(progress)), progress)

    expect(find(progressions, 'oldGuard')).toBeUndefined()
  })

  test('progressions closest to their next title come first', () => {
    const progressions = getOpenProgressions(held(), {
      raceWinsZ: 5,
      gamesPlayed: 9,
      ffaWins: 10,
    })

    expect(progressions.slice(0, 3).map(p => p.next.id)).toEqual([
      'freshMeat',
      'freeForAllStar',
      'spawnMoreOverlords',
    ])
  })

  test('without any progress, the easiest titles come first', () => {
    const next = getOpenProgressions(held(), {}).map(p => p.next.id)

    expect(next.slice(0, 5)).toEqual([
      'initiate',
      'onTheBoard',
      'established',
      'seasonTicketHolder',
      'grandTour',
    ])
    expect(next.at(-1)).toBe('clockedIn')
  })
})
