import { beforeEach, describe, expect, test, vi } from 'vitest'
import { asMockedFunction } from '../../../common/testing/mocks'
import { BanReasonKind } from '../../../common/users/ban-reasons'
import { makeSbUserId } from '../../../common/users/sb-user-id'
import { BanSource } from '../../../common/users/user-network'
import { AdminUserApi } from './user-api'
import { findUserById } from './user-model'

vi.mock('../mail/mailer', () => ({ sendMailTemplate: vi.fn() }))
vi.mock('./user-model', () => ({ findUserById: vi.fn(), findUsersById: vi.fn() }))

const admin = { id: makeSbUserId(1), name: 'admin', created: 0 }
const target = { id: makeSbUserId(7), name: 'cheater', created: 0 }
const endTime = Date.UTC(9000, 0, 1)
const enactBan = vi.fn()
const api = new AdminUserApi({ enactBan } as any, {} as any, {} as any, {} as any)

function banUser(body: Record<string, unknown>) {
  return api.banUser({
    params: { id: target.id },
    request: { body: { endTime, ...body } },
    session: { user: admin, permissions: { banUsers: true } },
  } as any)
}

beforeEach(() => {
  vi.resetAllMocks()
  asMockedFunction(findUserById).mockImplementation(async id =>
    [admin, target].find(user => user.id === id),
  )
  enactBan.mockImplementation(async args => ({
    id: 'ban-id',
    userId: target.id,
    startTime: new Date(),
    endTime: args.endTime,
    bannedBy: admin.id,
    reason: args.reason,
    reasonKind: args.reasonKind,
    adminNotes: args.adminNotes,
    source: args.source,
  }))
})

describe('users/user-api/AdminUserApi#banUser', () => {
  test.each([
    ['no reason at all', {}, { reason: undefined, reasonKind: undefined, adminNotes: undefined }],
    [
      'a preset, stored with its English label',
      { reasonKind: BanReasonKind.Cheating },
      { reason: 'Cheating or exploiting', reasonKind: BanReasonKind.Cheating },
    ],
    [
      'other with text',
      { reasonKind: BanReasonKind.Other, reason: 'Selling accounts' },
      { reason: 'Selling accounts', reasonKind: BanReasonKind.Other },
    ],
    [
      'other without text',
      { reasonKind: BanReasonKind.Other },
      { reason: undefined, reasonKind: BanReasonKind.Other },
    ],
    [
      'free text without a preset',
      { reason: 'Legacy reason' },
      { reason: 'Legacy reason', reasonKind: undefined },
    ],
    [
      'admin notes alongside a preset',
      { reasonKind: BanReasonKind.Griefing, adminNotes: 'Reported 3 times' },
      { reason: 'Griefing', reasonKind: BanReasonKind.Griefing, adminNotes: 'Reported 3 times' },
    ],
    [
      'a 500 character reason and notes',
      { reason: 'a'.repeat(500), adminNotes: 'b'.repeat(500) },
      { reason: 'a'.repeat(500), adminNotes: 'b'.repeat(500) },
    ],
  ])('accepts %s', async (_, body, expected) => {
    const response = await banUser(body)

    expect(enactBan).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        targetId: target.id,
        bannedBy: admin.id,
        source: BanSource.Admin,
        ...expected,
      }),
    )
    expect(response.ban).toMatchObject({ id: 'ban-id' })
  })

  test.each([
    ['an unknown preset', { reasonKind: 'notAKind' }],
    ['a preset only automated bans use', { reasonKind: BanReasonKind.ClientIntegrity }],
    ['a preset with free text', { reasonKind: BanReasonKind.Cheating, reason: 'Map hack' }],
    ['a 501 character reason', { reason: 'a'.repeat(501) }],
    [
      'a 501 character reason for other',
      { reasonKind: BanReasonKind.Other, reason: 'a'.repeat(501) },
    ],
    ['501 character notes', { adminNotes: 'a'.repeat(501) }],
  ])('rejects %s before banning', async (_, body) => {
    await expect(banUser(body)).rejects.toMatchObject({ status: 400 })
    expect(enactBan).not.toHaveBeenCalled()
  })
})
