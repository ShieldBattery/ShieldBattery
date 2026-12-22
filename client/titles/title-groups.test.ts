import { describe, expect, test } from 'vitest'
import { TITLES } from '../../common/titles'
import { groupHeldTitles } from './title-groups'

describe('client/titles/title-groups', () => {
  test('every title is in exactly one group', () => {
    const ids = groupHeldTitles(new Set(TITLES.map(t => t.id))).flatMap(g =>
      g.titles.map(t => t.id),
    )

    expect(ids.toSorted()).toEqual(TITLES.map(t => t.id).toSorted())
  })

  test('lists the hardest title first and leaves out empty groups', () => {
    const groups = groupHeldTitles(new Set(['novice', 'additionalPylons', 'enTaroAdun', 'gosu']))

    expect(groups.map(g => [g.id, g.titles.map(t => t.id)])).toEqual([
      ['p', ['enTaroAdun', 'additionalPylons']],
      ['competition', ['gosu']],
      ['milestones', ['novice']],
    ])
  })

  test('ignores ids this build does not know', () => {
    expect(groupHeldTitles(new Set(['fromTheFuture']))).toEqual([])
  })
})
