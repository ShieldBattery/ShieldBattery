import { register } from '@prometheus-io/client'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { TranslationLanguage } from '../../../common/i18n'
import { asMockedFunction } from '../../../common/testing/mocks'
import { generateRandomDisplayName } from '../../../common/users/random-display-name'
import { SelfUser } from '../../../common/users/sb-user'
import { makeSbUserId } from '../../../common/users/sb-user-id'
import { UserErrorCode } from '../../../common/users/user-network'
import transact from '../db/transaction'
import { deleteFile } from '../files'
import { sendMailTemplate } from '../mail/mailer'
import { SessionTerminator } from '../session/session-terminator'
import { SupportService } from '../support/support-service'
import { Clock } from '../time/clock'
import { deleteTwitchConnection } from '../twitch/twitch-connection-models'
import {
  cancelPendingAccountDeletion,
  countAccountDeletionsByState,
  findDueAccountDeletions,
  findPurgeableDeletedAccounts,
  getAccountDeletion,
  lockDuePendingAccountDeletion,
  makePendingAccountDeletionDue,
  markAccountDeletionFinalized,
  markDeletedAccountRecordsPurged,
  scheduleAccountDeletion,
  withAccountDeletionRequestLock,
} from './account-deletion-models'
import {
  AccountDeletionService,
  checkSessionAllowed,
  formatDeletionDate,
  sessionRefusedError,
} from './account-deletion-service'
import { deleteEmailVerificationsForUser } from './email-verification-models'
import { deletePasswordResetsForUser } from './password-reset-model'
import { convertUserApiErrors } from './user-api-errors'
import { deleteUserIps } from './user-ips'
import {
  anonymizeDeletedUser,
  checkUserPassword,
  clearSignupIps,
  deleteNameChangeHistory,
  findSelfById,
  hashPassword,
} from './user-model'
import { CacheBehavior, UserService } from './user-service'

const lockClient = { query: vi.fn() }
let lockHeld = false
vi.mock('./account-deletion-models', () => ({
  cancelPendingAccountDeletion: vi.fn(),
  countAccountDeletionsByState: vi.fn(),
  findDueAccountDeletions: vi.fn(),
  findPurgeableDeletedAccounts: vi.fn(),
  getAccountDeletion: vi.fn(),
  lockDuePendingAccountDeletion: vi.fn(),
  makePendingAccountDeletionDue: vi.fn(),
  markAccountDeletionFinalized: vi.fn(),
  markDeletedAccountRecordsPurged: vi.fn(),
  scheduleAccountDeletion: vi.fn(),
  withAccountDeletionRequestLock: vi.fn(
    async (_userId: unknown, run: (client: unknown) => Promise<unknown>) => {
      lockHeld = true
      try {
        return await run(lockClient)
      } finally {
        lockHeld = false
      }
    },
  ),
}))
vi.mock('./user-model', () => ({
  anonymizeDeletedUser: vi.fn(),
  checkUserPassword: vi.fn(),
  clearSignupIps: vi.fn(),
  deleteNameChangeHistory: vi.fn(),
  findSelfById: vi.fn(),
  hashPassword: vi.fn(async () => 'unusable-hash'),
}))
vi.mock('./email-verification-models', () => ({ deleteEmailVerificationsForUser: vi.fn() }))
vi.mock('./password-reset-model', () => ({ deletePasswordResetsForUser: vi.fn() }))
vi.mock('./user-ips', () => ({ deleteUserIps: vi.fn() }))
vi.mock('../twitch/twitch-connection-models', () => ({ deleteTwitchConnection: vi.fn() }))
vi.mock('../mail/mailer', () => ({ sendMailTemplate: vi.fn() }))
vi.mock('../logging/logger', () => ({ default: { info: vi.fn(), error: vi.fn() } }))
vi.mock('../files', () => ({ deleteFile: vi.fn(async () => {}) }))
vi.mock('./user-service', () => ({
  CacheBehavior: { AllowCached: 0, ForceRefresh: 1 },
  UserService: class {},
}))
vi.mock('../session/session-terminator', () => ({ SessionTerminator: class {} }))
vi.mock('../support/support-service', () => ({ SupportService: class {} }))
vi.mock('./user-identifier-cleanup', () => ({ OLD_BAN_TIME_MILLIS: 183 * 24 * 60 * 60 * 1000 }))

const sharedClient = { query: vi.fn() }
vi.mock('../db', () => ({
  withDbClient: vi.fn(async (fn: (client: unknown) => Promise<unknown>) => fn(sharedClient)),
}))
const txClient = { query: vi.fn() }
vi.mock('../db/transaction', () => ({
  default: vi.fn(async (next: (client: unknown) => Promise<unknown>) => next(txClient)),
}))

