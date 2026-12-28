import { Immutable } from 'immer'
import {
  CHANNEL_MEMBERSHIP_CHECK_LIMIT,
  ChannelInviteLinkJson,
  ChannelModerationAction,
  ChannelPermissions,
  ChatServiceErrorCode,
  CreateChannelInviteLinkRequest,
  CreateChannelInviteLinkResponse,
  CreateChannelRequest,
  EditChannelRequest,
  EditChannelResponse,
  GetBatchedChannelInfosResponse,
  GetChannelHistoryServerResponse,
  GetChannelInfoResponse,
  GetChannelMembershipResponse,
  GetChannelUserPermissionsResponse,
  GetChannelUsersResponse,
  GetChatUserProfileResponse,
  GetOwnChannelInviteLinkResponse,
  InitialChannelData,
  JoinChannelResponse,
  ListChannelBansResponse,
  ListChannelInviteLinksResponse,
  ListUserChannelEntriesResponse,
  MarkChannelReadRequest,
  ModerateChannelUserServerRequest,
  SbChannelId,
  SearchChannelsResponse,
  SendChatMessageServerRequest,
  TransferChannelOwnershipRequest,
  UpdateChannelOrderRequest,
  UpdateChannelUserPermissionsRequest,
  UpdateChannelUserPreferencesRequest,
} from '../../common/chat'
import { getErrorStack } from '../../common/errors'
import { RolledOutcomeRequest } from '../../common/rolled-outcomes'
import { apiUrl, urlPath } from '../../common/urls'
import { SbUserId } from '../../common/users/sb-user-id'
import { openDialog } from '../dialogs/action-creators'
import { DialogType } from '../dialogs/dialog-type'
import { ThunkAction } from '../dispatch-registry'
import i18n from '../i18n/i18next'
import logger from '../logging/logger'
import { reportLastRead } from '../messaging/last-read'
import { push, replace } from '../navigation/routing'
import { abortableThunk, RequestHandlingSpec } from '../network/abortable-thunk'
import { MicrotaskBatchRequester } from '../network/batch-requests'
import { encodeBodyAsParams, fetchJson } from '../network/fetch'
import { isFetchError } from '../network/fetch-errors'
import { RequestCoalescer } from '../network/request-coalescer'
import { RootState } from '../root-reducer'
import { externalShowSnackbar } from '../snackbars/snackbar-controller-registry'
import { DURATION_LONG } from '../snackbars/snackbar-durations'
import {
  ActivateChannel,
  DeactivateChannel,
  ResetMessageWindow,
  UnreadLineSeen,
  UpdateChannelAtBottom,
} from './actions'
import { urlForChannel } from './channel-url'
import {
  ChatState,
  newestKnownChannelTime,
  newestServerOriginTime,
  oldestServerOriginTime,
} from './chat-reducer'

export function getJoinedChannels(spec: RequestHandlingSpec<void>): ThunkAction {
  return abortableThunk(spec, async (dispatch, getState) => {
    const joinedChannels = await fetchJson<InitialChannelData[]>(apiUrl`chat/joined-channels`, {
      method: 'GET',
      signal: spec.signal,
    })

    dispatch({
      type: '@chat/getJoinedChannels',
      payload: joinedChannels,
      meta: { selfId: getState().auth.self!.user.id },
    })
  })
}

/** The `reportLastRead`/`flushLastRead` coalescing key for a channel's read position. */
export function getChannelLastReadKey(channelId: SbChannelId): string {
  return `channel-${channelId}`
}

/**
 * Reports the newest message time the current user has read in a channel, coalescing rapid-fire
 * reports (see `reportLastRead`). Fire-and-forget: there's no `RequestHandlingSpec` since nothing
 * needs to react to this request's outcome.
 */
export function markChannelRead(channelId: SbChannelId, lastReadTime: number): ThunkAction {
  return dispatch => {
    // Advances the local read position immediately; the reducer's monotonic guard keeps this
    // correct even for reports the coalescer below ends up dropping.
    dispatch({
      type: '@chat/updateLastReadTime',
      payload: { channelId, lastReadTime },
    })

    reportChannelLastRead(channelId, lastReadTime)
  }
}

/**
 * Returns whether a channel has nothing left for `markChannelReadNow` to do: it isn't flagged
 * unread, it has no unread divider standing in it, and its read position already covers the
 * newest thing the client knows about in it (or there's nothing known to cover).
 */
function isChannelCaughtUp(chat: Immutable<ChatState>, channelId: SbChannelId): boolean {
  if (chat.unreadChannels.has(channelId) || chat.idToUnreadLine.has(channelId)) {
    return false
  }

  const newestKnownTime = newestKnownChannelTime(chat, channelId)
  if (newestKnownTime === undefined) {
    return true
  }

  const lastReadTime = chat.idToLastReadTime.get(channelId)
  return lastReadTime !== undefined && lastReadTime >= newestKnownTime
}

