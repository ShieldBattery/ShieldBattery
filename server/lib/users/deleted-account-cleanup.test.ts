import { beforeEach, describe, expect, test, vi } from 'vitest'
import { asMockedFunction } from '../../../common/testing/mocks'
import { makeSbUserId } from '../../../common/users/sb-user-id'
import { findDeletedAccountsInChannels } from '../chat/chat-models'
import ChatService from '../chat/chat-service'
import logger from '../logging/logger'
import WhisperService from '../whispers/whisper-service'
import { DeletedAccountCleanup } from './deleted-account-cleanup'
import { UserRelationshipService } from './user-relationship-service'

vi.mock('../logging/logger', () => ({ default: { error: vi.fn() } }))
vi.mock('../chat/chat-models', () => ({ findDeletedAccountsInChannels: vi.fn() }))
vi.mock('../chat/chat-service', () => ({ default: class {} }))
vi.mock('../whispers/whisper-service', () => ({ default: class {} }))
vi.mock('./user-relationship-service', () => ({ UserRelationshipService: class {} }))

const USER_A = makeSbUserId(1)
const USER_B = makeSbUserId(2)

describe('users/deleted-account-cleanup', () => {
  const chatService = { removeUserFromAllChannels: vi.fn() }
  const userRelationshipService = { removeDeletedAccountRelationships: vi.fn() }
  const whisperService = { closeDeletedAccountSessions: vi.fn() }
  let cleanup: DeletedAccountCleanup

  beforeEach(() => {
    vi.resetAllMocks()
    asMockedFunction(findDeletedAccountsInChannels).mockResolvedValue([])
    chatService.removeUserFromAllChannels.mockResolvedValue(0)
    userRelationshipService.removeDeletedAccountRelationships.mockResolvedValue(0)
    whisperService.closeDeletedAccountSessions.mockResolvedValue(0)

    cleanup = new DeletedAccountCleanup(
      chatService as any as ChatService,
      userRelationshipService as any as UserRelationshipService,
      whisperService as any as WhisperService,
    )
  })

  test('removes deleted accounts from every place and counts what was removed', async () => {
    asMockedFunction(findDeletedAccountsInChannels).mockResolvedValue([USER_A, USER_B])
    chatService.removeUserFromAllChannels.mockResolvedValueOnce(2).mockResolvedValueOnce(1)
    userRelationshipService.removeDeletedAccountRelationships.mockResolvedValue(4)
    whisperService.closeDeletedAccountSessions.mockResolvedValue(5)

    await expect(cleanup.sweep()).resolves.toEqual({
      channelMemberships: 3,
      relationships: 4,
      whisperSessions: 5,
    })
    expect(chatService.removeUserFromAllChannels.mock.calls).toEqual([[USER_A], [USER_B]])
    expect(logger.error).not.toHaveBeenCalled()
  })

  test('removes accounts from their channels one at a time', async () => {
    asMockedFunction(findDeletedAccountsInChannels).mockResolvedValue([USER_A, USER_B])
    let inFlight = 0
    let maxInFlight = 0
    chatService.removeUserFromAllChannels.mockImplementation(async () => {
      inFlight++
      maxInFlight = Math.max(maxInFlight, inFlight)
      await new Promise(resolve => setTimeout(resolve, 1))
      inFlight--
      return 1
    })

    await cleanup.sweep()

    expect(maxInFlight).toBe(1)
  })

  test('keeps going when a step fails', async () => {
    asMockedFunction(findDeletedAccountsInChannels).mockRejectedValue(new Error('channels failed'))
    userRelationshipService.removeDeletedAccountRelationships.mockRejectedValue(
      new Error('relationships failed'),
    )
    whisperService.closeDeletedAccountSessions.mockResolvedValue(2)

    await expect(cleanup.sweep()).resolves.toEqual({
      channelMemberships: 0,
      relationships: 0,
      whisperSessions: 2,
    })
    expect(logger.error).toHaveBeenCalledTimes(2)
  })

  test('keeps removing other accounts from channels when one fails', async () => {
    asMockedFunction(findDeletedAccountsInChannels).mockResolvedValue([USER_A, USER_B])
    chatService.removeUserFromAllChannels
      .mockRejectedValueOnce(new Error('removal failed'))
      .mockResolvedValueOnce(3)

    await expect(cleanup.sweep()).resolves.toMatchObject({ channelMemberships: 3 })
    expect(chatService.removeUserFromAllChannels).toHaveBeenCalledWith(USER_B)
    expect(logger.error).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ userId: USER_A }),
      expect.any(String),
    )
  })
})
