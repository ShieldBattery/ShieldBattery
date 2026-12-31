import { MeasuredMiningBase, RaceMining } from '../../../common/mining-rates'
import { AssignedRaceChar } from '../../../common/races'

/** The data handed to a mining worker at construction time (via `workerData`). */
export interface MiningWorkerData {
  /** The map file to measure, which must still hash to `hash`. */
  path: string
  hash: string
  /** Absolute path to the SQLite file that keeps the results. */
  dbPath: string
}

/** Asks a mining worker to measure the base at this index for a race, and to keep the result. */
export interface MeasureRequest {
  base: number
  race: AssignedRaceChar
}

export type MiningWorkerMessage =
  /** Posted once the worker has read the map: its bases, with the results already kept. */
  | { type: 'opened'; bases: MeasuredMiningBase[] }
  /** The answer to a `MeasureRequest`. `error` says why the base couldn't be measured. */
  | { type: 'measured'; rates: RaceMining }
  | { type: 'unmeasurable'; error: string }
  /** The worker can't go on. */
  | { type: 'failed'; reason: 'fileUnavailable' | 'notMelee' | 'crashed'; error: string }
  | { type: 'warning'; message: string }
