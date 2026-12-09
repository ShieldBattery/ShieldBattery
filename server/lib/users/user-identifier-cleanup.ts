import { singleton } from 'tsyringe'
import { JobScheduler } from '../jobs/job-scheduler'
import logger from '../logging/logger'
import { Clock } from '../time/clock'
import { cleanupOldEmailBans } from './email-bans'
import { cleanupOldRestrictedIdentifiers } from './restriction-models'
import { cleanupOldBannedIdentifiers, cleanupUnpunishedIdentifiers } from './user-identifiers'

/** How long identifier and email bans are kept after they expire. */
export const OLD_BAN_TIME_MILLIS = 1000 * 60 * 60 * 24 * 183 // 183 days (~6 months)
const OLD_RESTRICTION_TIME_MILLIS = 1000 * 60 * 60 * 24 * 30 * 3 // 90 days (~3 months)
const OLD_IDENTIFIER_TIME_MILLIS = 1000 * 60 * 60 * 24 * 30 * 3 // 90 days (~3 months)
const JOB_RUN_INTERVAL_MILLIS = 3 * 60 * 60 * 1000 // 3 hours

/**
 * Job that periodically cleans up old user identifiers that haven't been used recently, provided
 * they were not the subject of a ban, along with long-expired identifier and email bans.
 */
@singleton()
export class UserIdentifierCleanupJob {
  constructor(
    private jobScheduler: JobScheduler,
    private clock: Clock,
  ) {
    this.jobScheduler.scheduleImmediateJob(
      'lib/users#userIdentifierCleanup',
      JOB_RUN_INTERVAL_MILLIS,
      async () => {
        const removeBansBefore = new Date(this.clock.now() - OLD_BAN_TIME_MILLIS)
        const banCount = await cleanupOldBannedIdentifiers(removeBansBefore)
        if (banCount > 0) {
          logger.info(`Cleaned up ${banCount} old user identifier bans`)
        }
        const emailBanCount = await cleanupOldEmailBans(removeBansBefore)
        if (emailBanCount > 0) {
          logger.info(`Cleaned up ${emailBanCount} old email bans`)
        }
        const removeRestrictionsBefore = new Date(this.clock.now() - OLD_RESTRICTION_TIME_MILLIS)
        const restrictionCount = await cleanupOldRestrictedIdentifiers(removeRestrictionsBefore)
        if (restrictionCount > 0) {
          logger.info(`Cleaned up ${restrictionCount} old user identifier restrictions`)
        }

        const removeBefore = new Date(this.clock.now() - OLD_IDENTIFIER_TIME_MILLIS)
        const count = await cleanupUnpunishedIdentifiers(removeBefore)
        if (count > 0) {
          logger.info(`Cleaned up ${count} old user identifiers`)
        }
      },
    )
  }
}
