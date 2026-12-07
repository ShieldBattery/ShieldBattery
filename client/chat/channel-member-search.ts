import { useEffect, useState } from 'react'
import { SbChannelId } from '../../common/chat'
import { USERNAME_MAXLENGTH } from '../../common/constants'
import { SbUser } from '../../common/users/sb-user'
import { SbUserId } from '../../common/users/sb-user-id'
import { SEARCH_USERS_LIMIT } from '../../common/users/user-network'
import logger from '../logging/logger'
import { describeFetchError } from '../network/fetch-errors'
import { useAppDispatch } from '../redux-hooks'
import { searchUsers } from '../users/action-creators'

/** How long member searches are coalesced for while the user is still typing. */
export const MEMBER_SEARCH_COALESCE_MS = 150

/** How long a search's results keep answering for its text, and for text extending it. */
export const MEMBER_SEARCH_CACHE_MS = 60 * 1000

/**
 * Asks the server for the channel's members whose name starts with `query`, shortest name first and
 * at most `SEARCH_USERS_LIMIT` of them.
 */
export type MemberSearchRequest = (query: string, signal?: AbortSignal) => Promise<SbUser[]>

/**
 * The members whose name starts with `query` (ignoring case), shortest name first, for offering as
 * suggestions. The first search is sent right away; while searches keep coming in quick succession,
 * only the latest is sent. A search that a later one supersedes resolves to nothing, as does one
 * that fails (which is logged): it never rejects.
 */
export type MemberSuggestionSearch = (query: string) => Promise<SbUser[]>

/** Looks up a channel's members by name on the server, for a channel whose user list leaves them out. */
export interface ChannelMemberSearch {
  /** Searches for what is typed into the message input: mentions and command arguments. */
  search: MemberSuggestionSearch
  /**
   * Searches for the user list's filter. The filter is typed into independently of the message
   * input, so neither supersedes the other's searches; they share results.
   */
  searchFilter: MemberSuggestionSearch
  /**
   * The member named exactly `name` (ignoring case), or undefined if there is none. Unlike the
   * searches, it is never coalesced with or superseded by other lookups, and it rejects if the
   * lookup fails, so that a failure can't pass for there being no such member.
   */
  findByName(name: string): Promise<SbUser | undefined>
  /**
   * Drops the searches still waiting or in flight, resolving them to nothing. The helper stays
   * usable afterwards. Lookups made with `findByName` are left to finish.
   */
  cancel(): void
}

/** The result of a member search made for a user list's filter text. */
export interface MemberFilterResults {
  /** The text that was searched for. */
  query: string
  users: SbUser[]
}

/**
 * What a member search's results say about the offline members matching a user list's filter.
 *
 * `needle` is the filter text, trimmed and lowercased, and not empty. `activeIds` are the members
 * the list shows as online, who are left out of `userIds`.
 */
export function offlineFilterMatches(
  results: MemberFilterResults | undefined,
  needle: string,
  activeIds: ReadonlySet<SbUserId>,
): {
  /** The matching members that are not online, in the order the search returned them. */
  userIds: SbUserId[]
  /**
   * Whether the results are for the filter itself, rather than for shorter text that stands in
   * until the search for the filter has answered.
   */
  settled: boolean
  /**
   * Whether the search for the filter came back full, so that more members may match than it
   * returned. Never true before the search has answered, and true even if every member it returned
   * is online.
   */
  truncated: boolean
} {
  const resultsQuery = results?.query.toLowerCase()
  const settled = resultsQuery === needle
  // Results for text that the filter extends still apply, narrowed down, until the results for
  // the filter itself arrive.
  const userIds =
    results && resultsQuery !== undefined && needle.startsWith(resultsQuery)
      ? results.users
          .filter(u => !activeIds.has(u.id) && u.name.toLowerCase().startsWith(needle))
          .map(u => u.id)
      : []
  return {
    userIds,
    settled,
    truncated: settled && !!results && results.users.length >= SEARCH_USERS_LIMIT,
  }
}

interface CacheEntry {
  users: SbUser[]
  time: number
}

function isSearchable(query: string): boolean {
  return query.length > 0 && query.length <= USERNAME_MAXLENGTH
}

