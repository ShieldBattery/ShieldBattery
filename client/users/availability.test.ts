import { describe, expect, test } from 'vitest'
import { makeSbChannelId } from '../../common/chat'
import { FriendActivityStatus } from '../../common/users/relationships'
import { makeSbUserId, SbUserId } from '../../common/users/sb-user-id'
import { RootState } from '../root-reducer'
import { isKnownOffline } from './availability'

const USER_ID = makeSbUserId(2)

function makeState({
  channels = [],
  friendStatus,
}: {
  channels?: Array<{ active?: SbUserId[]; offline?: SbUserId[]; onlineOnly?: boolean }>
  friendStatus?: FriendActivityStatus
}): RootState {
  return {
    relationships: {
      friendActivityStatus: new Map(friendStatus !== undefined ? [[USER_ID, friendStatus]] : []),
    },
    chat: {
      idToUsers: new Map(
        channels.map((channel, i) => [
          makeSbChannelId(i + 1),
          {
            active: new Set(channel.active),
            offline: new Set(channel.offline),
            hasLoadedUserList: true,
            loadingUserList: false,
            userListError: false,
            userListOnlineOnly: channel.onlineOnly ?? false,
          },
        ]),
      ),
    },
  } as unknown as RootState
}

describe('users/availability/isKnownOffline', () => {
  test('a friend reported offline is offline', () => {
    expect(isKnownOffline(makeState({ friendStatus: FriendActivityStatus.Offline }), USER_ID)).toBe(
      true,
    )
  })

  test("a member in a shared channel's offline list is offline", () => {
    expect(isKnownOffline(makeState({ channels: [{ offline: [USER_ID] }] }), USER_ID)).toBe(true)
  })

  test('someone not around whose only shared channel is online-only is not known to be offline', () => {
    expect(isKnownOffline(makeState({ channels: [{ onlineOnly: true }] }), USER_ID)).toBe(false)
  })
})
