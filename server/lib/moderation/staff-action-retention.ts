import { singleton } from 'tsyringe'
import { JobScheduler } from '../jobs/job-scheduler'
import logger from '../logging/logger'
import { clearExpiredDeletedMessageCopies } from './staff-action-models'

const JOB_RUN_INTERVAL_MS = 60 * 60 * 1000 // 1 hour

/**
 * Job that periodically clears the copies of deleted chat messages kept in staff actions once they
 * are past their retention.
 */
@singleton()
export class StaffActionRetentionJob {
  constructor(jobScheduler: JobScheduler) {
    jobScheduler.scheduleImmediateJob(
      'lib/moderation#clearExpiredDeletedMessageCopies',
      JOB_RUN_INTERVAL_MS,
      async () => {
        const count = await clearExpiredDeletedMessageCopies()
        if (count > 0) {
          logger.info(`Cleared ${count} expired deleted message copies from staff actions`)
        }
      },
    )
  }
}
