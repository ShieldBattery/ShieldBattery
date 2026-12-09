import { singleton } from 'tsyringe'
import { JobScheduler } from '../jobs/job-scheduler'
import logger from '../logging/logger'
import { AccountDeletionService } from './account-deletion-service'
import { DeletedAccountCleanup } from './deleted-account-cleanup'

const JOB_RUN_INTERVAL_MILLIS = 60 * 60 * 1000 // 1 hour

/**
 * Job that periodically finalizes account deletions that are due, removes deleted accounts from the
 * places other users see them, and removes the name change history and IP records of deleted
 * accounts once they are past their retention.
 */
@singleton()
export class AccountDeletionJob {
  constructor(
    jobScheduler: JobScheduler,
    accountDeletionService: AccountDeletionService,
    deletedAccountCleanup: DeletedAccountCleanup,
  ) {
    jobScheduler.scheduleImmediateJob(
      'lib/users#accountDeletion',
      JOB_RUN_INTERVAL_MILLIS,
      async () => {
        await accountDeletionService.finalizeDueDeletions()

        // Runs right after finalizing so a newly deleted account leaves channels, friends lists and
        // whisper lists in the same pass.
        const removed = await deletedAccountCleanup.sweep()
        if (removed.channelMemberships || removed.relationships || removed.whisperSessions) {
          logger.info(removed, 'Removed deleted accounts from channels, friends and whispers')
        }

        const purged = await accountDeletionService.purgeDeletedAccountRecords()
        if (purged > 0) {
          logger.info(`Removed the name history and IP records of ${purged} deleted accounts`)
        }
      },
    )
  }
}