const DAY_MILLIS = 24 * 60 * 60 * 1000
const NOW = Date.UTC(2026, 11, 9, 12, 30)
const USER_ID = makeSbUserId(7)
const OTHER_USER_ID = makeSbUserId(8)
const USER = {
  id: USER_ID,
  name: 'Example',
  loginName: 'example',
  email: 'example@example.org',
  locale: 'en',
} as SelfUser

const terminateAllSessions = vi.fn()
const getSelfUserInfo = vi.fn()
const stopRenewal = vi.fn()

function makeService() {
  return new AccountDeletionService(
    { now: () => NOW } as Clock,
    { terminateAllSessions } as unknown as SessionTerminator,
    { getSelfUserInfo } as unknown as UserService,
    { stopRenewal } as unknown as SupportService,
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  register.resetMetrics()
  asMockedFunction(findSelfById).mockResolvedValue(USER)
  asMockedFunction(checkUserPassword).mockResolvedValue(true)
  terminateAllSessions.mockResolvedValue(undefined)
  getSelfUserInfo.mockResolvedValue({})
  stopRenewal.mockResolvedValue(undefined)
})

describe('users/account-deletion-service/AccountDeletionService#requestDeletion', () => {
  test('a wrong password is refused without scheduling anything', async () => {
    asMockedFunction(checkUserPassword).mockResolvedValue(false)

    const err = await makeService()
      .requestDeletion(USER_ID, 'wrong-password')
      .catch(e => e)

    expect(err).toMatchObject({ code: UserErrorCode.InvalidCredentials })
    expect(checkUserPassword).toHaveBeenCalledWith(USER_ID, 'wrong-password')
    expect(scheduleAccountDeletion).not.toHaveBeenCalled()
    expect(sendMailTemplate).not.toHaveBeenCalled()
    expect(terminateAllSessions).not.toHaveBeenCalled()

    // A 401 would make the client treat the session as revoked
    const converted = await convertUserApiErrors({} as any, async () => {
      throw err
    }).catch(e => e)
    expect(converted).toMatchObject({
      status: 403,
      payload: { code: UserErrorCode.InvalidCredentials },
    })
  })

  test('schedules the deletion 14 days out, emails the owner and ends every session', async () => {
    const scheduledFor = new Date(NOW + 14 * DAY_MILLIS)
    asMockedFunction(scheduleAccountDeletion).mockResolvedValue({
      deletion: { userId: USER_ID, requestedAt: new Date(NOW), scheduledFor },
      created: true,
    })

    const result = await makeService().requestDeletion(USER_ID, 'password')

    expect(result).toEqual(scheduledFor)
    expect(scheduleAccountDeletion).toHaveBeenCalledWith(
      { userId: USER_ID, requestedAt: new Date(NOW), scheduledFor },
      lockClient,
    )
    expect(sendMailTemplate).toHaveBeenCalledWith({
      to: USER.email,
      locale: 'en',
      templateName: 'account-deletion-scheduled',
      templateData: { username: 'Example', deletionDate: 'December 23, 2026 (UTC)' },
    })
    expect(terminateAllSessions).toHaveBeenCalledWith([USER_ID])
  })

  test('ends every session before emailing the owner', async () => {
    asMockedFunction(scheduleAccountDeletion).mockResolvedValue({
      deletion: { userId: USER_ID, requestedAt: new Date(NOW), scheduledFor: new Date(NOW) },
      created: true,
    })

    await makeService().requestDeletion(USER_ID, 'password')

    expect(terminateAllSessions.mock.invocationCallOrder[0]).toBeLessThan(
      asMockedFunction(sendMailTemplate).mock.invocationCallOrder[0],
    )
  })

  test("stops the account's monthly support from renewing before scheduling, outside the lock", async () => {
    asMockedFunction(scheduleAccountDeletion).mockResolvedValue({
      deletion: { userId: USER_ID, requestedAt: new Date(NOW), scheduledFor: new Date(NOW) },
      created: true,
    })
    let lockHeldDuringStop: boolean | undefined
    stopRenewal.mockImplementation(async () => {
      lockHeldDuringStop = lockHeld
    })

    await makeService().requestDeletion(USER_ID, 'password')

    expect(stopRenewal).toHaveBeenCalledExactlyOnceWith(USER_ID)
    expect(stopRenewal.mock.invocationCallOrder[0]).toBeLessThan(
      asMockedFunction(scheduleAccountDeletion).mock.invocationCallOrder[0],
    )
    expect(lockHeldDuringStop).toBe(false)
  })

  test('schedules nothing and fails if monthly support cannot be stopped', async () => {
    const failure = new Error('Stripe is down')
    stopRenewal.mockRejectedValue(failure)

    await expect(makeService().requestDeletion(USER_ID, 'password')).rejects.toBe(failure)

    expect(scheduleAccountDeletion).not.toHaveBeenCalled()
    expect(terminateAllSessions).not.toHaveBeenCalled()
  })

  test('cancels the deletion and fails if sessions cannot be ended', async () => {
    const failure = new Error('Redis is down')
    asMockedFunction(scheduleAccountDeletion).mockResolvedValue({
      deletion: { userId: USER_ID, requestedAt: new Date(NOW), scheduledFor: new Date(NOW) },
      created: true,
    })
    terminateAllSessions.mockRejectedValue(failure)

    await expect(makeService().requestDeletion(USER_ID, 'password')).rejects.toBe(failure)

    expect(cancelPendingAccountDeletion).toHaveBeenCalledWith(USER_ID, lockClient)
    expect(sendMailTemplate).not.toHaveBeenCalled()
  })

  test('an email failure does not fail the request', async () => {
    asMockedFunction(scheduleAccountDeletion).mockResolvedValue({
      deletion: { userId: USER_ID, requestedAt: new Date(NOW), scheduledFor: new Date(NOW) },
      created: true,
    })
    asMockedFunction(sendMailTemplate).mockRejectedValueOnce(new Error('Mailgun is down'))

    await expect(makeService().requestDeletion(USER_ID, 'password')).resolves.toBeInstanceOf(Date)
    expect(terminateAllSessions).toHaveBeenCalledWith([USER_ID])
  })

  test('a deletion that was already scheduled is kept as is and not emailed again', async () => {
    const scheduledFor = new Date(NOW + 3 * DAY_MILLIS)
    asMockedFunction(scheduleAccountDeletion).mockResolvedValue({
      deletion: { userId: USER_ID, requestedAt: new Date(NOW - DAY_MILLIS), scheduledFor },
      created: false,
    })

    expect(await makeService().requestDeletion(USER_ID, 'password')).toEqual(scheduledFor)
    expect(sendMailTemplate).not.toHaveBeenCalled()
    expect(terminateAllSessions).toHaveBeenCalledWith([USER_ID])
  })

  test('holds the account lock while scheduling and ending sessions, but not while emailing', async () => {
    const heldDuring: Record<string, boolean> = {}
    asMockedFunction(scheduleAccountDeletion).mockImplementation(async () => {
      heldDuring.schedule = lockHeld
      return {
        deletion: { userId: USER_ID, requestedAt: new Date(NOW), scheduledFor: new Date(NOW) },
        created: true,
      }
    })
    terminateAllSessions.mockImplementation(async () => {
      heldDuring.endSessions = lockHeld
    })
    asMockedFunction(findSelfById).mockImplementation(async () => {
      heldDuring.emailLookup = lockHeld
      return USER
    })
    asMockedFunction(sendMailTemplate).mockImplementationOnce(async () => {
      heldDuring.email = lockHeld
    })

    await makeService().requestDeletion(USER_ID, 'password')

    expect(withAccountDeletionRequestLock).toHaveBeenCalledExactlyOnceWith(
      USER_ID,
      expect.any(Function),
    )
    expect(heldDuring).toEqual({
      schedule: true,
      endSessions: true,
      emailLookup: false,
      email: false,
    })
  })

  test('uses no connection but the one holding the account lock while it is held', async () => {
    asMockedFunction(scheduleAccountDeletion).mockResolvedValue({
      deletion: { userId: USER_ID, requestedAt: new Date(NOW), scheduledFor: new Date(NOW) },
      created: true,
    })
    terminateAllSessions.mockRejectedValue(new Error('Redis is down'))

    await makeService()
      .requestDeletion(USER_ID, 'password')
      .catch(() => {})

    expect(transact).not.toHaveBeenCalled()
    expect(asMockedFunction(scheduleAccountDeletion).mock.calls[0][1]).toBe(lockClient)
    expect(asMockedFunction(cancelPendingAccountDeletion).mock.calls[0][1]).toBe(lockClient)
  })

  test('a wrong password is refused before the account lock is taken', async () => {
    asMockedFunction(checkUserPassword).mockResolvedValue(false)

    await makeService()
      .requestDeletion(USER_ID, 'wrong-password')
      .catch(() => {})

    expect(withAccountDeletionRequestLock).not.toHaveBeenCalled()
    expect(scheduleAccountDeletion).not.toHaveBeenCalled()
  })

  test('an already scheduled deletion is kept when sessions cannot be ended', async () => {
    const failure = new Error('Redis is down')
    asMockedFunction(scheduleAccountDeletion).mockResolvedValue({
      deletion: {
        userId: USER_ID,
        requestedAt: new Date(NOW - DAY_MILLIS),
        scheduledFor: new Date(NOW),
      },
      created: false,
    })
    terminateAllSessions.mockRejectedValue(failure)

    await expect(makeService().requestDeletion(USER_ID, 'password')).rejects.toBe(failure)

    expect(cancelPendingAccountDeletion).not.toHaveBeenCalled()
    expect(sendMailTemplate).not.toHaveBeenCalled()
  })
})

