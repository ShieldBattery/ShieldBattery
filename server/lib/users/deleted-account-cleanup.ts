import { Counter } from '@prometheus-io/client'
import { singleton } from 'tsyringe'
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
import { clearSupporterUntilOfDeletedAccounts } from './user-model'
import { UserRelationshipService } from './user-relationship-service'

const removalsTotalMetric = new Counter({
  name: 'shieldbattery_deleted_account_cleanup_removals_total',
  labelNames: ['kind'],
  help: 'Total number of places deleted accounts were removed from, by kind',
})
const failuresTotalMetric = new Counter({
  name: 'shieldbattery_deleted_account_cleanup_failures_total',
  labelNames: ['step'],
  help: 'Total number of cleanup steps that failed, by step',
})

/** What one run of `DeletedAccountCleanup.sweep` removed. */
export interface DeletedAccountSweepCounts {
  /** How many channel memberships of deleted accounts were removed. */
  channelMemberships: number
  /** How many channel invite links created by deleted accounts were removed. */
  inviteLinks: number
  /** How many pairs of users had their relationships with a deleted account removed. */
  relationships: number
  /** How many friend request notifications from deleted accounts were cleared. */
  friendRequestNotifications: number
  /** How many whisper sessions of, or with, deleted accounts were closed. */
  whisperSessions: number
  /** How many monthly support subscriptions of deleted accounts were canceled. */
  supportSubscriptions: number
  /** How many deleted accounts had their Supporter badge cleared. */
  supporterBadges: number
  /** How many Stripe customers of deleted accounts had their email removed. */
  supportCustomerEmails: number
}

/**
 * Removes deleted accounts from the places other users see them: channels (and the invite links
 * into them), friends lists (and friend request notifications), whisper lists and the Supporter
 * badge on their profiles. Also cancels their monthly support subscriptions, since nobody can log in
 * to manage them anymore, and removes their owners' email from the Stripe customers they paid as.
 * Each step looks for every deleted account still present there, rather than tracking which
 * accounts were handled already, so a run that failed partway is finished by the next one, and a
 * step added later also covers accounts that were deleted before it existed. A step that fails is
 * logged and doesn't keep the others from running.
 */
@singleton()
export class DeletedAccountCleanup {
  constructor(
    private chatService: ChatService,
    private notificationService: NotificationService,
    private userRelationshipService: UserRelationshipService,
    private whisperService: WhisperService,
    private supportService: SupportService,
  ) {}