/**
 * Marks a channel read as of now on the user's explicit request, whether or not the channel is open
 * or has any messages loaded. The reported position is the later of the local clock and the newest
 * time the client knows about in the channel: server-stamped message times can run ahead of a
 * client clock that lags the server's, and a position behind the newest message would leave it
 * unread. (The server clamps whatever is reported to its own clock.) Unlike a position the open
 * view reports, this also drops the frozen unread divider of an activated channel.
 *
 * A channel that's already caught up — nothing unread, no divider, read position at or past the
 * newest known message — is left untouched: the open view's own read report already covers it,
 * and an extra request here would change nothing.
 */
export function markChannelReadNow(channelId: SbChannelId): ThunkAction {
  return (dispatch, getState) => {
    const chat = getState().chat
    if (isChannelCaughtUp(chat, channelId)) {
      return
    }

    const newestKnownTime = newestKnownChannelTime(chat, channelId)
    const lastReadTime = Math.max(Date.now(), newestKnownTime ?? -Infinity)

    dispatch({
      type: '@chat/updateLastReadTime',
      payload: { channelId, lastReadTime, dismissUnreadLine: true },
    })

    reportChannelLastRead(channelId, lastReadTime)
  }
}

/** Sends a channel's read position to the server, coalescing rapid-fire reports. */
function reportChannelLastRead(channelId: SbChannelId, lastReadTime: number): void {
  // The rejection is passed back out so the coalescer knows the position never landed and lets
  // the next report carry it again.
  reportLastRead(getChannelLastReadKey(channelId), lastReadTime, time =>
    fetchJson<void>(apiUrl`chat/${channelId}/mark-read`, {
      method: 'POST',
      body: encodeBodyAsParams<MarkChannelReadRequest>({ lastReadTime: time }),
    }).catch(err => {
      logger.error(`Error reporting read position for channel ${channelId}: ${getErrorStack(err)}`)
      throw err
    }),
  )
}

/**
 * Makes a request to join a user to the channel. The caller is expected to handle errors.
 */
export function joinChannel(
  channelName: string,
  spec: RequestHandlingSpec<JoinChannelResponse>,
): ThunkAction {
  return abortableThunk(spec, async () => {
    return await fetchJson(apiUrl`chat/join/${channelName}`, {
      method: 'POST',
      signal: spec.signal,
    })
  })
}

/**
 * Creates a channel with the given settings, then takes the user into it. A private channel is
 * useless until someone is invited, so its invite link dialog opens right away. The caller is
 * expected to handle errors.
 */
export function createChannel({
  settings,
  banner,
  badge,
  spec,
}: {
  settings: CreateChannelRequest
  banner?: File
  badge?: File
  spec: RequestHandlingSpec<void>
}): ThunkAction {
  return abortableThunk(spec, async dispatch => {
    const formData = new FormData()
    formData.append('channelSettings', JSON.stringify(settings))
    if (banner) {
      formData.append('banner', banner)
    }
    if (badge) {
      formData.append('badge', badge)
    }

    const result = await fetchJson<JoinChannelResponse>(apiUrl`chat`, {
      method: 'POST',
      body: formData,
      signal: spec.signal,
    })

    navigateToChannel(result.channelInfo.id, result.channelInfo.name)

    if (result.channelInfo.private) {
      dispatch(
        openDialog({
          type: DialogType.ChannelInviteLink,
          initData: { channelId: result.channelInfo.id },
        }),
      )
    }
  })
}

/**
 * Returns a message explaining why an attempt to join a channel failed, and logs the failures that
 * nothing more specific can be said about.
 */
export function getJoinChannelErrorMessage(err: unknown, channelName: string): string {
  if (isFetchError(err) && err.code) {
    if (err.code === ChatServiceErrorCode.MaximumJoinedChannels) {
      return i18n.t(
        'chat.joinChannel.maximumChannelsError',
        'You have reached the limit of joined channels. ' +
          'You must leave one before you can join another.',
      )
    } else if (err.code === ChatServiceErrorCode.ChannelPrivate) {
      return i18n.t('chat.joinChannel.privateError', {
        defaultValue: '#{{channelName}} is private and requires an invite link to join',
        channelName,
      })
    } else if (err.code === ChatServiceErrorCode.ChannelClosed) {
      return i18n.t('chat.joinChannel.closedError', {
        defaultValue: '#{{channelName}} has been closed by the server moderators',
        channelName,
      })
    } else if (err.code === ChatServiceErrorCode.UserBanned) {
      return i18n.t('chat.joinChannel.bannedError', {
        defaultValue: 'You are banned from #{{channelName}}',
        channelName,
      })
    } else if (err.code === ChatServiceErrorCode.InviteLinkInvalid) {
      return i18n.t(
        'chat.joinChannel.inviteLinkInvalidError',
        'This invite link is invalid or has expired.',
      )
    }

    logger.error(`Unhandled code when joining ${channelName}: ${err.code}`)
  } else {
    logger.error(`Error when joining ${channelName}: ${getErrorStack(err)}`)
  }

  return i18n.t('chat.joinChannel.genericError', {
    defaultValue: 'An error occurred while joining #{{channelName}}',
    channelName,
  })
}