describe('users/account-deletion-service/AccountDeletionService#checkLogin', () => {
  const pending = {
    userId: USER_ID,
    requestedAt: new Date(NOW - DAY_MILLIS),
    scheduledFor: new Date(NOW + 13 * DAY_MILLIS),
  }

  test('allows accounts without a deletion', async () => {
    asMockedFunction(getAccountDeletion).mockResolvedValue(undefined)
    expect(await makeService().checkLogin(USER, false)).toEqual({ kind: 'allowed' })
    expect(cancelPendingAccountDeletion).not.toHaveBeenCalled()
  })

  test('reports a pending deletion when not asked to cancel it', async () => {
    asMockedFunction(getAccountDeletion).mockResolvedValue(pending)
    expect(await makeService().checkLogin(USER, false)).toEqual({
      kind: 'pending',
      scheduledFor: pending.scheduledFor,
    })
    expect(cancelPendingAccountDeletion).not.toHaveBeenCalled()
    expect(sendMailTemplate).not.toHaveBeenCalled()
  })

  test('cancels a pending deletion when asked to, and emails the owner', async () => {
    asMockedFunction(getAccountDeletion).mockResolvedValue(pending)
    asMockedFunction(cancelPendingAccountDeletion).mockResolvedValue(true)

    expect(await makeService().checkLogin(USER, true)).toEqual({ kind: 'allowed' })
    expect(cancelPendingAccountDeletion).toHaveBeenCalledWith(USER_ID)
    expect(sendMailTemplate).toHaveBeenCalledWith({
      to: USER.email,
      locale: 'en',
      templateName: 'account-deletion-canceled',
      templateData: { username: 'Example' },
    })
  })

  test('a past-due deletion that has not been finalized can still be canceled', async () => {
    asMockedFunction(getAccountDeletion).mockResolvedValue({
      ...pending,
      scheduledFor: new Date(NOW - DAY_MILLIS),
    })
    asMockedFunction(cancelPendingAccountDeletion).mockResolvedValue(true)

    expect(await makeService().checkLogin(USER, true)).toEqual({ kind: 'allowed' })
  })

  test('refuses accounts that have been deleted', async () => {
    asMockedFunction(getAccountDeletion).mockResolvedValue({ ...pending, finalizedAt: new Date() })
    expect(await makeService().checkLogin(USER, true)).toEqual({ kind: 'deleted' })
    expect(cancelPendingAccountDeletion).not.toHaveBeenCalled()
  })

  test('refuses accounts finalized between the check and the cancel', async () => {
    asMockedFunction(getAccountDeletion)
      .mockResolvedValueOnce(pending)
      .mockResolvedValueOnce({ ...pending, finalizedAt: new Date() })
    asMockedFunction(cancelPendingAccountDeletion).mockResolvedValue(false)

    expect(await makeService().checkLogin(USER, true)).toEqual({ kind: 'deleted' })
    expect(sendMailTemplate).not.toHaveBeenCalled()
  })

  test('allows accounts whose deletion was canceled between the check and the cancel', async () => {
    asMockedFunction(getAccountDeletion)
      .mockResolvedValueOnce(pending)
      .mockResolvedValueOnce(undefined)
    asMockedFunction(cancelPendingAccountDeletion).mockResolvedValue(false)

    expect(await makeService().checkLogin(USER, true)).toEqual({ kind: 'allowed' })
    expect(sendMailTemplate).not.toHaveBeenCalled()
  })

  test('reports a deletion that was requested again after the cancel found nothing', async () => {
    const rescheduled = { ...pending, scheduledFor: new Date(NOW + 14 * DAY_MILLIS) }
    asMockedFunction(getAccountDeletion)
      .mockResolvedValueOnce(pending)
      .mockResolvedValueOnce(rescheduled)
    asMockedFunction(cancelPendingAccountDeletion).mockResolvedValue(false)

    expect(await makeService().checkLogin(USER, true)).toEqual({
      kind: 'pending',
      scheduledFor: rescheduled.scheduledFor,
    })
    expect(sendMailTemplate).not.toHaveBeenCalled()
  })
})

