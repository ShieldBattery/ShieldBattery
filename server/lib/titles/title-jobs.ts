import { singleton } from 'tsyringe'
import { JobScheduler } from '../jobs/job-scheduler'
import logger from '../logging/logger'
import { Clock } from '../time/clock'
import { TitleProgressService } from './title-progress-service'

/** How often progress that was queued in memory is written to the database. */
const FLUSH_INTERVAL_MS = 30 * 1000
/**
 * How often the rules for deriving progress from history and the title catalog are compared with
 * the ones every user was last brought up to date with. Both only change with a new server build,
 * so all but the first run after a start do nothing more than the comparison: repeating it just
 * retries work that failed partway.
 */
const UP_TO_DATE_CHECK_INTERVAL_MS = 60 * 60 * 1000

/** Schedules the periodic work that keeps title progress recorded and titles unlocked. */
@singleton()
export class TitleJobs {
  constructor(
    jobScheduler: JobScheduler,
    clock: Clock,
    titleProgressService: TitleProgressService,
  ) {
    jobScheduler.scheduleJob(
      'lib/titles#flushQueuedProgress',
      new Date(clock.now() + FLUSH_INTERVAL_MS),
      FLUSH_INTERVAL_MS,
      async () => {
        await titleProgressService.flushQueuedProgress()
      },
    )

    jobScheduler.scheduleImmediateJob(
      'lib/titles#bringUpToDate',
      UP_TO_DATE_CHECK_INTERVAL_MS,
      async () => {
        try {
          await titleProgressService.bringUpToDate()
        } catch (err) {
          logger.error({ err }, 'failed to bring title progress and titles up to date')
        }
      },
    )
  }
}
