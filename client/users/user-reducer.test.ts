import { Immutable } from 'immer'
import { describe, expect, test } from 'vitest'
import { makeSbChannelId } from '../../common/chat'
import { SbUser } from '../../common/users/sb-user'
import { makeSbUserId } from '../../common/users/sb-user-id'
import { ChatActions } from '../chat/actions'
import reducerImport, { UserState } from './user-reducer'

const reducer = reducerImport as unknown as (
  state: Immutable<UserState> | undefined,
  action: ChatActions | { type: '@network/connect' },
) => Immutable<UserState>

const CHANNEL_ID = makeSbChannelId(1)
const ALICE: SbUser = { id: makeSbUserId(1), name: 'Alice', created: 0 }
const BOB: SbUser = { id: makeSbUserId(2), name: 'Bob', created: 0 }

function initialState() {
  return reducer(undefined, { type: '@network/connect' })
}

describe('users/user-reducer', () => {
  test('a channel user list adds its users', () => {
    const state = reducer(initialState(), {
      type: '@chat/retrieveUserList',
      payload: { users: [ALICE, BOB], onlineOnly: true },
      meta: { channelId: CHANNEL_ID },
    })

    expect(state.byId.get(ALICE.id)).toEqual(ALICE)
    expect(state.byId.get(BOB.id)).toEqual(BOB)
  })

  test('a user coming online in a channel is added', () => {
    const state = reducer(initialState(), {
      type: '@chat/updateUserActive',
      payload: { action: 'userActive2', userId: BOB.id, user: BOB },
      meta: { channelId: CHANNEL_ID },
    })

    expect(state.byId.get(BOB.id)).toEqual(BOB)
  })
})