describe('users/account-deletion-service/AccountDeletionService#finalizeDueDeletions', () => {
  beforeEach(() => {
    asMockedFunction(findDueAccountDeletions).mockResolvedValue([USER_ID])
    asMockedFunction(lockDuePendingAccountDeletion).mockResolvedValue({
      userId: USER_ID,
      requestedAt: new Date(NOW - 14 * DAY_MILLIS),
      scheduledFor: new Date(NOW),
    })
    asMockedFunction(anonymizeDeletedUser).mockResolvedValue({
      previousAvatarPath: 'avatars/7.png',
    })
  })

  test('strips the account of identifying data and removes records holding its email', async () => {
    expect(await makeService().finalizeDueDeletions()).toBe(1)

    expect(findDueAccountDeletions).toHaveBeenCalledWith(new Date(NOW), 50)
    expect(transact).toHaveBeenCalledWith(expect.any(Function), sharedClient)
    expect(lockDuePendingAccountDeletion).toHaveBeenCalledWith(USER_ID, new Date(NOW), txClient)
    expect(hashPassword).toHaveBeenCalledWith(expect.stringMatching(/^[A-Za-z0-9+/]{43}=$/))

    const [args, client] = asMockedFunction(anonymizeDeletedUser).mock.calls[0]
    expect(client).toBe(txClient)
    expect(args).toEqual({
      userId: USER_ID,
      generateName: generateRandomDisplayName,
      email: expect.stringMatching(/^[0-9a-f-]{36}@deleted\.invalid$/),
      passwordHash: 'unusable-hash',
    })
    expect(args).not.toHaveProperty('loginName')

    expect(deleteEmailVerificationsForUser).toHaveBeenCalledWith(USER_ID, txClient)
    expect(deletePasswordResetsForUser).toHaveBeenCalledWith(USER_ID, txClient)
    expect(deleteTwitchConnection).toHaveBeenCalledWith(USER_ID, txClient)
    expect(markAccountDeletionFinalized).toHaveBeenCalledWith(USER_ID, new Date(NOW), txClient)

    expect(getSelfUserInfo).toHaveBeenCalledWith(USER_ID, CacheBehavior.ForceRefresh)
    expect(deleteFile).toHaveBeenCalledWith('avatars/7.png')
    expect(terminateAllSessions).toHaveBeenCalledWith([USER_ID])
  })

  test('removes email records before anonymizing, and the avatar before committing', async () => {
    let transactionResolved = false
    asMockedFunction(transact).mockImplementationOnce((async (next: any) => {
      const result = await next(txClient)
      transactionResolved = true
      return result
    }) as any)
    let avatarDeletedBeforeCommit = false
    asMockedFunction(deleteFile).mockImplementationOnce(async () => {
      await Promise.resolve()
      avatarDeletedBeforeCommit = !transactionResolved
    })

    expect(await makeService().finalizeDueDeletions()).toBe(1)

    const order = (fn: unknown) => asMockedFunction(fn as any).mock.invocationCallOrder[0]
    expect(order(lockDuePendingAccountDeletion)).toBeLessThan(
      order(deleteEmailVerificationsForUser),
    )
    const anonymized = order(anonymizeDeletedUser)
    expect(order(deleteEmailVerificationsForUser)).toBeLessThan(anonymized)
    expect(order(deletePasswordResetsForUser)).toBeLessThan(anonymized)
    expect(order(deleteTwitchConnection)).toBeLessThan(anonymized)
    expect(anonymized).toBeLessThan(order(markAccountDeletionFinalized))
    expect(order(markAccountDeletionFinalized)).toBeLessThan(order(deleteFile))
    expect(avatarDeletedBeforeCommit).toBe(true)
    expect(order(deleteFile)).toBeLessThan(order(getSelfUserInfo as any))
  })

  test('a failure deleting the avatar file fails only that account', async () => {
    asMockedFunction(findDueAccountDeletions).mockResolvedValue([USER_ID, OTHER_USER_ID])
    asMockedFunction(anonymizeDeletedUser)
      .mockResolvedValueOnce({ previousAvatarPath: 'avatars/7.png' })
      .mockResolvedValueOnce({})
    asMockedFunction(deleteFile).mockRejectedValueOnce(new Error('Disk is gone'))

    expect(await makeService().finalizeDueDeletions()).toBe(1)

    expect(getSelfUserInfo).toHaveBeenCalledExactlyOnceWith(
      OTHER_USER_ID,
      CacheBehavior.ForceRefresh,
    )
    expect(terminateAllSessions).toHaveBeenCalledExactlyOnceWith([OTHER_USER_ID])
  })

  test('an avatar file that is already gone does not fail the finalization', async () => {
    asMockedFunction(deleteFile).mockRejectedValueOnce(
      Object.assign(new Error('no such file'), { code: 'ENOENT' }),
    )

    expect(await makeService().finalizeDueDeletions()).toBe(1)
    expect(getSelfUserInfo).toHaveBeenCalledWith(USER_ID, CacheBehavior.ForceRefresh)
  })

  test('skips deletions that were canceled or finalized in the meantime', async () => {
    asMockedFunction(lockDuePendingAccountDeletion).mockResolvedValue(undefined)

    expect(await makeService().finalizeDueDeletions()).toBe(0)
    expect(anonymizeDeletedUser).not.toHaveBeenCalled()
    expect(markAccountDeletionFinalized).not.toHaveBeenCalled()
    expect(getSelfUserInfo).not.toHaveBeenCalled()
    expect(terminateAllSessions).not.toHaveBeenCalled()
  })

  test('a failure finalizing one account does not stop the others', async () => {
    asMockedFunction(findDueAccountDeletions).mockResolvedValue([USER_ID, OTHER_USER_ID])
    asMockedFunction(anonymizeDeletedUser)
      .mockRejectedValueOnce(new Error('Database hiccup'))
      .mockResolvedValueOnce({})

    expect(await makeService().finalizeDueDeletions()).toBe(1)
    expect(markAccountDeletionFinalized).toHaveBeenCalledExactlyOnceWith(
      OTHER_USER_ID,
      new Date(NOW),
      txClient,
    )
    expect(getSelfUserInfo).toHaveBeenCalledExactlyOnceWith(
      OTHER_USER_ID,
      CacheBehavior.ForceRefresh,
    )
    expect(deleteFile).not.toHaveBeenCalled()
  })

  test('does nothing when no deletions are due', async () => {
    asMockedFunction(findDueAccountDeletions).mockResolvedValue([])

    expect(await makeService().finalizeDueDeletions()).toBe(0)
    expect(transact).not.toHaveBeenCalled()
  })
})