/**
 * Makes a request to join a user to the channel. This function has built-in error handling.
 */
export function joinChannelWithErrorHandling(
  channelName: string,
  spec: RequestHandlingSpec<void>,
): ThunkAction {
  return abortableThunk(spec, async dispatch => {
    return fetchJson<JoinChannelResponse>(apiUrl`chat/join/${channelName}`, {
      method: 'POST',
      signal: spec.signal,
    })
      .then(channel => navigateToChannel(channel.channelInfo.id, channel.channelInfo.name))
      .catch(err => {
        externalShowSnackbar(getJoinChannelErrorMessage(err, channelName), DURATION_LONG)

        throw err
      })
  })
}

/**
 * Gets the newest invite link the current user created for a private channel that still works, if
 * there is one. The caller is expected to handle errors.
 */
export function getOwnChannelInviteLink(
  channelId: SbChannelId,
  spec: RequestHandlingSpec<ChannelInviteLinkJson | undefined>,
): ThunkAction {
  return abortableThunk(spec, async () => {
    const result = await fetchJson<GetOwnChannelInviteLinkResponse>(
      apiUrl`chat/${channelId}/invite-links/mine`,
      { signal: spec.signal },
    )
    return result.inviteLink
  })
}

/**
 * Creates an invite link into a private channel for the current user to share. The caller is
 * expected to handle errors.
 */
export function createChannelInviteLink(
  channelId: SbChannelId,
  settings: CreateChannelInviteLinkRequest,
  spec: RequestHandlingSpec<ChannelInviteLinkJson>,
): ThunkAction {
  return abortableThunk(spec, async () => {
    const result = await fetchJson<CreateChannelInviteLinkResponse>(
      apiUrl`chat/${channelId}/invite-links`,
      {
        method: 'POST',
        body: JSON.stringify(settings),
        signal: spec.signal,
      },
    )
    return result.inviteLink
  })
}

/**
 * Lists a page of a channel's working invite links, loading their creators into the user store.
 * The caller is expected to handle errors.
 */
export function listChannelInviteLinks(
  channelId: SbChannelId,
  searchQuery: string,
  offset: number,
  spec: RequestHandlingSpec<ListChannelInviteLinksResponse>,
): ThunkAction {
  return abortableThunk(spec, async dispatch => {
    const queryParams = new URLSearchParams()
    if (searchQuery) {
      queryParams.set('q', searchQuery)
    }
    queryParams.set('offset', offset.toString())

    const result = await fetchJson<ListChannelInviteLinksResponse>(
      apiUrl`chat/${channelId}/invite-links?${queryParams}`,
      { signal: spec.signal },
    )

    dispatch({
      type: '@users/loadUsers',
      payload: result.users,
    })

    return result
  })
}

/** Revokes one of a channel's invite links. The caller is expected to handle errors. */
export function revokeChannelInviteLink(
  channelId: SbChannelId,
  token: string,
  spec: RequestHandlingSpec<void>,
): ThunkAction {
  return abortableThunk(spec, async () => {
    await fetchJson<void>(apiUrl`chat/${channelId}/invite-links/${token}`, {
      method: 'DELETE',
      signal: spec.signal,
    })
  })
}

/**
 * Joins the private channel an invite link leads into, then moves the user into it. The caller is
 * expected to handle errors (see `getJoinChannelErrorMessage`).
 */
export function joinChannelWithInviteLink(
  token: string,
  spec: RequestHandlingSpec<void>,
): ThunkAction {
  return abortableThunk(spec, async dispatch => {
    const result = await fetchJson<JoinChannelResponse>(apiUrl`chat/invite-links/${token}/join`, {
      method: 'POST',
      signal: spec.signal,
    })

    // The joined channel's info is known now, so it stops counting as a private channel the user
    // can't see before the socket's own update about the join arrives.
    dispatch({
      type: '@chat/getChannelInfo',
      payload: result,
      meta: { channelId: result.channelInfo.id },
    })
    navigateToChannel(result.channelInfo.id, result.channelInfo.name)
  })
}

export function updateChannel({
  channelId,
  channelChanges,
  channelBanner,
  channelBadge,
  spec,
}: {
  channelId: SbChannelId
  channelChanges: EditChannelRequest
  channelBanner?: File
  channelBadge?: File
  spec: RequestHandlingSpec<void>
}): ThunkAction {
  return abortableThunk(spec, async dispatch => {
    if (
      Object.values(channelChanges).filter(c => c !== undefined).length === 0 &&
      !channelBanner &&
      !channelBadge
    ) {
      return
    }

    const formData = new FormData()
    formData.append(
      'channelChanges',
      JSON.stringify(channelChanges, (_, value) => (value === '' ? null : value)),
    )

    if (channelBanner) {
      formData.append('banner', channelBanner)
    }
    if (channelBadge) {
      formData.append('badge', channelBadge)
    }

    const result = await fetchJson<EditChannelResponse>(apiUrl`chat/${channelId}`, {
      method: 'PATCH',
      signal: spec.signal,
      body: formData,
    })

    dispatch({
      type: '@chat/getChannelInfo',
      payload: result,
      meta: {
        channelId,
      },
    })
  })
}

