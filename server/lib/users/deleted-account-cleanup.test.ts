import { register } from '@prometheus-io/client'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { asMockedFunction } from '../../../common/testing/mocks'
import { makeSbUserId } from '../../../common/users/sb-user-id'
import { findDeletedAccountsInChannels } from '../chat/chat-models'
import ChatService from '../chat/chat-service'
import { deleteInviteLinksOfDeletedAccounts } from '../chat/invite-link-models'
import logger from '../logging/logger'
import { withdrawCollectionsOfDeletedAccounts } from '../maps/map-collection-models'
import { removeMapOwnershipOfDeletedAccounts } from '../maps/map-owner-models'
import NotificationService from '../notifications/notification-service'
import {
  deleteCampaignPlaysOfDeletedAccounts,
  unpublishCampaignsOfDeletedAccounts,
} from '../scenarios/campaign-models'
import {
  deleteScenarioProgressOfDeletedAccounts,
  unpublishScenariosOfDeletedAccounts,
} from '../scenarios/scenario-models'
import WhisperService from '../whispers/whisper-service'
import { DeletedAccountCleanup } from './deleted-account-cleanup'
import { clearTitlesOfDeletedAccounts } from './user-model'
import { UserRelationshipService } from './user-relationship-service'

vi.mock('../logging/logger', () => ({ default: { error: vi.fn() } }))
vi.mock('../chat/chat-models', () => ({ findDeletedAccountsInChannels: vi.fn() }))
vi.mock('../chat/chat-service', () => ({ default: class {} }))
vi.mock('../chat/invite-link-models', () => ({ deleteInviteLinksOfDeletedAccounts: vi.fn() }))
vi.mock('../maps/map-collection-models', () => ({
  withdrawCollectionsOfDeletedAccounts: vi.fn(),
}))
vi.mock('../maps/map-owner-models', () => ({ removeMapOwnershipOfDeletedAccounts: vi.fn() }))
vi.mock('../notifications/notification-service', () => ({ default: class {} }))
vi.mock('../scenarios/campaign-models', () => ({
  deleteCampaignPlaysOfDeletedAccounts: vi.fn(),
  unpublishCampaignsOfDeletedAccounts: vi.fn(),
}))
vi.mock('../scenarios/scenario-models', () => ({
  deleteScenarioProgressOfDeletedAccounts: vi.fn(),
  unpublishScenariosOfDeletedAccounts: vi.fn(),
}))
vi.mock('../whispers/whisper-service', () => ({ default: class {} }))
vi.mock('./user-model', () => ({ clearTitlesOfDeletedAccounts: vi.fn() }))
vi.mock('./user-relationship-service', () => ({ UserRelationshipService: class {} }))

async function metricValues(name: string): Promise<Record<string, number>> {
  const metric = await register.getSingleMetric(name)!.get()
  return Object.fromEntries(
    metric.values.map(v => [Object.values(v.labels).join(','), v.value] as const),
  )
}

const USER_A = makeSbUserId(1)
const USER_B = makeSbUserId(2)

