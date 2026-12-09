import { beforeEach, describe, expect, test, vi } from 'vitest'
import { TranslationLanguage } from '../../../common/i18n'
import { asMockedFunction } from '../../../common/testing/mocks'
import { SelfUser } from '../../../common/users/sb-user'
import { makeSbUserId } from '../../../common/users/sb-user-id'
import { UserErrorCode } from '../../../common/users/user-network'
import transact from '../db/transaction'
import { deleteFile } from '../files'
import { sendMailTemplate } from '../mail/mailer'
import { SessionTerminator } from '../session/session-terminator'
import { Clock } from '../time/clock'
import { deleteTwitchConnection } from '../twitch/twitch-connection-models'
import {
  cancelPendingAccountDeletion,
  findDueAccountDeletions,
  findPurgeableDeletedAccounts,
  getAccountDeletion,
  lockPendingAccountDeletion,
  markAccountDeletionFinalized,
  markDeletedAccountRecordsPurged,
  scheduleAccountDeletion,
} from './account-deletion-models'
import {
  AccountDeletionService,
  formatDeletionDate,
  generateDeletedAccountName,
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

vi.mock('./account-deletion-models', () => ({
  cancelPendingAccountDeletion: vi.fn(),
  findDueAccountDeletions: vi.fn(),
  findPurgeableDeletedAccounts: vi.fn(),
  getAccountDeletion: vi.fn(),
  lockPendingAccountDeletion: vi.fn(),
  markAccountDeletionFinalized: vi.fn(),
  markDeletedAccountRecordsPurged: vi.fn(),
  scheduleAccountDeletion: vi.fn(),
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

function makeService() {
  return new AccountDeletionService(
    { now: () => NOW } as Clock,
    { terminateAllSessions } as unknown as SessionTerminator,
    { getSelfUserInfo } as unknown as UserService,
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  asMockedFunction(findSelfById).mockResolvedValue(USER)
  asMockedFunction(checkUserPassword).mockResolvedValue(true)
  terminateAllSessions.mockResolvedValue(undefined)
  getSelfUserInfo.mockResolvedValue({})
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
    expect(scheduleAccountDeletion).toHaveBeenCalledWith({
      userId: USER_ID,
      requestedAt: new Date(NOW),
      scheduledFor,
    })
    expect(sendMailTemplate).toHaveBeenCalledWith({
      to: USER.email,
      locale: 'en',
      templateName: 'account-deletion-scheduled',
      templateData: { username: 'Example', deletionDate: 'December 23, 2026 (UTC)' },
    })
    expect(terminateAllSessions).toHaveBeenCalledWith([USER_ID])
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
})

describe('users/account-deletion-service/AccountDeletionService#finalizeDueDeletions', () => {
  beforeEach(() => {
    asMockedFunction(findDueAccountDeletions).mockResolvedValue([USER_ID])
    asMockedFunction(lockPendingAccountDeletion).mockResolvedValue({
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
    expect(lockPendingAccountDeletion).toHaveBeenCalledWith(USER_ID, txClient)
    expect(hashPassword).toHaveBeenCalledWith(expect.stringMatching(/^[A-Za-z0-9+/]{43}=$/))

    const [args, client] = asMockedFunction(anonymizeDeletedUser).mock.calls[0]
    expect(client).toBe(txClient)
    expect(args).toEqual({
      userId: USER_ID,
      generateName: generateDeletedAccountName,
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

  test('skips deletions that were canceled or finalized in the meantime', async () => {
    asMockedFunction(lockPendingAccountDeletion).mockResolvedValue(undefined)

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
  test('placeholder names match the existing deleted account names', () => {
    for (let i = 0; i < 20; i++) {
      expect(generateDeletedAccountName()).toMatch(/^DELETED_[a-z0-9]{7}$/)
    }
  })

  test('deletion dates are formatted in UTC in the email language', () => {
    const date = new Date('2026-12-23T23:30:00.000Z')
    expect(formatDeletionDate(date, TranslationLanguage.English)).toBe('December 23, 2026 (UTC)')
    expect(formatDeletionDate(date, TranslationLanguage.Spanish)).toBe(
      '23 de diciembre de 2026 (UTC)',
    )
  })
})
