import { register } from '@prometheus-io/client'
import { beforeEach, expect, test, vi } from 'vitest'
import { makeSbUserId } from '../../../common/users/sb-user-id'
import { UserErrorCode } from '../../../common/users/user-network'
import { AccountDeletionApi } from './account-deletion-api'
import { AccountDeletionService } from './account-deletion-service'
import { DeletedAccountCleanup } from './deleted-account-cleanup'
import { UserApiError } from './user-api-errors'

vi.mock('./account-deletion-service', () => ({ AccountDeletionService: class {} }))
vi.mock('./deleted-account-cleanup', () => ({ DeletedAccountCleanup: class {} }))
vi.mock('./account-deletion-models', () => ({
  getAccountDeletion: vi.fn(),
  isAccountDeleted: vi.fn(),
}))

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

const finalizeImmediately = vi.fn()
const sweep = vi.fn()

/**
 * Loads the admin API fresh, since whether immediate deletion is enabled is read when the module
 * loads.
 */
async function loadAdminApi(immediateDeletionEnabled: boolean) {
  vi.resetModules()
  // Modules that register metrics are loaded again, and the registry outlives them
  register.clear()
  vi.stubEnv('SB_ALLOW_IMMEDIATE_ACCOUNT_DELETION', immediateDeletionEnabled ? 'true' : undefined)
  const apiModule = await import('./account-deletion-api')
  const models = await import('./account-deletion-models')
  const { routeMiddlewareMetadata } = await import('../http/route-decorators')
  return {
    api: new apiModule.AdminAccountDeletionApi(
      { finalizeImmediately } as unknown as AccountDeletionService,
      { sweep } as unknown as DeletedAccountCleanup,
    ),
    isAccountDeleted: models.isAccountDeleted as ReturnType<typeof vi.fn>,
    getAccountDeletion: models.getAccountDeletion as ReturnType<typeof vi.fn>,
    /** Runs a route's `httpBefore` middleware and reports whether the handler would be reached. */
    async runGuards(method: string, permissions: Record<string, boolean>) {
      const middleware = routeMiddlewareMetadata.getEntryValue(
        apiModule.AdminAccountDeletionApi.prototype as any,
        method,
      )!
      let reached = false
      const ctx = { session: { permissions } } as any
      const run = async (i: number): Promise<void> => {
        if (i === middleware.length) {
          reached = true
          return
        }
        await middleware[i](ctx, () => run(i + 1))
      }
      await run(0)
      return reached
    },
  }
}

function adminCtx(userId: unknown = USER_ID) {
  return {
    request: { body: {} },
    query: {},
    params: { userId },
    session: { user: { id: makeSbUserId(1) } },
    status: 404,
  } as any
}

test('admin: answers with an account deletion as JSON', async () => {
  const { api: adminApi, getAccountDeletion: get } = await loadAdminApi(false)
  get.mockResolvedValue({
    userId: USER_ID,
    requestedAt: new Date(1000),
    scheduledFor: new Date(2000),
    finalizedAt: new Date(3000),
    recordsPurgedAt: new Date(4000),
  })

  expect(await adminApi.getAccountDeletion(adminCtx())).toEqual({
    deletion: { requestedAt: 1000, scheduledFor: 2000, finalizedAt: 3000, recordsPurgedAt: 4000 },
  })
  expect(get).toHaveBeenCalledWith(USER_ID)
})

test('admin: leaves out the times a pending deletion does not have yet', async () => {
  const { api: adminApi, getAccountDeletion: get } = await loadAdminApi(false)
  get.mockResolvedValue({
    userId: USER_ID,
    requestedAt: new Date(1000),
    scheduledFor: new Date(2000),
  })

  const result = await adminApi.getAccountDeletion(adminCtx())
  expect(result.deletion).toMatchObject({ requestedAt: 1000, scheduledFor: 2000 })
  expect(result.deletion?.finalizedAt).toBeUndefined()
  expect(result.deletion?.recordsPurgedAt).toBeUndefined()
})

test('admin: answers with no deletion when there is none', async () => {
  const { api: adminApi, getAccountDeletion: get } = await loadAdminApi(false)
  get.mockResolvedValue(undefined)

  expect(await adminApi.getAccountDeletion(adminCtx())).toEqual({ deletion: undefined })
})

test('admin: rejects an invalid user ID', async () => {
  const { api: adminApi } = await loadAdminApi(false)

  await expect(adminApi.getAccountDeletion(adminCtx('abc'))).rejects.toMatchObject({ status: 400 })
})

test('admin: the lookup requires one of the user admin permissions', async () => {
  const { runGuards } = await loadAdminApi(false)

  await expect(runGuards('getAccountDeletion', {})).rejects.toMatchObject({ status: 403 })
  await expect(
    runGuards('getAccountDeletion', { moderateChatChannels: true }),
  ).rejects.toMatchObject({ status: 403 })
  for (const permission of ['banUsers', 'manageGameReports', 'editPermissions']) {
    expect(await runGuards('getAccountDeletion', { [permission]: true })).toBe(true)
  }
})

test('finalize-now: answers 404 before anything else when it is not enabled', async () => {
  const { runGuards } = await loadAdminApi(false)

  await expect(runGuards('finalizeNow', { banUsers: true })).rejects.toMatchObject({ status: 404 })
  await expect(runGuards('finalizeNow', {})).rejects.toMatchObject({ status: 404 })
  expect(finalizeImmediately).not.toHaveBeenCalled()
  expect(sweep).not.toHaveBeenCalled()
})

test('finalize-now: requires the ban permission when enabled', async () => {
  const { runGuards } = await loadAdminApi(true)

  await expect(runGuards('finalizeNow', { manageGameReports: true })).rejects.toMatchObject({
    status: 403,
  })
  expect(await runGuards('finalizeNow', { banUsers: true })).toBe(true)
})

test('finalize-now: finalizes, then sweeps, then answers 204 for a deleted account', async () => {
  const { api: adminApi, isAccountDeleted: deleted } = await loadAdminApi(true)
  finalizeImmediately.mockResolvedValue(true)
  deleted.mockResolvedValue(true)
  const ctx = adminCtx()

  await adminApi.finalizeNow(ctx)

  expect(finalizeImmediately).toHaveBeenCalledWith(USER_ID)
  expect(sweep).toHaveBeenCalledOnce()
  expect(finalizeImmediately.mock.invocationCallOrder[0]).toBeLessThan(
    sweep.mock.invocationCallOrder[0],
  )
  expect(deleted).toHaveBeenCalledWith(USER_ID)
  expect(ctx.status).toBe(204)
})

test('finalize-now: answers 404 when the account is not deleted afterwards', async () => {
  const { api: adminApi, isAccountDeleted: deleted } = await loadAdminApi(true)
  finalizeImmediately.mockResolvedValue(false)
  deleted.mockResolvedValue(false)

  await expect(adminApi.finalizeNow(adminCtx())).rejects.toMatchObject({
    code: UserErrorCode.NotFound,
  })
})
