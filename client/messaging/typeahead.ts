import { SbChannelId } from '../../common/chat'
import { SbUserId } from '../../common/users/sb-user-id'
import { ChatCommand } from './commands/command-schema'

/**
 * How many rows the query-ranked palettes (mentions, emotes, command argument values) show. The
 * command-name palette is not capped: it lists every runnable command and scrolls past this many.
 */
export const MAX_TYPEAHEAD_ROWS = 10

/** What a suggestion row shows next to its text. */
export type TypeaheadVisual =
  /** An avatar, faded along with the text while the user is known to be offline. */
  | {
      kind: 'user'
      userId: SbUserId
      /** Undefined when the client doesn't track that user's presence. */
      online?: boolean
    }
  /** The channel's badge. */
  | { kind: 'channel'; channelId: SbChannelId }
  /** The emoji character itself as the row's icon. */
  | { kind: 'emoji'; emoji: string }
  /** A command, as the palette spells it out: usage and what it does. */
  | {
      kind: 'command'
      command: ChatCommand
      /** Already localized. */
      description: string
    }
  /** Text only, as command argument values are shown. */
  | { kind: 'plain' }

export interface TypeaheadSuggestion {
  /** Unique within its list, for rendering. */
  key: string
  text: string
  secondaryText?: string
  visual: TypeaheadVisual
  /** Replaces the matched text when the suggestion is accepted. */
  insertText: string
  /**
   * Whether the matched text already spells this suggestion, so accepting it would change nothing
   * but what follows it.
   */
  exact: boolean
}

export interface TypeaheadMatch {
  /** Index in the message where the text being completed starts. */
  start: number
  /** The text being completed: from `start` up to the caret. */
  matchedText: string
  /** Rows to offer, possibly still loading. Empty means the palette closes. */
  suggestions: ReadonlyArray<TypeaheadSuggestion> | Promise<ReadonlyArray<TypeaheadSuggestion>>
  /**
   * A fuller list that takes the place of `suggestions` once it arrives, for rows only the server
   * can supply. `suggestions` are offered in the meantime, so what the client already knows about
   * shows without waiting.
   */
  refined?: Promise<ReadonlyArray<TypeaheadSuggestion>>
  /** Enter on an `exact` suggestion submits the message instead of accepting the suggestion. */
  submitOnExact?: boolean
  /** Space accepts the suggestion when it is the only one offered and it is not `exact`. */
  spaceAcceptsSingle?: boolean
}

export interface TypeaheadProvider {
  /** Distinguishes one provider's rows from another's; the palette's active row resets when it changes. */
  id: string
  /**
   * What the provider offers for the caret at the end of `textBeforeCaret`; undefined when nothing
   * there is its business.
   */
  match(textBeforeCaret: string): TypeaheadMatch | undefined
  /** Told when one of its suggestions was accepted. */
  onAccept?(suggestion: TypeaheadSuggestion): void
}

export interface TypeaheadResult {
  provider: TypeaheadProvider
  match: TypeaheadMatch
}

/** Asks the providers in order; the first to claim the caret wins even if it ends up with no rows. */
export function matchTypeahead(
  providers: ReadonlyArray<TypeaheadProvider>,
  textBeforeCaret: string,
): TypeaheadResult | undefined {
  for (const provider of providers) {
    const match = provider.match(textBeforeCaret)
    if (match) {
      return { provider, match }
    }
  }

  return undefined
}