describe('users/account-deletion-service/AccountDeletionService#purgeDeletedAccountRecords', () => {
  test('removes name history and IP records of accounts past their retention', async () => {
    const userIds = [USER_ID, OTHER_USER_ID]
    asMockedFunction(findPurgeableDeletedAccounts).mockResolvedValue(userIds)

    expect(await makeService().purgeDeletedAccountRecords()).toBe(2)
    expect(findPurgeableDeletedAccounts).toHaveBeenCalledWith(
      new Date(NOW - 183 * DAY_MILLIS),
      500,
      txClient,
    )
    expect(deleteNameChangeHistory).toHaveBeenCalledWith(userIds, txClient)
    expect(deleteUserIps).toHaveBeenCalledWith(userIds, txClient)
    expect(clearSignupIps).toHaveBeenCalledWith(userIds, txClient)
    expect(markDeletedAccountRecordsPurged).toHaveBeenCalledWith(userIds, new Date(NOW), txClient)
  })

  test('does nothing when no accounts are due', async () => {
    asMockedFunction(findPurgeableDeletedAccounts).mockResolvedValue([])

    expect(await makeService().purgeDeletedAccountRecords()).toBe(0)
    expect(deleteNameChangeHistory).not.toHaveBeenCalled()
    expect(deleteUserIps).not.toHaveBeenCalled()
    expect(clearSignupIps).not.toHaveBeenCalled()
    expect(markDeletedAccountRecordsPurged).not.toHaveBeenCalled()
  })
})