  async sweep(): Promise<DeletedAccountSweepCounts> {
    const counts: DeletedAccountSweepCounts = {
      channelMemberships: 0,
      inviteLinks: 0,
      relationships: 0,
      friendRequestNotifications: 0,
      whisperSessions: 0,
      supportSubscriptions: 0,
      supporterBadges: 0,
      supportCustomerEmails: 0,
    }

    try {
      counts.channelMemberships = await this.removeFromChannels()
      removalsTotalMetric.labels('channel_membership').inc(counts.channelMemberships)
    } catch (err) {
      failuresTotalMetric.labels('channels').inc()
      logger.error({ err }, 'failed to remove deleted accounts from channels')
    }

    // Leaving a channel deletes the member's invite links only after the membership is gone, so a
    // failure in between leaves links that the channel step above can no longer find.
    try {
      counts.inviteLinks = await deleteInviteLinksOfDeletedAccounts()
      removalsTotalMetric.labels('invite_link').inc(counts.inviteLinks)
    } catch (err) {
      failuresTotalMetric.labels('invite_links').inc()
      logger.error({ err }, 'failed to remove invite links of deleted accounts')
    }

    try {
      counts.relationships = await this.userRelationshipService.removeDeletedAccountRelationships()
      removalsTotalMetric.labels('relationship').inc(counts.relationships)
    } catch (err) {
      failuresTotalMetric.labels('relationships').inc()
      logger.error({ err }, 'failed to remove relationships of deleted accounts')
    }

    // The relationship step removes a friend request's row before its notification is cleared, so a
    // notification left behind by a failure in between can only be found by looking at the
    // notifications themselves.
    try {
      counts.friendRequestNotifications =
        await this.notificationService.clearFriendRequestsFromDeletedAccounts()
      removalsTotalMetric
        .labels('friend_request_notification')
        .inc(counts.friendRequestNotifications)
    } catch (err) {
      failuresTotalMetric.labels('notifications').inc()
      logger.error({ err }, 'failed to clear friend request notifications of deleted accounts')
    }

    try {
      counts.whisperSessions = await this.whisperService.closeDeletedAccountSessions()
      removalsTotalMetric.labels('whisper_session').inc(counts.whisperSessions)
    } catch (err) {
      failuresTotalMetric.labels('whispers').inc()
      logger.error({ err }, 'failed to close whisper sessions of deleted accounts')
    }

    try {
      counts.supportSubscriptions = await this.cancelSupportSubscriptions()
      removalsTotalMetric.labels('support_subscription').inc(counts.supportSubscriptions)
    } catch (err) {
      failuresTotalMetric.labels('support_subscriptions').inc()
      logger.error({ err }, 'failed to cancel support subscriptions of deleted accounts')
    }

    // Recomputing a deleted account's badge clears it, but an account whose badge comes only from
    // a one-time payment gets no Stripe event to trigger that.
    try {
      counts.supporterBadges = await clearSupporterUntilOfDeletedAccounts()
      removalsTotalMetric.labels('supporter_badge').inc(counts.supporterBadges)
    } catch (err) {
      failuresTotalMetric.labels('supporter_badges').inc()
      logger.error({ err }, 'failed to clear the Supporter badges of deleted accounts')
    }

    try {
      counts.supportCustomerEmails = await this.removeSupportCustomerEmails()
      removalsTotalMetric.labels('support_customer_email').inc(counts.supportCustomerEmails)
    } catch (err) {
      failuresTotalMetric.labels('support_customer_emails').inc()
      logger.error({ err }, 'failed to remove the emails of support customers of deleted accounts')
    }

    return counts
  }

  /** Returns how many channel memberships were removed. */
  private async removeFromChannels(): Promise<number> {
    const userIds = await findDeletedAccountsInChannels()

    let removed = 0
    for (const userId of userIds) {
      try {
        removed += await this.chatService.removeUserFromAllChannels(userId)
      } catch (err) {
        failuresTotalMetric.labels('channels').inc()
        logger.error({ err, userId }, 'failed to remove deleted account from its channels')
      }
    }
    return removed
  }

  /**
   * Cancels the support subscriptions of deleted accounts right away, one at a time. Returns how
   * many were canceled.
   */
  private async cancelSupportSubscriptions(): Promise<number> {
    if (!this.supportService.enabled) {
      return 0
    }
    const subscriptionIds = await findChargeableSupportSubscriptionsOfDeletedAccounts()

    let canceled = 0
    for (const subscriptionId of subscriptionIds) {
      try {
        await this.supportService.cancelSubscriptionNow(subscriptionId)
        canceled++
      } catch (err) {
        failuresTotalMetric.labels('support_subscriptions').inc()
        logger.error(
          { err, subscriptionId },
          'failed to cancel the support subscription of a deleted account',
        )
      }
    }
    return canceled
  }

  /**
   * Removes the email from the Stripe customers of deleted accounts, one at a time. The customers
   * themselves are kept, so Stripe events for their later refunds and disputes still match a user.
   * Returns how many had their email removed.
   */
  private async removeSupportCustomerEmails(): Promise<number> {
    if (!this.supportService.enabled) {
      return 0
    }
    const customerIds = await findStripeCustomersWithEmailOfDeletedAccounts()

    let removed = 0
    for (const customerId of customerIds) {
      try {
        await this.supportService.removeCustomerEmail(customerId)
        removed++
      } catch (err) {
        failuresTotalMetric.labels('support_customer_emails').inc()
        logger.error(
          { err, customerId },
          'failed to remove the email of the support customer of a deleted account',
        )
      }
    }
    return removed
  }
}
