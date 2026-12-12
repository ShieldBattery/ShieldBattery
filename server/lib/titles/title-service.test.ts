import { beforeEach, describe, expect, test, vi } from 'vitest'
import { NotificationType } from '../../../common/notifications'
import { asMockedFunction } from '../../../common/testing/mocks'
import { makeSbUserId } from '../../../common/users/sb-user-id'
import NotificationService from '../notifications/notification-service'
import { isAccountDeleted } from '../users/account-deletion-models'
import {
  clearUserTitle,
  findUserById,
  lockUserForTitleChange,
  setUserTitle,
} from '../users/user-model'
import { UserService } from '../users/user-service'
import { TypedPublisher } from '../websockets/typed-publisher'
import { getUserTitleRecords, grantTitle, isTitleRevoked, revokeTitle } from './title-models'
import { TitleService, TitleServiceError, TitleServiceErrorCode } from './title-service'

vi.mock('../users/user-model', () => ({
  clearUserTitle: vi.fn(),
  findUserById: vi.fn(),
  lockUserForTitleChange: vi.fn(),
  setUserTitle: vi.fn(),
}))

vi.mock('../users/account-deletion-models', () => ({
  isAccountDeleted: vi.fn(),
}))

vi.mock('./title-models', () => ({
  getUserTitleRecords: vi.fn(),
  grantTitle: vi.fn(),
  isTitleRevoked: vi.fn(),
  revokeTitle: vi.fn(),
}))

vi.mock('./progress-models', () => ({
  getUserProgress: vi.fn(),
}))

vi.mock('../db/transaction', () => ({
  default: vi.fn(async (next: (client: any) => Promise<any>) => next({ query: vi.fn() })),
}))

vi.mock('../db', () => ({
  withDbClient: vi.fn(async (next: (client: any) => Promise<any>) => next({ query: vi.fn() })),
}))

vi.mock('../logging/logger', () => ({ default: { info: vi.fn(), error: vi.fn() } }))

const userId = makeSbUserId(1)
const adminId = makeSbUserId(2)

