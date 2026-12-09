import { beforeEach, describe, expect, test, vi } from 'vitest'
import { asMockedFunction } from '../../../common/testing/mocks'
import { makeSbUserId } from '../../../common/users/sb-user-id'
import db from '../db'
import {
  cancelPendingAccountDeletion,
  countAccountDeletionsByState,
  findPurgeableDeletedAccounts,
  lockAccountDeletionRequests,
  lockDuePendingAccountDeletion,
  scheduleAccountDeletion,
} from './account-deletion-models'

vi.mock('../db', () => ({ default: vi.fn() }))

const USER_ID = makeSbUserId(7)
const done = vi.fn()
const query = vi.fn()
const client = { query } as any

/* eslint-disable eslint-core/camelcase */
const pendingRow = {
  user_id: USER_ID,
  requested_at: new Date('2026-12-09T00:00:00Z'),
  scheduled_for: new Date('2026-12-23T00:00:00Z'),
  finalized_at: null,
  records_purged_at: null,
}
/* eslint-enable eslint-core/camelcase */

function normalized(text: string) {
  return text.replace(/\s+/g, ' ').trim()
}

beforeEach(() => {
  vi.resetAllMocks()
  asMockedFunction(db).mockImplementation(async (withClient?: any) => ({
    client: withClient ?? client,
    done,
  }))
})

describe('users/account-deletion-models/scheduleAccountDeletion', () => {
  test('creates a pending deletion', async () => {
    query.mockResolvedValueOnce({ rows: [pendingRow] })

    const result = await scheduleAccountDeletion({
      userId: USER_ID,
      requestedAt: pendingRow.requested_at,
      scheduledFor: pendingRow.scheduled_for,
    })

    expect(result).toEqual({
      created: true,
      deletion: {
        userId: USER_ID,
        requestedAt: pendingRow.requested_at,
        scheduledFor: pendingRow.scheduled_for,
        finalizedAt: undefined,
        recordsPurgedAt: undefined,
      },
    })
    expect(normalized(query.mock.calls[0][0].text)).toContain('ON CONFLICT (user_id) DO NOTHING')
  })

  test('returns an existing deletion unchanged', async () => {
    query.mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [pendingRow] })

    const result = await scheduleAccountDeletion({
      userId: USER_ID,
      requestedAt: new Date('2026-12-10T00:00:00Z'),
      scheduledFor: new Date('2026-12-24T00:00:00Z'),
    })

    expect(result.created).toBe(false)
    expect(result.deletion.scheduledFor).toEqual(pendingRow.scheduled_for)
  })
})

test('canceling only removes deletions that have not been finalized', async () => {
  query.mockResolvedValueOnce({ rowCount: 0 })

  expect(await cancelPendingAccountDeletion(USER_ID)).toBe(false)
  const { text, values } = query.mock.calls[0][0]
  expect(normalized(text)).toContain('DELETE FROM account_deletions')
  expect(normalized(text)).toContain('AND finalized_at IS NULL')
  expect(values).toEqual([USER_ID])
})

test('finalization locks only a pending deletion that is due', async () => {
  const now = new Date('2026-12-23T00:00:00Z')
  query.mockResolvedValueOnce({ rows: [] })

  expect(await lockDuePendingAccountDeletion(USER_ID, now, client)).toBeUndefined()
  const { text, values } = query.mock.calls[0][0]
  const sql = normalized(text)
  expect(sql).toContain('finalized_at IS NULL')
  expect(sql).toMatch(/scheduled_for <= \$\d/)
  expect(sql).toMatch(/FOR UPDATE$/)
  expect(values).toEqual([USER_ID, now])
})

test('deletion requests are serialized per user with a transaction-scoped advisory lock', async () => {
  query.mockResolvedValueOnce({ rows: [] })

  await lockAccountDeletionRequests(USER_ID, client)

  expect(query).toHaveBeenCalledOnce()
  const { text, values } = query.mock.calls[0][0]
  expect(normalized(text)).toMatch(/^SELECT pg_advisory_xact_lock\(\$1, \$2\)$/)
  expect(values).toHaveLength(2)
  expect(values[1]).toBe(USER_ID)
  expect(db).not.toHaveBeenCalled()
})

describe('users/account-deletion-models/findPurgeableDeletedAccounts', () => {
  test('waits for the deletion and every ban and restriction to be past the cutoff', async () => {
    const cutoff = new Date('2026-06-09T00:00:00Z')
    query.mockResolvedValueOnce({ rows: [{ user_id: USER_ID }] }) // eslint-disable-line eslint-core/camelcase

    expect(await findPurgeableDeletedAccounts(cutoff, 500)).toEqual([USER_ID])

    const { text, values } = query.mock.calls[0][0]
    const sql = normalized(text)
    expect(sql).toContain('ad.finalized_at IS NOT NULL')
    expect(sql).toContain('ad.records_purged_at IS NULL')
    expect(sql).toMatch(/ad\.finalized_at <= \$\d/)
    // A ban or restriction ending after the cutoff (still running, permanent, or lifted after it)
    // keeps the records
    expect(sql).toMatch(/FROM user_bans b WHERE b\.user_id = ad\.user_id AND b\.end_time > \$\d/)
    expect(sql).toMatch(
      /FROM user_restrictions r WHERE r\.user_id = ad\.user_id AND r\.end_time > \$\d/,
    )
    // Every time is compared with the same JS date, never converted between column types
    expect(values).toEqual([cutoff, cutoff, cutoff, 500])
  })
})

describe('users/account-deletion-models/countAccountDeletionsByState', () => {
  test('counts pending, overdue and deleted accounts in one statement', async () => {
    query.mockResolvedValueOnce({ rows: [{ pending: 3, overdue: 1, deleted: 12 }] })
    const now = new Date('2026-12-09T12:00:00Z')

    const counts = await countAccountDeletionsByState(now, 2 * 60 * 60 * 1000)

    expect(counts).toEqual({ pending: 3, overdue: 1, deleted: 12 })
    expect(query).toHaveBeenCalledTimes(1)
    const { text, values } = query.mock.calls[0][0]
    expect(text.match(/FILTER/g)).toHaveLength(3)
    expect(normalized(text)).toContain('FILTER (WHERE finalized_at IS NULL)')
    expect(normalized(text)).toContain('FILTER (WHERE finalized_at IS NOT NULL)')
    expect(values).toEqual([new Date('2026-12-09T10:00:00Z')])
    expect(done).toHaveBeenCalled()
  })
})
