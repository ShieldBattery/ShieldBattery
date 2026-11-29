import { SbChannelId } from '../../../common/chat'
import { SbUserId } from '../../../common/users/sb-user-id'

/** The kinds of chat surface a command can run in. */
export type CommandSurface = 'channel' | 'whisper' | 'lobby'

/** A user the command layer can resolve a typed name against. */
export interface CommandUserEntry {
  id: SbUserId
  name: string
  /** Whether the user is currently online, which the argument palette fades offline users by. */
  online: boolean
}

/** Finds a channel's members on the server, for a channel the client doesn't hold all of. */
export interface ChannelMemberLookup {
  /**
   * The members whose name starts with `query` (ignoring case), shortest name first, for offering as
   * suggestions. Resolves to nothing when a later search supersedes it or it fails; never rejects.
   */
  search(query: string): Promise<ReadonlyArray<CommandUserEntry>>
  /**
   * The member named exactly `name` (ignoring case), or undefined if there is none. Rejects if the
   * lookup fails.
   */
  findByName(name: string): Promise<CommandUserEntry | undefined>
}

/**
 * What a chat channel tells the command layer about itself. Built by the channel surface and handed
 * down through `Chat`, so the command layer never reads a surface's store state on its own.
 */
export interface ChannelCommandContext {
  surface: 'channel'
  channelId: SbChannelId
  selfUserId: SbUserId
  /**
   * Every member the client holds (online or offline); in a large channel, that's only the online
   * ones, and `memberLookup` reaches the rest. Targets typed into commands resolve against this list
   * (and that lookup) to a confirmed id; a name found in neither is an error, never a guess.
   */
  members: ReadonlyArray<CommandUserEntry>
  /** Looks members up on the server. Present only when `members` doesn't hold every member. */
  memberLookup?: ChannelMemberLookup
  /**
   * Whether the member-list menu would offer this user an enabled Kick action here: the channel
   * owner, a server moderator, or a member holding the `editPermissions` or `kick` permission.
   */
  canKick: boolean
  /** Same as `canKick`, for Ban (`editPermissions` or `ban`). */
  canBan: boolean
  /**
   * Whether this user can edit the channel itself (its topic and description): the channel owner or
   * a server moderator, which is the rule the edit-channel endpoint applies.
   */
  canEditChannel: boolean
}

export interface WhisperCommandContext {
  surface: 'whisper'
  selfUserId: SbUserId
  /** The other user in the conversation. */
  targetId: SbUserId
}

export interface LobbyCommandContext {
  surface: 'lobby'
  selfUserId: SbUserId
  /** Everyone in the lobby: its seated players and observers, and anyone waiting on the bench. */
  members: ReadonlyArray<CommandUserEntry>
}

export type CommandContext = ChannelCommandContext | WhisperCommandContext | LobbyCommandContext
