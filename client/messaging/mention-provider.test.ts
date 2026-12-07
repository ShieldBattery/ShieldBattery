import { describe, expect, test, vi } from 'vitest'
import { makeSbUserId } from '../../common/users/sb-user-id'
import { createMentionProvider, MAX_MENTIONED_USERS, MentionableUser } from './mention-provider'
import { TypeaheadSuggestion } from './typeahead'

/** Online users followed by offline ones, the order a channel hands the provider its members. */
function makeUsers(online: ReadonlyArray<string>, offline: ReadonlyArray<string>) {
  return [
    ...online.map(name => ({ name, online: true })),
    ...offline.map(name => ({ name, online: false })),
  ].map((user, i): MentionableUser => ({ ...user, id: makeSbUserId(i + 1) }))
}

function suggestedNames(
  users: ReadonlyArray<MentionableUser>,
  text: string,
  baseUsers?: ReadonlyArray<MentionableUser>,
): string[] {
  const match = createMentionProvider(users, baseUsers).match(text)
  return ((match?.suggestions ?? []) as ReadonlyArray<TypeaheadSuggestion>).map(s => s.text)
}

// Every name but `zzz` fuzzily matches `t.t1`, and there are more of them than the palette shows.
const crowdedUsers = makeUsers(
  [
    'Artatack1301',
    'BSL-TT1',
    'IMTT1',
    'intact01',
    'IWANTTOBETT1',
    'JIRATT1',
    'matt1357',
    'matter1',
    'NOIAMTT1REAL',
    'Patate101',
    'zzz',
  ],
  ['T.T1'],
)

describe('messaging/mention-provider', () => {
  test('an exact match comes first even past the cap of fuzzy matches', () => {
    const names = suggestedNames(crowdedUsers, 'hi @T.T1')

    expect(names[0]).toBe('T.T1')
    expect(names).toHaveLength(MAX_MENTIONED_USERS)
  })

  test('an exact match ignores case', () => {
    expect(suggestedNames(crowdedUsers, '@t.t1')[0]).toBe('T.T1')
  })

  test('prefix matches beat substring matches beat fuzzy ones', () => {
    const users = makeUsers(['Artatack1301', 'IMTT1', 'tt1000'], ['TT1'])

    expect(suggestedNames(users, '@tt1')).toEqual(['TT1', 'tt1000', 'IMTT1', 'Artatack1301'])
  })

  test('online users come before offline ones among equally good matches', () => {
    const users = makeUsers(['JIRATT1'], ['BSL-TT1', 'IMTT1'])

    expect(suggestedNames(users, '@tt1')).toEqual(['JIRATT1', 'BSL-TT1', 'IMTT1'])
  })

  test('online users come before offline ones that match better, except an exact match', () => {
    const users = makeUsers(['iRk-IMJIRAIYA'], ['JIRAIGON', 'JIRAIYA', 'jirai'])

    expect(suggestedNames(users, '@jirai')).toEqual([
      'jirai',
      'iRk-IMJIRAIYA',
      'JIRAIGON',
      'JIRAIYA',
    ])
  })

  test('offline users containing the query come before online fuzzy matches', () => {
    const users = makeUsers(['Artatack1301'], ['IMTT1'])

    expect(suggestedNames(users, '@tt1')).toEqual(['IMTT1', 'Artatack1301'])
  })

  test('a bare @ offers the base users unchanged', () => {
    const base = makeUsers(['zzz', 'IMTT1'], [])

    expect(suggestedNames(crowdedUsers, '@', base)).toEqual(['zzz', 'IMTT1'])
  })

  test('only the row whose name the typed text spells out in full is exact, ignoring case', () => {
    const users = makeUsers(['tt1000', 'IMTT1'], ['TT1'])
    const match = createMentionProvider(users).match('@tT1')

    expect(
      (match!.suggestions as ReadonlyArray<TypeaheadSuggestion>).map(s => [s.text, s.exact]),
    ).toEqual([
      ['TT1', true],
      ['tt1000', false],
      ['IMTT1', false],
    ])
  })

  test('the base users offered for a bare @ are never exact', () => {
    const base = makeUsers(['zzz', 'IMTT1'], [])
    const match = createMentionProvider(crowdedUsers, base).match('@')

    expect((match!.suggestions as ReadonlyArray<TypeaheadSuggestion>).map(s => s.exact)).toEqual([
      false,
      false,
    ])
  })

  describe('with a search', () => {
    const searched = [
      { id: makeSbUserId(100), name: 'bob' },
      { id: makeSbUserId(101), name: 'bobcat' },
    ]

    test('first offers the known users, then refines with the searched ones as offline', async () => {
      const users = makeUsers(['bobby', 'xbob'], [])
      // The search also finds a known user, who keeps the presence the known list gives them.
      const search = vi.fn(async () => [...searched, { id: users[0].id, name: 'bobby' }])
      const match = createMentionProvider(users, undefined, search).match('@Bob')

      expect(search).toHaveBeenCalledWith('bob')
      expect((match!.suggestions as ReadonlyArray<TypeaheadSuggestion>).map(s => s.text)).toEqual([
        'bobby',
        'xbob',
      ])

      const refined = await match!.refined!
      // The offline exact match leads; the rest keep online ahead of offline.
      expect(refined.map(s => s.text)).toEqual(['bob', 'bobby', 'xbob', 'bobcat'])
      expect(refined.map(s => s.exact)).toEqual([true, false, false, false])
      expect(refined.map(s => s.visual)).toEqual([
        { kind: 'user', userId: makeSbUserId(100), online: false },
        { kind: 'user', userId: users[0].id, online: true },
        { kind: 'user', userId: users[1].id, online: true },
        { kind: 'user', userId: makeSbUserId(101), online: false },
      ])
    })

    test('a bare @ searches for nothing', () => {
      const search = vi.fn(async () => searched)
      const base = makeUsers(['zzz'], [])

      expect(createMentionProvider(crowdedUsers, base, search).match('@')?.refined).toBeUndefined()
      expect(createMentionProvider(crowdedUsers, [], search).match('@')).toBeUndefined()
      expect(search).not.toHaveBeenCalled()
    })
  })
})
