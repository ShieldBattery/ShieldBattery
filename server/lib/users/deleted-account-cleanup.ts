import { singleton } from 'tsyringe'
import { findDeletedAccountsInChannels } from '../chat/chat-models'
import ChatService from '../chat/chat-service'
import logger from '../logging/logger'
import WhisperService from '../whispers/whisper-service'
import { UserRelationshipService } from './user-relationship-service'

/** What one run of `DeletedAccountCleanup.sweep` removed. */
export interface DeletedAccountSweepCounts {
  /** How many channel memberships of deleted accounts were removed. */
  channelMemberships: number
  /** How many pairs of users had their relationships with a deleted account removed. */
  relationships: number
  /** How many whisper sessions of, or with, deleted accounts were closed. */
  whisperSessions: number
}

/**
 * Removes deleted accounts from the places other users see them: channels, friends lists and
 * whisper lists. Each step looks for every deleted account still present there, rather than
 * tracking which accounts were handled already, so a run that failed partway is finished by the
 * next one, and a step added later also covers accounts that were deleted before it existed. A step
 * that fails is logged and doesn't keep the others from running.
 */
@singleton()
export class DeletedAccountCleanup {
  constructor(
    private chatService: ChatService,
    private userRelationshipService: UserRelationshipService,
    private whisperService: WhisperService,
  ) {}

  async sweep(): Promise<DeletedAccountSweepCounts> {
    const counts: DeletedAccountSweepCounts = {
      channelMemberships: 0,
      relationships: 0,
      whisperSessions: 0,
    }

    try {
      counts.channelMemberships = await this.removeFromChannels()
    } catch (err) {
      logger.error({ err }, 'failed to remove deleted accounts from channels')
    }

    try {
      counts.relationships = await this.userRelationshipService.removeDeletedAccountRelationships()
    } catch (err) {
      logger.error({ err }, 'failed to remove relationships of deleted accounts')
    }

    try {
      counts.whisperSessions = await this.whisperService.closeDeletedAccountSessions()
    } catch (err) {
      logger.error({ err }, 'failed to close whisper sessions of deleted accounts')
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
        logger.error({ err, userId }, 'failed to remove deleted account from its channels')
      }
    }
    return removed
  }
}
