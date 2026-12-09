import { beforeEach, expect, test, vi } from 'vitest'
import { makeSbUserId } from '../../../common/users/sb-user-id'
import { UserErrorCode } from '../../../common/users/user-network'
import { AccountDeletionApi } from './account-deletion-api'
import { AccountDeletionService } from './account-deletion-service'
import { UserApiError } from './user-api-errors'

vi.mock('./account-deletion-service', () => ({ AccountDeletionService: class {} }))

const USER_ID = makeSbUserId(7)
const requestDeletion = vi.fn()
const api = new AccountDeletionApi({ requestDeletion } as unknown as AccountDeletionService)

function createCtx(body: unknown) {
  return {
    request: { body },
    query: {},
    params: {},
    session: { user: { id: USER_ID } },
    deleteSession: vi.fn(async () => {}),
  } as any
}

beforeEach(() => {
  vi.clearAllMocks()
})

test('answers with when the account will be deleted and drops the current session', async () => {
  const scheduledFor = new Date('2026-12-23T09:00:00.000Z')
  requestDeletion.mockResolvedValue(scheduledFor)
  const ctx = createCtx({ password: 'secret-password' })

  expect(await api.requestDeletion(ctx)).toEqual({ scheduledFor: Number(scheduledFor) })
  expect(requestDeletion).toHaveBeenCalledWith(USER_ID, 'secret-password')
  expect(ctx.deleteSession).toHaveBeenCalledOnce()
  expect(requestDeletion.mock.invocationCallOrder[0]).toBeLessThan(
    ctx.deleteSession.mock.invocationCallOrder[0],
  )
})

test('keeps the session when the password is wrong', async () => {
  requestDeletion.mockRejectedValue(
    new UserApiError(UserErrorCode.InvalidCredentials, 'Incorrect password'),
  )
  const ctx = createCtx({ password: 'wrong-password' })

  await expect(api.requestDeletion(ctx)).rejects.toMatchObject({
    code: UserErrorCode.InvalidCredentials,
  })
  expect(ctx.deleteSession).not.toHaveBeenCalled()
})

test('requires a password', async () => {
  const ctx = createCtx({})

  await expect(api.requestDeletion(ctx)).rejects.toMatchObject({ status: 400 })
  expect(requestDeletion).not.toHaveBeenCalled()
})
