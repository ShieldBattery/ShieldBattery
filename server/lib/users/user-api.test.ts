import { beforeEach, describe, expect, test, vi } from 'vitest'
import { makeSbChannelId } from '../../../common/chat'
import { USERNAME_MAXLENGTH } from '../../../common/constants'
import { asMockedFunction } from '../../../common/testing/mocks'
import { makeSbUserId } from '../../../common/users/sb-user-id'
import { SEARCH_USERS_LIMIT, UserErrorCode } from '../../../common/users/user-network'
import { getChannelsOwnedBy, getUserChannelEntryForUser } from '../chat/chat-models'
import { sendMailTemplate } from '../mail/mailer'
import { isAccountDeleted } from './account-deletion-models'
import { isEmailBanned } from './email-bans'
import { addEmailVerificationCode } from './email-verification-models'
import { UserApi } from './user-api'
import { convertUserApiErrors } from './user-api-errors'
import { findSelfById, findUserById, findUserByName, findUsersByNamePrefix } from './user-model'

// The real module hashes `SB_CANONICAL_HOST` at import time, which isn't set outside a running
// server process and would otherwise crash merely importing `UserApi`.
vi.mock('../mail/mailer', () => ({ sendMailTemplate: vi.fn() }))

// UserApi's constructor resolves these jobs from the DI container, and the real ones reach for a
// database to schedule their periodic cleanup work, which isn't available in a unit test.
vi.mock('./password-reset-cleanup', () => ({ PasswordResetCleanupJob: class {} }))
vi.mock('./signup-code-cleanup', () => ({ SignupCodeCleanupJob: class {} }))
vi.mock('./user-identifier-cleanup', () => ({ UserIdentifierCleanupJob: class {} }))
vi.mock('./user-ips-cleanup', () => ({ UserIpsCleanupJob: class {} }))
vi.mock('./account-deletion-service', () => ({
  checkSessionAllowed: vi.fn(),
  sessionRefusedError: vi.fn(),
}))

vi.mock('../chat/chat-models', () => ({
  getChannelsOwnedBy: vi.fn(),
  getUserChannelEntryForUser: vi.fn(),
}))
vi.mock('./account-deletion-models', () => ({ isAccountDeleted: vi.fn() }))

vi.mock('./user-model', async importOriginal => ({
  ...(await importOriginal<typeof import('./user-model')>()),
  findSelfById: vi.fn(),
  findUserById: vi.fn(),
  findUserByName: vi.fn(),
  findUsersByNamePrefix: vi.fn(),
}))

vi.mock('./email-bans', () => ({ isEmailBanned: vi.fn() }))
vi.mock('./email-verification-models', () => ({
  addEmailVerificationCode: vi.fn(),
  getEmailVerificationsCount: vi.fn(async () => 0),
}))

const findUserByNameMock = asMockedFunction(findUserByName)
const findUsersByNamePrefixMock = asMockedFunction(findUsersByNamePrefix)
const getUserChannelEntryForUserMock = asMockedFunction(getUserChannelEntryForUser)

function makeApi(): UserApi {
  return new UserApi(
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
  )
}

describe('users/user-api/UserApi#getUserByName', () => {
  beforeEach(() => {
    findUserByNameMock.mockReset()
  })

  test('resolves the user the model found for the name', async () => {
    const api = makeApi()
    const user = { id: makeSbUserId(7), name: 'tec27', created: 0 }
    findUserByNameMock.mockResolvedValue(user)

    // Same unmodified pass-through that the whisper endpoint (`POST /whispers/by-name/:targetName`)
    // does: both resolve a name to a user identically.
    const result = await api.getUserByName({ params: { name: 'tec27' } } as any)

    expect(result.user).toBe(user)
    expect(findUserByNameMock).toHaveBeenCalledTimes(1)
    expect(findUserByNameMock).toHaveBeenCalledWith('tec27')
  })

  test('answers not found when no user has that name', async () => {
    const api = makeApi()
    findUserByNameMock.mockResolvedValue(undefined)

    const err = await api.getUserByName({ params: { name: 'nobody' } } as any).catch(e => e)

    expect(err).toHaveProperty('code', UserErrorCode.NotFound)

    // convertUserApiErrors is what turns that error into a 404 response.
    const next = async () => {
      throw err
    }
    const converted = await convertUserApiErrors({} as any, next).catch(e => e)

    expect(converted).toHaveProperty('status', 404)
  })

  test('rejects a name that fails validation before looking it up', async () => {
    const api = makeApi()

    await expect(api.getUserByName({ params: { name: '' } } as any)).rejects.toThrow()
    expect(findUserByNameMock).not.toHaveBeenCalled()
  })
})