/**
 * Puts the user's joined channels in the given order. The new order is shown right away and is
 * put back if the server rejects it (unless the order has changed again since).
 */
export function updateChannelOrder(
  channelIds: ReadonlyArray<SbChannelId>,
  spec: RequestHandlingSpec<void>,
): ThunkAction {
  return abortableThunk(spec, async (dispatch, getState) => {
    const previous = Array.from(getState().chat.joinedChannels)
    dispatch({ type: '@chat/channelOrderChanged', payload: { channelIds } })
    const optimistic = Array.from(getState().chat.joinedChannels)

    try {
      await fetchJson<void>(apiUrl`chat/channel-order`, {
        method: 'PUT',
        body: encodeBodyAsParams<UpdateChannelOrderRequest>({ channelIds: [...channelIds] }),
        signal: spec.signal,
      })
    } catch (err) {
      const current = Array.from(getState().chat.joinedChannels)
      if (current.length === optimistic.length && current.every((id, i) => id === optimistic[i])) {
        dispatch({ type: '@chat/channelOrderChanged', payload: { channelIds: previous } })
      }
      throw err
    }
  })
}

export function updateChannelUserPreferences(
  channelId: SbChannelId,
  preferences: UpdateChannelUserPreferencesRequest,
  spec: RequestHandlingSpec<void>,
) {
  return abortableThunk(spec, async () => {
    return await fetchJson(apiUrl`chat/${channelId}/user-preferences`, {
      method: 'POST',
      body: encodeBodyAsParams<UpdateChannelUserPreferencesRequest>(preferences),
      signal: spec.signal,
    })
  })
}

export function leaveChannel(
  channelId: SbChannelId,
  spec: RequestHandlingSpec<void> = { onSuccess: () => {}, onError: () => {} },
): ThunkAction {
  return abortableThunk(spec, async dispatch => {
    const params = { channelId }
    dispatch({
      type: '@chat/leaveChannelBegin',
      payload: params,
    })

    const result = fetchJson<void>(apiUrl`chat/${channelId}`, {
      method: 'DELETE',
      signal: spec.signal,
    })

    dispatch({
      type: '@chat/leaveChannel',
      payload: result,
      meta: params,
    })

    return await result
  })
}

/**
 * The consequence a channel member would suffer by leaving, ordered from least to most severe.
 * `None` means they have nothing to lose by leaving right now.
 */
export enum ChannelLeaveSeverity {
  None = 'none',
  LosePermissions = 'losePermissions',
  LoseOwnership = 'loseOwnership',
  DeleteChannel = 'deleteChannel',
}

/**
 * Determines what a given user stands to lose by leaving a channel: their channel permissions,
 * their ownership (which passes to someone else and can't be reclaimed), or the channel itself
 * (permanently, along with its message history) if they're its last member. Official channels are
 * never deleted when empty, so they never produce `DeleteChannel`.
 */
export function getChannelLeaveSeverity(
  state: RootState,
  channelId: SbChannelId,
  selfId: SbUserId,
): ChannelLeaveSeverity {
  const isOfficial = state.chat.idToBasicInfo.get(channelId)?.official ?? false
  // When the member count hasn't loaded, assume the channel is NOT about to be deleted — warning
  // about permanent deletion is the one outcome that must not be claimed on missing data.
  const isLastMember = (state.chat.idToDetailedInfo.get(channelId)?.userCount ?? Infinity) <= 1
  const isOwner = state.chat.idToJoinedInfo.get(channelId)?.ownerId === selfId
  const selfPermissions = state.chat.idToSelfPermissions.get(channelId)
  const hasPermissions = selfPermissions ? Object.values(selfPermissions).some(Boolean) : false

  if (isLastMember && !isOfficial) {
    return ChannelLeaveSeverity.DeleteChannel
  }
  if (isOwner) {
    return ChannelLeaveSeverity.LoseOwnership
  }
  if (hasPermissions) {
    return ChannelLeaveSeverity.LosePermissions
  }

  return ChannelLeaveSeverity.None
}

/**
 * Leaves a channel, first prompting the user for confirmation if doing so would cost them
 * anything. Channel-hopping with nothing at stake stays a single click.
 */
