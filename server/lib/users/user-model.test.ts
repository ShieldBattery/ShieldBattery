import { beforeEach, describe, expect, test, vi } from 'vitest'
import { asMockedFunction } from '../../../common/testing/mocks'
import { makeSbUserId } from '../../../common/users/sb-user-id'
import db from '../db'
import { UNIQUE_VIOLATION } from '../db/pg-error-codes'
import {
  anonymizeDeletedUser,
  clearSupporterUntilOfDeletedAccounts,
  findSelfById,
  findUserById,
} from './user-model'

vi.mock('../db', () => ({ default: vi.fn() }))

const USER_ID = makeSbUserId(7)
const query = vi.fn()
const client = { query } as any

function normalized(text: string) {
  return text.replace(/\s+/g, ' ').trim()
}

function queryTexts() {
  return query.mock.calls.map(([q]) => normalized(typeof q === 'string' ? q : q.text))
}

function nameCollision() {
  return Object.assign(new Error('duplicate key'), {
    code: UNIQUE_VIOLATION,
    constraint: 'users_name_key',
  })
}

describe('users/user-model/anonymizeDeletedUser', () => {
  const generateName = vi.fn()

  beforeEach(() => {
    vi.resetAllMocks()
    let count = 0
    generateName.mockImplementation(() => `DELETED_${String(++count).padStart(7, '0')}`)
    query.mockImplementation(async (q: any) => {
      const text = normalized(typeof q === 'string' ? q : q.text)
      if (text.startsWith('UPDATE users AS u')) {
        // eslint-disable-next-line eslint-core/camelcase
        return { rows: [{ previous_avatar_path: 'avatars/7.png' }] }
      }
      return { rows: [], rowCount: 1 }
    })
  })

  function anonymize() {
    return anonymizeDeletedUser(
      {
        userId: USER_ID,
        generateName,
        email: 'random@deleted.invalid',
        passwordHash: 'unusable-hash',
      },
      client,
    )
  }

  test('replaces identifying data but keeps the login name', async () => {
    expect(await anonymize()).toEqual({ previousAvatarPath: 'avatars/7.png' })

    const texts = queryTexts()
    expect(texts[0]).toContain("set_config('app.change_reason'")
    expect(query.mock.calls[0][0].values).toEqual(['Account deleted'])

    const update = query.mock.calls.find(([q]) =>
      normalized(q.text).startsWith('UPDATE users AS u'),
    )
    const updateText = normalized(update![0].text)
    expect(updateText).toContain('SET name = $1, email = $2, email_verified = false')
    expect(updateText).toContain('avatar_path = NULL')
    expect(updateText).not.toContain('login_name')
    expect(update![0].values).toEqual([
      'DELETED_0000001',
      'random@deleted.invalid',
      USER_ID,
      USER_ID,
    ])

    const passwordUpdate = query.mock.calls.find(([q]) =>
      normalized(q.text).startsWith('UPDATE users_private'),
    )
    expect(passwordUpdate![0].values).toEqual(['unusable-hash', USER_ID])
  })

  test('retries a name collision with a new placeholder after rolling back to a savepoint', async () => {
    const defaultImpl = query.getMockImplementation()!
    let collided = false
    query.mockImplementation(async (q: any) => {
      if (!collided && normalized(q.text).startsWith('UPDATE users AS u')) {
        collided = true
        throw nameCollision()
      }
      return defaultImpl(q)
    })

    expect(await anonymize()).toEqual({ previousAvatarPath: 'avatars/7.png' })

    const texts = queryTexts()
    expect(texts.filter(t => t === 'SAVEPOINT anonymize_deleted_user')).toHaveLength(2)
    expect(texts).toContain('ROLLBACK TO SAVEPOINT anonymize_deleted_user')
    expect(texts).toContain('RELEASE SAVEPOINT anonymize_deleted_user')
    expect(generateName).toHaveBeenCalledTimes(2)
    const updates = query.mock.calls.filter(([q]) =>
      normalized(q.text).startsWith('UPDATE users AS u'),
    )
    expect(updates.map(([q]) => q.values[0])).toEqual(['DELETED_0000001', 'DELETED_0000002'])
  })

  test('other errors are not retried', async () => {
    query.mockImplementation(async (q: any) => {
      if (normalized(q.text).startsWith('UPDATE users AS u')) {
        throw Object.assign(new Error('other constraint'), {
          code: UNIQUE_VIOLATION,
          constraint: 'something_else',
        })
      }
      return { rows: [] }
    })

    await expect(anonymize()).rejects.toThrow('other constraint')
    expect(generateName).toHaveBeenCalledOnce()
  })

  test('gives up after repeated name collisions', async () => {
    query.mockImplementation(async (q: any) => {
      if (normalized(q.text).startsWith('UPDATE users AS u')) {
        throw nameCollision()
      }
      return { rows: [] }
    })

    await expect(anonymize()).rejects.toMatchObject({ constraint: 'users_name_key' })
    expect(generateName).toHaveBeenCalledTimes(5)
  })

  test('reports a missing user without touching its password', async () => {
    query.mockImplementation(async () => ({ rows: [] }))

    expect(await anonymize()).toBeUndefined()
    expect(queryTexts().some(t => t.startsWith('UPDATE users_private'))).toBe(false)
  })
})