export function createChannelMemberSearch(request: MemberSearchRequest): ChannelMemberSearch {
  /** Results by lowercased query. */
  const cache = new Map<string, CacheEntry>()

  const freshEntry = (key: string) => {
    const entry = cache.get(key)
    if (entry && Date.now() - entry.time >= MEMBER_SEARCH_CACHE_MS) {
      cache.delete(key)
      return undefined
    }
    return entry
  }

  /**
   * What the cache can answer for `lowered` without asking: results for that very text, or results
   * for text it extends that came back short of the limit, which then hold every member that
   * matches.
   */
  const answerFromCache = (lowered: string): SbUser[] | undefined => {
    const exact = freshEntry(lowered)
    if (exact) {
      return exact.users
    }
    for (let length = lowered.length - 1; length > 0; length--) {
      const entry = freshEntry(lowered.slice(0, length))
      if (entry && entry.users.length < SEARCH_USERS_LIMIT) {
        return entry.users.filter(u => u.name.toLowerCase().startsWith(lowered))
      }
    }
    return undefined
  }

  const store = (lowered: string, users: SbUser[]) => {
    const now = Date.now()
    for (const [key, entry] of cache) {
      if (now - entry.time >= MEMBER_SEARCH_CACHE_MS) {
        cache.delete(key)
      }
    }
    cache.set(lowered, { users, time: now })
  }

  /** One stream of searches, each superseding the one before it. */
  const createLane = () => {
    /** The search waiting for the coalescing window to close. */
    let queued: { query: string; resolve: (users: SbUser[]) => void } | undefined
    let inFlight: { controller: AbortController; resolve: (users: SbUser[]) => void } | undefined
    /** Set while searches made now are coalesced rather than sent. */
    let windowTimer: ReturnType<typeof setTimeout> | undefined

    const supersede = () => {
      queued?.resolve([])
      queued = undefined
      if (inFlight) {
        inFlight.controller.abort()
        inFlight.resolve([])
        inFlight = undefined
      }
    }

    const send = (query: string, resolve: (users: SbUser[]) => void) => {
      const controller = new AbortController()
      const sent = { controller, resolve }
      inFlight = sent
      const settle = (users: SbUser[]) => {
        if (inFlight === sent) {
          inFlight = undefined
        }
        resolve(users)
      }

      request(query, controller.signal).then(
        users => {
          if (!controller.signal.aborted) {
            store(query.toLowerCase(), users)
            settle(users)
          }
        },
        (err: Error) => {
          if (!controller.signal.aborted) {
            logger.error(`Error searching channel members: ${describeFetchError(err)}`)
            settle([])
          }
        },
      )
    }

    // A search that waited out the window is sent when it closes, and opens a window of its own so
    // that typing resumed right after is coalesced too.
    const closeWindow = () => {
      windowTimer = undefined
      if (queued) {
        const { query, resolve } = queued
        queued = undefined
        send(query, resolve)
        windowTimer = setTimeout(closeWindow, MEMBER_SEARCH_COALESCE_MS)
      }
    }

    const search: MemberSuggestionSearch = query => {
      const trimmed = query.trim()
      supersede()
      if (!isSearchable(trimmed)) {
        return Promise.resolve([])
      }
      const cached = answerFromCache(trimmed.toLowerCase())
      if (cached) {
        return Promise.resolve(cached)
      }

      return new Promise(resolve => {
        if (windowTimer === undefined) {
          send(trimmed, resolve)
        } else {
          clearTimeout(windowTimer)
          queued = { query: trimmed, resolve }
        }
        windowTimer = setTimeout(closeWindow, MEMBER_SEARCH_COALESCE_MS)
      })
    }

    const cancel = () => {
      supersede()
      if (windowTimer !== undefined) {
        clearTimeout(windowTimer)
        windowTimer = undefined
      }
    }

    return { search, cancel }
  }

  const inputLane = createLane()
  const filterLane = createLane()

  return {
    search: inputLane.search,
    searchFilter: filterLane.search,

    async findByName(name: string): Promise<SbUser | undefined> {
      const trimmed = name.trim()
      if (!isSearchable(trimmed)) {
        return undefined
      }
      const lowered = trimmed.toLowerCase()
      // Results come back shortest name first, and no other name starting with the text is as
      // short as the one spelling it exactly, so any results for the text hold that member if they
      // exist.
      const exactIn = (users: SbUser[]) => users.find(u => u.name.toLowerCase() === lowered)

      const cached = answerFromCache(lowered)
      if (cached) {
        return exactIn(cached)
      }

      const users = await request(trimmed)
      store(lowered, users)
      return exactIn(users)
    },

    cancel() {
      inputLane.cancel()
      filterLane.cancel()
    },
  }
}

function createStoreMemberSearch(
  channelId: SbChannelId,
  dispatch: ReturnType<typeof useAppDispatch>,
): ChannelMemberSearch {
  return createChannelMemberSearch(
    (q, signal) =>
      new Promise((resolve, reject) => {
        dispatch(searchUsers({ q, channelId }, { signal, onSuccess: resolve, onError: reject }))
      }),
  )
}

/**
 * A member search for `channelId`, its results merged into the store. A new one is made whenever the
 * channel changes, and the searches of one no longer in use are dropped.
 */
export function useChannelMemberSearch(channelId: SbChannelId): ChannelMemberSearch {
  const dispatch = useAppDispatch()
  const [current, setCurrent] = useState(() => ({
    channelId,
    search: createStoreMemberSearch(channelId, dispatch),
  }))

  let { search } = current
  if (current.channelId !== channelId) {
    search = createStoreMemberSearch(channelId, dispatch)
    setCurrent({ channelId, search })
  }

  useEffect(() => () => search.cancel(), [search])

  return search
}
