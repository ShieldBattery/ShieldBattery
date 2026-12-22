import { register } from '@prometheus-io/client'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { asMockedFunction } from '../../../common/testing/mocks'
import { makeSbUserId } from '../../../common/users/sb-user-id'
import { findDeletedAccountsInChannels } from '../chat/chat-models'
import ChatService from '../chat/chat-service'
import { deleteInviteLinksOfDeletedAccounts } from '../chat/invite-link-models'
import logger from '../logging/logger'
import NotificationService from '../notifications/notification-service'
import {
  findChargeableSupportSubscriptionsOfDeletedAccounts,
  findStripeCustomersWithEmailOfDeletedAccounts,
} from '../support/support-models'
import { SupportService } from '../support/support-service'
import WhisperService from '../whispers/whisper-service'
import { DeletedAccountCleanup } from './deleted-account-cleanup'
import { clearSupporterUntilOfDeletedAccounts } from './user-model'
import { UserRelationshipService } from './user-relationship-service'

vi.mock('../logging/logger', () => ({ default: { error: vi.fn() } }))
vi.mock('../chat/chat-models', () => ({ findDeletedAccountsInChannels: vi.fn() }))
vi.mock('../chat/chat-service', () => ({ default: class {} }))
vi.mock('../chat/invite-link-models', () => ({ deleteInviteLinksOfDeletedAccounts: vi.fn() }))
vi.mock('../notifications/notification-service', () => ({ default: class {} }))
vi.mock('../whispers/whisper-service', () => ({ default: class {} }))
vi.mock('../support/support-service', () => ({ SupportService: class {} }))
vi.mock('../support/support-models', () => ({
  findChargeableSupportSubscriptionsOfDeletedAccounts: vi.fn(),
  findStripeCustomersWithEmailOfDeletedAccounts: vi.fn(),
}))
vi.mock('./user-relationship-service', () => ({ UserRelationshipService: class {} }))
vi.mock('./user-model', () => ({ clearSupporterUntilOfDeletedAccounts: vi.fn() }))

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
  const supportService = {
    enabled: true,
    cancelSubscriptionNow: vi.fn(),
    removeCustomerEmail: vi.fn(),
  }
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
    supportService.enabled = true
    supportService.cancelSubscriptionNow.mockResolvedValue(undefined)
    asMockedFunction(findChargeableSupportSubscriptionsOfDeletedAccounts).mockResolvedValue([])
    asMockedFunction(clearSupporterUntilOfDeletedAccounts).mockResolvedValue(0)
    supportService.removeCustomerEmail.mockResolvedValue(undefined)
    asMockedFunction(findStripeCustomersWithEmailOfDeletedAccounts).mockResolvedValue([])

    cleanup = new DeletedAccountCleanup(
      chatService as any as ChatService,
      notificationService as any as NotificationService,
      userRelationshipService as any as UserRelationshipService,
      whisperService as any as WhisperService,
      supportService as any as SupportService,
    )
  })

  test('removes deleted accounts from every place and counts what was removed', async () => {
    asMockedFunction(findDeletedAccountsInChannels).mockResolvedValue([USER_A, USER_B])
    chatService.removeUserFromAllChannels.mockResolvedValueOnce(2).mockResolvedValueOnce(1)
    asMockedFunction(deleteInviteLinksOfDeletedAccounts).mockResolvedValue(6)
    userRelationshipService.removeDeletedAccountRelationships.mockResolvedValue(4)
    notificationService.clearFriendRequestsFromDeletedAccounts.mockResolvedValue(7)
    whisperService.closeDeletedAccountSessions.mockResolvedValue(5)
    asMockedFunction(findChargeableSupportSubscriptionsOfDeletedAccounts).mockResolvedValue([
      'sub_1',
      'sub_2',
    ])
    asMockedFunction(clearSupporterUntilOfDeletedAccounts).mockResolvedValue(8)
    asMockedFunction(findStripeCustomersWithEmailOfDeletedAccounts).mockResolvedValue([
      'cus_1',
      'cus_2',
      'cus_3',
    ])

    await expect(cleanup.sweep()).resolves.toEqual({
      channelMemberships: 3,
      inviteLinks: 6,
      relationships: 4,
      friendRequestNotifications: 7,
      whisperSessions: 5,
      supportSubscriptions: 2,
      supporterBadges: 8,
      supportCustomerEmails: 3,
    })
    expect(supportService.cancelSubscriptionNow.mock.calls).toEqual([['sub_1'], ['sub_2']])
    expect(supportService.removeCustomerEmail.mock.calls).toEqual([['cus_1'], ['cus_2'], ['cus_3']])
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
      supportSubscriptions: 0,
      supporterBadges: 0,
      supportCustomerEmails: 0,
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
    asMockedFunction(findChargeableSupportSubscriptionsOfDeletedAccounts).mockImplementation(
      async () => {
        order.push('support')
        return []
      },
    )
    asMockedFunction(clearSupporterUntilOfDeletedAccounts).mockImplementation(async () => {
      order.push('supporterBadges')
      return 0
    })
    asMockedFunction(findStripeCustomersWithEmailOfDeletedAccounts).mockImplementation(async () => {
      order.push('supportCustomerEmails')
      return []
    })

    await cleanup.sweep()

    expect(order).toEqual([
      'channels',
      'inviteLinks',
      'relationships',
      'notifications',
      'whispers',
      'support',
      'supporterBadges',
      'supportCustomerEmails',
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
      supportSubscriptions: 0,
      supporterBadges: 0,
      supportCustomerEmails: 0,
    })
    expect(logger.error).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ err: expect.any(Error) }),
      expect.any(String),
    )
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
  test('skips support subscriptions when Stripe is not configured', async () => {
    supportService.enabled = false
    asMockedFunction(findChargeableSupportSubscriptionsOfDeletedAccounts).mockResolvedValue([
      'sub_1',
    ])

    await expect(cleanup.sweep()).resolves.toMatchObject({ supportSubscriptions: 0 })
    expect(findChargeableSupportSubscriptionsOfDeletedAccounts).not.toHaveBeenCalled()
    expect(supportService.cancelSubscriptionNow).not.toHaveBeenCalled()
  })

  test('cancels support subscriptions one at a time', async () => {
    asMockedFunction(findChargeableSupportSubscriptionsOfDeletedAccounts).mockResolvedValue([
      'sub_1',
      'sub_2',
    ])
    let inFlight = 0
    let maxInFlight = 0
    supportService.cancelSubscriptionNow.mockImplementation(async () => {
      inFlight++
      maxInFlight = Math.max(maxInFlight, inFlight)
      await new Promise(resolve => setTimeout(resolve, 1))
      inFlight--
    })

    await cleanup.sweep()

    expect(maxInFlight).toBe(1)
  })

  test('keeps canceling other support subscriptions when one fails', async () => {
    asMockedFunction(findChargeableSupportSubscriptionsOfDeletedAccounts).mockResolvedValue([
      'sub_1',
      'sub_2',
    ])
    supportService.cancelSubscriptionNow
      .mockRejectedValueOnce(new Error('cancel failed'))
      .mockResolvedValueOnce(undefined)

    await expect(cleanup.sweep()).resolves.toMatchObject({ supportSubscriptions: 1 })
    expect(supportService.cancelSubscriptionNow).toHaveBeenCalledWith('sub_2')
    expect(logger.error).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ subscriptionId: 'sub_1' }),
      expect.any(String),
    )
    expect(await metricValues('shieldbattery_deleted_account_cleanup_failures_total')).toEqual({
      support_subscriptions: 1,
    })
  })

  test('counts what was removed, by kind', async () => {
    asMockedFunction(findDeletedAccountsInChannels).mockResolvedValue([USER_A, USER_B])
    chatService.removeUserFromAllChannels.mockResolvedValueOnce(2).mockResolvedValueOnce(1)
    asMockedFunction(deleteInviteLinksOfDeletedAccounts).mockResolvedValue(6)
    userRelationshipService.removeDeletedAccountRelationships.mockResolvedValue(4)
    notificationService.clearFriendRequestsFromDeletedAccounts.mockResolvedValue(7)
    whisperService.closeDeletedAccountSessions.mockResolvedValue(5)
    asMockedFunction(findChargeableSupportSubscriptionsOfDeletedAccounts).mockResolvedValue([
      'sub_1',
    ])
    asMockedFunction(clearSupporterUntilOfDeletedAccounts).mockResolvedValue(3)
    asMockedFunction(findStripeCustomersWithEmailOfDeletedAccounts).mockResolvedValue(['cus_1'])

    await cleanup.sweep()
    await cleanup.sweep()

    expect(await metricValues('shieldbattery_deleted_account_cleanup_removals_total')).toEqual({
      channel_membership: 3,
      invite_link: 12,
      relationship: 8,
      friend_request_notification: 14,
      whisper_session: 10,
      support_subscription: 2,
      supporter_badge: 6,
      support_customer_email: 2,
    })
    expect(await metricValues('shieldbattery_deleted_account_cleanup_failures_total')).toEqual({})
  })

  test('counts failed steps, by step', async () => {
    asMockedFunction(findDeletedAccountsInChannels).mockRejectedValue(new Error('channels failed'))
    asMockedFunction(deleteInviteLinksOfDeletedAccounts).mockRejectedValue(new Error('links'))
    userRelationshipService.removeDeletedAccountRelationships.mockRejectedValue(new Error('x'))
    notificationService.clearFriendRequestsFromDeletedAccounts.mockRejectedValue(new Error('n'))
    whisperService.closeDeletedAccountSessions.mockRejectedValue(new Error('y'))
    asMockedFunction(findChargeableSupportSubscriptionsOfDeletedAccounts).mockRejectedValue(
      new Error('s'),
    )
    asMockedFunction(clearSupporterUntilOfDeletedAccounts).mockRejectedValue(new Error('b'))
    asMockedFunction(findStripeCustomersWithEmailOfDeletedAccounts).mockRejectedValue(
      new Error('e'),
    )

    await cleanup.sweep()

    expect(await metricValues('shieldbattery_deleted_account_cleanup_failures_total')).toEqual({
      channels: 1,
      invite_links: 1,
      relationships: 1,
      notifications: 1,
      whispers: 1,
      support_subscriptions: 1,
      supporter_badges: 1,
      support_customer_emails: 1,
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

  test('clears Supporter badges even when canceling support subscriptions failed', async () => {
    asMockedFunction(findChargeableSupportSubscriptionsOfDeletedAccounts).mockRejectedValue(
      new Error('support failed'),
    )
    asMockedFunction(clearSupporterUntilOfDeletedAccounts).mockResolvedValue(2)

    await expect(cleanup.sweep()).resolves.toMatchObject({
      supportSubscriptions: 0,
      supporterBadges: 2,
    })
    expect(logger.error).toHaveBeenCalledOnce()
  })
  describe('support customer emails', () => {
    /**
     * Stands in for the stored customers of deleted accounts: removing a customer's email marks it,
     * and only unmarked customers are found.
     */
    function storeCustomers(customerIds: string[]) {
      const marked = new Set<string>()
      asMockedFunction(findStripeCustomersWithEmailOfDeletedAccounts).mockImplementation(async () =>
        customerIds.filter(id => !marked.has(id)),
      )
      supportService.removeCustomerEmail.mockImplementation(async (customerId: string) => {
        marked.add(customerId)
      })
      return marked
    }

    test('removes the email of each customer once and marks it', async () => {
      const marked = storeCustomers(['cus_1', 'cus_2'])

      await expect(cleanup.sweep()).resolves.toMatchObject({ supportCustomerEmails: 2 })
      await expect(cleanup.sweep()).resolves.toMatchObject({ supportCustomerEmails: 0 })

      expect(supportService.removeCustomerEmail.mock.calls).toEqual([['cus_1'], ['cus_2']])
      expect([...marked]).toEqual(['cus_1', 'cus_2'])
    })

    test('does not remove the email of a customer that is already marked', async () => {
      const marked = storeCustomers(['cus_1', 'cus_2'])
      marked.add('cus_1')

      await expect(cleanup.sweep()).resolves.toMatchObject({ supportCustomerEmails: 1 })

      expect(supportService.removeCustomerEmail).toHaveBeenCalledExactlyOnceWith('cus_2')
    })

    test('leaves a customer whose removal failed unmarked and retries it next time', async () => {
      const marked = storeCustomers(['cus_1', 'cus_2'])
      supportService.removeCustomerEmail
        .mockRejectedValueOnce(new Error('stripe failed'))
        .mockImplementation(async (customerId: string) => {
          marked.add(customerId)
        })

      await expect(cleanup.sweep()).resolves.toMatchObject({ supportCustomerEmails: 1 })
      expect([...marked]).toEqual(['cus_2'])
      expect(logger.error).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ customerId: 'cus_1' }),
        expect.any(String),
      )
      /* eslint-disable eslint-core/camelcase */
      expect(await metricValues('shieldbattery_deleted_account_cleanup_failures_total')).toEqual({
        support_customer_emails: 1,
      })
      /* eslint-enable eslint-core/camelcase */

      await expect(cleanup.sweep()).resolves.toMatchObject({ supportCustomerEmails: 1 })
      expect(supportService.removeCustomerEmail.mock.calls).toEqual([
        ['cus_1'],
        ['cus_2'],
        ['cus_1'],
      ])
      expect([...marked]).toEqual(['cus_2', 'cus_1'])
    })

    test('removes emails one at a time', async () => {
      asMockedFunction(findStripeCustomersWithEmailOfDeletedAccounts).mockResolvedValue([
        'cus_1',
        'cus_2',
      ])
      let inFlight = 0
      let maxInFlight = 0
      supportService.removeCustomerEmail.mockImplementation(async () => {
        inFlight++
        maxInFlight = Math.max(maxInFlight, inFlight)
        await new Promise(resolve => setTimeout(resolve, 1))
        inFlight--
      })

      await cleanup.sweep()

      expect(maxInFlight).toBe(1)
    })

    test('skips them when Stripe is not configured', async () => {
      supportService.enabled = false
      storeCustomers(['cus_1'])

      await expect(cleanup.sweep()).resolves.toMatchObject({ supportCustomerEmails: 0 })
      expect(findStripeCustomersWithEmailOfDeletedAccounts).not.toHaveBeenCalled()
      expect(supportService.removeCustomerEmail).not.toHaveBeenCalled()
    })
  })
})