describe('users/account-deletion-service helpers', () => {
  test('deletion dates are formatted in UTC in the email language', () => {
    const date = new Date('2026-12-23T23:30:00.000Z')
    expect(formatDeletionDate(date, TranslationLanguage.English)).toBe('December 23, 2026 (UTC)')
    expect(formatDeletionDate(date, TranslationLanguage.Spanish)).toBe(
      '23 de diciembre de 2026 (UTC)',
    )
  })
})

describe('users/account-deletion-service/checkSessionAllowed', () => {
  test('allows accounts without a deletion', async () => {
    asMockedFunction(getAccountDeletion).mockResolvedValue(undefined)
    expect(await checkSessionAllowed(USER_ID)).toEqual({ kind: 'allowed' })
  })

  test('reports a pending deletion without canceling it', async () => {
    const scheduledFor = new Date(NOW + DAY_MILLIS)
    asMockedFunction(getAccountDeletion).mockResolvedValue({
      userId: USER_ID,
      requestedAt: new Date(NOW),
      scheduledFor,
    })
    expect(await checkSessionAllowed(USER_ID)).toEqual({ kind: 'pending', scheduledFor })
    expect(cancelPendingAccountDeletion).not.toHaveBeenCalled()
  })

  test('reports a finalized deletion as deleted', async () => {
    asMockedFunction(getAccountDeletion).mockResolvedValue({
      userId: USER_ID,
      requestedAt: new Date(NOW),
      scheduledFor: new Date(NOW),
      finalizedAt: new Date(NOW),
    })
    expect(await checkSessionAllowed(USER_ID)).toEqual({ kind: 'deleted' })
  })
})

