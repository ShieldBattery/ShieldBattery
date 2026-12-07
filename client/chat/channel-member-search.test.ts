import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { SbUser } from '../../common/users/sb-user'
import { makeSbUserId, SbUserId } from '../../common/users/sb-user-id'
import { SEARCH_USERS_LIMIT } from '../../common/users/user-network'
import {
  createChannelMemberSearch,
  MEMBER_SEARCH_CACHE_MS,
  MEMBER_SEARCH_COALESCE_MS,
  MemberSearchRequest,
  offlineFilterMatches,
} from './channel-member-search'

vi.mock('../logging/logger', () => ({
  default: { verbose: vi.fn(), debug: vi.fn(), warning: vi.fn(), error: vi.fn() },
}))

function user(id: number, name: string): SbUser {
  return { id: makeSbUserId(id), name, created: 0 }
}

const BOB = user(1, 'bob')
const BOBBY = user(2, 'Bobby')
const BOBCAT = user(3, 'bobcat')

/** A request whose responses each test hands out by hand, in the order they were asked for. */
function fakeRequest() {
  const calls: Array<{
    query: string
    signal?: AbortSignal
    resolve: (users: SbUser[]) => void
    reject: (err: Error) => void
  }> = []
  const request = vi.fn<MemberSearchRequest>(
    (query, signal) =>
      new Promise((resolve, reject) => {
        calls.push({ query, signal, resolve, reject })
      }),
  )
  return { request, calls }
}

/** A request that finds nobody, for tests that only check whether it was asked at all. */
function createRequestSpy() {
  return { request: vi.fn<MemberSearchRequest>(() => Promise.resolve([])) }
}

describe('client/chat/channel-member-search offlineFilterMatches', () => {
  const full = Array.from({ length: SEARCH_USERS_LIMIT }, (_, i) => user(100 + i, `bo${i}`))
  const none = new Set<SbUserId>()

  test('a full result for the filter is truncated, leaving out online members', () => {
    const active = new Set([full[0].id, full[1].id])

    const result = offlineFilterMatches({ query: 'Bo', users: full }, 'bo', active)

    expect(result.settled).toBe(true)
    expect(result.truncated).toBe(true)
    expect(result.userIds).toEqual(full.slice(2).map(u => u.id))
  })

  test('a full result of only online members is still truncated', () => {
    const active = new Set(full.map(u => u.id))

    const result = offlineFilterMatches({ query: 'bo', users: full }, 'bo', active)

    expect(result).toEqual({ userIds: [], settled: true, truncated: true })
  })

  test('a short result is settled and not truncated', () => {
    const result = offlineFilterMatches({ query: 'bo', users: [BOB, BOBBY] }, 'bo', none)

    expect(result).toEqual({ userIds: [BOB.id, BOBBY.id], settled: true, truncated: false })
  })

  test('a full result for shorter text is narrowed but neither settled nor truncated', () => {
    const users = [...full.slice(0, SEARCH_USERS_LIMIT - 2), BOBBY, BOBCAT]

    const result = offlineFilterMatches({ query: 'bo', users }, 'bob', none)

    expect(result).toEqual({ userIds: [BOBBY.id, BOBCAT.id], settled: false, truncated: false })
  })

  test('no results settle nothing', () => {
    expect(offlineFilterMatches(undefined, 'bo', none)).toEqual({
      userIds: [],
      settled: false,
      truncated: false,
    })
  })

  test('results for unrelated text hold nothing for the filter', () => {
    const result = offlineFilterMatches({ query: 'xy', users: full }, 'bo', none)

    expect(result).toEqual({ userIds: [], settled: false, truncated: false })
  })
})

