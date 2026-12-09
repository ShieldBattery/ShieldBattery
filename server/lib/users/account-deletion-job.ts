import { singleton } from 'tsyringe'
import { JobScheduler } from '../jobs/job-scheduler'
import logger from '../logging/logger'
import { AccountDeletionService } from './account-deletion-service'

const JOB_RUN_INTERVAL_MILLIS = 60 * 60 * 1000 // 1 hour

/**
 * Job that periodically finalizes account deletions that are due, and removes the name change
 * history and IP records of deleted accounts once they are past their retention.
 */
@singleton()
export class AccountDeletionJob {
  constructor(jobScheduler: JobScheduler, accountDeletionService: AccountDeletionService) {
    jobScheduler.scheduleImmediateJob(
      'lib/users#accountDeletion',
      JOB_RUN_INTERVAL_MILLIS,
      async () => {
        await accountDeletionService.finalizeDueDeletions()

        const purged = await accountDeletionService.purgeDeletedAccountRecords()
        if (purged > 0) {
          logger.info(`Removed the name history and IP records of ${purged} deleted accounts`)
        }
      },
    )
  }
}