describe('server/lib/titles/title-service', () => {
  let notificationService: { addNotification: ReturnType<typeof vi.fn> }
  let userService: { getSelfUserInfo: ReturnType<typeof vi.fn> }
  let publisher: { publish: ReturnType<typeof vi.fn> }
  let service: TitleService

  beforeEach(() => {
    vi.resetAllMocks()
    notificationService = { addNotification: vi.fn().mockResolvedValue(undefined) }
    userService = {
      getSelfUserInfo: vi.fn().mockImplementation(async (id: number) => ({
        user: {
          id,
          name: 'tester',
          created: 1,
          avatarUrl: undefined,
          staffBadge: undefined,
          title: 'gosu',
        },
      })),
    }
    publisher = { publish: vi.fn() }
    service = new TitleService(
      notificationService as unknown as NotificationService,
      userService as unknown as UserService,
      publisher as unknown as TypedPublisher<any>,
    )

    asMockedFunction(findUserById).mockResolvedValue({ id: userId } as any)
    asMockedFunction(isAccountDeleted).mockResolvedValue(false)
    asMockedFunction(getUserTitleRecords).mockResolvedValue([])
  })

  describe('equipTitle', () => {
    test('throws NotHeld when the title is not held', async () => {
      asMockedFunction(setUserTitle).mockResolvedValue(false)

      const result = service.equipTitle(userId, 'gosu')

      await expect(result).rejects.toBeInstanceOf(TitleServiceError)
      await expect(result).rejects.toMatchObject({ code: TitleServiceErrorCode.NotHeld })
      expect(publisher.publish).not.toHaveBeenCalled()
    })

    test('passes the title through and publishes the change', async () => {
      asMockedFunction(setUserTitle).mockResolvedValue(true)

      const user = await service.equipTitle(userId, 'gosu')

      expect(setUserTitle).toHaveBeenCalledWith(expect.anything(), userId, 'gosu')
      expect(user.title).toBe('gosu')
      expect(publisher.publish).toHaveBeenCalledWith(`/userProfiles/${userId}`, {
        action: 'titleChanged',
        userId,
        user,
      })
    })

    test('passes undefined to clear the title when given the default title', async () => {
      asMockedFunction(setUserTitle).mockResolvedValue(true)

      await service.equipTitle(userId, 'novice')

      expect(setUserTitle).toHaveBeenCalledWith(expect.anything(), userId, undefined)
    })

    test('locks the user before checking that the title is held', async () => {
      asMockedFunction(setUserTitle).mockResolvedValue(true)

      await service.equipTitle(userId, 'gosu')

      expect(lockUserForTitleChange).toHaveBeenCalledWith(expect.anything(), userId)
      expect(asMockedFunction(lockUserForTitleChange).mock.invocationCallOrder[0]).toBeLessThan(
        asMockedFunction(setUserTitle).mock.invocationCallOrder[0],
      )
    })

    test("updates the acting session when it's the user's own", async () => {
      asMockedFunction(setUserTitle).mockResolvedValue(true)
      const ctx = { session: { user: { id: userId } } } as any

      await service.equipTitle(userId, 'gosu', ctx)

      expect(ctx.session.user.title).toBe('gosu')
    })
  })

  describe('grantTitle', () => {
    test('rejects an earned title that is not revoked', async () => {
      asMockedFunction(isTitleRevoked).mockResolvedValue(false)

      await expect(service.grantTitle(userId, 'gosu', adminId)).rejects.toMatchObject({
        code: TitleServiceErrorCode.NotGrantable,
      })
      expect(grantTitle).not.toHaveBeenCalled()
      expect(notificationService.addNotification).not.toHaveBeenCalled()
    })

    test('allows restoring a revoked earned title', async () => {
      asMockedFunction(isTitleRevoked).mockResolvedValue(true)
      asMockedFunction(grantTitle).mockResolvedValue(true)

      await service.grantTitle(userId, 'gosu', adminId)

      expect(grantTitle).toHaveBeenCalledWith(expect.anything(), userId, 'gosu', adminId)
    })

    test('allows granting a granted-kind title without checking revocation', async () => {
      asMockedFunction(grantTitle).mockResolvedValue(true)

      await service.grantTitle(userId, 'moderator', adminId)

      expect(isTitleRevoked).not.toHaveBeenCalled()
      expect(grantTitle).toHaveBeenCalledWith(expect.anything(), userId, 'moderator', adminId)
    })

    test('rejects a missing user', async () => {
      asMockedFunction(findUserById).mockResolvedValue(undefined)

      await expect(service.grantTitle(userId, 'moderator', adminId)).rejects.toMatchObject({
        code: TitleServiceErrorCode.NotFound,
      })
      expect(grantTitle).not.toHaveBeenCalled()
    })

    test('rejects a deleted account', async () => {
      asMockedFunction(isAccountDeleted).mockResolvedValue(true)

      await expect(service.grantTitle(userId, 'moderator', adminId)).rejects.toMatchObject({
        code: TitleServiceErrorCode.NotFound,
      })
      expect(grantTitle).not.toHaveBeenCalled()
    })

    test('sends a notification when the title was newly granted', async () => {
      asMockedFunction(grantTitle).mockResolvedValue(true)

      await service.grantTitle(userId, 'moderator', adminId)

      expect(notificationService.addNotification).toHaveBeenCalledWith({
        userId,
        data: { type: NotificationType.TitleUnlocked, titleIds: ['moderator'] },
      })
    })

    test('does not send a notification when the user already held the title', async () => {
      asMockedFunction(grantTitle).mockResolvedValue(false)

      await service.grantTitle(userId, 'moderator', adminId)

      expect(notificationService.addNotification).not.toHaveBeenCalled()
    })

    test('does not fail when the notification fails', async () => {
      asMockedFunction(grantTitle).mockResolvedValue(true)
      notificationService.addNotification.mockRejectedValue(new Error('nope'))

      await expect(service.grantTitle(userId, 'moderator', adminId)).resolves.toEqual([])
      await new Promise(resolve => setTimeout(resolve, 0))
    })

    test('never changes the displayed title', async () => {
      asMockedFunction(grantTitle).mockResolvedValue(true)

      await service.grantTitle(userId, 'moderator', adminId)

      expect(setUserTitle).not.toHaveBeenCalled()
      expect(clearUserTitle).not.toHaveBeenCalled()
      expect(publisher.publish).not.toHaveBeenCalled()
    })
  })

  describe('revokeTitle', () => {
    test('throws NotHeld when nothing was revoked', async () => {
      asMockedFunction(clearUserTitle).mockResolvedValue(false)
      asMockedFunction(revokeTitle).mockResolvedValue(false)

      await expect(service.revokeTitle(userId, 'gosu', adminId)).rejects.toMatchObject({
        code: TitleServiceErrorCode.NotHeld,
      })
      expect(publisher.publish).not.toHaveBeenCalled()
    })

    test('publishes a title change when the title was being displayed', async () => {
      asMockedFunction(clearUserTitle).mockResolvedValue(true)
      asMockedFunction(revokeTitle).mockResolvedValue(true)

      await service.revokeTitle(userId, 'gosu', adminId)

      expect(clearUserTitle).toHaveBeenCalledWith(expect.anything(), userId, 'gosu')
      expect(publisher.publish).toHaveBeenCalledTimes(1)
      expect(publisher.publish).toHaveBeenCalledWith(
        `/userProfiles/${userId}`,
        expect.objectContaining({ action: 'titleChanged', userId }),
      )
    })

    test('locks the user before clearing the displayed title and revoking', async () => {
      asMockedFunction(clearUserTitle).mockResolvedValue(false)
      asMockedFunction(revokeTitle).mockResolvedValue(true)

      await service.revokeTitle(userId, 'gosu', adminId)

      const lockOrder = asMockedFunction(lockUserForTitleChange).mock.invocationCallOrder[0]
      expect(lockUserForTitleChange).toHaveBeenCalledWith(expect.anything(), userId)
      expect(lockOrder).toBeLessThan(asMockedFunction(clearUserTitle).mock.invocationCallOrder[0])
      expect(lockOrder).toBeLessThan(asMockedFunction(revokeTitle).mock.invocationCallOrder[0])
    })

    test('does not publish when the title was not being displayed', async () => {
      asMockedFunction(clearUserTitle).mockResolvedValue(false)
      asMockedFunction(revokeTitle).mockResolvedValue(true)

      await service.revokeTitle(userId, 'gosu', adminId)

      expect(revokeTitle).toHaveBeenCalledWith(expect.anything(), userId, 'gosu', adminId)
      expect(publisher.publish).not.toHaveBeenCalled()
    })
  })
})
