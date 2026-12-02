import { beforeEach, describe, expect, test, vi } from 'vitest'
import { asMockedFunction } from '../../../common/testing/mocks'
import { makeSbUserId } from '../../../common/users/sb-user-id'
import transact from '../db/transaction'
import { getActiveUserBan } from './ban-models'
import { banVerifiedEmails, isEmailBanned } from './email-bans'
import { consumeEmailVerificationCode } from './email-verification-models'

vi.mock('./ban-models', () => ({ getActiveUserBan: vi.fn() }))
vi.mock('./email-bans', () => ({ banVerifiedEmails: vi.fn(), isEmailBanned: vi.fn() }))
vi.mock('../db', () => ({ default: vi.fn() }))

// Mirrors the real transaction wrapper: a throw from the callback is a rollback, and the error
// propagates to the caller.
const dbClient = { query: vi.fn() }
let rolledBack = false
vi.mock('../db/transaction', () => ({ default: vi.fn() }))

const USER = makeSbUserId(5)

beforeEach(() => {
  vi.resetAllMocks()
  rolledBack = false
  asMockedFunction(transact).mockImplementation(async next => {
    try {
      return await next(dbClient as any)
    } catch (err) {
      rolledBack = true
      throw err
    }
  })
})

describe('users/email-verification-models/consumeEmailVerificationCode', () => {
  test('reports an invalid code without checking bans', async () => {
    dbClient.query.mockResolvedValueOnce({ rowCount: 0, rows: [] })

    await expect(consumeEmailVerificationCode({ userId: USER, code: 'nope' })).resolves.toBe(
      'invalidCode',
    )
    expect(isEmailBanned).not.toHaveBeenCalled()
    expect(rolledBack).toBe(false)
  })

  test('verifies an address that is not banned and exhausts the code', async () => {
    dbClient.query.mockResolvedValueOnce({ rowCount: 1, rows: [{ email: 'a@example.org' }] })
    dbClient.query.mockResolvedValueOnce({ rowCount: 1 })
    asMockedFunction(isEmailBanned).mockResolvedValue(false)

    await expect(consumeEmailVerificationCode({ userId: USER, code: 'good' })).resolves.toBe(
      'verified',
    )
    expect(isEmailBanned).toHaveBeenCalledWith('a@example.org', dbClient)
    expect(dbClient.query).toHaveBeenCalledTimes(2)
    expect(getActiveUserBan).toHaveBeenCalledWith(USER, dbClient)
    expect(banVerifiedEmails).not.toHaveBeenCalled()
    expect(rolledBack).toBe(false)
  })

  test('applies the ban of an account banned before its row could be updated', async () => {
    dbClient.query.mockResolvedValueOnce({ rowCount: 1, rows: [{ email: 'a@example.org' }] })
    dbClient.query.mockResolvedValueOnce({ rowCount: 1 })
    asMockedFunction(isEmailBanned).mockResolvedValue(false)
    const startTime = new Date('2026-12-01T00:00:00Z')
    const endTime = new Date('2027-01-01T00:00:00Z')
    asMockedFunction(getActiveUserBan).mockResolvedValue({ startTime, endTime } as any)

    await expect(consumeEmailVerificationCode({ userId: USER, code: 'good' })).resolves.toBe(
      'verified',
    )
    // The code is exhausted before the ban reads the account's verified addresses
    expect(dbClient.query.mock.invocationCallOrder[1]).toBeLessThan(
      asMockedFunction(banVerifiedEmails).mock.invocationCallOrder[0],
    )
    expect(banVerifiedEmails).toHaveBeenCalledWith(
      { users: [USER], timeBanned: startTime, bannedUntil: endTime },
      dbClient,
    )
    expect(rolledBack).toBe(false)
  })

  test('rolls back for a banned address and does not exhaust the code', async () => {
    dbClient.query.mockResolvedValueOnce({ rowCount: 1, rows: [{ email: 'a@example.org' }] })
    asMockedFunction(isEmailBanned).mockResolvedValue(true)

    await expect(consumeEmailVerificationCode({ userId: USER, code: 'good' })).resolves.toBe(
      'emailBanned',
    )
    expect(isEmailBanned).toHaveBeenCalledWith('a@example.org', dbClient)
    expect(dbClient.query).toHaveBeenCalledTimes(1)
    expect(getActiveUserBan).not.toHaveBeenCalled()
    expect(rolledBack).toBe(true)
  })

  test('rolls back for a disposable address without consulting the ban list', async () => {
    dbClient.query.mockResolvedValueOnce({ rowCount: 1, rows: [{ email: 'a@mailinator.com' }] })

    await expect(consumeEmailVerificationCode({ userId: USER, code: 'good' })).resolves.toBe(
      'emailBanned',
    )
    expect(isEmailBanned).not.toHaveBeenCalled()
    expect(dbClient.query).toHaveBeenCalledTimes(1)
    expect(getActiveUserBan).not.toHaveBeenCalled()
    expect(rolledBack).toBe(true)
  })

  test('propagates unrelated errors', async () => {
    dbClient.query.mockRejectedValueOnce(new Error('db down'))

    await expect(consumeEmailVerificationCode({ userId: USER, code: 'good' })).rejects.toThrow(
      'db down',
    )
  })
})
