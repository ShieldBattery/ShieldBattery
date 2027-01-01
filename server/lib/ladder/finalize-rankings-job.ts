import { singleton } from 'tsyringe'
import { JobScheduler } from '../jobs/job-scheduler'
import logger from '../logging/logger'
import { finalizeSeasonRankings, findUnfinalizedSeasons } from '../matchmaking/models'

/**
 * How often to check for seasons that are due to be finalized. Players are shown a countdown to
 * when a season's final ranks are due, so this is also how late they can be.
 */
const JOB_RUN_INTERVAL_MS = 2 * 60 * 1000

@singleton()
export class FinalizeRankingsJob {
  constructor(private jobScheduler: JobScheduler) {
    this.jobScheduler.scheduleImmediateJob(
      'lib/ladder#finalizeRankings',
      JOB_RUN_INTERVAL_MS,
      async () => {
        const unfinalizedSeasons = await findUnfinalizedSeasons()
        for (const season of unfinalizedSeasons) {
          logger.info(`Finalizing rankings for season ${season.id}`)
          await finalizeSeasonRankings(season.id)
          logger.info(`Ranks for season ${season.id} finalized.`)
        }
      },
    )
  }
}