export function leaveChannelWithConfirmation(channelId: SbChannelId): ThunkAction {
  return (dispatch, getState) => {
    const state = getState()
    const severity = getChannelLeaveSeverity(state, channelId, state.auth.self!.user.id)

    if (severity === ChannelLeaveSeverity.None) {
      dispatch(leaveChannel(channelId))
    } else {
      dispatch(
        openDialog({
          type: DialogType.ChannelLeaveConfirmation,
          initData: { channelId },
        }),
      )
    }
  }
}

export function moderateUser(
  channelId: SbChannelId,
  userId: SbUserId,
  moderationAction: ChannelModerationAction,
  spec: RequestHandlingSpec<void>,
  moderationReason?: string,
): ThunkAction {
  return abortableThunk(spec, async () => {
    return fetchJson<void>(apiUrl`chat/${channelId}/users/${userId}/remove`, {
      method: 'POST',
      body: encodeBodyAsParams<ModerateChannelUserServerRequest>({
        moderationAction,
        moderationReason,
      }),
      signal: spec.signal,
    })
  })
}

/**
 * Hands the ownership of a chat channel over to another one of its members. Only the channel's
 * current owner or a server moderator can do this.
 */
export function transferChannelOwnership(
  channelId: SbChannelId,
  targetId: SbUserId,
  spec: RequestHandlingSpec<void>,
): ThunkAction {
  return abortableThunk(spec, async () => {
    await fetchJson<void>(apiUrl`chat/${channelId}/owner`, {
      method: 'POST',
      body: encodeBodyAsParams<TransferChannelOwnershipRequest>({ targetId }),
      signal: spec.signal,
    })
  })
}

export function sendMessage(
  channelId: SbChannelId,
  message: string,
  spec: RequestHandlingSpec,
  options: { emote?: boolean } = {},
): ThunkAction {
  return abortableThunk(spec, async () => {
    await fetchJson<void>(apiUrl`chat/${channelId}/messages`, {
      method: 'POST',
      body: encodeBodyAsParams<SendChatMessageServerRequest>({
        message,
        emote: options.emote ? true : undefined,
      }),
      signal: spec.signal,
    })
  })
}

/**
 * Asks the server to settle an outcome (a roll, a coin flip, an 8-ball answer, a unit quote) and
 * announce it.
 */
export function sendOutcome(
  channelId: SbChannelId,
  request: RolledOutcomeRequest,
  spec: RequestHandlingSpec,
): ThunkAction {
  return abortableThunk(spec, async () => {
    await fetchJson<void>(apiUrl`chat/${channelId}/outcomes`, {
      method: 'POST',
      body: encodeBodyAsParams<RolledOutcomeRequest>(request),
      signal: spec.signal,
    })
  })
}

export function deleteChannelMessage(
  channelId: SbChannelId,
  messageId: string,
  spec: RequestHandlingSpec,
): ThunkAction {
  return abortableThunk(spec, async () => {
    await fetchJson<void>(apiUrl`chat/${channelId}/messages/${messageId}`, {
      method: 'DELETE',
      signal: spec.signal,
    })
  })
}

export function getMessageHistory(
  channelId: SbChannelId,
  limit: number,
  spec: RequestHandlingSpec,
): ThunkAction {
  return abortableThunk(spec, async (dispatch, getStore) => {
    const {
      chat: { idToMessages },
    } = getStore()
    const channelMessages = idToMessages.get(channelId)
    // The window's first entry can be a client-only message (the self-join banner right after
    // joining, or a carried message left behind by a drop that hasn't found a covering window
    // yet), which isn't stored and so means nothing as a server cursor. -1 is the "newest page"
    // sentinel, used both when nothing is loaded and when nothing loaded carries a server-recorded
    // time.
    const earliestMessageTime = channelMessages
      ? (oldestServerOriginTime(channelMessages.messages) ?? -1)
      : -1
    const params = {
      channelId,
      limit,
      beforeTime: earliestMessageTime,
      windowGen: channelMessages?.windowGen ?? 0,
    }

    const promise = fetchJson<GetChannelHistoryServerResponse>(
      apiUrl`chat/${channelId}/messages2?limit=${limit}&beforeTime=${earliestMessageTime}`,
      { method: 'GET', signal: spec.signal },
    )
    dispatch({
      type: '@chat/loadMessageHistoryBegin',
      payload: params,
    })
    dispatch({
      type: '@chat/loadMessageHistory',
      payload: promise,
      meta: params,
    })
    await promise
  })
}

/**
 * Loads the page of messages that follows the newest one currently loaded for a channel, moving a
 * window that sits behind the present a page closer to it. Does nothing if the channel holds no
 * message with a server-recorded time, since there'd be nothing the server could seek from.
 */
