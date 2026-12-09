import { beforeEach, describe, expect, test, vi } from 'vitest'
import { asMockedFunction } from '../../../common/testing/mocks'
import { BanReasonKind } from '../../../common/users/ban-reasons'
import { makeSbUserId } from '../../../common/users/sb-user-id'
import { BanSource, UserErrorCode } from '../../../common/users/user-network'
import { AccountDeletionService } from '../users/account-deletion-service'
import { isUserBanned, retrieveBanHistory } from '../users/ban-models'
import { clientAttestationFailed } from '../users/client-attestation'
import { authorizeDevelopmentClients } from '../users/development-clients'
import { LoginAttestationService } from '../users/login-attestation-service'
import { convertUserApiErrors } from '../users/user-api-errors'
import { attemptLogin } from '../users/user-model'
import { SocketAdmission } from '../websockets/socket-admission'
import { SessionApi } from './session-api'

vi.mock('../users/user-model', () => ({
  attemptLogin: vi.fn(),
  findSelfById: vi.fn(),
  maybeMigrateSignupIp: vi.fn(),
}))
vi.mock('../users/ban-models', () => ({
  isUserBanned: vi.fn(async () => false),
  retrieveBanHistory: vi.fn(),
}))
vi.mock('../users/development-clients', () => ({ authorizeDevelopmentClients: vi.fn() }))
vi.mock('../users/account-deletion-service', async importOriginal => ({
  ...(await importOriginal<typeof import('../users/account-deletion-service')>()),
  AccountDeletionService: class {},
}))
vi.mock('./jwt-session-middleware', () => ({
  getJwt: async () => 'token',
  SessionError: class extends Error {},
}))

const signedIds: [number, string][] = [[1, 'ab'.repeat(32)]]
const legacyIds: [number, string][] = [[1, 'cd'.repeat(32)]]
const proof = { keyId: 17, body: 'body', signature: 'signature' }
const attemptId = '00dbbc85-dd60-4bef-b275-be3cb76ae6d5'
const userId = makeSbUserId(42)
const user = { id: userId, name: 'example', locale: 'en' }
const verificationFailure = expect.objectContaining({
  status: 403,
  payload: expect.objectContaining({ code: UserErrorCode.ClientVerificationFailed }),
})

const loginAttestation = { verify: vi.fn() }
const manager = { upsert: vi.fn(), banUserIfNeeded: vi.fn() }
const accountDeletionService = { checkLogin: vi.fn() }
// Only constructed once, since it registers metrics
const api = new SessionApi(
  manager as any,
  {} as any,
  loginAttestation as unknown as LoginAttestationService,
  {} as SocketAdmission,
  { now: () => 1 } as any,
  accountDeletionService as unknown as AccountDeletionService,
)
let ctx: any

function createCtx(origin: string, body: Record<string, unknown>) {
  const result: any = {
    get: (header: string) => (header === 'Origin' ? origin : ''),
    request: { body: { username: 'example', password: 'secret-password', ...body } },
    query: {},
    params: {},
    ip: '127.0.0.1',
    log: { error: vi.fn() },
    beginSession: vi.fn(async () => {
      result.session = { user, permissions: {} }
    }),
    deleteSession: vi.fn(async () => {
      result.session = undefined
    }),
  }
  return result
}

beforeEach(() => {
  vi.clearAllMocks()
  loginAttestation.verify.mockReset().mockResolvedValue(signedIds)
  manager.banUserIfNeeded.mockResolvedValue(false)
  asMockedFunction(attemptLogin).mockResolvedValue(user as any)
  asMockedFunction(authorizeDevelopmentClients).mockResolvedValue()
  accountDeletionService.checkLogin.mockReset().mockResolvedValue({ kind: 'allowed' })
  asMockedFunction(isUserBanned).mockReset().mockResolvedValue(false)
  asMockedFunction(retrieveBanHistory).mockReset()
})

test('app logins check their proof and record only its signed identifiers', async () => {
  ctx = createCtx('shieldbattery://app', { attemptId, proof, clientIds: legacyIds })
  await api.startNewSession(ctx)
  expect(loginAttestation.verify).toHaveBeenCalledWith(
    { username: 'example', password: 'secret-password' },
    attemptId,
    proof,
  )
  expect(manager.upsert).toHaveBeenCalledWith(userId, signedIds)
  expect(ctx.beginSession).toHaveBeenCalledWith(userId, false, 'app')
})

test('app logins without a verified proof fall back to their legacy identifiers', async () => {
  loginAttestation.verify.mockResolvedValue(undefined)
  ctx = createCtx('shieldbattery://app', { clientIds: legacyIds })
  await api.startNewSession(ctx)
  expect(manager.upsert).toHaveBeenCalledWith(userId, legacyIds)
  expect(ctx.beginSession).toHaveBeenCalledWith(userId, false, 'app')
})

