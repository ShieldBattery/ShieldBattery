import { Counter } from '@prometheus-io/client'
import { singleton } from 'tsyringe'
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
import { clearTitlesOfDeletedAccounts } from './user-model'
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
  /** How many deleted accounts stopped displaying a title. */
  titles: number
  /** How many maps, and claims to own one, were taken from deleted accounts. */
  mapOwnerships: number
  /** How many public map collections, and saves of others' collections, were withdrawn. */
  mapCollections: number
  /** How many public scenarios of deleted accounts were taken out of the listings. */
  scenarios: number
  /** How many rows of deleted accounts' scenario progress were deleted. */
  scenarioProgress: number
  /** How many public campaigns of deleted accounts were taken out of the listings. */
  campaigns: number
  /** How many records of the campaigns deleted accounts played from were deleted. */
  campaignPlays: number
}

/**
 * Removes deleted accounts from the places other users see them: channels (and the invite links
 * into them), friends lists (and friend request notifications), whisper lists, the title shown
 * under their name, the maps they own, public map collections, and scenario and campaign listings,
 * and deletes their scenario progress and which campaigns they played from. Each step looks for
 * every deleted account still present there, rather than tracking which accounts were handled
 * already, so a run that failed partway is finished by the next one, and a step added later also
 * covers accounts that were deleted before it existed. A step that fails is logged and doesn't keep
 * the others from running.
 */
@singleton()
export class DeletedAccountCleanup {
  constructor(
    private chatService: ChatService,
    private notificationService: NotificationService,
    private userRelationshipService: UserRelationshipService,
    private whisperService: WhisperService,
  ) {}

  async sweep(): Promise<DeletedAccountSweepCounts> {
    const counts: DeletedAccountSweepCounts = {
      channelMemberships: 0,
      inviteLinks: 0,
      relationships: 0,
      friendRequestNotifications: 0,
      whisperSessions: 0,
      titles: 0,
      mapOwnerships: 0,
      mapCollections: 0,
      scenarios: 0,
      scenarioProgress: 0,
      campaigns: 0,
      campaignPlays: 0,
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
      counts.titles = await clearTitlesOfDeletedAccounts()
      removalsTotalMetric.labels('title').inc(counts.titles)
    } catch (err) {
      failuresTotalMetric.labels('titles').inc()
      logger.error({ err }, 'failed to clear the titles of deleted accounts')
    }

    try {
      counts.mapOwnerships = await removeMapOwnershipOfDeletedAccounts()
      removalsTotalMetric.labels('map_ownership').inc(counts.mapOwnerships)
    } catch (err) {
      failuresTotalMetric.labels('map_ownerships').inc()
      logger.error({ err }, 'failed to take maps from deleted accounts')
    }

    try {
      counts.mapCollections = await withdrawCollectionsOfDeletedAccounts()
      removalsTotalMetric.labels('map_collection').inc(counts.mapCollections)
    } catch (err) {
      failuresTotalMetric.labels('map_collections').inc()
      logger.error({ err }, 'failed to withdraw the map collections of deleted accounts')
    }

    // Official scenarios stay listed: staff chose them, and nobody needs their author to play them.
    try {
      counts.scenarios = await unpublishScenariosOfDeletedAccounts()
      removalsTotalMetric.labels('scenario').inc(counts.scenarios)
    } catch (err) {
      failuresTotalMetric.labels('scenarios').inc()
      logger.error({ err }, 'failed to unpublish scenarios of deleted accounts')
    }

    try {
      counts.scenarioProgress = await deleteScenarioProgressOfDeletedAccounts()
      removalsTotalMetric.labels('scenario_progress').inc(counts.scenarioProgress)
    } catch (err) {
      failuresTotalMetric.labels('scenario_progress').inc()
      logger.error({ err }, 'failed to delete scenario progress of deleted accounts')
    }

    // Official campaigns stay listed, as official scenarios do.
    try {
      counts.campaigns = await unpublishCampaignsOfDeletedAccounts()
      removalsTotalMetric.labels('campaign').inc(counts.campaigns)
    } catch (err) {
      failuresTotalMetric.labels('campaigns').inc()
      logger.error({ err }, 'failed to unpublish campaigns of deleted accounts')
    }

    try {
      counts.campaignPlays = await deleteCampaignPlaysOfDeletedAccounts()
      removalsTotalMetric.labels('campaign_play').inc(counts.campaignPlays)
    } catch (err) {
      failuresTotalMetric.labels('campaign_plays').inc()
      logger.error({ err }, 'failed to delete campaign plays of deleted accounts')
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
}
