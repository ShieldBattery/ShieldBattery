import { beforeEach, describe, expect, test, vi } from 'vitest'
import { makeSbUserId } from '../../../common/users/sb-user-id'
import { UNIQUE_VIOLATION } from '../db/pg-error-codes'
import { anonymizeDeletedUser } from './user-model'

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