describe('users/user-model/supporter', () => {
  const DAY_MS = 24 * 60 * 60 * 1000

  function userRow(supporterUntil: Date | null) {
    /* eslint-disable eslint-core/camelcase */
    return {
      id: USER_ID,
      name: 'nightfall',
      login_name: 'nightfall',
      email: 'nightfall@example.com',
      created: new Date(1_000_000),
      signup_ip_address: null,
      avatar_path: null,
      staff_badge: false,
      supporter_until: supporterUntil,
      email_verified: true,
      accepted_privacy_version: 1,
      accepted_terms_version: 1,
      accepted_use_policy_version: 1,
      accepted_rules_version: 1,
      locale: null,
      last_login_name_change: null,
      last_name_change: null,
      name_change_tokens: 0,
    }
    /* eslint-enable eslint-core/camelcase */
  }

  function returnUser(supporterUntil: Date | null) {
    vi.resetAllMocks()
    query.mockResolvedValue({ rows: [userRow(supporterUntil)] })
    asMockedFunction(db).mockResolvedValue({ client, done: vi.fn() } as any)
  }

  test('marks a user whose Supporter badge has not run out', async () => {
    returnUser(new Date(Date.now() + DAY_MS))

    expect((await findUserById(USER_ID))?.supporter).toBe(true)
    expect((await findSelfById(USER_ID))?.supporter).toBe(true)
  })

  test('leaves a run out Supporter badge off the wire', async () => {
    returnUser(new Date(Date.now() - DAY_MS))

    const user = await findUserById(USER_ID)
    const self = await findSelfById(USER_ID)
    expect(user).toBeDefined()
    expect(JSON.parse(JSON.stringify(user))).not.toHaveProperty('supporter')
    expect(JSON.parse(JSON.stringify(self))).not.toHaveProperty('supporter')
  })

  test('leaves the Supporter badge off the wire for a user who never had one', async () => {
    returnUser(null)

    expect(JSON.parse(JSON.stringify(await findUserById(USER_ID)))).not.toHaveProperty('supporter')
    expect(JSON.parse(JSON.stringify(await findSelfById(USER_ID)))).not.toHaveProperty('supporter')
  })
})

describe('users/user-model/clearSupporterUntilOfDeletedAccounts', () => {
  test('clears every account deleted for good that still has a value, in one statement', async () => {
    vi.resetAllMocks()
    query.mockResolvedValue({ rows: [], rowCount: 3 })
    asMockedFunction(db).mockResolvedValue({ client, done: vi.fn() } as any)

    expect(await clearSupporterUntilOfDeletedAccounts()).toBe(3)
    const texts = queryTexts()
    expect(texts).toHaveLength(1)
    expect(texts[0]).toContain('SET supporter_until = NULL')
    expect(texts[0]).toContain('ad.finalized_at IS NOT NULL')
    expect(texts[0]).toContain('u.supporter_until IS NOT NULL')
  })
})
