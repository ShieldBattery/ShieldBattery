import { singleton } from 'tsyringe'
import { JobScheduler } from '../jobs/job-scheduler'
import logger from '../logging/logger'
import { Clock } from '../time/clock'
import { TitleProgressService } from './title-progress-service'

/** How often progress that was queued in memory is written to the database. */
const FLUSH_INTERVAL_MS = 30 * 1000
/**
 * How often the title catalog is compared with the one every user was last checked against. The
 * catalog only changes with a new server build, so all but the first run after a start do nothing
 * more than the comparison: repeating it just retries a check that failed partway.
 */
const CATALOG_CHECK_INTERVAL_MS = 60 * 60 * 1000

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
      'lib/titles#sweepCatalog',
      CATALOG_CHECK_INTERVAL_MS,
      async () => {
        try {
          await titleProgressService.sweepCatalogIfChanged()
        } catch (err) {
          logger.error({ err }, 'failed to check users against the title catalog')
        }
      },
    )
  }
}