describe('client/chat/channel-member-search', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  test('the first search is sent right away', async () => {
    const { request, calls } = fakeRequest()
    const search = createChannelMemberSearch(request)

    const result = search.search('bo')

    expect(request).toHaveBeenCalledTimes(1)
    expect(calls[0].query).toBe('bo')
    calls[0].resolve([BOB, BOBBY])
    await expect(result).resolves.toEqual([BOB, BOBBY])
  })

  test('searches made while typing continues are coalesced into the latest one', async () => {
    const { request, calls } = fakeRequest()
    const search = createChannelMemberSearch(request)

    const first = search.search('b')
    const second = search.search('bo')
    const third = search.search('bob')

    // The first one went out at once; it's superseded and dropped, as is the second, which never
    // went out at all.
    expect(request).toHaveBeenCalledTimes(1)
    expect(calls[0].signal?.aborted).toBe(true)
    await expect(first).resolves.toEqual([])
    await expect(second).resolves.toEqual([])

    await vi.advanceTimersByTimeAsync(MEMBER_SEARCH_COALESCE_MS)
    expect(request).toHaveBeenCalledTimes(2)
    expect(calls[1].query).toBe('bob')
    calls[1].resolve([BOB])
    await expect(third).resolves.toEqual([BOB])
  })

  test('a search made after typing pauses goes out right away again', async () => {
    const { request, calls } = fakeRequest()
    const search = createChannelMemberSearch(request)

    const first = search.search('b')
    calls[0].resolve([])
    await first
    await vi.advanceTimersByTimeAsync(MEMBER_SEARCH_COALESCE_MS)

    const second = search.search('x')
    expect(request).toHaveBeenCalledTimes(2)
    calls[1].resolve([])
    await second
  })

  test('a failed search is logged and resolves to nothing', async () => {
    const { request, calls } = fakeRequest()
    const search = createChannelMemberSearch(request)

    const result = search.search('bo')
    calls[0].reject(new Error('boom'))

    await expect(result).resolves.toEqual([])
  })

  test('nothing is asked for empty or overlong text', async () => {
    const { request } = createRequestSpy()
    const search = createChannelMemberSearch(request)

    await expect(search.search('   ')).resolves.toEqual([])
    await expect(search.search('x'.repeat(17))).resolves.toEqual([])
    await expect(search.findByName('')).resolves.toBeUndefined()
    expect(request).not.toHaveBeenCalled()
  })

  test('results for the same text are reused while fresh', async () => {
    const { request, calls } = fakeRequest()
    const search = createChannelMemberSearch(request)

    const first = search.search('Bob')
    calls[0].resolve([BOB, BOBBY])
    await first
    await vi.advanceTimersByTimeAsync(MEMBER_SEARCH_COALESCE_MS)

    await expect(search.search('bob')).resolves.toEqual([BOB, BOBBY])
    expect(request).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(MEMBER_SEARCH_CACHE_MS)
    const stale = search.search('bob')
    expect(request).toHaveBeenCalledTimes(2)
    calls[1].resolve([])
    await stale
  })

  test('short results for a prefix answer longer text locally', async () => {
    const { request, calls } = fakeRequest()
    const search = createChannelMemberSearch(request)

    const first = search.search('bo')
    calls[0].resolve([BOB, BOBBY, BOBCAT])
    await first

    await expect(search.search('bobc')).resolves.toEqual([BOBCAT])
    expect(request).toHaveBeenCalledTimes(1)
  })

  test('full results for a prefix may be missing members, so longer text is asked for', async () => {
    const { request, calls } = fakeRequest()
    const search = createChannelMemberSearch(request)

    const full = Array.from({ length: SEARCH_USERS_LIMIT }, (_, i) => user(10 + i, `bo${i}`))
    const first = search.search('bo')
    calls[0].resolve(full)
    await first
    await vi.advanceTimersByTimeAsync(MEMBER_SEARCH_COALESCE_MS)

    const longer = search.search('bob')
    expect(request).toHaveBeenCalledTimes(2)
    expect(calls[1].query).toBe('bob')
    calls[1].resolve([])
    await longer
  })

  test('filter searches and input searches neither coalesce nor supersede each other', async () => {
    const { request, calls } = fakeRequest()
    const search = createChannelMemberSearch(request)

    const filtered = search.searchFilter('bo')
    const typed = search.search('bobc')

    expect(request).toHaveBeenCalledTimes(2)
    expect(calls[0].signal?.aborted).toBe(false)
    calls[0].resolve([BOB, BOBBY, BOBCAT])
    calls[1].resolve([BOBCAT])
    await expect(filtered).resolves.toEqual([BOB, BOBBY, BOBCAT])
    await expect(typed).resolves.toEqual([BOBCAT])

    // They share results, though.
    await vi.advanceTimersByTimeAsync(MEMBER_SEARCH_COALESCE_MS)
    await expect(search.search('bob')).resolves.toEqual([BOB, BOBBY, BOBCAT])
    expect(request).toHaveBeenCalledTimes(2)
  })

  test('cancel drops waiting and in-flight searches', async () => {
    const { request, calls } = fakeRequest()
    const search = createChannelMemberSearch(request)

    const sent = search.search('b')
    const waiting = search.search('bo')
    search.cancel()

    await expect(sent).resolves.toEqual([])
    await expect(waiting).resolves.toEqual([])
    expect(calls[0].signal?.aborted).toBe(true)
    await vi.advanceTimersByTimeAsync(MEMBER_SEARCH_COALESCE_MS)
    expect(request).toHaveBeenCalledTimes(1)
  })

  describe('findByName', () => {
    test('finds the member spelled exactly, ignoring case', async () => {
      const { request, calls } = fakeRequest()
      const search = createChannelMemberSearch(request)

      const result = search.findByName('BOB')
      calls[0].resolve([BOB, BOBBY])

      await expect(result).resolves.toEqual(BOB)
    })

    test('answers undefined when no member has that name', async () => {
      const { request, calls } = fakeRequest()
      const search = createChannelMemberSearch(request)

      const result = search.findByName('bo')
      calls[0].resolve([BOB, BOBBY])

      await expect(result).resolves.toBeUndefined()
    })

    test('is not superseded by searches made after it', async () => {
      const { request, calls } = fakeRequest()
      const search = createChannelMemberSearch(request)

      const lookup = search.findByName('bob')
      const superseding = search.search('x')
      search.cancel()
      await expect(superseding).resolves.toEqual([])

      expect(calls[0].signal).toBeUndefined()
      calls[0].resolve([BOB])
      await expect(lookup).resolves.toEqual(BOB)
    })

    test('rejects when the lookup fails', async () => {
      const { request, calls } = fakeRequest()
      const search = createChannelMemberSearch(request)

      const lookup = search.findByName('bob')
      calls[0].reject(new Error('boom'))

      await expect(lookup).rejects.toThrow('boom')
    })

    test('uses fresh search results without asking', async () => {
      const { request, calls } = fakeRequest()
      const search = createChannelMemberSearch(request)

      const first = search.search('bo')
      calls[0].resolve([BOB, BOBBY])
      await first

      await expect(search.findByName('Bobby')).resolves.toEqual(BOBBY)
      await expect(search.findByName('bobcat')).resolves.toBeUndefined()
      expect(request).toHaveBeenCalledTimes(1)
    })
  })
})