test("refused app logins don't check the password", async () => {
  loginAttestation.verify.mockImplementation(async () => clientAttestationFailed('invalid'))
  ctx = createCtx('shieldbattery://app', { clientIds: legacyIds })
  await expect(api.startNewSession(ctx)).rejects.toThrow(verificationFailure)
  expect(attemptLogin).not.toHaveBeenCalled()
  expect(ctx.beginSession).not.toHaveBeenCalled()
})

test('app logins always include legacy identifiers, even with a proof', async () => {
  ctx = createCtx('shieldbattery://app', { attemptId, proof })
  await expect(api.startNewSession(ctx)).rejects.toMatchObject({ status: 400 })
  expect(loginAttestation.verify).not.toHaveBeenCalled()
})

test('a verified proof can stand in for missing legacy identifiers', async () => {
  ctx = createCtx('shieldbattery://app', { attemptId, proof, clientIds: [] })
  await api.startNewSession(ctx)
  expect(manager.upsert).toHaveBeenCalledWith(userId, signedIds)
})

test('without a verified proof, app logins need legacy identifiers', async () => {
  loginAttestation.verify.mockResolvedValue(undefined)
  ctx = createCtx('shieldbattery://app', { attemptId, proof, clientIds: [] })
  await expect(api.startNewSession(ctx)).rejects.toMatchObject({ status: 400 })
  expect(attemptLogin).not.toHaveBeenCalled()
})

test('browser logins create web sessions without being asked for proofs', async () => {
  ctx = createCtx('https://shieldbattery.net', { clientIds: [] })
  await api.startNewSession(ctx)
  expect(loginAttestation.verify).not.toHaveBeenCalled()
  expect(ctx.beginSession).toHaveBeenCalledWith(userId, false, 'web')
})

test('a successful login checks for a deletion before and after beginning the session', async () => {
  ctx = createCtx('https://shieldbattery.net', { clientIds: [], cancelDeletion: true })
  await api.startNewSession(ctx)
  expect(accountDeletionService.checkLogin).toHaveBeenCalledTimes(2)
  expect(accountDeletionService.checkLogin).toHaveBeenNthCalledWith(1, user, true)
  expect(accountDeletionService.checkLogin).toHaveBeenNthCalledWith(2, user, false)
  expect(accountDeletionService.checkLogin.mock.invocationCallOrder[1]).toBeGreaterThan(
    ctx.beginSession.mock.invocationCallOrder[0],
  )
  expect(ctx.deleteSession).not.toHaveBeenCalled()
})

test('development builds log in without proofs to accounts allowed to run them', async () => {
  ctx = createCtx('shieldbattery://app', { clientIds: legacyIds, developmentClient: true })
  await api.startNewSession(ctx)
  expect(loginAttestation.verify).not.toHaveBeenCalled()
  expect(authorizeDevelopmentClients).toHaveBeenCalledWith([userId])
  expect(ctx.beginSession).toHaveBeenCalledWith(userId, false, 'development')
})

test("development builds can't log in to other accounts", async () => {
  asMockedFunction(authorizeDevelopmentClients).mockRejectedValue(
    new Error('Development clients require permission'),
  )
  ctx = createCtx('shieldbattery://app', { clientIds: legacyIds, developmentClient: true })
  await expect(api.startNewSession(ctx)).rejects.toThrow(verificationFailure)
  expect(manager.upsert).not.toHaveBeenCalled()
  expect(ctx.beginSession).not.toHaveBeenCalled()
})

test('browsers cannot claim to be development builds', async () => {
  ctx = createCtx('https://shieldbattery.net', { clientIds: [], developmentClient: true })
  await expect(api.startNewSession(ctx)).rejects.toMatchObject({ status: 400 })
  expect(attemptLogin).not.toHaveBeenCalled()
})

test("banned logins get the ban's reason and preset but never its admin notes", async () => {
  const endTime = new Date('9001-01-01T00:00:00.000Z')
  asMockedFunction(isUserBanned).mockResolvedValueOnce(true)
  asMockedFunction(retrieveBanHistory).mockResolvedValueOnce([
    {
      id: 'ban-id',
      userId,
      startTime: new Date(),
      endTime,
      reason: 'Cheating or exploiting',
      reasonKind: BanReasonKind.Cheating,
      adminNotes: 'Confirmed with replays',
      source: BanSource.Admin,
    },
  ])
  ctx = createCtx('https://shieldbattery.net', { clientIds: [] })

  const err = await api.startNewSession(ctx).catch(e => e)

  expect(err).toMatchObject({ code: UserErrorCode.AccountBanned })
  expect(err.data).toEqual({
    reason: 'Cheating or exploiting',
    reasonKind: BanReasonKind.Cheating,
    expiration: Number(endTime),
  })
  expect(ctx.beginSession).not.toHaveBeenCalled()
})