export function getNewerMessages(
  channelId: SbChannelId,
  limit: number,
  spec: RequestHandlingSpec,
): ThunkAction {
  return abortableThunk(spec, async (dispatch, getStore) => {
    const {
      chat: { idToMessages },
    } = getStore()
    const channelMessages = idToMessages.get(channelId)
    if (!channelMessages) {
      return
    }

    const afterTime = newestServerOriginTime(channelMessages.messages)
    if (afterTime === undefined) {
      return
    }

    const params = {
      channelId,
      limit,
      afterTime,
      windowGen: channelMessages.windowGen,
      knownNewestTime: Math.max(afterTime, channelMessages.detachedNewestTime ?? -Infinity),
    }

    const promise = fetchJson<GetChannelHistoryServerResponse>(
      apiUrl`chat/${channelId}/messages2?limit=${limit}&afterTime=${afterTime}`,
      { method: 'GET', signal: spec.signal },
    )
    dispatch({
      type: '@chat/loadNewerMessagesBegin',
      payload: params,
    })
    dispatch({
      type: '@chat/loadNewerMessages',
      payload: promise,
      meta: params,
    })
    await promise
  })
}

/**
 * Loads a window of messages centered on `aroundTime`, replacing whatever is currently loaded for
 * the channel. This is how the client reaches a position that isn't adjacent to what it holds, such
 * as an unread divider that sits further back than the loaded history reaches.
 */
export function getMessagesAround(
  channelId: SbChannelId,
  limit: number,
  aroundTime: number,
  spec: RequestHandlingSpec,
): ThunkAction {
  return abortableThunk(spec, async (dispatch, getStore) => {
    const {
      chat: { idToMessages },
    } = getStore()
    const channelMessages = idToMessages.get(channelId)
    if (!channelMessages) {
      return
    }

    const knownNewest = Math.max(
      newestServerOriginTime(channelMessages.messages) ?? -Infinity,
      channelMessages.detachedNewestTime ?? -Infinity,
    )
    const params = {
      channelId,
      limit,
      aroundTime,
      windowGen: channelMessages.windowGen,
      knownNewestTime: knownNewest === -Infinity ? undefined : knownNewest,
    }

    const promise = fetchJson<GetChannelHistoryServerResponse>(
      apiUrl`chat/${channelId}/messages2?limit=${limit}&aroundTime=${aroundTime}`,
      { method: 'GET', signal: spec.signal },
    )
    dispatch({
      type: '@chat/loadMessagesAroundBegin',
      payload: params,
    })
    dispatch({
      type: '@chat/loadMessagesAround',
      payload: promise,
      meta: params,
    })
    await promise
  })
}

/**
 * Loads a window of messages centered on a particular message, replacing whatever is currently
 * loaded for the channel. This is how the client reaches a message named by a link, which can sit
 * anywhere in the channel's history. The caller is expected to handle errors: a message the server
 * can't find in the channel (it never existed there, or has been deleted) fails the request.
 */
export function getMessagesAroundMessage(
  channelId: SbChannelId,
  limit: number,
  messageId: string,
  spec: RequestHandlingSpec<void>,
): ThunkAction {
  return abortableThunk(spec, async (dispatch, getStore) => {
    const {
      chat: { idToMessages },
    } = getStore()
    const channelMessages = idToMessages.get(channelId)
    if (!channelMessages) {
      return
    }

    const knownNewest = Math.max(
      newestServerOriginTime(channelMessages.messages) ?? -Infinity,
      channelMessages.detachedNewestTime ?? -Infinity,
    )
    const params = {
      channelId,
      limit,
      aroundMessageId: messageId,
      windowGen: channelMessages.windowGen,
      knownNewestTime: knownNewest === -Infinity ? undefined : knownNewest,
    }

    const promise = fetchJson<GetChannelHistoryServerResponse>(
      apiUrl`chat/${channelId}/messages2?limit=${limit}&aroundMessageId=${messageId}`,
      { method: 'GET', signal: spec.signal },
    )
    dispatch({
      type: '@chat/loadMessagesAroundBegin',
      payload: params,
    })
    dispatch({
      type: '@chat/loadMessagesAround',
      payload: promise,
      meta: params,
    })
    await promise
  })
}

export function resetMessageWindow(channelId: SbChannelId): ResetMessageWindow {
  return {
    type: '@chat/resetMessageWindow',
    payload: { channelId },
  }
}

/**
 * Returns a channel's message list to the present, however far back it was left. The loaded window
 * is dropped and the newest page requested in the same tick, so the list never renders an empty
 * channel in between.
 */
export function jumpToPresent(
  channelId: SbChannelId,
  limit: number,
  spec: RequestHandlingSpec,
): ThunkAction {
  return dispatch => {
    dispatch(resetMessageWindow(channelId))
    dispatch(getMessageHistory(channelId, limit, spec))
  }
}

