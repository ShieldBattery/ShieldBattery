import { beforeEach, describe, expect, test, vi } from 'vitest'
import { asMockedFunction } from '../../../common/testing/mocks'
import { DEFAULT_PERMISSIONS } from '../../../common/users/permissions'
import { SelfUser } from '../../../common/users/sb-user'
import { makeSbUserId } from '../../../common/users/sb-user-id'
import { StaffActionKind } from '../../../common/users/staff-actions'
import { DbClient } from '../db'
import { deleteFile } from '../files'
import { getPermissions } from '../models/permissions'
import { recordStaffAction } from '../moderation/staff-action-models'
import { Redis, RedisSubscriber } from '../redis/redis'
import { TypedPublisher } from '../websockets/typed-publisher'
import { findSelfById, setUserAvatarPath, setUserStaffBadge } from './user-model'
import { UserService } from './user-service'

const dbClient = {} as DbClient

vi.mock('../db/transaction', () => ({
  default: vi.fn(async next => await next(dbClient)),
}))
vi.mock('../files', () => ({ deleteFile: vi.fn(), writeFile: vi.fn() }))
vi.mock('../models/permissions', () => ({ getPermissions: vi.fn() }))
vi.mock('../moderation/staff-action-models', () => ({ recordStaffAction: vi.fn() }))
vi.mock('./email-verification-models', () => ({ consumeEmailVerificationCode: vi.fn() }))
vi.mock('./user-model', () => ({
  findSelfById: vi.fn(),
  setUserAvatarPath: vi.fn(),
  setUserStaffBadge: vi.fn(),
  updateUser: vi.fn(),
}))

const ADMIN = makeSbUserId(1)
const TARGET = makeSbUserId(7)
const target: SelfUser = {
  id: TARGET,
  name: 'target',
  created: new Date('2026-01-01T00:00:00.000Z'),
  email: 'target@example.org',
  emailVerified: true,
  acceptedPrivacyVersion: 1,
  acceptedTermsVersion: 1,
  acceptedUsePolicyVersion: 1,
  acceptedRulesVersion: 1,
  lastNameChange: undefined,
  nameChangeTokens: 0,
} as unknown as SelfUser

describe('users/user-service', () => {
  let service: UserService

  beforeEach(() => {
    vi.resetAllMocks()
    asMockedFunction(deleteFile).mockResolvedValue(undefined)
    asMockedFunction(findSelfById).mockResolvedValue(target)
    asMockedFunction(getPermissions).mockResolvedValue({ ...DEFAULT_PERMISSIONS })

    const redis = { client: { get: vi.fn(), setEx: vi.fn() } } as unknown as Redis
    const redisSubscriber = {
      subscribe: vi.fn().mockResolvedValue(undefined),
    } as unknown as RedisSubscriber
    service = new UserService(redis, redisSubscriber, {} as TypedPublisher<any>)
  })

  describe('removeUserAvatarAsStaff', () => {
    test('records the removal of an avatar the user had', async () => {
      asMockedFunction(setUserAvatarPath).mockResolvedValue({ previousPath: 'avatars/old.png' })

      await service.removeUserAvatarAsStaff(TARGET, ADMIN)

      expect(setUserAvatarPath).toHaveBeenCalledWith(TARGET, undefined, dbClient)
      expect(recordStaffAction).toHaveBeenCalledExactlyOnceWith(
        { kind: StaffActionKind.AvatarRemoval, actorId: ADMIN, targetUserId: TARGET, details: {} },
        dbClient,
      )
      expect(deleteFile).toHaveBeenCalledWith('avatars/old.png')
    })

    test('records nothing when the user had no avatar', async () => {
      asMockedFunction(setUserAvatarPath).mockResolvedValue({ previousPath: undefined })

      await service.removeUserAvatarAsStaff(TARGET, ADMIN)

      expect(recordStaffAction).not.toHaveBeenCalled()
      expect(deleteFile).not.toHaveBeenCalled()
    })

    test('fails, keeping the avatar file, when the record could not be written', async () => {
      asMockedFunction(setUserAvatarPath).mockResolvedValue({ previousPath: 'avatars/old.png' })
      asMockedFunction(recordStaffAction).mockRejectedValue(new Error('log write failed'))

      await expect(service.removeUserAvatarAsStaff(TARGET, ADMIN)).rejects.toThrow(
        'log write failed',
      )
      expect(deleteFile).not.toHaveBeenCalled()
    })
  })

  describe('updateUserAvatar', () => {
    test('records nothing when users remove their own avatar', async () => {
      asMockedFunction(setUserAvatarPath).mockResolvedValue({ previousPath: 'avatars/old.png' })

      await service.updateUserAvatar(TARGET, undefined)

      expect(setUserAvatarPath).toHaveBeenCalledWith(TARGET, undefined)
      expect(recordStaffAction).not.toHaveBeenCalled()
      expect(deleteFile).toHaveBeenCalledWith('avatars/old.png')
    })
  })

  describe('updateUserStaffBadge', () => {
    test('records a change to the badge', async () => {
      asMockedFunction(setUserStaffBadge).mockResolvedValue({
        user: { ...target, staffBadge: true },
        previousStaffBadge: false,
      })

      const user = await service.updateUserStaffBadge(TARGET, true, ADMIN)

      expect(setUserStaffBadge).toHaveBeenCalledWith(TARGET, true, dbClient)
      expect(recordStaffAction).toHaveBeenCalledExactlyOnceWith(
        {
          kind: StaffActionKind.StaffBadgeChange,
          actorId: ADMIN,
          targetUserId: TARGET,
          details: { staffBadge: true },
        },
        dbClient,
      )
      expect(user).toMatchObject({ id: TARGET, staffBadge: true })
    })

    test('records nothing when the badge already had the value', async () => {
      asMockedFunction(setUserStaffBadge).mockResolvedValue({
        user: { ...target, staffBadge: false },
        previousStaffBadge: false,
      })

      const user = await service.updateUserStaffBadge(TARGET, false, ADMIN)

      expect(recordStaffAction).not.toHaveBeenCalled()
      expect(user).toMatchObject({ id: TARGET, staffBadge: false })
    })

    test('records nothing for a user that does not exist', async () => {
      asMockedFunction(setUserStaffBadge).mockResolvedValue(undefined)

      expect(await service.updateUserStaffBadge(TARGET, true, ADMIN)).toBeUndefined()
      expect(recordStaffAction).not.toHaveBeenCalled()
    })
  })
})
