import { beforeEach, describe, expect, test, vi } from 'vitest'
import { asMockedFunction } from '../../../common/testing/mocks'
import { makeSbUserId } from '../../../common/users/sb-user-id'
import transact from '../db/transaction'
import { isEmailBanned } from './email-bans'
import { consumeEmailVerificationCode } from './email-verification-models'

vi.mock('./email-bans', () => ({ isEmailBanned: vi.fn() }))
vi.mock('../db', () => ({ default: vi.fn() }))

// Mirrors the real transaction wrapper: a throw from the callback is a rollback, and the error
// propagates to the caller.
const dbClient = { query: vi.fn() }
let rolledBack = false
vi.mock('../db/transaction', () => ({ default: vi.fn() }))

const USER = makeSbUserId(5)

beforeEach(() => {
  vi.clearAllMocks()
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
    expect(rolledBack).toBe(true)
  })

  test('propagates unrelated errors', async () => {
    dbClient.query.mockRejectedValueOnce(new Error('db down'))

    await expect(consumeEmailVerificationCode({ userId: USER, code: 'good' })).rejects.toThrow(
      'db down',
    )
  })
})
