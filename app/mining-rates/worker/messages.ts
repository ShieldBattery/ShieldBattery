import { MeasuredMiningBase, RaceMining, StandingOnMap } from '../../../common/mining-rates'
import { AssignedRaceChar } from '../../../common/races'

/** The data handed to a mining worker at construction time (via `workerData`). */
export interface MiningWorkerData {
  /** The map file to measure, which must still hash to `hash`. */
  path: string
  hash: string
  /** What stands on the map in a running game, to measure the bases that makes. */
  standing?: StandingOnMap
  /** Absolute path to the SQLite file that keeps the results. */
  dbPath: string
}

/**
 * Asks a mining worker to measure the base at this index for a race, and to keep the result if it's
 * one of the map file's.
 */
export interface MeasureRequest {
  base: number
  race: AssignedRaceChar
}

export type MiningWorkerMessage =
  /**
   * Posted once the worker has read the map: its bases as they stand and as the file has them, with
   * the results already kept.
   */
  | { type: 'opened'; bases: MeasuredMiningBase[]; fileBases: MeasuredMiningBase[] }
  /** The answer to a `MeasureRequest`. `error` says why the base couldn't be measured. */
  | { type: 'measured'; rates: RaceMining }
  | { type: 'unmeasurable'; error: string }
  /** The worker can't go on. */
  | { type: 'failed'; reason: 'fileUnavailable' | 'notMelee' | 'crashed'; error: string }
  | { type: 'warning'; message: string }