export function retrieveUserList(channelId: SbChannelId, spec: RequestHandlingSpec): ThunkAction {
  return abortableThunk(spec, async (dispatch, getStore) => {
    const {
      chat: { idToUsers },
    } = getStore()
    const channelUsers = idToUsers.get(channelId)
    if (channelUsers?.hasLoadedUserList || channelUsers?.loadingUserList) {
      return
    }

    const params = { channelId }
    const promise = fetchJson<GetChannelUsersResponse>(apiUrl`chat/${channelId}/users3`, {
      method: 'GET',
      signal: spec.signal,
    })
    dispatch({
      type: '@chat/retrieveUserListBegin',
      payload: params,
    })
    dispatch({
      type: '@chat/retrieveUserList',
      payload: promise,
      meta: params,
    })
    await promise
  })
}

/**
 * Resolves to which of `userIds` are members of the channel, online or not. Asks in chunks of what
 * one membership check accepts.
 */
export function getChannelMembership(
  channelId: SbChannelId,
  userIds: ReadonlyArray<SbUserId>,
  spec: RequestHandlingSpec<SbUserId[]>,
): ThunkAction {
  return abortableThunk(spec, async () => {
    const memberIds: SbUserId[] = []
    for (let i = 0; i < userIds.length; i += CHANNEL_MEMBERSHIP_CHECK_LIMIT) {
      const params = new URLSearchParams()
      for (const userId of userIds.slice(i, i + CHANNEL_MEMBERSHIP_CHECK_LIMIT)) {
        params.append('u', String(userId))
      }
      const result = await fetchJson<GetChannelMembershipResponse>(
        apiUrl`chat/${channelId}/membership?${params}`,
        { signal: spec.signal },
      )
      memberIds.push(...result.memberIds)
    }

    return memberIds
  })
}

const getChatUserProfileRequestCoalescer = new RequestCoalescer<`${SbChannelId}|${SbUserId}`>()

export function getChatUserProfile(
  channelId: SbChannelId,
  targetId: SbUserId,
  spec: RequestHandlingSpec<void>,
): ThunkAction {
  return abortableThunk(spec, async (dispatch, getStore) => {
    await getChatUserProfileRequestCoalescer.makeRequest(
      `${channelId}|${targetId}`,
      spec.signal,
      async (signal: AbortSignal) => {
        dispatch({
          type: '@chat/getChatUserProfile',
          payload: await fetchJson<GetChatUserProfileResponse>(
            apiUrl`chat/${channelId}/users/${targetId}`,
            {
              method: 'GET',
              signal,
            },
          ),
        })
      },
    )
  })
}

export function getChannelInfo(
  channelId: SbChannelId,
  spec: RequestHandlingSpec<void>,
): ThunkAction {
  return abortableThunk(spec, async dispatch => {
    dispatch({
      type: '@chat/getChannelInfo',
      payload: await fetchJson<GetChannelInfoResponse>(apiUrl`chat/${channelId}`, {
        method: 'GET',
        signal: spec.signal,
      }),
      meta: { channelId },
    })
  })
}

const MAX_BATCH_CHANNEL_REQUESTS = 40

const channelsBatchRequester = new MicrotaskBatchRequester<SbChannelId>(
  MAX_BATCH_CHANNEL_REQUESTS,
  (dispatch, items) => {
    const params = items.map(c => urlPath`c=${c}`).join('&')
    const promise = fetchJson<GetBatchedChannelInfosResponse>(
      apiUrl`chat/batch-info` + '?' + params,
    )
    dispatch({
      type: '@chat/getBatchChannelInfo',
      payload: promise,
    })

    return promise
  },
  err => {
    logger.error('error while batch requesting channels: ' + getErrorStack(err))
  },
)

/**
 * Queues a request to the server for channel information, if necessary. This will batch multiple
 * requests that happen close together into one request to the server. Calls `onUnavailable` if the
 * request finished without the server saying anything about the channel, i.e. it failed. A channel
 * that's deleted, or whose info is withheld from the user, doesn't count as unavailable.
 */
export function getBatchChannelInfo(
  channelId: SbChannelId,
  onUnavailable?: () => void,
): ThunkAction {
  return (dispatch, getState) => {
    const {
      chat: { idToBasicInfo, idToDetailedInfo, deletedChannels, privateChannels },
    } = getState()

    // The server would just report the same thing again for either of these, so re-requesting
    // them on every mount of a name for the channel would only add load for no new information.
    if (deletedChannels.has(channelId) || privateChannels.has(channelId)) {
      return
    }

    if (!idToBasicInfo.has(channelId) || !idToDetailedInfo.has(channelId)) {
      channelsBatchRequester.request(
        dispatch,
        channelId,
        onUnavailable
          ? () => {
              const { chat } = getState()
              const hasInfo =
                chat.idToBasicInfo.has(channelId) && chat.idToDetailedInfo.has(channelId)
              if (
                !hasInfo &&
                !chat.deletedChannels.has(channelId) &&
                !chat.privateChannels.has(channelId)
              ) {
                onUnavailable()
              }
            }
          : undefined,
      )
    }
  }
}