describe('users/deleted-account-cleanup', () => {
  const chatService = { removeUserFromAllChannels: vi.fn() }
  const notificationService = { clearFriendRequestsFromDeletedAccounts: vi.fn() }
  const userRelationshipService = { removeDeletedAccountRelationships: vi.fn() }
  const whisperService = { closeDeletedAccountSessions: vi.fn() }
  let cleanup: DeletedAccountCleanup

  beforeEach(() => {
    vi.resetAllMocks()
    register.resetMetrics()
    asMockedFunction(findDeletedAccountsInChannels).mockResolvedValue([])
    asMockedFunction(deleteInviteLinksOfDeletedAccounts).mockResolvedValue(0)
    chatService.removeUserFromAllChannels.mockResolvedValue(0)
    userRelationshipService.removeDeletedAccountRelationships.mockResolvedValue(0)
    notificationService.clearFriendRequestsFromDeletedAccounts.mockResolvedValue(0)
    whisperService.closeDeletedAccountSessions.mockResolvedValue(0)
    asMockedFunction(clearTitlesOfDeletedAccounts).mockResolvedValue(0)
    asMockedFunction(removeMapOwnershipOfDeletedAccounts).mockResolvedValue(0)
    asMockedFunction(withdrawCollectionsOfDeletedAccounts).mockResolvedValue(0)
    asMockedFunction(unpublishScenariosOfDeletedAccounts).mockResolvedValue(0)
    asMockedFunction(deleteScenarioProgressOfDeletedAccounts).mockResolvedValue(0)
    asMockedFunction(unpublishCampaignsOfDeletedAccounts).mockResolvedValue(0)
    asMockedFunction(deleteCampaignPlaysOfDeletedAccounts).mockResolvedValue(0)

    cleanup = new DeletedAccountCleanup(
      chatService as any as ChatService,
      notificationService as any as NotificationService,
      userRelationshipService as any as UserRelationshipService,
      whisperService as any as WhisperService,
    )
  })

  test('removes deleted accounts from every place and counts what was removed', async () => {
    asMockedFunction(findDeletedAccountsInChannels).mockResolvedValue([USER_A, USER_B])
    chatService.removeUserFromAllChannels.mockResolvedValueOnce(2).mockResolvedValueOnce(1)
    asMockedFunction(deleteInviteLinksOfDeletedAccounts).mockResolvedValue(6)
    userRelationshipService.removeDeletedAccountRelationships.mockResolvedValue(4)
    notificationService.clearFriendRequestsFromDeletedAccounts.mockResolvedValue(7)
    whisperService.closeDeletedAccountSessions.mockResolvedValue(5)
    asMockedFunction(clearTitlesOfDeletedAccounts).mockResolvedValue(8)
    asMockedFunction(removeMapOwnershipOfDeletedAccounts).mockResolvedValue(9)
    asMockedFunction(withdrawCollectionsOfDeletedAccounts).mockResolvedValue(10)
    asMockedFunction(unpublishScenariosOfDeletedAccounts).mockResolvedValue(11)
    asMockedFunction(deleteScenarioProgressOfDeletedAccounts).mockResolvedValue(12)
    asMockedFunction(unpublishCampaignsOfDeletedAccounts).mockResolvedValue(13)
    asMockedFunction(deleteCampaignPlaysOfDeletedAccounts).mockResolvedValue(14)

    await expect(cleanup.sweep()).resolves.toEqual({
      channelMemberships: 3,
      inviteLinks: 6,
      relationships: 4,
      friendRequestNotifications: 7,
      whisperSessions: 5,
      titles: 8,
      mapOwnerships: 9,
      mapCollections: 10,
      scenarios: 11,
      scenarioProgress: 12,
      campaigns: 13,
      campaignPlays: 14,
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
    notificationService.clearFriendRequestsFromDeletedAccounts.mockResolvedValue(3)
    whisperService.closeDeletedAccountSessions.mockResolvedValue(2)

    await expect(cleanup.sweep()).resolves.toEqual({
      channelMemberships: 0,
      inviteLinks: 0,
      relationships: 0,
      friendRequestNotifications: 3,
      whisperSessions: 2,
      titles: 0,
      mapOwnerships: 0,
      mapCollections: 0,
      scenarios: 0,
      scenarioProgress: 0,
      campaigns: 0,
      campaignPlays: 0,
    })
    expect(logger.error).toHaveBeenCalledTimes(2)
  })

  test('keeps going when clearing friend request notifications fails', async () => {
    notificationService.clearFriendRequestsFromDeletedAccounts.mockRejectedValue(
      new Error('notifications failed'),
    )
    whisperService.closeDeletedAccountSessions.mockResolvedValue(2)

    await expect(cleanup.sweep()).resolves.toMatchObject({
      friendRequestNotifications: 0,
      whisperSessions: 2,
      titles: 0,
    })
    expect(logger.error).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ err: expect.any(Error) }),
      expect.any(String),
    )
  })

  test('clears friend request notifications even when the relationships step failed', async () => {
    userRelationshipService.removeDeletedAccountRelationships.mockRejectedValue(
      new Error('relationships failed'),
    )
    notificationService.clearFriendRequestsFromDeletedAccounts.mockResolvedValue(3)

    await expect(cleanup.sweep()).resolves.toMatchObject({
      relationships: 0,
      friendRequestNotifications: 3,
    })
  })

  test('runs the steps in order', async () => {
    const order: string[] = []
    asMockedFunction(findDeletedAccountsInChannels).mockImplementation(async () => {
      order.push('channels')
      return []
    })
    asMockedFunction(deleteInviteLinksOfDeletedAccounts).mockImplementation(async () => {
      order.push('inviteLinks')
      return 0
    })
    userRelationshipService.removeDeletedAccountRelationships.mockImplementation(async () => {
      order.push('relationships')
      return 0
    })
    notificationService.clearFriendRequestsFromDeletedAccounts.mockImplementation(async () => {
      order.push('notifications')
      return 0
    })
    whisperService.closeDeletedAccountSessions.mockImplementation(async () => {
      order.push('whispers')
      return 0
    })
    asMockedFunction(unpublishScenariosOfDeletedAccounts).mockImplementation(async () => {
      order.push('scenarios')
      return 0
    })
    asMockedFunction(deleteScenarioProgressOfDeletedAccounts).mockImplementation(async () => {
      order.push('scenarioProgress')
      return 0
    })
    asMockedFunction(unpublishCampaignsOfDeletedAccounts).mockImplementation(async () => {
      order.push('campaigns')
      return 0
    })
    asMockedFunction(deleteCampaignPlaysOfDeletedAccounts).mockImplementation(async () => {
      order.push('campaignPlays')
      return 0
    })

    asMockedFunction(clearTitlesOfDeletedAccounts).mockImplementation(async () => {
      order.push('titles')
      return 0
    })

    await cleanup.sweep()

    expect(order).toEqual([
      'channels',
      'inviteLinks',
      'relationships',
      'notifications',
      'whispers',
      'titles',
      'scenarios',
      'scenarioProgress',
      'campaigns',
      'campaignPlays',
    ])
  })

  test('keeps going when removing invite links fails', async () => {
    asMockedFunction(deleteInviteLinksOfDeletedAccounts).mockRejectedValue(
      new Error('links failed'),
    )
    userRelationshipService.removeDeletedAccountRelationships.mockResolvedValue(4)
    whisperService.closeDeletedAccountSessions.mockResolvedValue(2)

    await expect(cleanup.sweep()).resolves.toEqual({
      channelMemberships: 0,
      inviteLinks: 0,
      relationships: 4,
      friendRequestNotifications: 0,
      whisperSessions: 2,
      titles: 0,
      mapOwnerships: 0,
      mapCollections: 0,
      scenarios: 0,
      scenarioProgress: 0,
      campaigns: 0,
      campaignPlays: 0,
    })
    expect(logger.error).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ err: expect.any(Error) }),
      expect.any(String),
    )
  })

  test('keeps going when clearing titles fails, and still runs the steps before it', async () => {
    asMockedFunction(clearTitlesOfDeletedAccounts).mockRejectedValue(new Error('titles failed'))
    whisperService.closeDeletedAccountSessions.mockResolvedValue(2)

    await expect(cleanup.sweep()).resolves.toMatchObject({ whisperSessions: 2, titles: 0 })
    expect(logger.error).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ err: expect.any(Error) }),
      expect.any(String),
    )
  })

  test('clears titles even when an earlier step failed', async () => {
    whisperService.closeDeletedAccountSessions.mockRejectedValue(new Error('whispers failed'))
    asMockedFunction(clearTitlesOfDeletedAccounts).mockResolvedValue(3)

    await expect(cleanup.sweep()).resolves.toMatchObject({ whisperSessions: 0, titles: 3 })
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

  /* eslint-disable eslint-core/camelcase */
  test('counts what was removed, by kind', async () => {
    asMockedFunction(findDeletedAccountsInChannels).mockResolvedValue([USER_A, USER_B])
    chatService.removeUserFromAllChannels.mockResolvedValueOnce(2).mockResolvedValueOnce(1)
    asMockedFunction(deleteInviteLinksOfDeletedAccounts).mockResolvedValue(6)
    userRelationshipService.removeDeletedAccountRelationships.mockResolvedValue(4)
    notificationService.clearFriendRequestsFromDeletedAccounts.mockResolvedValue(7)
    whisperService.closeDeletedAccountSessions.mockResolvedValue(5)
    asMockedFunction(clearTitlesOfDeletedAccounts).mockResolvedValue(2)
    asMockedFunction(removeMapOwnershipOfDeletedAccounts).mockResolvedValue(3)
    asMockedFunction(withdrawCollectionsOfDeletedAccounts).mockResolvedValue(1)
    asMockedFunction(unpublishScenariosOfDeletedAccounts).mockResolvedValue(1)
    asMockedFunction(deleteScenarioProgressOfDeletedAccounts).mockResolvedValue(2)
    asMockedFunction(unpublishCampaignsOfDeletedAccounts).mockResolvedValue(3)
    asMockedFunction(deleteCampaignPlaysOfDeletedAccounts).mockResolvedValue(1)

    await cleanup.sweep()
    await cleanup.sweep()

    expect(await metricValues('shieldbattery_deleted_account_cleanup_removals_total')).toEqual({
      channel_membership: 3,
      invite_link: 12,
      relationship: 8,
      friend_request_notification: 14,
      whisper_session: 10,
      title: 4,
      map_ownership: 6,
      map_collection: 2,
      scenario: 2,
      scenario_progress: 4,
      campaign: 6,
      campaign_play: 2,
    })
    expect(await metricValues('shieldbattery_deleted_account_cleanup_failures_total')).toEqual({})
  })

  test('counts failed steps, by step', async () => {
    asMockedFunction(findDeletedAccountsInChannels).mockRejectedValue(new Error('channels failed'))
    asMockedFunction(deleteInviteLinksOfDeletedAccounts).mockRejectedValue(new Error('links'))
    userRelationshipService.removeDeletedAccountRelationships.mockRejectedValue(new Error('x'))
    notificationService.clearFriendRequestsFromDeletedAccounts.mockRejectedValue(new Error('n'))
    whisperService.closeDeletedAccountSessions.mockRejectedValue(new Error('y'))
    asMockedFunction(clearTitlesOfDeletedAccounts).mockRejectedValue(new Error('t'))
    asMockedFunction(removeMapOwnershipOfDeletedAccounts).mockRejectedValue(
      new Error('map ownerships failed'),
    )
    asMockedFunction(withdrawCollectionsOfDeletedAccounts).mockRejectedValue(
      new Error('map collections failed'),
    )
    asMockedFunction(unpublishScenariosOfDeletedAccounts).mockRejectedValue(new Error('s'))
    asMockedFunction(deleteScenarioProgressOfDeletedAccounts).mockRejectedValue(new Error('p'))
    asMockedFunction(unpublishCampaignsOfDeletedAccounts).mockRejectedValue(new Error('c'))
    asMockedFunction(deleteCampaignPlaysOfDeletedAccounts).mockRejectedValue(new Error('cp'))

    await cleanup.sweep()

    expect(await metricValues('shieldbattery_deleted_account_cleanup_failures_total')).toEqual({
      channels: 1,
      invite_links: 1,
      relationships: 1,
      notifications: 1,
      whispers: 1,
      titles: 1,
      map_ownerships: 1,
      map_collections: 1,
      scenarios: 1,
      scenario_progress: 1,
      campaigns: 1,
      campaign_plays: 1,
    })
    expect(await metricValues('shieldbattery_deleted_account_cleanup_removals_total')).toEqual({})
  })

  test('counts a failure removing one account from its channels under channels', async () => {
    asMockedFunction(findDeletedAccountsInChannels).mockResolvedValue([USER_A, USER_B])
    chatService.removeUserFromAllChannels
      .mockRejectedValueOnce(new Error('removal failed'))
      .mockResolvedValueOnce(3)

    await cleanup.sweep()

    expect(await metricValues('shieldbattery_deleted_account_cleanup_failures_total')).toEqual({
      channels: 1,
    })
    expect(
      await metricValues('shieldbattery_deleted_account_cleanup_removals_total'),
    ).toMatchObject({ channel_membership: 3 })
  })
  /* eslint-enable eslint-core/camelcase */
})
