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
        // Each step is independent of the others, so one that fails is logged and the rest still
        // run. The metrics in particular must be updated every time: they are what shows that
        // deletions have stopped being finalized.
        try {
          await accountDeletionService.finalizeDueDeletions()
        } catch (err) {
          logger.error({ err }, 'failed to finalize due account deletions')
        }

        // Runs right after finalizing so a newly deleted account leaves channels, friends lists and
        // whisper lists, stops being charged for support, loses its Supporter badge and has its
        // email removed from Stripe, in the same pass.
        const removed = await deletedAccountCleanup.sweep()
        if (Object.values(removed).some(count => count > 0)) {
          logger.info(
            removed,
            'Removed deleted accounts from channels, friends and whispers, canceled their ' +
              'support subscriptions, cleared their Supporter badges and removed their emails ' +
              'from Stripe',
          )
        }

        try {
          const purged = await accountDeletionService.purgeDeletedAccountRecords()
          if (purged > 0) {
            logger.info(`Removed the name history and IP records of ${purged} deleted accounts`)
          }
        } catch (err) {
          logger.error({ err }, 'failed to remove the records of deleted accounts')
        }

        try {
          await accountDeletionService.updateStateMetrics()
        } catch (err) {
          logger.error({ err }, 'failed to update account deletion metrics')
        }
      },
    )
  }
}