export function searchChannels(
  searchQuery: string,
  offset: number,
  spec: RequestHandlingSpec<SearchChannelsResponse>,
): ThunkAction {
  return abortableThunk(spec, async dispatch => {
    const result = await fetchJson<SearchChannelsResponse>(
      apiUrl`chat/?q=${searchQuery}&offset=${offset}`,
      {
        signal: spec.signal,
      },
    )

    dispatch({
      type: '@chat/searchChannels',
      payload: result,
    })

    return result
  })
}

export function listUserChannelEntries(
  channelId: SbChannelId,
  searchQuery: string,
  offset: number,
  spec: RequestHandlingSpec<ListUserChannelEntriesResponse>,
): ThunkAction {
  return abortableThunk(spec, async dispatch => {
    const queryParams = new URLSearchParams()
    if (searchQuery) {
      queryParams.set('q', searchQuery)
    }
    queryParams.set('offset', offset.toString())

    const result = await fetchJson<ListUserChannelEntriesResponse>(
      apiUrl`chat/${channelId}/user-channel-entries?${queryParams}`,
      { signal: spec.signal },
    )

    dispatch({
      type: '@users/loadUsers',
      payload: result.users,
    })

    return result
  })
}

export function getChannelUserPermissions(
  channelId: SbChannelId,
  targetId: SbUserId,
  spec: RequestHandlingSpec<GetChannelUserPermissionsResponse>,
): ThunkAction {
  return abortableThunk(spec, async () => {
    return await fetchJson<GetChannelUserPermissionsResponse>(
      apiUrl`chat/${channelId}/users/${targetId}/permissions`,
      { signal: spec.signal },
    )
  })
}

export function updateChannelUserPermissions(
  channelId: SbChannelId,
  targetId: SbUserId,
  permissions: ChannelPermissions,
  spec: RequestHandlingSpec<void>,
): ThunkAction {
  return abortableThunk(spec, async () => {
    await fetchJson<void>(apiUrl`chat/${channelId}/users/${targetId}/permissions`, {
      method: 'POST',
      body: JSON.stringify({ permissions } satisfies UpdateChannelUserPermissionsRequest),
      signal: spec.signal,
    })
  })
}

/**
 * Lists the active bans in a chat channel.
 */
export function listChannelBans(
  channelId: SbChannelId,
  searchQuery: string,
  offset: number,
  spec: RequestHandlingSpec<ListChannelBansResponse>,
): ThunkAction {
  return abortableThunk(spec, async dispatch => {
    const queryParams = new URLSearchParams()
    if (searchQuery) {
      queryParams.set('q', searchQuery)
    }
    queryParams.set('offset', offset.toString())

    const result = await fetchJson<ListChannelBansResponse>(
      apiUrl`chat/${channelId}/bans?${queryParams}`,
      { signal: spec.signal },
    )

    dispatch({
      type: '@users/loadUsers',
      payload: result.users,
    })

    return result
  })
}

/**
 * Lifts an active ban on a user in a chat channel.
 */
export function unbanUser(
  channelId: SbChannelId,
  targetId: SbUserId,
  spec: RequestHandlingSpec<void>,
): ThunkAction {
  return abortableThunk(spec, async () => {
    await fetchJson<void>(apiUrl`chat/${channelId}/bans/${targetId}`, {
      method: 'DELETE',
      signal: spec.signal,
    })
  })
}

export function activateChannel(channelId: SbChannelId): ActivateChannel {
  return {
    type: '@chat/activateChannel',
    payload: { channelId },
  }
}

export function deactivateChannel(channelId: SbChannelId): DeactivateChannel {
  return {
    type: '@chat/deactivateChannel',
    payload: { channelId },
  }
}

export function updateChannelAtBottom(
  channelId: SbChannelId,
  atBottom: boolean,
): UpdateChannelAtBottom {
  return {
    type: '@chat/updateChannelAtBottom',
    payload: { channelId, atBottom },
  }
}

export function markUnreadLineSeen(channelId: SbChannelId, time: number): UnreadLineSeen {
  return {
    type: '@chat/unreadLineSeen',
    payload: { channelId, time },
  }
}

export function navigateToChannel(channelId: SbChannelId, channelName: string) {
  const path = urlForChannel(channelId, channelName)
  // Arriving at a channel that's already on screen (joining it from its own info page) keeps
  // whatever the URL carries about this channel, such as a message the user followed a link to.
  // Coming from anywhere else, the search belongs to the page being left behind.
  const search = window.location.pathname.startsWith(urlPath`/chat/${channelId}/`)
    ? window.location.search
    : ''
  push(path + search)
}

/**
 * Corrects the URL for a specific chat channel if it is already being viewed. This is meant to be
 * used when the client arrived on the page but the channel name doesn't match what we have stored
 * for their channel ID.
 */
export function correctChannelNameForChat(channelId: SbChannelId, channelName: string) {
  // The correction is only about the name segment: the rest of the URL still describes what the
  // user asked for, and dropping it would undo a message link before the page could act on it.
  replace(urlForChannel(channelId, channelName) + window.location.search)
}
