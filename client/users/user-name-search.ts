import { debounce } from 'lodash-es'
import { useEffect, useState } from 'react'
import { USERNAME_MAXLENGTH } from '../../common/constants'
import { SbUser } from '../../common/users/sb-user'
import logger from '../logging/logger'
import { describeFetchError } from '../network/fetch-errors'
import { useAppDispatch } from '../redux-hooks'
import { searchUsers } from './action-creators'

/** How long name searches are coalesced for while the user is still typing. */
const SEARCH_COALESCE_MS = 150

/**
 * Searches the server for users whose name starts with what's typed. The first keystroke searches
 * right away; while typing continues, searches are coalesced so only the latest text is looked up.
 */
export function useUserNameSearch(query: string): SbUser[] {
  const dispatch = useAppDispatch()
  const [results, setResults] = useState<{ query: string; users: SbUser[] }>()
  const [search] = useState(() => {
    let abortController: AbortController | undefined
    const run = debounce(
      (q: string) => {
        abortController?.abort()
        abortController = new AbortController()
        dispatch(
          searchUsers(
            { q },
            {
              signal: abortController.signal,
              onSuccess: users => setResults({ query: q, users }),
              onError: err => {
                logger.error(`Error searching for users: ${describeFetchError(err)}`)
              },
            },
          ),
        )
      },
      SEARCH_COALESCE_MS,
      { leading: true, trailing: true },
    )

    return {
      run,
      cancel: () => {
        run.cancel()
        abortController?.abort()
      },
    }
  })

  const trimmed = query.trim()
  useEffect(() => {
    if (trimmed.length > 0 && trimmed.length <= USERNAME_MAXLENGTH) {
      search.run(trimmed)
    }
  }, [search, trimmed])

  useEffect(() => () => search.cancel(), [search])

  // Results for text that the current text extends still apply, narrowed down, until the results
  // for the current text arrive.
  const lowered = trimmed.toLowerCase()
  if (!results || !lowered.startsWith(results.query.toLowerCase())) {
    return []
  }
  return results.users.filter(u => u.name.toLowerCase().startsWith(lowered))
}