describe('users/account-deletion-service/sessionRefusedError', () => {
  test('a pending deletion carries when the account will be deleted', () => {
    const scheduledFor = new Date(NOW + DAY_MILLIS)
    expect(sessionRefusedError({ kind: 'pending', scheduledFor })).toMatchObject({
      code: UserErrorCode.AccountPendingDeletion,
      data: { scheduledFor: NOW + DAY_MILLIS },
    })
  })

  test('a deleted account looks like incorrect credentials', () => {
    expect(sessionRefusedError({ kind: 'deleted' })).toMatchObject({
      code: UserErrorCode.InvalidCredentials,
    })
  })
})

/** Returns a metric's current values as a map from its labels (as `key=value,...`) to its value. */
async function metricValues(name: string): Promise<Record<string, number>> {
  const metric = await register.getSingleMetric(name)!.get()
  return Object.fromEntries(
    metric.values.map(v => [
      Object.entries(v.labels)
        .map(([key, value]) => `${key}=${value}`)
        .join(','),
      v.value,
    ]),
  )
}

describe('users/account-deletion-service metrics', () => {
  const REQUESTS = 'shieldbattery_account_deletion_requests_total'
  const FINALIZATIONS = 'shieldbattery_account_deletion_finalizations_total'
  const scheduled = {
    deletion: { userId: USER_ID, requestedAt: new Date(NOW), scheduledFor: new Date(NOW) },
  }

  test('counts a new request as scheduled', async () => {
    asMockedFunction(scheduleAccountDeletion).mockResolvedValue({ ...scheduled, created: true })
    await makeService().requestDeletion(USER_ID, 'password')
    expect(await metricValues(REQUESTS)).toEqual({ 'outcome=scheduled': 1 })
  })

  test('counts a repeated request as already scheduled', async () => {
    asMockedFunction(scheduleAccountDeletion).mockResolvedValue({ ...scheduled, created: false })
    await makeService().requestDeletion(USER_ID, 'password')
    expect(await metricValues(REQUESTS)).toEqual({ 'outcome=already_scheduled': 1 })
  })

  test('counts a wrong password once, as invalid_password', async () => {
    asMockedFunction(checkUserPassword).mockResolvedValue(false)
    await makeService()
      .requestDeletion(USER_ID, 'wrong')
      .catch(() => {})
    expect(await metricValues(REQUESTS)).toEqual({ 'outcome=invalid_password': 1 })
  })

  test('counts a request whose sessions could not be ended as failed', async () => {
    asMockedFunction(scheduleAccountDeletion).mockResolvedValue({ ...scheduled, created: true })
    terminateAllSessions.mockRejectedValue(new Error('Redis is down'))
    await makeService()
      .requestDeletion(USER_ID, 'password')
      .catch(() => {})
    expect(await metricValues(REQUESTS)).toEqual({ 'outcome=failed': 1 })
  })

  test('counts a failed request as failed when it did not create the deletion', async () => {
    asMockedFunction(scheduleAccountDeletion).mockResolvedValue({ ...scheduled, created: false })
    terminateAllSessions.mockRejectedValue(new Error('Redis is down'))
    await makeService()
      .requestDeletion(USER_ID, 'password')
      .catch(() => {})
    expect(await metricValues(REQUESTS)).toEqual({ 'outcome=failed': 1 })
  })

  test('counts a request that fails before anything is scheduled as failed', async () => {
    asMockedFunction(scheduleAccountDeletion).mockRejectedValue(new Error('Database is down'))
    await makeService()
      .requestDeletion(USER_ID, 'password')
      .catch(() => {})
    expect(await metricValues(REQUESTS)).toEqual({ 'outcome=failed': 1 })
  })

  test('counts only logins that actually cancel a deletion', async () => {
    const pending = { userId: USER_ID, requestedAt: new Date(NOW), scheduledFor: new Date(NOW) }
    asMockedFunction(getAccountDeletion).mockResolvedValue(pending)
    asMockedFunction(cancelPendingAccountDeletion).mockResolvedValueOnce(false)
    await makeService().checkLogin(USER, true)
    await makeService().checkLogin(USER, false)
    expect(await metricValues('shieldbattery_account_deletion_cancellations_total')).toEqual({
      '': 0,
    })

    asMockedFunction(cancelPendingAccountDeletion).mockResolvedValueOnce(true)
    await makeService().checkLogin(USER, true)
    expect(await metricValues('shieldbattery_account_deletion_cancellations_total')).toEqual({
      '': 1,
    })
  })

  test('a failed request that rolls back its deletion is not counted as a cancellation', async () => {
    asMockedFunction(scheduleAccountDeletion).mockResolvedValue({ ...scheduled, created: true })
    terminateAllSessions.mockRejectedValue(new Error('Redis is down'))
    await makeService()
      .requestDeletion(USER_ID, 'password')
      .catch(() => {})
    expect(cancelPendingAccountDeletion).toHaveBeenCalled()
    expect(await metricValues('shieldbattery_account_deletion_cancellations_total')).toEqual({
      '': 0,
    })
  })

  describe('finalizations', () => {
    beforeEach(() => {
      asMockedFunction(findDueAccountDeletions).mockResolvedValue([USER_ID, OTHER_USER_ID])
      asMockedFunction(anonymizeDeletedUser).mockResolvedValue({})
      asMockedFunction(lockDuePendingAccountDeletion).mockResolvedValue({
        userId: USER_ID,
        requestedAt: new Date(NOW),
        scheduledFor: new Date(NOW),
      })
    })

    test('counts finalized, skipped and failed deletions separately', async () => {
      asMockedFunction(lockDuePendingAccountDeletion)
        .mockResolvedValueOnce(undefined)
        .mockResolvedValueOnce({
          userId: OTHER_USER_ID,
          requestedAt: new Date(NOW),
          scheduledFor: new Date(NOW),
        })
      asMockedFunction(findDueAccountDeletions).mockResolvedValue([
        USER_ID,
        OTHER_USER_ID,
        makeSbUserId(9),
      ])
      asMockedFunction(anonymizeDeletedUser)
        .mockResolvedValueOnce({})
        .mockRejectedValueOnce(new Error('Avatar storage is down'))

      await makeService().finalizeDueDeletions()

      expect(await metricValues(FINALIZATIONS)).toEqual({
        'outcome=skipped': 1,
        'outcome=finalized': 1,
        'outcome=failed': 1,
      })
    })

    test('counts an immediate finalization', async () => {
      asMockedFunction(makePendingAccountDeletionDue).mockResolvedValue(true)
      await makeService().finalizeImmediately(USER_ID)
      expect(await metricValues(FINALIZATIONS)).toEqual({ 'outcome=finalized': 1 })
    })

    test('does not count an immediate finalization of an account without a pending deletion', async () => {
      asMockedFunction(makePendingAccountDeletionDue).mockResolvedValue(false)
      await makeService().finalizeImmediately(USER_ID)
      expect(await metricValues(FINALIZATIONS)).toEqual({})
    })
  })

  test('counts the accounts whose records were purged', async () => {
    asMockedFunction(findPurgeableDeletedAccounts)
      .mockResolvedValueOnce([USER_ID, OTHER_USER_ID])
      .mockResolvedValueOnce([])
    await makeService().purgeDeletedAccountRecords()
    await makeService().purgeDeletedAccountRecords()
    expect(await metricValues('shieldbattery_deleted_account_record_purges_total')).toEqual({
      '': 2,
    })
  })

  test('publishes the state counts from the database as gauges', async () => {
    asMockedFunction(countAccountDeletionsByState).mockResolvedValue({
      pending: 3,
      overdue: 1,
      deleted: 12,
    })

    await makeService().updateStateMetrics()

    expect(countAccountDeletionsByState).toHaveBeenCalledWith(new Date(NOW), 2 * 60 * 60 * 1000)
    expect(await metricValues('shieldbattery_account_deletions')).toEqual({
      'state=pending': 3,
      'state=overdue': 1,
      'state=deleted': 12,
    })
  })
})