describe('users/user-api/UserApi#getUserChannels', () => {
  const owner = { id: makeSbUserId(7), name: 'tec27', created: 0 }
  const channel = {
    id: makeSbChannelId(3),
    name: 'ShieldBattery',
    description: 'The home channel',
    userCount: 1234,
  }

  beforeEach(() => {
    asMockedFunction(findUserById).mockReset()
    asMockedFunction(isAccountDeleted).mockReset()
    asMockedFunction(getChannelsOwnedBy).mockReset()
    asMockedFunction(findUserById).mockResolvedValue(owner)
    asMockedFunction(isAccountDeleted).mockResolvedValue(false)
    asMockedFunction(getChannelsOwnedBy).mockResolvedValue([channel])
  })

  function getChannels(id: unknown) {
    // No session: the endpoint is public.
    return makeApi().getUserChannels({ params: { id } } as any)
  }

  test('returns the channels the user owns to a visitor without a session', async () => {
    const result = await getChannels('7')

    expect(result).toEqual({ channels: [channel] })
    expect(getChannelsOwnedBy).toHaveBeenCalledWith(owner.id)
  })

  test('answers not found for an unknown user', async () => {
    asMockedFunction(findUserById).mockResolvedValue(undefined)

    const err = await getChannels('7').catch(e => e)

    expect(err).toHaveProperty('code', UserErrorCode.NotFound)
    expect(getChannelsOwnedBy).not.toHaveBeenCalled()
  })

  test('returns no channels for a deleted account', async () => {
    asMockedFunction(isAccountDeleted).mockResolvedValue(true)

    const result = await getChannels('7')

    expect(result).toEqual({ channels: [] })
    expect(getChannelsOwnedBy).not.toHaveBeenCalled()
  })

  test('rejects an invalid user id before looking it up', async () => {
    await expect(getChannels('abc')).rejects.toThrow()
    expect(findUserById).not.toHaveBeenCalled()
  })
})

describe('users/user-api/UserApi#searchUsers', () => {
  beforeEach(() => {
    findUsersByNamePrefixMock.mockReset()
    findUsersByNamePrefixMock.mockResolvedValue([])
  })

  function search(q: unknown) {
    return makeApi().searchUsers({ request: { query: { q } } } as any)
  }

  test('searches for the trimmed text, capped at the search limit', async () => {
    const user = { id: makeSbUserId(7), name: 'tec27', created: 0 }
    findUsersByNamePrefixMock.mockResolvedValue([user])

    const result = await search('  tec  ')

    expect(result.users).toEqual([user])
    expect(findUsersByNamePrefixMock).toHaveBeenCalledWith('tec', SEARCH_USERS_LIMIT, undefined)
  })

  test('rejects a missing query before searching', async () => {
    await expect(search(undefined)).rejects.toThrow()
    expect(findUsersByNamePrefixMock).not.toHaveBeenCalled()
  })

  test('rejects a query that is empty once trimmed before searching', async () => {
    await expect(search('   ')).rejects.toThrow()
    expect(findUsersByNamePrefixMock).not.toHaveBeenCalled()
  })

  test('rejects a query longer than any username before searching', async () => {
    await expect(search('a'.repeat(USERNAME_MAXLENGTH + 1))).rejects.toThrow()
    expect(findUsersByNamePrefixMock).not.toHaveBeenCalled()
  })

  test('accepts a query as long as the longest username', async () => {
    await search('a'.repeat(USERNAME_MAXLENGTH))

    expect(findUsersByNamePrefixMock).toHaveBeenCalledWith(
      'a'.repeat(USERNAME_MAXLENGTH),
      SEARCH_USERS_LIMIT,
      undefined,
    )
  })

  describe('scoped to a channel', () => {
    const CHANNEL_ID = makeSbChannelId(5)
    const requester = makeSbUserId(3)

    function searchChannel(channelId: unknown, permissions: object = {}) {
      return makeApi().searchUsers({
        request: { query: { q: 'tec', channelId } },
        session: { user: { id: requester }, permissions },
      } as any)
    }

    beforeEach(() => {
      getUserChannelEntryForUserMock.mockReset()
    })

    test('searches only the channel for one of its members', async () => {
      getUserChannelEntryForUserMock.mockResolvedValue({} as any)
      const user = { id: makeSbUserId(7), name: 'tec27', created: 0 }
      findUsersByNamePrefixMock.mockResolvedValue([user])

      const result = await searchChannel(String(CHANNEL_ID))

      expect(result.users).toEqual([user])
      expect(getUserChannelEntryForUserMock).toHaveBeenCalledWith(requester, CHANNEL_ID)
      expect(findUsersByNamePrefixMock).toHaveBeenCalledWith('tec', SEARCH_USERS_LIMIT, CHANNEL_ID)
    })

    test('answers not found for a requester outside the channel', async () => {
      getUserChannelEntryForUserMock.mockResolvedValue(null)

      const err = await searchChannel(String(CHANNEL_ID)).catch(e => e)

      expect(err).toHaveProperty('code', UserErrorCode.NotFound)
      const converted = await convertUserApiErrors({} as any, async () => {
        throw err
      }).catch(e => e)
      expect(converted).toHaveProperty('status', 404)
      expect(findUsersByNamePrefixMock).not.toHaveBeenCalled()
    })

    test('lets a server moderator search a channel they are not in', async () => {
      getUserChannelEntryForUserMock.mockResolvedValue(null)

      await searchChannel(String(CHANNEL_ID), { moderateChatChannels: true })

      expect(findUsersByNamePrefixMock).toHaveBeenCalledWith('tec', SEARCH_USERS_LIMIT, CHANNEL_ID)
    })

    test('rejects an invalid channel id as a bad request before looking anything up', async () => {
      for (const channelId of ['0', 'abc', '1.5', '2147483648']) {
        await expect(searchChannel(channelId)).rejects.toMatchObject({ status: 400 })
      }
      expect(getUserChannelEntryForUserMock).not.toHaveBeenCalled()
      expect(findUsersByNamePrefixMock).not.toHaveBeenCalled()
    })
  })
})

