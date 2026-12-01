import { beforeEach, describe, expect, test, vi } from 'vitest'
import { asMockedFunction } from '../../../common/testing/mocks'
import { makeSbUserId } from '../../../common/users/sb-user-id'
import db from '../db'
import { banVerifiedEmails, liftEmailBans } from './email-bans'
import { hashNormalizedEmail } from './email-normalization'

vi.mock('../db', () => ({ default: vi.fn() }))

const USER_A = makeSbUserId(1)
const USER_B = makeSbUserId(2)

const done = vi.fn()
const query = vi.fn()

beforeEach(() => {
  vi.clearAllMocks()
  asMockedFunction(db).mockResolvedValue({ client: { query } as any, done })
})

describe('users/email-bans/banVerifiedEmails', () => {
  test('records a ban per account for an address several accounts verified', async () => {
    /* eslint-disable eslint-core/camelcase */
    query.mockResolvedValueOnce({
      rows: [
        { user_id: USER_A, email: 'Shared@Example.org' },
        { user_id: USER_A, email: 'shared@example.org' },
        { user_id: USER_B, email: 'shared@example.org' },
      ],
    })
    /* eslint-enable eslint-core/camelcase */
    query.mockResolvedValueOnce({ rowCount: 2 })
    const bannedUntil = new Date('2027-01-01T00:00:00Z')

    await banVerifiedEmails({ users: [USER_A, USER_B], bannedUntil })

    const sharedHash = hashNormalizedEmail('shared@example.org')
    const insert = query.mock.calls[1][0]
    expect(insert.text).toContain('ON CONFLICT (email_hash, user_id)')
    expect(insert.values).toContainEqual([sharedHash, sharedHash])
    expect(insert.values).toContainEqual([USER_A, USER_B])
    expect(insert.values).toContain(bannedUntil)
  })

  test('does nothing when no addresses were verified', async () => {
    query.mockResolvedValueOnce({ rows: [] })

    await banVerifiedEmails({ users: [USER_A], bannedUntil: new Date() })

    expect(query).toHaveBeenCalledTimes(1)
  })
})

describe('users/email-bans/liftEmailBans', () => {
  test('expires only the bans of the given accounts', async () => {
    query.mockResolvedValueOnce({ rowCount: 3 })
    const now = new Date('2026-12-01T00:00:00Z')

    const lifted = await liftEmailBans({ users: [USER_A], now })

    expect(lifted).toBe(3)
    expect(query).toHaveBeenCalledTimes(1)
    const update = query.mock.calls[0][0]
    expect(update.text).toContain('user_id = ANY(')
    expect(update.text).not.toContain('email_hash')
    expect(update.values).toEqual([now, [USER_A], now])
  })
})