describe('accounts scheduled for deletion', () => {
  const scheduledFor = new Date('2026-12-23T09:00:00.000Z')

  async function toHttpError(err: unknown) {
    return await convertUserApiErrors({} as any, async () => {
      throw err
    }).catch(e => e)
  }

  test('refuse logins that do not cancel the deletion, without creating a session', async () => {
    accountDeletionService.checkLogin.mockResolvedValue({ kind: 'pending', scheduledFor })
    ctx = createCtx('https://shieldbattery.net', { clientIds: [] })

    const err = await api.startNewSession(ctx).catch(e => e)

    expect(err).toMatchObject({ code: UserErrorCode.AccountPendingDeletion })
    expect(err.data).toEqual({ scheduledFor: Number(scheduledFor) })
    expect(accountDeletionService.checkLogin).toHaveBeenCalledWith(user, false)
    expect(ctx.beginSession).not.toHaveBeenCalled()
    expect(await toHttpError(err)).toMatchObject({
      status: 403,
      payload: { code: UserErrorCode.AccountPendingDeletion, scheduledFor: Number(scheduledFor) },
    })
  })

  test('log in once the login cancels the deletion', async () => {
    ctx = createCtx('https://shieldbattery.net', { clientIds: [], cancelDeletion: true })

    await api.startNewSession(ctx)

    expect(accountDeletionService.checkLogin).toHaveBeenCalledWith(user, true)
    expect(ctx.beginSession).toHaveBeenCalledWith(userId, false, 'web')
  })

  test('app logins can cancel a deletion without changing what the proof covers', async () => {
    ctx = createCtx('shieldbattery://app', {
      attemptId,
      proof,
      clientIds: legacyIds,
      cancelDeletion: true,
    })

    await api.startNewSession(ctx)

    expect(loginAttestation.verify).toHaveBeenCalledWith(
      { username: 'example', password: 'secret-password' },
      attemptId,
      proof,
    )
    expect(accountDeletionService.checkLogin).toHaveBeenCalledWith(user, true)
    expect(ctx.beginSession).toHaveBeenCalledWith(userId, false, 'app')
  })

  test('are reported ahead of a ban unless the login cancels them', async () => {
    accountDeletionService.checkLogin.mockResolvedValue({ kind: 'pending', scheduledFor })
    asMockedFunction(isUserBanned).mockResolvedValueOnce(true)
    asMockedFunction(retrieveBanHistory).mockResolvedValueOnce([])
    ctx = createCtx('https://shieldbattery.net', { clientIds: [] })

    await expect(api.startNewSession(ctx)).rejects.toMatchObject({
      code: UserErrorCode.AccountPendingDeletion,
    })
    expect(accountDeletionService.checkLogin).toHaveBeenCalledWith(user, false)
    expect(ctx.beginSession).not.toHaveBeenCalled()
  })

  test('are canceled by a login to a banned account, which is then refused as banned', async () => {
    asMockedFunction(isUserBanned).mockResolvedValueOnce(true)
    asMockedFunction(retrieveBanHistory).mockResolvedValueOnce([])
    ctx = createCtx('https://shieldbattery.net', { clientIds: [], cancelDeletion: true })

    await expect(api.startNewSession(ctx)).rejects.toMatchObject({
      code: UserErrorCode.AccountBanned,
    })
    expect(accountDeletionService.checkLogin).toHaveBeenCalledExactlyOnceWith(user, true)
    expect(ctx.beginSession).not.toHaveBeenCalled()
  })

  test('requested while the session is being created end that session', async () => {
    accountDeletionService.checkLogin
      .mockResolvedValueOnce({ kind: 'allowed' })
      .mockResolvedValueOnce({ kind: 'pending', scheduledFor })
    ctx = createCtx('https://shieldbattery.net', { clientIds: [] })

    const err = await api.startNewSession(ctx).catch(e => e)

    expect(err).toMatchObject({ code: UserErrorCode.AccountPendingDeletion })
    expect(err.data).toEqual({ scheduledFor: Number(scheduledFor) })
    expect(ctx.beginSession).toHaveBeenCalled()
    expect(ctx.deleteSession).toHaveBeenCalledOnce()
    expect(accountDeletionService.checkLogin).toHaveBeenLastCalledWith(user, false)
  })

  test('are never revealed by a wrong password', async () => {
    accountDeletionService.checkLogin.mockResolvedValue({ kind: 'pending', scheduledFor })
    asMockedFunction(attemptLogin).mockResolvedValue(undefined)
    ctx = createCtx('https://shieldbattery.net', { clientIds: [], cancelDeletion: true })

    await expect(api.startNewSession(ctx)).rejects.toMatchObject({
      code: UserErrorCode.InvalidCredentials,
    })
    expect(accountDeletionService.checkLogin).not.toHaveBeenCalled()
    expect(ctx.beginSession).not.toHaveBeenCalled()
  })

  test('refuse logins to an account deleted while the login was processed', async () => {
    accountDeletionService.checkLogin.mockResolvedValue({ kind: 'deleted' })
    ctx = createCtx('https://shieldbattery.net', { clientIds: [], cancelDeletion: true })

    await expect(api.startNewSession(ctx)).rejects.toMatchObject({
      code: UserErrorCode.InvalidCredentials,
    })
    expect(ctx.beginSession).not.toHaveBeenCalled()
  })
})