describe('users/user-api/UserApi email verification', () => {
  const userId = makeSbUserId(7)
  const verifyEmail = vi.fn()
  const publish = vi.fn()

  function makeVerificationApi(): UserApi {
    return new UserApi(
      { publish } as any,
      {} as any,
      {} as any,
      { verifyEmail } as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    )
  }

  function makeCtx(body?: unknown): any {
    return {
      params: { id: userId },
      request: { body },
      session: { user: { id: userId } },
      ip: '127.0.0.1',
    }
  }

  beforeEach(() => {
    vi.clearAllMocks()
    asMockedFunction(findSelfById).mockResolvedValue({
      id: userId,
      email: 'banned@example.org',
      loginName: 'banned',
    } as any)
    asMockedFunction(isEmailBanned).mockResolvedValue(true)
    verifyEmail.mockResolvedValue('verified')
  })

  test('a banned address is reported as banned and nothing is published', async () => {
    verifyEmail.mockResolvedValue('emailBanned')
    const ctx = makeCtx({ code: 'ABCDE-FGHIJ' })
    await expect(
      convertUserApiErrors(ctx, () => makeVerificationApi().verifyEmail(ctx)),
    ).rejects.toMatchObject({ status: 403, payload: { code: UserErrorCode.EmailBanned } })
    expect(verifyEmail).toHaveBeenCalledWith({ userId, code: 'ABCDE-FGHIJ' })
    expect(publish).not.toHaveBeenCalled()
  })

  test('a bad code is reported as an invalid code', async () => {
    verifyEmail.mockResolvedValue('invalidCode')
    const ctx = makeCtx({ code: 'ABCDE-FGHIJ' })
    await expect(
      convertUserApiErrors(ctx, () => makeVerificationApi().verifyEmail(ctx)),
    ).rejects.toMatchObject({ payload: { code: UserErrorCode.InvalidCode } })
    expect(publish).not.toHaveBeenCalled()
  })

  test('a verified address is published', async () => {
    const ctx = makeCtx({ code: 'ABCDE-FGHIJ' })
    await makeVerificationApi().verifyEmail(ctx)
    expect(verifyEmail).toHaveBeenCalledWith({ userId, code: 'ABCDE-FGHIJ' })
    expect(publish).toHaveBeenCalledWith(`/userProfiles/${userId}`, {
      action: 'emailVerified',
      userId,
    })
    expect(ctx.status).toBe(204)
  })

  test('no verification email is sent to a banned address', async () => {
    const ctx = makeCtx()
    await expect(
      convertUserApiErrors(ctx, () => makeVerificationApi().resendVerificationEmail(ctx)),
    ).rejects.toMatchObject({ status: 403, payload: { code: UserErrorCode.EmailBanned } })
    expect(addEmailVerificationCode).not.toHaveBeenCalled()
    expect(sendMailTemplate).not.toHaveBeenCalled()
  })

  test('no verification email is sent to a disposable address', async () => {
    asMockedFunction(findSelfById).mockResolvedValue({
      id: userId,
      email: 'someone@mailinator.com',
      loginName: 'someone',
    } as any)
    asMockedFunction(isEmailBanned).mockResolvedValue(false)
    const ctx = makeCtx()
    await expect(
      convertUserApiErrors(ctx, () => makeVerificationApi().resendVerificationEmail(ctx)),
    ).rejects.toMatchObject({ status: 403, payload: { code: UserErrorCode.EmailBanned } })
    expect(addEmailVerificationCode).not.toHaveBeenCalled()
    expect(sendMailTemplate).not.toHaveBeenCalled()
  })
})
