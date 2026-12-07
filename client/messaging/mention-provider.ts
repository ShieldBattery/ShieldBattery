import { matchUserMentions } from '../../common/text/user-mentions'
import { SbUserId } from '../../common/users/sb-user-id'
import { rankByQuery } from './rank-by-query'
import {
  MAX_TYPEAHEAD_ROWS,
  TypeaheadMatch,
  TypeaheadProvider,
  TypeaheadSuggestion,
} from './typeahead'

/**
 * The number of users the mention palette offers, kept to what fits without scrolling: someone
 * typing a mention is usually after one particular person anyway.
 */
export const MAX_MENTIONED_USERS = MAX_TYPEAHEAD_ROWS

/** A user the mention palette can complete a typed `@name` to. */
export interface MentionableUser {
  id: SbUserId
  name: string
  online: boolean
}

/**
 * Finds users that could be mentioned whose name starts with `query`, among those the provider's
 * list leaves out. Never rejects.
 */
export type MentionSearch = (
  query: string,
) => Promise<ReadonlyArray<{ id: SbUserId; name: string }>>

/** The start of a partially-typed `@name` immediately before the caret. */
const MENTION_START_REGEX = /(?<=^|\s)@\S*$/

/**
 * Orders the users matching `query` (already lowercased): an exact name match first, then names
 * containing the query, then fuzzy matches. Within the latter two, online users come before offline
 * ones, each group best match first (see `rankByQuery`), keeping the order given among equally good
 * matches.
 */
function rankMentions(
  users: ReadonlyArray<MentionableUser>,
  query: string,
): ReadonlyArray<TypeaheadSuggestion> {
  const ranked = rankByQuery(users, u => [u.name], query)
  const exact = ranked.filter(u => u.name.toLowerCase() === query)
  const contained = ranked.filter(u => {
    const name = u.name.toLowerCase()
    return name !== query && name.includes(query)
  })
  const fuzzy = ranked.filter(u => !u.name.toLowerCase().includes(query))
  const matched = exact.concat(
    contained.filter(u => u.online),
    contained.filter(u => !u.online),
    fuzzy.filter(u => u.online),
    fuzzy.filter(u => !u.online),
  )

  return matched
    .slice(0, MAX_MENTIONED_USERS)
    .map(u => toSuggestion(u, u.name.toLowerCase() === query))
}

/**
 * Completes `@name` mentions. A bare `@` offers `baseMentionableUsers` (whoever is most worth
 * suggesting before anything has been typed, e.g. the channel's recent chatters); anything typed
 * after it narrows `mentionableUsers` (see `rankMentions`).
 *
 * With `search`, for a surface whose `mentionableUsers` doesn't hold everyone who could be
 * mentioned, typed text is also searched for: the users it finds join the ranking once they arrive,
 * as offline users unless `mentionableUsers` has them too.
 */
export function createMentionProvider(
  mentionableUsers: ReadonlyArray<MentionableUser>,
  baseMentionableUsers?: ReadonlyArray<MentionableUser>,
  search?: MentionSearch,
): TypeaheadProvider {
  return {
    id: 'mention',

    match(textBeforeCaret: string): TypeaheadMatch | undefined {
      if (baseMentionableUsers?.length) {
        if (textBeforeCaret === '@' || textBeforeCaret.endsWith(' @')) {
          return {
            start: textBeforeCaret.length - 1,
            matchedText: '@',
            suggestions: baseMentionableUsers.map(u => toSuggestion(u, false)),
          }
        }
      }

      const start = textBeforeCaret.search(MENTION_START_REGEX)
      if (start === -1) {
        return undefined
      }

      // There can only be one mention in a run of non-whitespace starting at an `@`.
      const [mention] = Array.from(matchUserMentions(textBeforeCaret.slice(start)))
      if (!mention) {
        // The `@` is followed by something that could never be a username, so there is nothing to
        // complete.
        return undefined
      }

      const query = mention.groups.username.toLowerCase()
      return {
        start,
        matchedText: mention.text,
        suggestions: rankMentions(mentionableUsers, query),
        refined:
          search && query.length > 0
            ? search(query).then(found => {
                const known = new Set(mentionableUsers.map(u => u.id))
                const merged = mentionableUsers.concat(
                  found
                    .filter(u => !known.has(u.id))
                    .map(u => ({ id: u.id, name: u.name, online: false })),
                )
                return rankMentions(merged, query)
              })
            : undefined,
      }
    },
  }
}

/** `exact` says whether the typed `@name` already spells this user's name in full. */
function toSuggestion(user: MentionableUser, exact: boolean): TypeaheadSuggestion {
  return {
    key: String(user.id),
    text: user.name,
    visual: { kind: 'user', userId: user.id, online: user.online },
    insertText: `@${user.name} `,
    exact,
  }
}
